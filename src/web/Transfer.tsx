import { useCallback, useEffect, useRef, useState } from "react";
import { firstQuery } from "../core/names.ts";
import { PREVIEW_COUNT, loadReviewItems, previewFirstTen, resetNotFound, resolveReview, runQueue, type PreviewResult, type Progress, type ResolveChoice, type ReviewItem, type RunResult } from "../transfer/engine.ts";
import { sumCounts, sumStats } from "../transfer/diagnostics.ts";
import { createScreenLock, withTransferLock } from "../transfer/locks.ts";
import type { JobRecord } from "../transfer/store.ts";
import { SETTLED, emptyCounts, type SourceItem } from "../transfer/types.ts";
import { parseVideoId } from "../transfer/youtube.ts";
import type { GoogleSession } from "./google.ts";
import type { PlaylistView } from "./playlists.ts";
import { formatReset } from "./quota.ts";
import type { SpotifyClient } from "./spotify-api.ts";
import { ExtrasPanel, ImportCheck, ImportGuide, makeRemover } from "./ImportCheck.tsx";
import { getStore, makeEngineDeps } from "./transfer-env.ts";
import { Diagnostics, NEEDS_GOOGLE, SHOWS_CODE, STOP_TEXT, YT_WATCH, artistLine, fmtDur, lockManager } from "./transfer-ui.tsx";

const NOT_FOUND_NOTE = "앱이 찾지 못한 곡이에요. 유튜브 뮤직에는 있을 수 있어요. 뮤직비디오나 다른 영상으로 대신하지 않아요.";
const NOT_AUDIO_TEXT = "공식 음원 영상이 아니라서 넣지 않았어요. 유튜브 뮤직에서 곡의 「공유」 링크를 복사해 주세요.";
const MUSIC_SEARCH = "https://music.youtube.com/search?q=";

interface Props {
  client: SpotifyClient;
  google: GoogleSession | undefined;
  googleOn: boolean;
  /** 사용자가 누른 핸들러 안에서 바로 불러야 하는 Google 연결 */
  reconnect: () => void;
  /** Spotify 로그인을 다시 시작한다 */
  spotifyLogin: () => void;
  views: PlaylistView[];
  selected: ReadonlySet<string>;
  songs: number;
}

export function Transfer({ client, google, googleOn, reconnect, spotifyLogin, views, selected, songs }: Props) {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [storeOk, setStoreOk] = useState(true);
  const [mode, setMode] = useState<"idle" | "previewing" | "confirm" | "running">("idle");
  const [message, setMessage] = useState<string>();
  const [preview, setPreview] = useState<PreviewResult>();
  const [progress, setProgress] = useState<Progress>();
  const [results, setResults] = useState<RunResult[]>([]);
  const [reviews, setReviews] = useState<Record<string, ReviewItem[]>>({});
  const [wakeOk, setWakeOk] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const abortRef = useRef<AbortController | undefined>(undefined);

  const refreshJobs = useCallback(async () => {
    const store = await getStore();
    if (!store) return setStoreOk(false);
    setJobs(await store.listJobs());
  }, []);
  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs]);

  // 옮기는 동안 새로고침·닫기를 하면 경고한다.
  useEffect(() => {
    if (mode !== "running") return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [mode]);

  const resetText = () => formatReset(Date.now());
  const selectedIds = views.filter((v) => selected.has(v.id) && v.selectable).map((v) => v.id);
  const nameOf = (id: string) => views.find((v) => v.id === id)?.name ?? "이전에 하던 플레이리스트";

  const locks = lockManager;

  const loadReviews = useCallback(
    async (rs: RunResult[], deps: ReturnType<typeof makeEngineDeps>) => {
      const next: Record<string, ReviewItem[]> = {};
      for (const r of rs) {
        if (r.counts.review === 0) continue;
        try {
          next[r.playlistId] = await loadReviewItems(deps, r.playlistId, r.tracks);
        } catch {
          /* 후보를 못 읽으면 다음에 이어서 할 때 다시 보인다 */
        }
      }
      setReviews(next);
    },
    [],
  );

  /** adopt: Spotify 플레이리스트 id → 이어 쓸 YouTube 플레이리스트 id(앱에서 가져온 목록) */
  const run = async (ids: string[], adopt?: Record<string, string>) => {
    if (!google) return;
    const store = await getStore();
    if (!store) return setStoreOk(false);
    const ctl = new AbortController();
    abortRef.current = ctl;
    setMessage(undefined);
    setPreview(undefined);
    setResults([]);
    setReviews({});
    setProgress(undefined);
    setMode("running");
    const deps = makeEngineDeps({ client, google, store, signal: ctl.signal, onProgress: setProgress });
    const screen = createScreenLock((navigator as unknown as { wakeLock?: Parameters<typeof createScreenLock>[0] }).wakeLock, document);
    try {
      const out = await withTransferLock(locks(), async () => {
        setWakeOk(await screen.acquire());
        try {
          return await runQueue(deps, ids, undefined, adopt);
        } finally {
          await screen.release();
        }
      });
      if (out.status === "busy") {
        setMessage("다른 탭에서 옮기는 중이에요. 그 탭을 먼저 끝내 주세요.");
      } else {
        setResults(out.value);
        await loadReviews(out.value, deps);
        if (out.status === "unsupported") setMessage("이 브라우저는 탭 중복 실행을 막지 못해요. 다른 탭에서 동시에 옮기지 마세요.");
      }
    } catch {
      setMessage("예상하지 못한 문제로 멈췄어요. 잠시 뒤 다시 해 주세요.");
    } finally {
      setMode("idle");
      void refreshJobs();
    }
  };

  const startPreview = async () => {
    const id = selectedIds[0];
    if (!google || !id || selectedIds.length !== 1) return;
    const store = await getStore();
    if (!store) return setStoreOk(false);
    setMode("previewing");
    setMessage(undefined);
    setResults([]);
    try {
      setPreview(await previewFirstTen(makeEngineDeps({ client, google, store }), id));
    } catch {
      setMessage("찾아보지 못했어요. 잠시 뒤 다시 해 주세요.");
    } finally {
      setMode("idle");
    }
  };

  /** 처리한 곡의 상태를 화면에 반영한다: 이전 상태(확인 필요 또는 음원 못 찾음)의 개수를 줄이고 새 상태를 늘린다. */
  const applyRow = (playlistId: string, trackId: string, status: keyof ReturnType<typeof emptyCounts>, videoId?: string) => {
    setReviews((cur) => ({ ...cur, [playlistId]: (cur[playlistId] ?? []).filter((x) => x.track.id !== trackId) }));
    setResults((cur) =>
      cur.map((x) => {
        if (x.playlistId !== playlistId) return x;
        const prev = x.rows.find((row) => row.trackId === trackId)?.status;
        const counts = { ...x.counts };
        if (prev) counts[prev] -= 1;
        counts[status] += 1;
        return {
          ...x,
          counts,
          rows: x.rows.map((row) => (row.trackId === trackId ? { ...row, status, ...(videoId ? { videoId } : {}) } : row)),
          // 곡에 배정된 영상은 남는 영상이 아니다
          ...(x.extras && videoId ? { extras: x.extras.filter((e) => e.videoId !== videoId) } : {}),
        };
      }),
    );
    void refreshJobs();
  };

  const resolve = async (playlistId: string, trackId: string, choice: ResolveChoice): Promise<string | undefined> => {
    if (!google) return "Google을 먼저 연결해 주세요.";
    const store = await getStore();
    if (!store) return "저장 공간을 쓸 수 없어요.";
    const deps = makeEngineDeps({ client, google, store });
    // 끝난 작업은 저장 값이 지워져 있어서, 결과 화면이 들고 있는 작업과 곡 기록으로 되살린다.
    const res = results.find((x) => x.playlistId === playlistId);
    const fallback = res?.job ? { job: res.job, rows: res.rows } : undefined;
    const out = await withTransferLock(locks(), () => resolveReview(deps, playlistId, trackId, choice, fallback));
    if (out.status === "busy") return "다른 탭에서 옮기는 중이에요.";
    const r = out.value;
    if (!r.ok) {
      if (r.reason === "not-audio") return NOT_AUDIO_TEXT;
      if (r.reason === "stop") {
        const code = SHOWS_CODE.has(r.stop) && r.detail ? ` (오류 코드: ${r.detail})` : "";
        if (!r.kept) return `${STOP_TEXT[r.stop](resetText())}${code}`;
        // 고른 영상은 matched로 남아 있다: 목록에서 빼고 이어서 옮기기에서 넣는다.
        applyRow(playlistId, trackId, "matched", choice.kind === "video" ? choice.videoId : undefined);
        // 곡이 목록에서 빠지면 곡 줄의 안내도 사라지므로 화면 위에 보여 준다.
        setMessage(`${STOP_TEXT[r.stop](resetText())}${code} 고른 영상은 기억해 뒀어요. 「이어서 옮기기」를 누르면 넣어요.`);
        return undefined;
      }
      return "이어서 옮기기를 한 번 눌러 상태를 다시 읽어 주세요.";
    }
    applyRow(playlistId, trackId, r.status, choice.kind === "video" ? choice.videoId : undefined);
    return undefined;
  };

  const retryNotFound = async (r: RunResult) => {
    const store = await getStore();
    if (!store) return setStoreOk(false);
    const ids = r.rows.filter((x) => x.status === "not_found").map((x) => x.trackId);
    await resetNotFound(store, r.playlistId, ids, Date.now());
    // 끝난 가져온 목록 작업은 기록이 지워져 있다: 대상을 다시 알려 줘야 새 플레이리스트를 만들지 않는다.
    const ytId = r.job?.adopted ? r.job.ytPlaylistId : undefined;
    void run([r.playlistId], ytId ? { [r.playlistId]: ytId } : undefined);
  };

  const needGoogle = !googleOn;
  const last = results[results.length - 1];
  const stopped = last && last.stop !== "finished" ? last : undefined;
  const total = sumCounts(results.map((r) => r.counts));
  const maxSongs = songs;
  const running = mode === "running";

  return (
    <div className="transfer" aria-live="polite">
      {!storeOk && (
        <p className="error" role="alert">
          이 브라우저에서는 진행 상태를 저장할 수 없어서 옮길 수 없어요. 이 사이트가 다른 탭에 열려 있으면 닫고 새로고침하거나, 사생활 보호 모드를 끄고 다시 열어 주세요.
        </p>
      )}

      {jobs.length > 0 && !running && (
        <div className="summary resume">
          <p>
            <strong>끝내지 못한 옮기기가 있어요.</strong> ({jobs.map((j) => nameOf(j.playlistId)).join(", ")})
          </p>
          <button className="btn primary" disabled={needGoogle || !storeOk} onClick={() => void run(jobs.map((j) => j.playlistId))}>
            이어서 옮기기
          </button>
          {needGoogle && <p className="muted small">Google을 먼저 연결해 주세요.</p>}
        </div>
      )}

      {!running && mode !== "confirm" && (
        <div className="actions">
          <button className="btn" disabled={needGoogle || selectedIds.length !== 1 || mode === "previewing" || !storeOk} onClick={() => void startPreview()}>
            {mode === "previewing" ? "찾는 중…" : `먼저 ${PREVIEW_COUNT}곡만 찾아보기`}
          </button>
          <button className="btn primary" disabled={needGoogle || selectedIds.length === 0 || !storeOk} onClick={() => setMode("confirm")}>
            옮기기
          </button>
          <button className="btn" disabled={needGoogle || selectedIds.length !== 1 || !storeOk || importOpen} onClick={() => setImportOpen(true)}>
            가져온 목록 검사하기
          </button>
        </div>
      )}
      {!running && mode !== "confirm" && <ImportGuide />}
      {!running && mode !== "confirm" && (
        <p className="muted small">「먼저 {PREVIEW_COUNT}곡만 찾아보기」는 못 찾은 곡을 더 찾아서 곡마다 최대 3번, 검색을 최대 {PREVIEW_COUNT * 3}회까지 써요.</p>
      )}
      {!running && (needGoogle || selectedIds.length === 0) && (
        <p className="muted small">{needGoogle ? "Google을 연결하고 " : ""}플레이리스트를 고르면 시작할 수 있어요. 「먼저 {PREVIEW_COUNT}곡만 찾아보기」는 하나만 골라야 해요.</p>
      )}

      {importOpen && !running && mode === "idle" && google && selectedIds.length === 1 && (
        <ImportCheck
          key={selectedIds[0]}
          client={client}
          google={google}
          playlistId={selectedIds[0] ?? ""}
          playlistName={nameOf(selectedIds[0] ?? "")}
          jobs={jobs}
          reconnect={reconnect}
          spotifyLogin={spotifyLogin}
          onStart={(id, ytPlaylistId) => {
            // 검사한 그 목록으로만 실행한다(그 사이 선택이 바뀌어도 ImportCheck가 받은 id를 쓴다)
            setImportOpen(false);
            void run([id], { [id]: ytPlaylistId });
          }}
          onClose={() => setImportOpen(false)}
        />
      )}

      {mode === "confirm" && (
        <div className="summary" role="group" aria-label="옮기기 확인">
          <p>
            내 YouTube 계정에 <strong>비공개 플레이리스트 {selectedIds.length}개</strong>를 만들고 최대 <strong>{maxSongs}곡</strong>을 넣어요. 이미 만들어 둔 것이 있으면 거기에 이어서 넣어요.
          </p>
          <p className="muted small">음원 영상만 넣고, 못 찾은 곡은 건너뛰어요. 곡마다 검색은 최대 3번 해요. 하루 한도 때문에 며칠에 나눠 옮길 수 있어요. 옮기는 동안 이 화면을 켜 두세요.</p>
          <div className="actions">
            <button
              className="btn primary"
              onClick={() => {
                setMode("idle");
                void run(selectedIds);
              }}
            >
              확인하고 시작
            </button>
            <button className="btn" onClick={() => setMode("idle")}>
              취소
            </button>
          </div>
        </div>
      )}

      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}

      {mode === "previewing" && <p aria-busy="true">찾는 중이에요. YouTube에는 아무것도 쓰지 않아요.</p>}
      {preview && <PreviewView result={preview} resetText={resetText()} onSpotifyLogin={spotifyLogin} />}

      {running && (
        <div className="summary" aria-busy="true">
          <p>
            <strong>{progress?.name ?? "시작하는 중…"}</strong>
          </p>
          {progress && <ProgressBar progress={progress} />}
          {!wakeOk && <p className="muted small">화면이 꺼지지 않게 하지 못했어요. 화면을 켜 두세요.</p>}
          <p className="muted small">새로고침하거나 닫으면 멈춰요. 다시 열면 이어서 할 수 있어요.</p>
          <button className="btn" onClick={() => abortRef.current?.abort()}>
            멈추기
          </button>
        </div>
      )}

      {stopped && (
        <div className="summary">
          <p role="alert">{STOP_TEXT[stopped.stop](resetText())}</p>
          {SHOWS_CODE.has(stopped.stop) && stopped.stats.lastError && <p className="muted small">오류 코드: {stopped.stats.lastError}</p>}
          {NEEDS_GOOGLE.has(stopped.stop) && (
            <button className="btn primary" onClick={reconnect}>
              Google 다시 연결
            </button>
          )}
          {stopped.stop === "spotify-auth" && (
            <button className="btn primary" onClick={spotifyLogin}>
              Spotify로 다시 로그인
            </button>
          )}
        </div>
      )}

      {results.length > 0 && !running && (
        <Summary results={results} total={total} reviews={reviews} resolve={resolve} retry={(r) => void retryNotFound(r)} canRetry={googleOn} client={client} google={google} reconnect={reconnect} />
      )}
    </div>
  );
}

function ProgressBar({ progress }: { progress: Progress }) {
  const c = progress.counts;
  const done = (Object.keys(c) as (keyof typeof c)[]).filter((k) => SETTLED.has(k)).reduce((n, k) => n + c[k], 0);
  return (
    <>
      <progress max={progress.total} value={done} aria-label="진행" />
      <p className="small">
        {done} / {progress.total}곡 · 넣음 {c.added} · 확인 필요 {c.review} · 음원 못 찾음 {c.not_found}
        {c.retry > 0 ? ` · 더 찾을 곡 ${c.retry}` : ""} · 검색 {progress.searches}회
      </p>
    </>
  );
}

function PreviewView({ result, resetText, onSpotifyLogin }: { result: PreviewResult; resetText: string; onSpotifyLogin: () => void }) {
  return (
    <section aria-label="찾아본 결과" className="summary">
      <h3>찾아본 결과 (아무것도 넣지 않았어요)</h3>
      <ul className="list">
        {result.items.map((it) => (
          <li key={it.track.id} className="plain">
            <span className="name">
              {it.track.title} <span className="muted small">{artistLine(it.track.artists)}</span>
            </span>
            {it.status === "matched" && it.videoId && (
              <span className="small">
                음원을 찾았어요{it.fromCache ? " (저장된 결과)" : ""}.{" "}
                <a href={`${YT_WATCH}${it.videoId}`} target="_blank" rel="noreferrer noopener">
                  YouTube에서 열기
                </a>
              </span>
            )}
            {it.status === "review" && (
              <span className="small">
                확인이 필요해요.
                <CandidateList cands={it.candidates} />
              </span>
            )}
            {it.status === "not_found" && (
              <span className="small">
                음원을 못 찾았어요. {NOT_FOUND_NOTE}
                {it.rejectedReasons.length > 0 && <span className="muted"> ({it.rejectedReasons.join(" / ")})</span>}
              </span>
            )}
            {it.status === "blocked" && <span className="small">오늘 찾기 한도를 다 썼어요.</span>}
          </li>
        ))}
      </ul>
      {result.stop && <p role="alert">{STOP_TEXT[result.stop](resetText)}</p>}
      {result.stop && SHOWS_CODE.has(result.stop) && result.stats.lastError && <p className="muted small">오류 코드: {result.stats.lastError}</p>}
      {result.stop === "spotify-auth" && (
        <button className="btn primary" onClick={onSpotifyLogin}>
          Spotify로 다시 로그인
        </button>
      )}
      <Diagnostics counts={countPreview(result)} stats={result.stats} />
    </section>
  );
}

function countPreview(r: PreviewResult) {
  const c = emptyCounts();
  for (const i of r.items) {
    if (i.status === "matched") c.matched++;
    else if (i.status === "review") c.review++;
    else if (i.status === "not_found") c.not_found++;
    else c.pending++;
  }
  return c;
}

function CandidateList({ cands }: { cands: { videoId: string; title?: string; channelTitle?: string; durationSec?: number; official?: boolean; reasons: string[] }[] }) {
  return (
    <ul className="cands">
      {cands.map((c) => (
        <li key={c.videoId}>
          <a href={`${YT_WATCH}${c.videoId}`} target="_blank" rel="noreferrer noopener">
            {c.title ?? "영상"}
          </a>{" "}
          {c.official && <strong className="small">공식 업로드</strong>}{" "}
          <span className="muted">
            {c.channelTitle ?? ""} {fmtDur(c.durationSec)} — {c.reasons.join(", ")}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Summary({
  results,
  total,
  reviews,
  resolve,
  retry,
  canRetry,
  client,
  google,
  reconnect,
}: {
  client: SpotifyClient;
  google: GoogleSession | undefined;
  reconnect: () => void;
  retry: (r: RunResult) => void;
  canRetry: boolean;
  results: RunResult[];
  total: ReturnType<typeof emptyCounts>;
  reviews: Record<string, ReviewItem[]>;
  resolve: (playlistId: string, trackId: string, choice: ResolveChoice) => Promise<string | undefined>;
}) {
  const [showAll, setShowAll] = useState(false);
  const skipped = total.skipped + results.reduce((n, r) => n + r.skippedLocal, 0);
  const dup = total.duplicate + results.reduce((n, r) => n + r.repeats, 0);
  const stats = sumStats(results.map((r) => r.stats));
  // 앱에서 가져온 목록에 이어 쓴 결과는 "넣음" 대신 "들어 있는 음원"(이미 들어 있던 것도 센다)
  const adopted = results.length > 0 && results.every((r) => r.job?.adopted);
  return (
    <section aria-label="결과" className="summary">
      <h3>결과</h3>
      <ul className="stats">
        <li>
          {adopted ? "들어 있는 음원" : "넣음"} {total.added}곡
        </li>
        <li>확인 필요 {total.review}곡</li>
        <li>음원 못 찾음 {total.not_found}곡</li>
        <li>건너뜀 {skipped}곡</li>
        {dup > 0 && <li>중복 {dup}곡</li>}
        {total.pending + total.retry + total.matched + total.adding > 0 && <li>아직 못 한 곡 {total.pending + total.retry + total.matched + total.adding}곡</li>}
      </ul>
      <p className="muted small">「음원 못 찾음」은 앱이 찾지 못한 곡이에요. 유튜브 뮤직에는 있을 수 있어요. 뮤직비디오나 다른 영상으로 대신하지 않아요. YouTube 서비스 약관: <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer noopener">https://www.youtube.com/t/terms</a></p>

      {results.map((r) => (
        <ReviewSection key={r.playlistId} result={r} items={reviews[r.playlistId] ?? []} resolve={resolve} />
      ))}

      {results.map((r) => {
        const job = r.job;
        if (!r.extras || r.extras.length === 0 || !job?.adopted || !job.ytPlaylistId) return null;
        // 곡에 배정된 영상과 확인 필요 후보는 지우지 않는다(곡 기록에서 구한다).
        const keep = r.rows.flatMap((x) => (["added", "duplicate", "matched", "adding"].includes(x.status) && x.videoId ? [x.videoId] : x.status === "review" ? (x.reviewIds ?? []) : []));
        return (
          <section key={`extras-${r.playlistId}`} aria-label={`남는 영상: ${r.name}`}>
            <h4>남는 영상 · {r.name}</h4>
            <ExtrasPanel
              extras={r.extras}
              keep={keep}
              remove={makeRemover({ client, google, ytPlaylistId: job.ytPlaylistId, channelId: job.channelId })}
              missingLeft={r.rows.some((x) => x.status === "not_found" || x.status === "pending" || x.status === "retry")}
              reconnect={reconnect}
            />
          </section>
        );
      })}

      {results.map((r) => {
        const nf = r.rows.filter((x) => x.status === "not_found");
        if (nf.length === 0) return null;
        return (
          <details key={r.playlistId}>
            <summary className="sum">음원 못 찾음 · {r.name} ({nf.length}곡)</summary>
            <p className="muted small">{NOT_FOUND_NOTE} 유튜브 뮤직에서 곡을 찾아 「공유」 링크를 붙여 넣으면 음원일 때만 넣어요.</p>
            <p className="muted small">찾기 한도(하루 100회)를 써서 곡마다 최대 3번 찾아요. 결과는 7일 동안 저장돼 있어서, 바로 다시 해도 같은 결과일 수 있어요.</p>
            <button className="btn" disabled={!canRetry} onClick={() => retry(r)}>
              음원 못 찾은 곡 다시 찾기
            </button>
            <ul className="list">
              {nf.map((x) => {
                const t = r.tracks.find((y) => y.id === x.trackId);
                if (!t) return <li key={x.trackId} className="plain">곡</li>;
                return <NotFoundRow key={x.trackId} track={t} onResolve={(c) => resolve(r.playlistId, x.trackId, c)} />;
              })}
            </ul>
          </details>
        );
      })}

      <details onToggle={(e) => setShowAll((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="sum">전체 목록</summary>
        {showAll &&
          results.map((r) => (
            <div key={r.playlistId}>
              <h4>{r.name}</h4>
              <ul className="list full">
                {r.tracks.map((t) => (
                  <li key={t.id} className="plain small">
                    {STATUS_TEXT[r.rows.find((x) => x.trackId === t.id)?.status ?? "pending"]} · {t.title} — {artistLine(t.artists)}
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </details>
      <Diagnostics counts={total} stats={stats} />
    </section>
  );
}

const STATUS_TEXT = { pending: "대기", retry: "더 찾을 곡", matched: "찾음", adding: "넣는 중", added: "넣음", review: "확인 필요", not_found: "음원 못 찾음", skipped: "건너뜀", duplicate: "중복" } as const;

function ReviewSection({ result, items, resolve }: { result: RunResult; items: ReviewItem[]; resolve: (p: string, t: string, c: ResolveChoice) => Promise<string | undefined> }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={`확인 필요: ${result.name}`}>
      <h4>확인 필요 · {result.name} ({items.length}곡)</h4>
      <ul className="list">
        {items.map((it) => (
          <ReviewRow key={it.track.id} item={it} onResolve={(c) => resolve(result.playlistId, it.track.id, c)} />
        ))}
      </ul>
    </section>
  );
}

/** 링크 붙여넣기 칸 + 「링크로 넣기」. 확인 필요 곡과 못 찾은 곡이 함께 쓴다. */
function PasteLink({ busy, onPick, setErr }: { busy: boolean; onPick: (id: string) => void; setErr: (m: string | undefined) => void }) {
  const [link, setLink] = useState("");
  const paste = () => {
    const id = parseVideoId(link);
    if (!id) return setErr("YouTube 링크가 아니에요.");
    setErr(undefined);
    onPick(id);
  };
  return (
    <div className="cand">
      <label className="grow small">
        <span className="muted">YouTube 링크 붙여넣기 (음원 영상만 받아요)</span>
        <input className="input" type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://music.youtube.com/watch?v=…" />
      </label>
      <button className="btn" disabled={busy || link.trim() === ""} onClick={paste}>
        링크로 넣기
      </button>
    </div>
  );
}

function NotFoundRow({ track, onResolve }: { track: SourceItem; onResolve: (c: ResolveChoice) => Promise<string | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  return (
    <li className="plain review">
      <span className="name">
        {track.title} <span className="muted small">{artistLine(track.artists)}</span>
      </span>
      <span className="small">
        <a href={`${MUSIC_SEARCH}${encodeURIComponent(firstQuery(track))}`} target="_blank" rel="noreferrer noopener">
          유튜브 뮤직에서 찾기
        </a>
      </span>
      <PasteLink
        busy={busy}
        setErr={setErr}
        onPick={(videoId) => {
          setBusy(true);
          void onResolve({ kind: "video", videoId }).then((m) => {
            setErr(m);
            setBusy(false);
          });
        }}
      />
      {err && (
        <p className="error small" role="alert">
          {err}
        </p>
      )}
    </li>
  );
}

function ReviewRow({ item, onResolve }: { item: ReviewItem; onResolve: (c: ResolveChoice) => Promise<string | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const act = async (c: ResolveChoice) => {
    setBusy(true);
    setErr(await onResolve(c));
    setBusy(false);
  };
  return (
    <li className="plain review">
      <span className="name">
        {item.track.title} <span className="muted small">{artistLine(item.track.artists)} · {fmtDur(item.track.durationMs / 1000)}</span>
      </span>
      {item.candidates.length === 0 && <span className="muted small">고를 수 있는 음원 후보가 없어요.</span>}
      {item.candidates.map((c) => (
        <div key={c.videoId} className="cand">
          <span className="grow small">
            <a href={`${YT_WATCH}${c.videoId}`} target="_blank" rel="noreferrer noopener">
              {c.title ?? "영상"}
            </a>
            {c.official && <strong> 공식 업로드</strong>}
            <span className="muted"> {c.channelTitle ?? ""} {fmtDur(c.durationSec)} — {c.reasons.join(", ") || "다른 점 없음"}</span>
          </span>
          <button className="btn" disabled={busy} onClick={() => void act({ kind: "video", videoId: c.videoId })}>
            이 영상 넣기
          </button>
        </div>
      ))}
      <PasteLink busy={busy} setErr={setErr} onPick={(videoId) => void act({ kind: "video", videoId })} />
      <div>
        <button className="btn" disabled={busy} onClick={() => void act({ kind: "skip" })}>
          건너뛰기
        </button>
      </div>
      {err && (
        <p className="error small" role="alert">
          {err}
        </p>
      )}
    </li>
  );
}
