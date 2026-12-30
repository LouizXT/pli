import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isInAppBrowser } from "./browser.ts";
import { ConnectScreen } from "./ConnectScreen.tsx";
import { GOOGLE_CLIENT_ID, SPOTIFY_CLIENT_ID, spotifyRedirectUri } from "./config.ts";
import { createGoogleSession, loadGoogleScript, type GoogleFailure, type GoogleSession } from "./google.ts";
import { ImportCheck } from "./ImportCheck.tsx";
import { isImportDetail, isResultDetail, screenBar, type ImportDetail, type ResultDetail } from "./nav.ts";
import { PickScreen, type Load } from "./PickScreen.tsx";
import { estimateDays, sanitizeSelection, toViews, totalSongs } from "./playlists.ts";
import { PreviewScreen } from "./PreviewScreen.tsx";
import { ResultScreen } from "./ResultScreen.tsx";
import { RunScreen, StoppedScreen } from "./RunScreen.tsx";
import { SettingsScreen } from "./SettingsScreen.tsx";
import { SpotifyAuthError, createSpotifyClient, fetchAllPlaylists, fetchMe } from "./spotify-api.ts";
import { SpotifyRetryError, beginSpotifyLogin, type AuthDeps } from "./spotify-auth.ts";
import { clearTokens, loadTokens, wipeAll } from "./store.ts";
import { clearTransferData } from "./transfer-env.ts";
import { Notice, TopBar } from "./ui.tsx";
import { useNav, type Nav } from "./use-nav.ts";
import { useTransfer } from "./use-transfer.ts";

const BASE = import.meta.env.BASE_URL;

const GOOGLE_MESSAGES: Record<GoogleFailure, string> = {
  "no-client-id": "Google 연결은 아직 준비 중이에요.",
  "not-ready": "Google 연결을 아직 불러오는 중이에요. 잠시 뒤 다시 눌러 주세요.",
  closed: "창을 닫아서 연결하지 않았어요.",
  blocked: "팝업이 열리지 않았어요. 브라우저의 팝업 차단을 풀어 주세요.",
  denied: "권한을 허용하지 않아서 연결하지 않았어요.",
  scope: "YouTube 권한이 빠졌어요. 모든 항목을 허용해 주세요.",
  error: "Google 연결에 실패했어요. 다시 해 주세요.",
};

/** 700px 이상이면 두 칸이다. 메뉴를 누를 때 기록을 쌓을지(휴대폰) 바꿀지(두 칸) 정하는 데만 쓰고, 그리는 화면은 CSS가 나눈다. */
const isWide = () => typeof matchMedia === "function" && matchMedia("(min-width: 700px)").matches;

export function App() {
  const deps = useMemo<AuthDeps>(
    () => ({
      clientId: SPOTIFY_CLIENT_ID,
      redirectUri: spotifyRedirectUri(),
      storage: sessionStorage,
      fetch: (input, init) => fetch(input, init),
      now: Date.now,
    }),
    [],
  );
  const client = useMemo(() => createSpotifyClient(deps), [deps]);

  const [loggedIn, setLoggedIn] = useState(() => !!loadTokens(sessionStorage));
  const [load, setLoad] = useState<Load>({ kind: "idle" });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** 안내는 그 안내를 붙인 화면에서만 보인다(다른 화면으로 가면 사라진다). */
  const [notice, setNotice] = useState<{ text: string; screen: string }>();
  const [busy, setBusy] = useState(false);

  // ---- 화면 이동과 옮기기 ----
  const navRef = useRef<Nav | undefined>(undefined);
  const [google, setGoogle] = useState<GoogleSession>();
  const [googleOn, setGoogleOn] = useState(false);

  const views = load.kind === "ready" ? load.views : [];
  const transfer = useTransfer({
    client,
    google,
    loggedIn,
    views,
    selected,
    onRunStart: () => navRef.current?.push({ screen: "run" }),
    onRunEnd: (outcome) => {
      navRef.current?.replace({ screen: outcome === "result" ? "result" : outcome === "stopped" ? "stopped" : "playlists" });
      setGoogleOn(google?.connected() ?? false); // 옮기는 동안 토큰이 만료됐을 수 있으니 연결 상태를 바로 맞춘다
    },
    onPreviewStart: () => navRef.current?.push({ screen: "preview" }),
  });
  const nav = useNav({
    running: transfer.running,
    loggedIn,
    selectedCount: transfer.selectedIds.length,
    hasPreview: !!transfer.preview || transfer.previewing,
    hasResults: transfer.results.length > 0,
    hasStopped: !!transfer.stopped,
    canImport: !!google,
  });
  navRef.current = nav;
  const { screen, detail } = nav.current;
  const say = (text: string, onScreen: string) => setNotice({ text, screen: onScreen });

  // 화면이 바뀌면 맨 위로 가고 새 화면의 제목으로 포커스를 옮긴다(첫 로드는 제외).
  const firstScreen = useRef(true);
  useEffect(() => {
    if (firstScreen.current) {
      firstScreen.current = false;
      return;
    }
    window.scrollTo(0, 0);
    (document.querySelector<HTMLElement>("[data-title-focus]") ?? document.querySelector<HTMLElement>("[data-title-fallback]"))?.focus({ preventScroll: true });
    setNotice((n) => (n && n.screen !== screen ? undefined : n));
  }, [screen]);

  // ---- Spotify ----
  const reload = useCallback(async () => {
    setLoad({ kind: "loading" });
    try {
      const me = await fetchMe(client);
      const list = toViews(await fetchAllPlaylists(client), me.id);
      setLoad({ kind: "ready", views: list, ...(me.displayName ? { myName: me.displayName } : {}) });
      setSelected((s) => sanitizeSelection(s, list));
    } catch (e) {
      if (e instanceof SpotifyAuthError) {
        setLoggedIn(false);
        setLoad({ kind: "idle" });
        setNotice({ text: "Spotify 로그인이 풀렸어요. 다시 로그인해 주세요.", screen: "connect" });
      } else if (e instanceof SpotifyRetryError) {
        setLoad({ kind: "error", message: "일시적인 문제로 Spotify에 연결하지 못했어요. 로그인은 그대로예요. 잠시 뒤 다시 시도해 주세요." });
      } else {
        setLoad({ kind: "error", message: "플레이리스트를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요." });
      }
    }
  }, [client]);

  useEffect(() => {
    if (loggedIn) void reload();
  }, [loggedIn, reload]);

  const spotifyLogin = async () => {
    setBusy(true);
    try {
      location.assign(await beginSpotifyLogin(deps));
    } catch {
      setBusy(false);
      say("로그인을 시작하지 못했어요.", screen);
    }
  };

  // ---- Google ----
  const inApp = useMemo(() => isInAppBrowser(navigator.userAgent), []);
  const [googleLoad, setGoogleLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [googleMsg, setGoogleMsg] = useState<string>();
  const googleStarted = useRef(false);

  // 팝업은 탭 순간에 열려야 하므로 스크립트와 토큰 클라이언트를 미리 만든다.
  const startGoogle = useCallback(() => {
    setGoogleLoad("loading");
    void loadGoogleScript().then((gis) => {
      if (!gis) return setGoogleLoad("failed");
      setGoogle(createGoogleSession({ clientId: GOOGLE_CLIENT_ID, gis }));
      setGoogleLoad("ready");
    });
  }, []);

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || inApp || googleStarted.current) return;
    googleStarted.current = true;
    startGoogle();
  }, [inApp, startGoogle]);

  useEffect(() => {
    if (!google) return;
    const t = setInterval(() => setGoogleOn(google.connected()), 15_000);
    return () => clearInterval(t);
  }, [google]);

  // 두 연결이 모두 끝나면 연결 화면에서 플레이리스트 화면으로 바꾼다(기록을 쌓지 않는다).
  useEffect(() => {
    if (loggedIn && googleOn && navRef.current?.current.screen === "connect") navRef.current.replace({ screen: "playlists" });
  }, [loggedIn, googleOn]);

  const googleConnect = () => {
    if (!google) return;
    setGoogleMsg(undefined);
    // await 없이 바로 호출해야 팝업이 열린다.
    const p = google.request();
    void p.then((r) => {
      if (r.ok) setGoogleOn(true);
      else setGoogleMsg(GOOGLE_MESSAGES[r.reason]);
    });
  };

  const disconnectGoogle = async (): Promise<boolean> => {
    if (!google) return true;
    const ok = await google.disconnect();
    setGoogleOn(false);
    return ok;
  };
  const googleDisconnect = async () => {
    const ok = await disconnectGoogle();
    say(ok ? "Google 연결을 해제했어요." : "연결은 끊었지만 Google에서 권한 철회를 확인하지 못했어요. Google 계정의 권한 관리에서 직접 지울 수 있어요.", "settings");
  };

  // ---- 설정 ----
  const spotifyLogout = () => {
    clearTokens(sessionStorage);
    setLoggedIn(false);
    setLoad({ kind: "idle" });
    setSelected(new Set());
    transfer.reset(); // 예전엔 로그아웃하면 옮기기 화면이 사라져 저절로 비워졌다
    say("Spotify에서 로그아웃했어요.", "connect");
    nav.replace({ screen: "connect" });
  };

  const wipe = async () => {
    await disconnectGoogle();
    wipeAll(sessionStorage, localStorage);
    await clearTransferData().catch(() => undefined);
    setLoggedIn(false);
    setLoad({ kind: "idle" });
    setSelected(new Set());
    transfer.reset();
    say("이 기기에 저장된 데이터를 모두 지웠어요.", "connect");
    nav.replace({ screen: "connect" });
  };

  // ---- 선택 ----
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return sanitizeSelection(n, views);
    });
  const { songs, unknown } = totalSongs(views, selected);
  const days = estimateDays(songs);

  // ---- 화면 ----
  const selectResult = (d: ResultDetail) => (isWide() ? nav.replace({ screen: "result", detail: d }) : nav.push({ screen: "detail", detail: d }));
  const selectImport = (d: ImportDetail) => (isWide() ? nav.replace({ screen: "import", detail: d }) : nav.push({ screen: "detail", detail: d }));

  // Spotify가 준 커버와 열기 주소는 지금 읽어 둔 목록에서만 찾는다(저장하지 않는다. 목록에 없으면 그림만 보인다).
  const lookup = { coverOf: (id: string) => views.find((v) => v.id === id)?.images, linkOf: (id: string) => views.find((v) => v.id === id)?.url };
  const importId = transfer.selectedIds[0];
  const importView = views.find((v) => v.id === importId);
  const resultDetail: ResultDetail | undefined = detail && isResultDetail(detail) ? detail : undefined;
  const importDetail: ImportDetail | undefined = detail && isImportDetail(detail) ? detail : undefined;
  const showResult = screen === "result" || (screen === "detail" && !!resultDetail);
  const showImport = (screen === "import" || (screen === "detail" && !!importDetail)) && !!importId && !!google;

  const bar = screenBar(screen, detail, {
    review: transfer.results.reduce((n, r) => n + r.counts.review, 0),
    notFound: transfer.results.reduce((n, r) => n + r.counts.not_found, 0),
    tracks: transfer.results.reduce((n, r) => n + r.tracks.length, 0),
  });
  const showMessage = !!transfer.message && screen !== "connect" && screen !== "settings" && screen !== "run";
  const privacyHref = `${BASE}privacy`;

  return (
    <div className="app">
      <TopBar title={bar.title} {...(bar.back ? { onBack: nav.back } : {})} {...(bar.gear ? { onSettings: () => nav.push({ screen: "settings" }) } : {})} />
      <main className="screen">
        {notice && notice.screen === screen && (
          <Notice tone="info" role="status">
            {notice.text}
          </Notice>
        )}
        {googleMsg && screen !== "connect" && screen !== "settings" && screen !== "run" && (
          <Notice tone="danger" role="alert">
            {googleMsg}
          </Notice>
        )}
        {showMessage && (
          <Notice tone="info" role="status">
            {transfer.message}
          </Notice>
        )}

        {screen === "connect" && (
          <ConnectScreen
            inApp={inApp}
            loggedIn={loggedIn}
            myName={load.kind === "ready" ? load.myName : undefined}
            spotifyBusy={busy}
            onSpotifyLogin={() => void spotifyLogin()}
            googleOn={googleOn}
            googleLoad={googleLoad}
            googleReady={!!google}
            googleMsg={googleMsg}
            onGoogleConnect={googleConnect}
            onGoogleRetryLoad={startGoogle}
            onContinue={() => nav.push({ screen: "playlists" })}
            privacyHref={privacyHref}
          />
        )}

        {(screen === "playlists" || screen === "method") && (
          <PickScreen
            active={screen === "playlists" ? "a" : "b"}
            load={load}
            views={views}
            selected={selected}
            onToggle={toggle}
            songs={songs}
            unknown={unknown}
            days={days}
            transfer={transfer}
            googleOn={googleOn}
            googleConnect={googleConnect}
            reload={() => void reload()}
            goMethod={() => nav.push({ screen: "method" })}
            goImport={() => nav.push({ screen: "import" })}
            goResult={() => nav.push({ screen: "result" })}
          />
        )}

        {screen === "preview" && (
          <PreviewScreen
            playlistId={importId ?? ""}
            playlistName={transfer.nameOf(importId ?? "")}
            images={importView?.images}
            url={importView?.url}
            songs={songs}
            result={transfer.preview}
            resetText={transfer.resetText()}
            googleOn={googleOn}
            googleConnect={googleConnect}
            spotifyLogin={() => void spotifyLogin()}
            onRun={() => void transfer.run(transfer.selectedIds)}
            onBack={nav.back}
          />
        )}

        {showImport && google && importId && (
          <ImportCheck
            key={importId}
            client={client}
            google={google}
            playlistId={importId}
            playlistName={transfer.nameOf(importId)}
            images={importView?.images}
            url={importView?.url}
            jobs={transfer.jobs}
            reconnect={googleConnect}
            spotifyLogin={() => void spotifyLogin()}
            // 검사한 그 목록으로만 실행한다(그 사이 선택이 바뀌어도 ImportCheck가 받은 id를 쓴다)
            onStart={(id, ytPlaylistId) => void transfer.run([id], { [id]: ytPlaylistId })}
            detail={importDetail}
            phoneDetail={screen === "detail"}
            onSelect={selectImport}
          />
        )}

        {screen === "run" && <RunScreen progress={transfer.progress} wakeOk={transfer.wakeOk} stopping={transfer.stopping} onStop={transfer.abort} lookup={lookup} />}

        {screen === "stopped" && transfer.stopped && (
          <StoppedScreen
            result={transfer.stopped}
            resetText={transfer.resetText()}
            googleOn={googleOn}
            canResume={transfer.jobs.length > 0}
            googleConnect={googleConnect}
            spotifyLogin={() => void spotifyLogin()}
            onResume={() => void transfer.run(transfer.jobs.map((j) => j.playlistId))}
            onOther={() => nav.push({ screen: "playlists" })}
            onShowResults={() => nav.push({ screen: "result" })}
            lookup={lookup}
          />
        )}

        {showResult && transfer.results.length > 0 && (
          <ResultScreen
            results={transfer.results}
            reviews={transfer.reviews}
            resolve={transfer.resolve}
            retry={(r) => void transfer.retryNotFound(r)}
            canRetry={googleOn}
            client={client}
            google={google}
            reconnect={googleConnect}
            detail={resultDetail}
            phoneDetail={screen === "detail"}
            onSelect={selectResult}
            onOther={() => nav.push({ screen: "playlists" })}
            jobs={transfer.jobs}
            googleOn={googleOn}
            onResume={() => void transfer.run(transfer.results.filter((r) => transfer.jobs.some((j) => j.playlistId === r.playlistId)).map((r) => r.playlistId))}
            onExtrasRemoved={transfer.dropExtras}
            lookup={lookup}
          />
        )}

        {screen === "settings" && (
          <SettingsScreen loggedIn={loggedIn} googleOn={googleOn} privacyHref={privacyHref} onLogout={spotifyLogout} onGoogleDisconnect={() => void googleDisconnect()} onWipe={wipe} />
        )}
      </main>
    </div>
  );
}
