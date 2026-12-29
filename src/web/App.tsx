import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isInAppBrowser } from "./browser.ts";
import { GOOGLE_CLIENT_ID, SPOTIFY_CLIENT_ID, spotifyRedirectUri } from "./config.ts";
import { createGoogleSession, loadGoogleScript, type GoogleFailure, type GoogleSession } from "./google.ts";
import { estimateDays, sanitizeSelection, toViews, totalSongs, SONGS_PER_DAY, type PlaylistView } from "./playlists.ts";
import { formatReset } from "./quota.ts";
import { SpotifyAuthError, createSpotifyClient, fetchAllPlaylists, fetchMe } from "./spotify-api.ts";
import { SpotifyRetryError, beginSpotifyLogin, type AuthDeps } from "./spotify-auth.ts";
import { clearTokens, loadTokens, wipeAll } from "./store.ts";
import { Transfer } from "./Transfer.tsx";
import { clearTransferData } from "./transfer-env.ts";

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

type Load =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; views: PlaylistView[]; myName?: string };

/** 줄 오른쪽 끝의 짧은 링크. 눈에는 "열기", 읽어 주는 이름에는 플레이리스트 이름을 넣는다. */
function OpenLink({ view }: { view: PlaylistView }) {
  if (!view.url) return null;
  return (
    <a className="open" href={view.url} target="_blank" rel="noreferrer noopener" aria-label={`${view.name} — Spotify에서 열기`}>
      열기
    </a>
  );
}

export function App() {
  const deps = useMemo<AuthDeps>(
    () => ({
      clientId: SPOTIFY_CLIENT_ID,
      redirectUri: spotifyRedirectUri(location.origin, BASE),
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
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);

  // ---- Spotify ----
  const reload = useCallback(async () => {
    setLoad({ kind: "loading" });
    try {
      const me = await fetchMe(client);
      const views = toViews(await fetchAllPlaylists(client), me.id);
      setLoad({ kind: "ready", views, ...(me.displayName ? { myName: me.displayName } : {}) });
      setSelected((s) => sanitizeSelection(s, views));
    } catch (e) {
      if (e instanceof SpotifyAuthError) {
        setLoggedIn(false);
        setLoad({ kind: "idle" });
        setNotice("Spotify 로그인이 풀렸어요. 다시 로그인해 주세요.");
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
      setNotice("로그인을 시작하지 못했어요.");
    }
  };

  // ---- Google ----
  const inApp = useMemo(() => isInAppBrowser(navigator.userAgent), []);
  const [google, setGoogle] = useState<GoogleSession>();
  const [googleLoad, setGoogleLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [googleOn, setGoogleOn] = useState(false);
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

  const googleDisconnect = async () => {
    if (!google) return;
    const ok = await google.disconnect();
    setGoogleOn(false);
    setNotice(ok ? "Google 연결을 해제했어요." : "연결은 끊었지만 Google에서 권한 철회를 확인하지 못했어요. Google 계정의 권한 관리에서 직접 지울 수 있어요.");
  };

  // ---- 설정 ----
  const spotifyLogout = () => {
    clearTokens(sessionStorage);
    setLoggedIn(false);
    setLoad({ kind: "idle" });
    setSelected(new Set());
    setNotice("Spotify에서 로그아웃했어요.");
  };

  const [confirmWipe, setConfirmWipe] = useState(false);
  const wipe = async () => {
    await googleDisconnect();
    wipeAll(sessionStorage, localStorage);
    await clearTransferData().catch(() => undefined);
    setLoggedIn(false);
    setLoad({ kind: "idle" });
    setSelected(new Set());
    setConfirmWipe(false);
    setNotice("이 기기에 저장된 데이터를 모두 지웠어요.");
  };

  // ---- 선택 ----
  const views = load.kind === "ready" ? load.views : [];
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return sanitizeSelection(n, views);
    });
  const { songs, unknown } = totalSongs(views, selected);
  const days = estimateDays(songs);
  const mine = views.filter((v) => v.selectable);
  const others = views.filter((v) => !v.selectable);

  return (
    <main className="page">
      <header>
        <h1>PLI</h1>
        <p className="muted">Spotify 플레이리스트를 YouTube Music으로 옮겨요. 음원 영상만 넣어요.</p>
      </header>

      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      <section aria-labelledby="s1">
        <h2 id="s1">1. Spotify</h2>
        {!SPOTIFY_CLIENT_ID ? (
          <p className="error" role="alert">
            Spotify 설정이 비어 있어요. 사이트 운영자에게 알려 주세요.
          </p>
        ) : loggedIn ? (
          <p>
            로그인했어요{load.kind === "ready" && load.myName ? ` (${load.myName})` : ""}.
          </p>
        ) : (
          <button className="btn primary" onClick={() => void spotifyLogin()} disabled={busy}>
            {busy ? "이동 중…" : "Spotify로 로그인"}
          </button>
        )}
      </section>

      <section aria-labelledby="s2">
        <h2 id="s2">2. Google (YouTube)</h2>
        {!GOOGLE_CLIENT_ID ? (
          <p className="muted">준비 중이에요.</p>
        ) : inApp ? (
          <p className="error" role="alert">
            앱 안 브라우저에서는 Google 로그인이 막혀요. 오른쪽 위 메뉴에서 Safari나 Chrome으로 열어 주세요.
          </p>
        ) : googleOn ? (
          <p>연결됐어요. 약 1시간 뒤 풀리면 다시 눌러 주세요.</p>
        ) : googleLoad === "failed" ? (
          <>
            <p className="error" role="alert">
              Google 연결 도구를 불러오지 못했어요. 네트워크나 광고 차단 설정을 확인한 뒤 다시 시도해 주세요.
            </p>
            <button className="btn" onClick={startGoogle}>
              다시 시도
            </button>
          </>
        ) : (
          <button className="btn primary" onClick={googleConnect} disabled={!google || googleLoad !== "ready"}>
            {googleLoad === "ready" ? "Google 연결" : "불러오는 중…"}
          </button>
        )}
        {googleMsg && (
          <p className="error" role="alert">
            {googleMsg}
          </p>
        )}
      </section>

      <section aria-labelledby="s3">
        <h2 id="s3">3. 옮길 플레이리스트</h2>
        {!loggedIn && <p className="muted">Spotify로 로그인하면 내 목록이 보여요.</p>}
        {loggedIn && load.kind === "loading" && <p aria-busy="true">불러오는 중…</p>}
        {load.kind === "error" && (
          <>
            <p className="error" role="alert">
              {load.message}
            </p>
            <button className="btn" onClick={() => void reload()}>
              다시 시도
            </button>
          </>
        )}
        {load.kind === "ready" && views.length === 0 && <p className="muted">플레이리스트가 없어요.</p>}
        {load.kind === "ready" && views.length > 0 && (
          <>
            {mine.length === 0 && <p className="muted">옮길 수 있는 목록이 없어요.</p>}
            <ul className="list">
              {mine.map((v) => (
                <li key={v.id} className="item">
                  <label className="row">
                    <input type="checkbox" checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
                    <span className="grow">
                      <span className="name">{v.name}</span>
                      <span className="muted small">{v.total === undefined ? "곡 수 모름" : `${v.total}곡`}</span>
                    </span>
                  </label>
                  <OpenLink view={v} />
                </li>
              ))}
            </ul>
            {others.length > 0 && (
              <details className="group">
                <summary className="sum">옮길 수 없는 플레이리스트 ({others.length}개)</summary>
                <p className="muted small">
                  Spotify 개발자 약관 때문에 내가 만든 플레이리스트만 옮길 수 있어요. Spotify 앱에서 그 곡들을 내 새 플레이리스트에 담으면 이 목록에 나타나요.
                </p>
                <ul className="list">
                  {others.map((v) => (
                    <li key={v.id} className="item disabled">
                      <span className="row grow">
                        <span className="grow">
                          <span className="name">{v.name}</span>
                          <span className="muted small">
                            {v.total === undefined ? "곡 수 모름" : `${v.total}곡`}
                            {v.reason ? ` · ${v.reason}` : ""}
                          </span>
                        </span>
                      </span>
                      <OpenLink view={v} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="summary" aria-live="polite">
              <p>
                선택 {selected.size}개 · {songs}곡{unknown > 0 ? ` (곡 수를 모르는 ${unknown}개 제외)` : ""}
              </p>
              <p>
                예상 {days}일. 하루 {SONGS_PER_DAY}곡까지 찾을 수 있고, 이 한도는 사이트를 쓰는 모두가 나눠 써요. 한도가 차면
                {" "}
                {formatReset(Date.now())}에 다시 돼요.
              </p>
            </div>
          </>
        )}
        {loggedIn && (
          <Transfer client={client} google={google} googleOn={googleOn} reconnect={googleConnect} spotifyLogin={() => void spotifyLogin()} views={views} selected={selected} songs={songs} />
        )}
      </section>

      <section aria-labelledby="s4">
        <h2 id="s4">설정</h2>
        <div className="actions">
          <button className="btn" onClick={spotifyLogout} disabled={!loggedIn}>
            Spotify 로그아웃
          </button>
          <button className="btn" onClick={() => void googleDisconnect()} disabled={!googleOn}>
            Google 연결 해제
          </button>
          {confirmWipe ? (
            <>
              <button className="btn danger" onClick={() => void wipe()}>
                정말 지우기
              </button>
              <button className="btn" onClick={() => setConfirmWipe(false)}>
                취소
              </button>
            </>
          ) : (
            <button className="btn" onClick={() => setConfirmWipe(true)}>
              이 기기의 데이터 모두 삭제
            </button>
          )}
        </div>
      </section>

      <footer className="muted small">
        <a href={`${BASE}privacy`}>개인정보처리방침</a> · 플레이리스트 정보는 Spotify에서 가져와요. Spotify·YouTube와 관계없는
        개인 프로젝트예요.
      </footer>
    </main>
  );
}
