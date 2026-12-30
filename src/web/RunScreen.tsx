import type { Progress, RunResult } from "../transfer/engine.ts";
import { STOP_TITLE, NEEDS_GOOGLE, SHOWS_CODE, stopBody } from "./transfer-ui.tsx";
import type { CoverImage } from "./spotify-api.ts";
import { BottomBar, Button, Cover, Notice, ProgressBar, SpotifyLink, Split, progressParts } from "./ui.tsx";

/** 플레이리스트 id로 Spotify 커버와 열기 주소를 찾는다(저장하지 않고 지금 읽어 둔 목록에서만 찾는다). */
export interface CoverLookup {
  coverOf: (id: string) => readonly CoverImage[] | undefined;
  linkOf: (id: string) => string | undefined;
}

interface RunProps {
  progress: Progress | undefined;
  wakeOk: boolean;
  stopping: boolean;
  onStop: () => void;
  lookup: CoverLookup;
}

/** 옮기는 중. 설정 톱니도 뒤로 가기도 없다(멈추려면 「멈추기」). */
export function RunScreen({ progress, wakeOk, stopping, onStop, lookup }: RunProps) {
  const parts = progress ? progressParts(progress.counts, progress.total) : undefined;
  const retry = progress?.counts.retry ?? 0;
  const left = (
    <div className="run-cover">
      <Cover id={progress?.playlistId ?? "run"} images={progress ? lookup.coverOf(progress.playlistId) : undefined} size="run" />
    </div>
  );
  const right = (
    <>
      <div className="stack" aria-busy="true">
        <h2 className="t-title" data-title-focus="" tabIndex={-1}>
          {progress?.name ?? "시작하는 중…"}
        </h2>
        {progress && <SpotifyLink name={progress.name} href={lookup.linkOf(progress.playlistId)} />}
        {progress && parts && progress.total > 0 && (
          <>
            <div className="count-line" aria-hidden="true">
              <span className="t-number">{parts.done}</span>
              <span className="t-heading muted">/ {progress.total}곡</span>
            </div>
            <ProgressBar parts={parts} total={progress.total} label="옮기는 진행" />
          </>
        )}
        {progress && retry > 0 && <p className="muted">더 찾을 곡 {retry}곡</p>}
        {progress && <p className="muted small">검색 {progress.searches}회</p>}
        {!wakeOk && <Notice tone="warn">화면이 꺼지지 않게 하지 못했어요. 화면을 켜 두세요.</Notice>}
        <Notice tone="info">이 화면을 켜 두세요. 닫거나 새로고침하면 멈추고, 다시 열면 이어서 할 수 있어요.</Notice>
        <div className="wide-only">
          <Button block disabled={stopping} onClick={onStop}>
            {stopping ? "멈추는 중…" : "멈추기"}
          </Button>
        </div>
      </div>
      <BottomBar only="phone">
        <Button block disabled={stopping} onClick={onStop}>
          {stopping ? "멈추는 중…" : "멈추기"}
        </Button>
      </BottomBar>
    </>
  );
  return <Split active="all" a={left} b={right} layout="run" center />;
}

interface StoppedProps {
  result: RunResult;
  resetText: string;
  googleOn: boolean;
  /** 이어 할 작업이 저장돼 있음 */
  canResume: boolean;
  googleConnect: () => void;
  spotifyLogin: () => void;
  onResume: () => void;
  onOther: () => void;
  onShowResults: () => void;
  lookup: CoverLookup;
}

/** 멈춘 이유(제목+설명), 지금까지의 진행, 이어서 하기 */
export function StoppedScreen({ result, resetText, googleOn, canResume, googleConnect, spotifyLogin, onResume, onOther, onShowResults, lookup }: StoppedProps) {
  const stop = result.stop;
  const total = result.tracks.length;
  const parts = progressParts(result.counts, total);
  // 멈춘 이유가 무엇이든 연결이 풀려 있으면 다시 연결해야 이어 할 수 있다.
  const needsGoogle = NEEDS_GOOGLE.has(stop) || !googleOn;
  const resume = canResume && googleOn;
  const actions = (
    <>
      {needsGoogle && (
        <Button kind="primary" block onClick={googleConnect}>
          Google 다시 연결
        </Button>
      )}
      {stop === "spotify-auth" && (
        <Button kind="primary" block onClick={spotifyLogin}>
          Spotify로 다시 로그인
        </Button>
      )}
      {resume && (
        <Button kind={needsGoogle || stop === "spotify-auth" ? "secondary" : "primary"} block onClick={onResume}>
          이어서 옮기기
        </Button>
      )}
      <Button block onClick={onOther}>
        다른 플레이리스트 고르기
      </Button>
      <Button block onClick={onShowResults}>
        지금까지 결과 보기
      </Button>
    </>
  );
  const left = (
    <div className="stack">
      <h2 className="t-title" data-title-focus="" tabIndex={-1}>
        {STOP_TITLE[stop]}
      </h2>
      <p className="muted" role="alert">
        {stopBody(stop, resetText)}
      </p>
      {SHOWS_CODE.has(stop) && result.stats.lastError && <p className="muted small">오류 코드: {result.stats.lastError}</p>}
      <div className="stack wide-only">{actions}</div>
    </div>
  );
  const right = (
    <>
      <div className="card">
        <div className="hero">
          <Cover id={result.playlistId} images={lookup.coverOf(result.playlistId)} size="sm" />
          <div className="hero-text">
            <span className="t-body-strong">{result.name}</span>
            {total > 0 && (
              <span className="muted small">
                {parts.done} / {total}곡
              </span>
            )}
            <SpotifyLink name={result.name} href={lookup.linkOf(result.playlistId)} />
          </div>
        </div>
        {total > 0 && <ProgressBar parts={parts} total={total} label="지금까지 진행" />}
      </div>
      <BottomBar only="phone">{actions}</BottomBar>
    </>
  );
  return <Split active="all" a={left} b={right} layout="even" center />;
}
