import { useState } from "react";
import { GOOGLE_CLIENT_ID, SITE_URL, SPOTIFY_CLIENT_ID } from "./config.ts";
import { BottomBar, Button, Chip, Cover, Notice, Split } from "./ui.tsx";

interface Props {
  /** 앱 안 브라우저(카카오톡 등)라서 Google 로그인이 막힌다 */
  inApp: boolean;
  loggedIn: boolean;
  myName: string | undefined;
  spotifyBusy: boolean;
  /** 사용자가 누른 핸들러 안에서 바로 불러야 하는 Spotify 로그인 */
  onSpotifyLogin: () => void;
  googleOn: boolean;
  googleLoad: "loading" | "ready" | "failed";
  /** 준비된 Google 세션이 있음 */
  googleReady: boolean;
  googleMsg: string | undefined;
  /** 사용자가 누른 핸들러 안에서 바로 불러야 하는 Google 연결 */
  onGoogleConnect: () => void;
  onGoogleRetryLoad: () => void;
  /** 플레이리스트 화면으로 */
  onContinue: () => void;
  privacyHref: string;
}

/** 연결 화면: Spotify·Google 연결 상태와 앱 안 브라우저·연결 실패 안내 */
export function ConnectScreen(p: Props) {
  const [copy, setCopy] = useState<"idle" | "ok" | "fail">("idle");
  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(SITE_URL);
      setCopy("ok");
    } catch {
      setCopy("fail");
    }
  };

  const spotifyCard = (
    <div className="card">
      <div className="card-head">
        <strong className="t-body-strong">Spotify</strong>
        {SPOTIFY_CLIENT_ID && <Chip tone={p.loggedIn ? "ok" : "neutral"}>{p.loggedIn ? "연결됨" : "연결 안 됨"}</Chip>}
      </div>
      {!SPOTIFY_CLIENT_ID ? (
        <Notice tone="danger" role="alert">
          Spotify 설정이 비어 있어요. 사이트 운영자에게 알려 주세요.
        </Notice>
      ) : p.loggedIn ? (
        <p className="muted small">로그인했어요{p.myName ? ` (${p.myName})` : ""}. 내가 만든 플레이리스트를 읽어 와요.</p>
      ) : (
        <>
          <p className="muted small">Spotify로 로그인하면 내가 만든 플레이리스트가 보여요.</p>
          <Button kind="primary" block onClick={p.onSpotifyLogin} disabled={p.spotifyBusy}>
            {p.spotifyBusy ? "이동 중…" : "Spotify로 로그인"}
          </Button>
        </>
      )}
    </div>
  );

  const googleCard = (
    <div className="card">
      <div className="card-head">
        <strong className="t-body-strong">Google (YouTube)</strong>
        {GOOGLE_CLIENT_ID ? (
          p.googleOn ? (
            <Chip tone="ok">연결됨</Chip>
          ) : p.googleMsg ? (
            <Chip tone="danger">연결 안 됨</Chip>
          ) : null
        ) : (
          <Chip tone="neutral">준비 중</Chip>
        )}
      </div>
      {!GOOGLE_CLIENT_ID ? (
        <p className="muted small">준비 중이에요.</p>
      ) : p.googleOn ? (
        <p className="muted small">연결됐어요. 약 1시간 뒤 풀리면 다시 눌러 주세요.</p>
      ) : (
        <>
          <p className="muted small">내 YouTube 계정에 비공개 플레이리스트를 만들고 곡을 넣을 때 써요.</p>
          {p.googleLoad === "failed" ? (
            <>
              <Notice tone="danger" role="alert">
                Google 연결 도구를 불러오지 못했어요. 네트워크나 광고 차단 설정을 확인한 뒤 다시 시도해 주세요.
              </Notice>
              <Button block onClick={p.onGoogleRetryLoad}>
                다시 시도
              </Button>
            </>
          ) : (
            <>
              {p.googleMsg && (
                <Notice tone="danger" role="alert">
                  {p.googleMsg}
                </Notice>
              )}
              <Button kind="primary" block onClick={p.onGoogleConnect} disabled={!p.googleReady || p.googleLoad !== "ready"}>
                {p.googleLoad !== "ready" ? "불러오는 중…" : p.googleMsg ? "Google 다시 연결" : "Google 연결"}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  );

  const left = (
    <div className="stack">
      {p.inApp ? (
        <>
          <h2 className="t-title" data-title-focus="" tabIndex={-1}>
            다른 브라우저로
            <br />
            열어 주세요
          </h2>
          <p className="muted">지금 보고 있는 앱 안 브라우저에서는 Google 로그인이 막혀요.</p>
          <Notice tone="warn">메뉴에서 「다른 브라우저로 열기」를 누르거나, 주소를 복사해서 Safari, Chrome, 삼성 인터넷에서 열어 주세요.</Notice>
          <Button kind="primary" block onClick={() => void copyUrl()}>
            주소 복사
          </Button>
          <div role="status" className="small">
            {copy === "ok" && "주소를 복사했어요."}
            {copy === "fail" && (
              <>
                복사하지 못했어요. 아래 주소를 직접 복사해 주세요.
                <br />
                <strong className="wrap">{SITE_URL}</strong>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="cover-strip" aria-hidden="true">
            {["a", "b", "c", "d"].map((id) => (
              <Cover key={id} id={id} size="md" className="strip-cover" />
            ))}
          </div>
          <h2 className="t-title" data-title-focus="" tabIndex={-1}>
            Spotify 플레이리스트를
            <br />
            YouTube Music으로 옮겨요
          </h2>
          <p className="muted">음원 영상만 자동으로 넣어요. 공식 음원이 없는 곡은 공식 뮤직비디오를 보여 주고, 직접 고른 것만 넣어요.</p>
        </>
      )}
    </div>
  );

  const right = (
    <>
      {spotifyCard}
      {!p.inApp && googleCard}
      <p className="muted small">
        <a href={p.privacyHref}>개인정보처리방침</a> · 플레이리스트 정보는 Spotify에서 가져와요. Spotify·YouTube와 관계없는 개인 프로젝트예요.
      </p>
      {p.loggedIn && (
        <BottomBar>
          <Button kind={p.googleOn ? "primary" : "secondary"} block onClick={p.onContinue}>
            {p.googleOn ? "플레이리스트 고르기" : "플레이리스트 먼저 보기"}
          </Button>
        </BottomBar>
      )}
    </>
  );
  return <Split active="all" a={left} b={right} layout="even" center />;
}
