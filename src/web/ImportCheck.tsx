import { useCallback, useEffect, useRef, useState } from "react";
import { inspectImported, type ImportInspection } from "../transfer/engine.ts";
import type { Extra } from "../transfer/inspect.ts";
import { withTransferLock } from "../transfer/locks.ts";
import { removeExtras } from "../transfer/remove-item.ts";
import type { JobRecord } from "../transfer/store.ts";
import { MAX_SEARCHES, emptyCounts, type StopReason } from "../transfer/types.ts";
import { toStopReason } from "../transfer/stop.ts";
import type { MyPlaylist } from "../transfer/youtube.ts";
import type { GoogleSession } from "./google.ts";
import type { ImportDetail } from "./nav.ts";
import { formatReset } from "./quota.ts";
import type { CoverImage, SpotifyClient } from "./spotify-api.ts";
import { getStore, makeEngineDeps } from "./transfer-env.ts";
import { Diagnostics, NEEDS_GOOGLE, SHOWS_CODE, STOP_TEXT, YT_WATCH, artistLine, fmtDur, lockManager } from "./transfer-ui.tsx";
import { BottomBar, Button, Check, Cover, Dialog, DialogActions, DialogText, NavRow, Notice, ProgressBar, SpotifyLink, Split, partsOfCounts } from "./ui.tsx";

const HELP_URL = "https://support.google.com/youtubemusic/answer/14729358?hl=ko";

/** 오류 → 멈춘 이유와 짧은 코드(곡 정보가 없는 코드) */
function reasonOf(e: unknown): { stop: StopReason; code?: string; resetAt?: number } {
  let code: string | undefined;
  const s = toStopReason(e, Date.now(), (c) => {
    code = c;
  });
  return { stop: s.reason, ...(code ? { code } : {}), ...(s.resetAt !== undefined ? { resetAt: s.resetAt } : {}) };
}

/** 목록 읽기·검사·빼기처럼 이어 할 작업이 없는 단계의 멈춤 문구: 「이어서 옮기기」 대신 "다시 눌러 주세요" */
const retryStopText = (stop: StopReason, t: string): string => {
  if (stop === "auth") return "Google 연결이 풀렸어요. 다시 연결한 뒤 다시 눌러 주세요.";
  if (stop === "quota") return `오늘 YouTube 하루 한도를 다 썼어요. ${t} 이후에 다시 눌러 주세요.`;
  if (stop === "network") return "네트워크나 YouTube 문제로 멈췄어요. 잠시 뒤 다시 눌러 주세요.";
  if (stop === "spotify-auth") return "Spotify 로그인이 풀렸어요. 다시 로그인한 뒤 다시 눌러 주세요.";
  if (stop === "paused") return "멈췄어요. 다시 눌러 주세요.";
  return STOP_TEXT[stop](t);
};

export interface RemoveOutcome {
  /** 목록에서 뺀 영상 id */
  removed: string[];
  message?: string;
  needGoogle?: boolean;
}
export type Remover = (videoIds: string[], keep: string[]) => Promise<RemoveOutcome>;

/** 영상 빼기를 부르는 함수를 만든다. 다른 탭이 옮기는 중이 아닐 때만(잠금) 하고, 멈추면 멈춘 이유와 지금까지 뺀 영상을 돌려준다. */
export function makeRemover(opts: { client: SpotifyClient; google: GoogleSession | undefined; ytPlaylistId: string; channelId: string }): Remover {
  return async (videoIds, keep) => {
    if (!opts.google) return { removed: [], message: "Google을 먼저 연결해 주세요.", needGoogle: true };
    const store = await getStore();
    if (!store) return { removed: [], message: "저장 공간을 쓸 수 없어요." };
    const deps = makeEngineDeps({ client: opts.client, google: opts.google, store });
    const out = await withTransferLock(lockManager(), () => removeExtras(deps, { ytPlaylistId: opts.ytPlaylistId, channelId: opts.channelId, videoIds, keep, confirmed: true }));
    if (out.status === "busy") return { removed: [], message: "다른 탭에서 옮기는 중이에요. 그 탭을 먼저 끝내 주세요." };
    const r = out.value;
    if (!r.stop) return { removed: r.removed };
    const code = SHOWS_CODE.has(r.stop) && r.detail ? ` (오류 코드: ${r.detail})` : "";
    const done = r.removed.length > 0 ? ` ${r.removed.length}개는 뺐어요.` : "";
    return { removed: r.removed, message: `${retryStopText(r.stop, formatReset(Date.now()))}${code}${done}`, needGoogle: NEEDS_GOOGLE.has(r.stop) };
  };
}

const KIND_TEXT: Record<Extra["kind"], { title: string; note: string }> = {
  not_audio: { title: "음원이 아닌 영상", note: "뮤직비디오·공연·가사 영상처럼 음원이 아닌 영상이에요." },
  official: { title: "공식 업로드", note: "소속사·가수가 올린 영상이에요. 아트 트랙(자동 생성 음원)이 아니라서 곡에 맞추지 않았어요." },
  other_audio: { title: "원본 목록에 없는 음원", note: "음원이지만 원본 Spotify 목록의 곡과 맞지 않아요." },
  unavailable: { title: "볼 수 없는 영상", note: "지워졌거나 비공개라 정보를 읽을 수 없는 영상이에요." },
};
const KINDS: Extra["kind"][] = ["not_audio", "official", "other_audio", "unavailable"];

/**
 * 곡에 배정되지 않고 목록에 남은 영상. 체크한 것만(기본은 모두 꺼짐) 한 번 더 확인한 뒤에 뺀다. `keep`은 곡에 배정된 영상이라 절대 지우지 않는다.
 * 빼는 것은 되돌릴 수 없다.
 */
export function ExtrasPanel({ extras, keep, remove, missingLeft, reconnect, onRemoved }: { extras: Extra[]; keep: string[]; remove: Remover; missingLeft: boolean; reconnect: () => void; onRemoved?: (videoIds: string[]) => void }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [needGoogle, setNeedGoogle] = useState(false);
  const shown = extras.filter((x) => !gone.has(x.videoId));
  const chosen = shown.filter((x) => picked.has(x.videoId));
  // 다 빼서 0개가 돼도 「N개를 뺐어요」 안내가 남도록 안내가 있으면 그린다.
  if (extras.length === 0 && !message) return null;

  const toggle = (id: string) => {
    setConfirming(false);
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const doRemove = async () => {
    setBusy(true);
    setMessage(undefined);
    setNeedGoogle(false);
    try {
      const r = await remove(
        chosen.map((x) => x.videoId),
        keep,
      );
      if (r.removed.length > 0) {
        setGone((cur) => new Set([...cur, ...r.removed]));
        onRemoved?.(r.removed);
      }
      setMessage(r.message ?? `${r.removed.length}개를 뺐어요.`);
      setNeedGoogle(!!r.needGoogle);
    } catch {
      setMessage("빼지 못했어요. 잠시 뒤 다시 해 주세요.");
    } finally {
      setConfirming(false);
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <h3 className="t-body-strong">남는 영상 ({shown.length}개)</h3>
      <p className="muted small">곡에 맞추지 못하고 목록에 남아 있는 영상이에요. 기본으로는 아무것도 고르지 않아요. 고른 영상만 이 YouTube 플레이리스트에서 빼요.</p>
      {missingLeft && <Notice tone="warn">대신 넣을 음원을 못 찾은 곡이 있으면 빼기 전에 확인하세요.</Notice>}
      {shown.length === 0 && <p className="small">남는 영상이 없어요.</p>}
      {KINDS.map((kind) => {
        const list = shown.filter((x) => x.kind === kind);
        if (list.length === 0) return null;
        return (
          <section key={kind} aria-label={KIND_TEXT[kind].title} className="card">
            <h4 className="t-body-strong">
              {KIND_TEXT[kind].title} ({list.length}개)
            </h4>
            <p className="muted small">{KIND_TEXT[kind].note}</p>
            {kind === "not_audio" && (
              <Button
                small
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                  setPicked((cur) => new Set([...cur, ...list.map((x) => x.videoId)]));
                }}
              >
                음원이 아닌 영상 모두 고르기
              </Button>
            )}
            <ul className="extras">
              {list.map((x) => (
                <li key={x.videoId}>
                  <label className="extra-row">
                    <Check checked={picked.has(x.videoId)} disabled={busy} onChange={() => toggle(x.videoId)} />
                    <span className="extra-text small">
                      <a href={`${YT_WATCH}${x.videoId}`} target="_blank" rel="noreferrer noopener">
                        {x.title ?? "영상 열기"}
                      </a>
                      <span className="muted">
                        {x.channelTitle ?? ""} {fmtDur(x.durationSec)}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <Button kind="danger" block disabled={busy || chosen.length === 0} onClick={() => setConfirming(true)}>
        고른 {chosen.length}개 빼기
      </Button>
      <Dialog open={confirming} title={`영상 ${chosen.length}개를 뺄까요?`} onCancel={() => setConfirming(false)} busy={busy}>
        <DialogText>
          <p>
            고른 <strong>{chosen.length}개</strong>를 이 YouTube 플레이리스트에서 빼요. <strong>되돌릴 수 없어요.</strong>
          </p>
          <p className="muted small">1개를 뺄 때마다 하루 한도를 50단위 써요(하루 10,000단위를 이 사이트를 쓰는 모두가 나눠 써요).</p>
        </DialogText>
        <DialogActions>
          <Button data-cancel="" block disabled={busy} onClick={() => setConfirming(false)}>
            취소
          </Button>
          <Button kind="danger" block disabled={busy} onClick={() => void doRemove()}>
            {busy ? "빼는 중…" : "정말 빼기"}
          </Button>
        </DialogActions>
      </Dialog>
      {message && (
        <Notice tone="info" role="status">
          {message}
        </Notice>
      )}
      {needGoogle && (
        <Button kind="primary" block onClick={reconnect}>
          Google 다시 연결
        </Button>
      )}
    </div>
  );
}

interface Props {
  client: SpotifyClient;
  google: GoogleSession | undefined;
  /** 검사할 Spotify 플레이리스트 */
  playlistId: string;
  playlistName: string;
  /** Spotify 커버와 열기 주소(없으면 그림·로고만) */
  images?: readonly CoverImage[] | undefined;
  url?: string | undefined;
  /** 저장돼 있는 작업(이 Spotify 목록에 하던 다른 작업이 있는지 알리는 데 쓴다) */
  jobs: JobRecord[];
  reconnect: () => void;
  spotifyLogin: () => void;
  /** 확인을 마쳤다: 검사한 Spotify 목록과 YouTube 플레이리스트로 이어 넣기를 시작한다 */
  onStart: (playlistId: string, ytPlaylistId: string) => void;
  /** 주소 기록에 있는 자세히 메뉴 */
  detail: ImportDetail | undefined;
  /** 휴대폰의 자세히 화면(오른쪽 칸만 보인다) */
  phoneDetail: boolean;
  onSelect: (d: ImportDetail) => void;
}

/** 내 YouTube 플레이리스트 고르기 → 검사(읽기만) → 결과 → 빠진 곡 넣기 확인 */
export function ImportCheck({ client, google, playlistId, playlistName, images, url, jobs, reconnect, spotifyLogin, onStart, detail, phoneDetail, onSelect }: Props) {
  const [lists, setLists] = useState<MyPlaylist[]>();
  const [picked, setPicked] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<{ text: string; stop: StopReason }>();
  const [step, setStep] = useState<"pick" | "inspecting" | "result">("pick");
  const [confirming, setConfirming] = useState(false);
  /** 이번 검사 뒤에 뺀 영상 수(검사 결과가 더 이상 「아무것도 바꾸지 않은」 것이 아니다) */
  const [removedCount, setRemovedCount] = useState(0);
  const [insp, setInsp] = useState<ImportInspection>();
  /** 검사한 YouTube 플레이리스트와 몇 번째 검사인지(확인·실행·빼기는 지금 고른 것이 아니라 검사한 것을 쓴다) */
  const [inspected, setInspected] = useState<{ ytPlaylistId: string; no: number }>();
  // 화면이 사라진 뒤(다른 Spotify 목록을 골라 새로 시작할 때 포함)에는 늦게 온 결과를 반영하지 않는다.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const resetText = () => formatReset(Date.now());

  const fail = (e: unknown) => {
    const r = reasonOf(e);
    const code = SHOWS_CODE.has(r.stop) && r.code ? ` (오류 코드: ${r.code})` : "";
    setProblem({ text: `${retryStopText(r.stop, resetText())}${code}`, stop: r.stop });
  };

  const load = useCallback(async () => {
    if (!google) return;
    const store = await getStore();
    if (!store) return setProblem({ text: "저장 공간을 쓸 수 없어요.", stop: "error" });
    setLoading(true);
    setProblem(undefined);
    try {
      const mine = await makeEngineDeps({ client, google, store }).yt.myPlaylists();
      if (!alive.current) return;
      // Spotify 이름과 같은 것을 맨 위에 두고 미리 고른다.
      const same = (p: MyPlaylist) => p.title.trim() === playlistName.trim();
      const sorted = [...mine.filter(same), ...mine.filter((p) => !same(p))];
      setLists(sorted);
      setPicked((cur) => (cur && sorted.some((p) => p.id === cur) ? cur : mine.find(same)?.id));
    } catch (e) {
      if (!alive.current) return;
      fail(e);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [client, google, playlistName]);
  useEffect(() => {
    void load();
  }, [load]);

  const inspect = async () => {
    if (!google || !picked) return;
    const store = await getStore();
    if (!store) return setProblem({ text: "저장 공간을 쓸 수 없어요.", stop: "error" });
    setStep("inspecting");
    setProblem(undefined);
    setInsp(undefined);
    setRemovedCount(0);
    setInspected((cur) => (cur ? { ...cur, ytPlaylistId: "" } : cur));
    try {
      const out = await inspectImported(makeEngineDeps({ client, google, store }), { playlistId, ytPlaylistId: picked });
      if (!alive.current) return;
      setInsp(out);
      setInspected((cur) => ({ ytPlaylistId: picked, no: (cur?.no ?? 0) + 1 }));
      setStep("result");
    } catch (e) {
      if (!alive.current) return;
      fail(e);
      setStep("pick");
    }
  };

  const inspectedId = inspected?.ytPlaylistId ?? "";
  const ytTitle = lists?.find((p) => p.id === inspectedId)?.title ?? "";
  const missing = insp?.counts.missing ?? 0;
  const otherJob = jobs.some((j) => j.playlistId === playlistId && j.ytPlaylistId !== inspectedId);
  const sameName = (p: MyPlaylist) => p.title.trim() === playlistName.trim();

  const againButton = (
    <Button
      block
      onClick={() => {
        setInsp(undefined); // 옛 검사 결과는 쓰지 않는다
        setStep("pick");
      }}
    >
      다시 고르기
    </Button>
  );

  /* ---- 고르는 단계 ---- */
  if (step !== "result" || !insp) {
    const guide = (
      <div className="card">
        <strong className="t-body-strong">YouTube Music 앱에서 먼저 옮겨 주세요</strong>
        <ol className="steps small">
          <li>
            <span className="step-no">1</span>
            <span>YouTube Music 앱 → 프로필 → 설정 → 개인 정보 보호 및 데이터 → 「다른 앱에서 재생목록 이전」을 눌러요.</span>
          </li>
          <li>
            <span className="step-no">2</span>
            <span>Spotify 목록을 옮기고, 끝날 때까지 기다려요.</span>
          </li>
          <li>
            <span className="step-no">3</span>
            <span>옮겨진 목록을 골라 「검사하기」를 눌러요. 옮겨 온 YouTube 플레이리스트를 읽어 원본과 비교하고, 빠졌거나 음원이 아닌 곡만 찾아서 같은 플레이리스트에 넣어요.</span>
          </li>
        </ol>
        <p className="muted small">
          이 방법은 이 사이트의 검색 한도를 거의 쓰지 않아요(검사는 검색을 쓰지 않고, 빠진 곡을 찾을 때만 써요). YouTube Music 유료 회원만 쓸 수 있다는 안내도 있어요.{" "}
          <a href={HELP_URL} target="_blank" rel="noreferrer noopener">
            YouTube Music 도움말
          </a>
        </p>
      </div>
    );
    const choose = (
      <>
        <p className="muted small">Spotify 「{playlistName}」과 비교할 YouTube 플레이리스트를 골라 주세요. 검사는 읽기만 하고 검색 한도를 쓰지 않아요.</p>
        {problem && (
          <div className="stack">
            <Notice tone="danger" role="alert">
              {problem.text}
            </Notice>
            {NEEDS_GOOGLE.has(problem.stop) && (
              <Button kind="primary" block onClick={reconnect}>
                Google 다시 연결
              </Button>
            )}
            {problem.stop === "spotify-auth" && (
              <Button kind="primary" block onClick={spotifyLogin}>
                Spotify로 다시 로그인
              </Button>
            )}
          </div>
        )}
        <h2 className="t-heading">내 YouTube 플레이리스트</h2>
        {loading && <p aria-busy="true">내 YouTube 플레이리스트를 읽는 중이에요…</p>}
        {lists && lists.length === 0 && <p>내 YouTube 플레이리스트가 없어요. YouTube Music 앱에서 먼저 옮긴 뒤 「다시 읽기」를 눌러 주세요.</p>}
        {lists && lists.length > 0 && (
          <div className="choices" role="radiogroup" aria-label="내 YouTube 플레이리스트">
            {lists.map((p) => (
              <label key={p.id} className={`choice${picked === p.id ? " selected" : ""}`}>
                <Check type="radio" name="yt-playlist" checked={picked === p.id} disabled={step === "inspecting"} onChange={() => setPicked(p.id)} />
                <span className="choice-text">
                  <span className="name">{p.title || "이름 없는 플레이리스트"}</span>
                  <span className="muted small">
                    {p.count === undefined ? "곡 수를 몰라요" : `${p.count}곡`}
                    {sameName(p) ? " · Spotify 목록과 이름이 같아요" : ""}
                  </span>
                </span>
              </label>
            ))}
          </div>
        )}
        <BottomBar>
          <Button kind="primary" block disabled={!picked || step === "inspecting"} onClick={() => void inspect()}>
            {step === "inspecting" ? "검사하는 중…" : "검사하기"}
          </Button>
          <Button block disabled={loading || step === "inspecting"} onClick={() => void load()}>
            다시 읽기
          </Button>
        </BottomBar>
      </>
    );
    return <Split active="all" a={guide} b={choose} layout="side-left" />;
  }

  /* ---- 검사 결과 ---- */
  const c = insp.counts;
  const total = insp.tracks.length;
  const sel: ImportDetail = detail ?? (missing > 0 ? "import-missing" : "import-extras");
  const actionLabel = missing > 0 ? `빠진 ${missing}곡 찾아서 넣기` : "확인 필요한 곡 보기";
  const canStart = !insp.stop && (missing > 0 || c.review > 0);
  const buttons = (
    <>
      {canStart && (
        <Button kind="primary" block onClick={() => setConfirming(true)}>
          {actionLabel}
        </Button>
      )}
      {againButton}
    </>
  );
  const extrasCount = insp.extras.length;

  const left = (
    <>
      <div className="hero">
        <Cover id={playlistId} images={images} size="lg" />
        <div className="hero-text">
          <span className="t-body-strong">{playlistName}</span>
          <span className="t-number">{c.matched}곡</span>
          <span className="muted small">{total}곡 중에 맞는 음원이에요</span>
          <SpotifyLink name={playlistName} href={url} />
        </div>
      </div>
      {insp.stop ? (
        <div className="stack">
          <Notice tone="danger" role="alert">
            {retryStopText(insp.stop, resetText())}
            {SHOWS_CODE.has(insp.stop) && insp.stats.lastError && <span className="small"> 오류 코드: {insp.stats.lastError}</span>}
          </Notice>
          {NEEDS_GOOGLE.has(insp.stop) && (
            <Button kind="primary" block onClick={reconnect}>
              Google 다시 연결
            </Button>
          )}
          {insp.stop === "spotify-auth" && (
            <Button kind="primary" block onClick={spotifyLogin}>
              Spotify로 다시 로그인
            </Button>
          )}
        </div>
      ) : (
        <section aria-label="검사 결과" className="stack">
          <ProgressBar parts={partsOfCounts({ added: c.matched, review: c.review, not_found: c.missing, duplicate: c.duplicate }, total)} total={total} label="검사 결과" addedLabel="맞는 음원" legend={false} />
          <Notice tone="info">{removedCount > 0 ? `영상 ${removedCount}개를 뺐어요.` : "아직 아무것도 바꾸지 않았어요."}</Notice>
          {(c.review > 0 || c.duplicate > 0) && (
            <ul className="statlist">
              {c.review > 0 && (
                <li>
                  <span>확인 필요</span>
                  <strong>{c.review}곡</strong>
                </li>
              )}
              {c.duplicate > 0 && (
                <li>
                  <span>중복</span>
                  <strong>{c.duplicate}곡</strong>
                </li>
              )}
            </ul>
          )}
          {(missing > 0 || extrasCount > 0) && (
            <div className="card card-flush menu">
              {missing > 0 && <NavRow label="빠지거나 음원이 아닌 곡" value={`${missing}곡`} current={sel === "import-missing"} onClick={() => onSelect("import-missing")} />}
              {extrasCount > 0 && <NavRow label="남는 영상" value={`${extrasCount}개`} current={sel === "import-extras"} onClick={() => onSelect("import-extras")} />}
            </div>
          )}
          {missing === 0 && c.review === 0 && <p>모두 맞는 음원이에요.</p>}
          <Diagnostics counts={{ ...emptyCounts(), matched: c.matched, review: c.review, not_found: c.missing, duplicate: c.duplicate }} stats={insp.stats} />
        </section>
      )}
      <BottomBar>{buttons}</BottomBar>
    </>
  );

  const right = (
    <>
      {!insp.stop && (
        <>
          <div className="panel" hidden={sel !== "import-missing"}>
            <div className="stack">
              <h2 className="t-heading wide-only">빠지거나 음원이 아닌 곡 {missing}곡</h2>
              <p className="muted small">YouTube 플레이리스트에 없거나, 음원이 아닌 영상으로 들어간 곡이에요. 다음 단계에서 음원을 찾아 넣어요.</p>
              <div className="card card-flush">
                <ul className="songs">
                  {insp.missing.map((t) => (
                    <li key={t.id} className="song small wrap">
                      {t.title} <span className="muted">{artistLine(t.artists)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
          <div className="panel" hidden={sel !== "import-extras"}>
            <ExtrasPanel
              key={`${inspectedId}-${inspected?.no ?? 0}`}
              extras={insp.extras}
              keep={insp.usedIds}
              remove={makeRemover({ client, google, ytPlaylistId: inspectedId, channelId: insp.channelId })}
              missingLeft={missing > 0}
              reconnect={reconnect}
              onRemoved={(ids) => {
                setRemovedCount((n) => n + ids.length);
                setInsp((cur) => (cur ? { ...cur, extras: cur.extras.filter((e) => !ids.includes(e.videoId)) } : cur));
              }}
            />
          </div>
        </>
      )}
    </>
  );

  return (
    <>
      <Split active={insp.stop ? "all" : phoneDetail ? "b" : "a"} a={left} b={right} layout="side-left" />
      <Dialog open={confirming} title={missing > 0 ? `빠진 ${missing}곡을 넣을까요?` : "확인 필요한 곡을 볼까요?"} onCancel={() => setConfirming(false)}>
        <DialogText>
          <p>
            내 YouTube 플레이리스트 <strong>「{ytTitle}」</strong>에 최대 <strong>{missing}곡</strong>을 넣어요. 새 플레이리스트는 만들지 않아요.
          </p>
          <p className="muted small">
            {missing > 0
              ? `빠진 곡마다 검색을 최대 ${MAX_SEARCHES}번 해서 검색은 최대 ${missing * MAX_SEARCHES}회 써요. 하루 100회를 이 사이트를 쓰는 모두가 나눠 써서, 모자라면 다음 날 「이어서 옮기기」로 이어서 해요.`
              : "검색은 하지 않아요. 확인이 필요한 곡을 화면에 보여 드려요."}{" "}
            음원 영상만 자동으로 넣고, 목록에 이미 있는 영상은 빼지 않아요. 옮기는 동안 이 화면을 켜 두세요.
          </p>
          {otherJob && <Notice tone="warn">이 Spotify 목록에 하던 다른 작업이 저장돼 있어요. 시작하면 그 기록은 지우고 새로 시작해요(이미 만든 플레이리스트는 그대로 남아요).</Notice>}
        </DialogText>
        <DialogActions>
          <Button data-cancel="" block onClick={() => setConfirming(false)}>
            취소
          </Button>
          <Button
            kind="primary"
            block
            disabled={!inspectedId}
            onClick={() => {
              setConfirming(false);
              if (inspectedId) onStart(playlistId, inspectedId);
            }}
          >
            확인하고 시작
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
