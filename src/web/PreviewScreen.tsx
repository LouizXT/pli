import { useState } from "react";
import type { PreviewItem, PreviewResult } from "../transfer/engine.ts";
import type { CoverImage } from "./spotify-api.ts";
import { emptyCounts } from "../transfer/types.ts";
import { RunConfirm } from "./RunConfirm.tsx";
import { Diagnostics, NOT_FOUND_NOTE, SHOWS_CODE, STOP_TEXT, YT_WATCH, artistLine, fmtDur } from "./transfer-ui.tsx";
import { BottomBar, Button, Chip, Cover, Notice, ProgressBar, SkeletonRow, SpotifyLink, Split, progressParts, type ChipTone } from "./ui.tsx";

export function countPreview(r: PreviewResult) {
  const c = emptyCounts();
  for (const i of r.items) {
    if (i.status === "matched") c.matched++;
    else if (i.status === "review") c.review++;
    else if (i.status === "not_found") c.not_found++;
    else c.pending++;
  }
  return c;
}

const CHIP: Record<PreviewItem["status"], { tone: ChipTone; label: string }> = {
  matched: { tone: "ok", label: "찾음" },
  review: { tone: "warn", label: "확인 필요" },
  not_found: { tone: "neutral", label: "못 찾음" },
  blocked: { tone: "warn", label: "찾지 않음" },
};

function CandidateList({ cands }: { cands: { videoId: string; title?: string; channelTitle?: string; durationSec?: number; official?: boolean; mv?: boolean; reasons: string[] }[] }) {
  return (
    <ul className="cands">
      {cands.map((c) => (
        <li key={c.videoId}>
          <a href={`${YT_WATCH}${c.videoId}`} target="_blank" rel="noreferrer noopener">
            {c.title ?? "영상"}
          </a>{" "}
          {c.official && <strong className="small">{c.mv ? "공식 뮤직비디오" : "공식 업로드"}</strong>}{" "}
          <span className="muted small">
            {c.channelTitle ?? ""} {fmtDur(c.durationSec)} — {c.reasons.join(", ")}
          </span>
        </li>
      ))}
    </ul>
  );
}

interface Props {
  /** 곡 모양 그림과 이름에 쓸 플레이리스트 */
  playlistId: string;
  playlistName: string;
  /** Spotify 커버와 열기 주소(없으면 그림·로고만) */
  images?: readonly CoverImage[] | undefined;
  url?: string | undefined;
  /** 「N곡 옮기기」의 N */
  songs: number;
  result: PreviewResult | undefined;
  resetText: string;
  googleOn: boolean;
  googleConnect: () => void;
  spotifyLogin: () => void;
  /** 확인을 마쳤다: 고른 목록을 옮기기 시작한다 */
  onRun: () => void;
  onBack: () => void;
}

/** 「먼저 10곡만 찾아보기」 결과. 이 화면은 YouTube에 아무것도 쓰지 않는다. */
export function PreviewScreen(p: Props) {
  const { result } = p;
  const [confirm, setConfirm] = useState(false);

  if (!result) {
    return (
      <div className="stack" aria-busy="true">
        <div className="hero">
          <Cover id={p.playlistId} images={p.images} size="lg" />
          <div className="hero-text">
            <span className="t-body-strong">{p.playlistName}</span>
            <span className="t-body-strong">찾는 중이에요.</span>
            <span className="muted small">YouTube에는 아무것도 쓰지 않아요.</span>
            <SpotifyLink name={p.playlistName} href={p.url} />
          </div>
        </div>
        <div className="plist">
          {[0, 1, 2, 3].map((i) => (
            <SkeletonRow key={i} />
          ))}
        </div>
      </div>
    );
  }
  const counts = countPreview(result);
  const total = result.items.length;
  const parts = progressParts({ ...counts, added: counts.matched }, total);
  const actions = (
    <>
      {p.googleOn ? (
        <Button kind="primary" block onClick={() => setConfirm(true)}>
          {p.songs > 0 ? `${p.songs}곡 옮기기` : "옮기기"}
        </Button>
      ) : (
        <Button kind="primary" block onClick={p.googleConnect}>
          Google 연결
        </Button>
      )}
      <Button block onClick={p.onBack}>
        다른 방법 고르기
      </Button>
    </>
  );

  const left = (
    <>
      <div className="hero">
        <Cover id={p.playlistId} images={p.images} size="lg" />
        <div className="hero-text">
          <span className="t-body-strong">{p.playlistName}</span>
          <span className="t-number">{counts.matched}곡</span>
          <span className="muted small">{total}곡 중에 음원을 찾았어요</span>
          <SpotifyLink name={p.playlistName} href={p.url} />
        </div>
      </div>
      <ProgressBar parts={parts} total={total} label="찾아본 결과" addedLabel="찾음" legend={false} />
      <Notice tone="info">YouTube에는 아무것도 넣지 않았어요.</Notice>
      <div className="stack wide-only">{actions}</div>
    </>
  );

  const right = (
    <>
      <h2 className="t-heading wide-only">찾아본 {total}곡</h2>
      <section aria-label="찾아본 결과" className="card card-flush">
        <ul className="songs">
          {result.items.map((it) => (
            <li key={it.track.id} className="song">
              <div className="song-head">
                <span className="song-text">
                  <span className="name">{it.track.title}</span>
                  <span className="muted small">{artistLine(it.track.artists)}</span>
                </span>
                <Chip tone={CHIP[it.status].tone}>{CHIP[it.status].label}</Chip>
              </div>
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
      </section>
      {result.stop && (
        <Notice tone="danger" role="alert">
          {STOP_TEXT[result.stop](p.resetText)}
          {SHOWS_CODE.has(result.stop) && result.stats.lastError && <span className="small"> 오류 코드: {result.stats.lastError}</span>}
        </Notice>
      )}
      {result.stop === "spotify-auth" && (
        <Button kind="primary" onClick={p.spotifyLogin}>
          Spotify로 다시 로그인
        </Button>
      )}
      <Diagnostics counts={counts} stats={result.stats} />
      <BottomBar only="phone">{actions}</BottomBar>
    </>
  );

  return (
    <>
      <Split active="all" a={left} b={right} layout="side-right" />
      <RunConfirm
        open={confirm}
        playlistCount={1}
        songs={p.songs}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          p.onRun();
        }}
      />
    </>
  );
}
