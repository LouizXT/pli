import { useState } from "react";
import { firstQuery } from "../core/names.ts";
import type { ResolveChoice, ReviewItem, RunResult } from "../transfer/engine.ts";
import { sumCounts, sumStats } from "../transfer/diagnostics.ts";
import type { JobRecord } from "../transfer/store.ts";
import type { SourceItem, TrackStatus } from "../transfer/types.ts";
import { parseVideoId } from "../transfer/youtube.ts";
import type { GoogleSession } from "./google.ts";
import { ExtrasPanel, makeRemover } from "./ImportCheck.tsx";
import type { ResultDetail } from "./nav.ts";
import type { CoverLookup } from "./RunScreen.tsx";
import type { SpotifyClient } from "./spotify-api.ts";
import { Diagnostics, MUSIC_SEARCH, NOT_FOUND_NOTE, YT_TERMS, YT_WATCH, artistLine, fmtDur } from "./transfer-ui.tsx";
import { BottomBar, Button, Chip, Cover, NavRow, OpenLink, ProgressBar, SpotifyLink, SpotifyLogo, Split, partsOfCounts, type ChipTone } from "./ui.tsx";

type Resolve = (playlistId: string, trackId: string, choice: ResolveChoice) => Promise<string | undefined>;

const STATUS_TEXT: Record<TrackStatus, string> = { pending: "대기", retry: "더 찾을 곡", matched: "찾음", adding: "넣는 중", added: "넣음", review: "확인 필요", not_found: "음원 못 찾음", skipped: "건너뜀", duplicate: "중복" };
const STATUS_TONE: Record<TrackStatus, ChipTone> = { pending: "accent", retry: "accent", matched: "ok", adding: "accent", added: "ok", review: "warn", not_found: "neutral", skipped: "neutral", duplicate: "neutral" };

/** 링크 붙여넣기 칸 + 「링크로 넣기」. 확인 필요 곡과 못 찾은 곡이 함께 쓴다. */
function LinkField({ busy, onPick, setErr }: { busy: boolean; onPick: (id: string) => void; setErr: (m: string | undefined) => void }) {
  const [link, setLink] = useState("");
  const paste = () => {
    const id = parseVideoId(link);
    if (!id) return setErr("YouTube 링크가 아니에요.");
    setErr(undefined);
    onPick(id);
  };
  return (
    <div className="linkfield">
      <label className="small muted">
        YouTube 링크 붙여넣기 (음원이나 공식 뮤직비디오만 받아요)
        <input className="input" type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://music.youtube.com/watch?v=…" />
      </label>
      <Button small disabled={busy || link.trim() === ""} onClick={paste}>
        링크로 넣기
      </Button>
    </div>
  );
}

const ErrorLine = ({ err }: { err: string | undefined }) =>
  err ? (
    <p className="error small" role="alert">
      {err}
    </p>
  ) : null;

function NotFoundCard({ track, onResolve }: { track: SourceItem; onResolve: (c: ResolveChoice) => Promise<string | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  return (
    <li className="song-card">
      <div className="song-title">
        <span className="t-heading">{track.title}</span>
        <span className="muted small">{artistLine(track.artists)}</span>
      </div>
      <a className="btn small" href={`${MUSIC_SEARCH}${encodeURIComponent(firstQuery(track))}`} target="_blank" rel="noreferrer noopener">
        유튜브 뮤직에서 찾기
      </a>
      <LinkField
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
      <ErrorLine err={err} />
    </li>
  );
}

function ReviewCard({ item, onResolve }: { item: ReviewItem; onResolve: (c: ResolveChoice) => Promise<string | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const act = async (c: ResolveChoice) => {
    setBusy(true);
    setErr(await onResolve(c));
    setBusy(false);
  };
  return (
    <li className="song-card">
      <div className="song-title">
        <span className="t-heading">{item.track.title}</span>
        <span className="muted small">
          {artistLine(item.track.artists)} · {fmtDur(item.track.durationMs / 1000)}
        </span>
      </div>
      {item.candidates.length === 0 && <span className="muted small">고를 수 있는 음원 후보가 없어요.</span>}
      {item.candidates.map((c) => (
        <div key={c.videoId} className="cand">
          <span className="cand-text">
            <a className="t-body-strong" href={`${YT_WATCH}${c.videoId}`} target="_blank" rel="noreferrer noopener">
              {c.title ?? "영상"}
            </a>
            <span className="muted small">
              {c.official && <strong> {c.mv ? "공식 뮤직비디오" : "공식 업로드"} · </strong>}
              {c.channelTitle ?? ""} {fmtDur(c.durationSec)}
            </span>
            <span className="reason small">{c.reasons.join(", ") || "다른 점 없음"}</span>
          </span>
          <Button small disabled={busy} onClick={() => void act({ kind: "video", videoId: c.videoId })}>
            이 영상 넣기
          </Button>
        </div>
      ))}
      <LinkField busy={busy} setErr={setErr} onPick={(videoId) => void act({ kind: "video", videoId })} />
      <div>
        <Button small disabled={busy} onClick={() => void act({ kind: "skip" })}>
          건너뛰기
        </Button>
      </div>
      <ErrorLine err={err} />
    </li>
  );
}

/** 여러 목록을 보여 줄 때 목록별 제목 줄: 이름과 Spotify에서 여는 「열기」 링크 */
function ListTitle({ text, name, url }: { text: string; name: string; url: string | undefined }) {
  return (
    <div className="list-title">
      <h3 className="t-body-strong">{text}</h3>
      <OpenLink name={name} url={url} />
    </div>
  );
}

interface Props {
  results: RunResult[];
  reviews: Record<string, ReviewItem[]>;
  resolve: Resolve;
  retry: (r: RunResult) => void;
  /** Google이 연결돼 있어서 다시 찾을 수 있다 */
  canRetry: boolean;
  client: SpotifyClient;
  google: GoogleSession | undefined;
  reconnect: () => void;
  /** 주소 기록에 있는 메뉴 */
  detail: ResultDetail | undefined;
  /** 휴대폰의 자세히 화면(오른쪽 칸만 보인다) */
  phoneDetail: boolean;
  onSelect: (d: ResultDetail) => void;
  onOther: () => void;
  /** 저장된 작업(이 결과의 목록이 있으면 「이어서 옮기기」를 보여 준다) */
  jobs: JobRecord[];
  googleOn: boolean;
  onResume: () => void;
  /** 남는 영상을 뺐다: 결과의 남는 영상 목록에서도 지운다 */
  onExtrasRemoved: (playlistId: string, videoIds: string[]) => void;
  lookup: CoverLookup;
}

/** 결과: 왼쪽 요약과 메뉴, 오른쪽 내용. 메뉴의 내용은 모두 그려 둔 채 가려서(붙여 넣던 링크가 그대로) 바꾼다. */
export function ResultScreen({ results, reviews, resolve, retry, canRetry, client, google, reconnect, detail, phoneDetail, onSelect, onOther, jobs, googleOn, onResume, onExtrasRemoved, lookup }: Props) {
  const total = sumCounts(results.map((r) => r.counts));
  const skipped = total.skipped + results.reduce((n, r) => n + r.skippedLocal, 0);
  const dup = total.duplicate + results.reduce((n, r) => n + r.repeats, 0);
  const left = total.pending + total.retry + total.matched + total.adding;
  const stats = sumStats(results.map((r) => r.stats));
  // 앱에서 가져온 목록에 이어 쓴 결과는 "넣음" 대신 "들어 있는 음원"(이미 들어 있던 것도 센다)
  const adopted = results.length > 0 && results.every((r) => r.job?.adopted);
  const trackCount = results.reduce((n, r) => n + r.tracks.length, 0);
  const many = results.length > 1;
  const canResume = jobs.some((j) => results.some((r) => r.playlistId === j.playlistId));

  // 곡에 배정된 영상과 확인 필요 후보는 지우지 않는다(곡 기록에서 구한다).
  const extraLists = results.flatMap((r) => {
    const job = r.job;
    if (!r.extras || !job?.adopted || !job.ytPlaylistId) return [];
    const keep = r.rows.flatMap((x) => (["added", "duplicate", "matched", "adding"].includes(x.status) && x.videoId ? [x.videoId] : x.status === "review" ? (x.reviewIds ?? []) : []));
    return [{ r, keep, ytPlaylistId: job.ytPlaylistId, channelId: job.channelId }];
  });
  const extrasTotal = extraLists.reduce((n, e) => n + (e.r.extras?.length ?? 0), 0);

  // 두 칸에서 처음 보이는 메뉴: 확인 필요 → 음원 못 찾음 → 남는 영상 → 전체 목록
  const first: ResultDetail = total.review > 0 ? "review" : total.not_found > 0 ? "not_found" : extrasTotal > 0 ? "extras" : "all";
  const sel: ResultDetail = detail ?? first;
  // 전체 목록은 처음 열 때 그린다(곡이 많아서). 한 번 연 뒤에는 그대로 둔다.
  const [allSeen, setAllSeen] = useState(false);
  if (sel === "all" && !allSeen) setAllSeen(true);

  const menu: { key: ResultDetail; label: string; value: string }[] = [
    ...(total.review > 0 ? [{ key: "review" as const, label: "확인 필요", value: `${total.review}곡` }] : []),
    ...(total.not_found > 0 ? [{ key: "not_found" as const, label: "음원 못 찾음", value: `${total.not_found}곡` }] : []),
    ...(extrasTotal > 0 ? [{ key: "extras" as const, label: "남는 영상", value: `${extrasTotal}개` }] : []),
    { key: "all", label: "전체 목록", value: `${trackCount}곡` },
  ];

  const leftCol = (
    <>
      <div className="hero">
        {/* 목록이 여럿이면 첫 목록의 커버 대신 그림과 로고(링크 없음)를 쓰고, 목록별 제목 줄에 「열기」를 둔다 */}
        <Cover id={results[0]?.playlistId ?? "result"} images={many || !results[0] ? undefined : lookup.coverOf(results[0].playlistId)} size="lg" />
        <div className="hero-text">
          <span className="t-body-strong">{many ? `플레이리스트 ${results.length}개` : (results[0]?.name ?? "")}</span>
          <span className="t-number">{total.added}곡</span>
          <span className="muted small">{adopted ? `${trackCount}곡 중 들어 있는 음원이에요` : `${trackCount}곡 중에 넣었어요`}</span>
          {many || !results[0] ? (
            <div className="logo-line">
              <SpotifyLogo />
            </div>
          ) : (
            <SpotifyLink name={results[0].name} href={lookup.linkOf(results[0].playlistId)} />
          )}
        </div>
      </div>
      <ProgressBar parts={partsOfCounts(total, trackCount)} total={trackCount} label="결과" addedLabel={adopted ? "들어 있는 음원" : "넣음"} legend={false} />
      {(skipped > 0 || dup > 0 || left > 0) && (
        <ul className="statlist" aria-label="그 밖의 곡">
          {skipped > 0 && (
            <li>
              <span>건너뜀</span>
              <strong>{skipped}곡</strong>
            </li>
          )}
          {dup > 0 && (
            <li>
              <span>중복</span>
              <strong>{dup}곡</strong>
            </li>
          )}
          {left > 0 && (
            <li>
              <span>아직 못 한 곡</span>
              <strong>{left}곡</strong>
            </li>
          )}
        </ul>
      )}
      <div className="card card-flush menu">
        {menu.map((m) => (
          <NavRow key={m.key} label={m.label} value={m.value} current={sel === m.key} onClick={() => onSelect(m.key)} />
        ))}
      </div>
      {canResume && (
        <Button small block kind={googleOn ? "secondary" : "primary"} onClick={googleOn ? onResume : reconnect}>
          {googleOn ? "이어서 옮기기" : "Google 다시 연결"}
        </Button>
      )}
      <p className="muted small">
        「음원 못 찾음」은 공식 음원도 공식 뮤직비디오도 찾지 못한 곡이에요. 유튜브 뮤직에는 있을 수 있어요.
      </p>
      <Diagnostics counts={total} stats={stats} />
      <a className="small terms" href={YT_TERMS} target="_blank" rel="noreferrer noopener">
        YouTube 서비스 약관
      </a>
      <BottomBar>
        {total.review > 0 && (
          <Button kind="primary" block only="phone" onClick={() => onSelect("review")}>
            확인 필요한 {total.review}곡 보기
          </Button>
        )}
        <Button block onClick={onOther}>
          다른 플레이리스트 옮기기
        </Button>
      </BottomBar>
    </>
  );

  const rightCol = (
    <>
      <div className="panel" hidden={sel !== "review"}>
        <div className="stack">
          <h2 className="t-heading wide-only">확인 필요 {total.review}곡</h2>
          <p className="muted small">맞는 음원인지 확신하지 못한 곡이에요. 공식 음원이 없는 곡은 공식 뮤직비디오를 보여 줘요. 들어 보고 골라 주세요.</p>
          {total.review === 0 && <p>확인이 필요한 곡이 없어요.</p>}
          {results.map((r) => {
            const items = reviews[r.playlistId] ?? [];
            if (r.counts.review === 0) return null;
            return (
              <section key={r.playlistId} aria-label={`확인 필요: ${r.name}`} className="stack">
                {many && <ListTitle text={`${r.name} (${r.counts.review}곡)`} name={r.name} url={lookup.linkOf(r.playlistId)} />}
                {items.length === 0 && <p className="muted small">후보를 읽지 못했어요. 「이어서 옮기기」를 누르면 다시 보여요.</p>}
                <ul className="cards">
                  {items.map((it) => (
                    <ReviewCard key={it.track.id} item={it} onResolve={(c) => resolve(r.playlistId, it.track.id, c)} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </div>

      <div className="panel" hidden={sel !== "not_found"}>
        <div className="stack">
          <h2 className="t-heading wide-only">음원 못 찾음 {total.not_found}곡</h2>
          <p className="muted small">{NOT_FOUND_NOTE} 유튜브 뮤직에서 곡을 찾아 「공유」 링크를 붙여 넣으면 음원이거나 공식 뮤직비디오일 때만 넣어요.</p>
          {total.not_found === 0 && <p>음원을 못 찾은 곡이 없어요.</p>}
          {results.map((r) => {
            const nf = r.rows.filter((x) => x.status === "not_found");
            if (nf.length === 0) return null;
            return (
              <section key={r.playlistId} aria-label={`음원 못 찾음: ${r.name}`} className="stack">
                {many && <ListTitle text={`${r.name} (${nf.length}곡)`} name={r.name} url={lookup.linkOf(r.playlistId)} />}
                <Button block disabled={!canRetry} onClick={() => retry(r)}>
                  음원 못 찾은 곡 다시 찾기
                </Button>
                <p className="muted small">찾기 한도(하루 100회)를 써서 곡마다 최대 3번 찾아요. 결과는 7일 동안 저장돼 있어서, 바로 다시 해도 같은 결과일 수 있어요.</p>
                <ul className="cards">
                  {nf.map((x) => {
                    const t = r.tracks.find((y) => y.id === x.trackId);
                    if (!t) return <li key={x.trackId} className="song-card">곡</li>;
                    return <NotFoundCard key={x.trackId} track={t} onResolve={(c) => resolve(r.playlistId, x.trackId, c)} />;
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      </div>

      <div className="panel" hidden={sel !== "extras"}>
        <div className="stack">
          {extraLists.map(({ r, keep, ytPlaylistId, channelId }) => (
            <section key={`extras-${r.playlistId}`} aria-label={`남는 영상: ${r.name}`} className="stack">
              {many && <ListTitle text={`남는 영상 · ${r.name}`} name={r.name} url={lookup.linkOf(r.playlistId)} />}
              <ExtrasPanel
                extras={r.extras ?? []}
                keep={keep}
                remove={makeRemover({ client, google, ytPlaylistId, channelId })}
                missingLeft={r.rows.some((x) => x.status === "not_found" || x.status === "pending" || x.status === "retry")}
                reconnect={reconnect}
                onRemoved={(ids) => onExtrasRemoved(r.playlistId, ids)}
              />
            </section>
          ))}
        </div>
      </div>

      <div className="panel" hidden={sel !== "all"}>
        {(allSeen || sel === "all") && (
          <div className="stack">
            <h2 className="t-heading wide-only">전체 목록 {trackCount}곡</h2>
            {results.map((r) => (
              <section key={r.playlistId} aria-label={`전체 목록: ${r.name}`} className="stack">
                {many && <ListTitle text={r.name} name={r.name} url={lookup.linkOf(r.playlistId)} />}
                <div className="card card-flush">
                  <ul className="songs">
                    {r.tracks.map((t) => {
                      const status = r.rows.find((x) => x.trackId === t.id)?.status ?? "pending";
                      return (
                        <li key={t.id} className="song">
                          <div className="song-head">
                            <span className="song-text">
                              <span className="name">{t.title}</span>
                              <span className="muted small">{artistLine(t.artists)}</span>
                            </span>
                            <Chip tone={STATUS_TONE[status]}>{STATUS_TEXT[status]}</Chip>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </>
  );

  return <Split active={phoneDetail ? "b" : "a"} a={leftCol} b={rightCol} layout="side-left" />;
}

