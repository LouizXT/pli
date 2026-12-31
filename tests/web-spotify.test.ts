import { describe, expect, it } from "vitest";
import { SpotifyRetryError, beginSpotifyLogin, completeSpotifyLogin, refreshSpotify } from "../src/web/spotify-auth.ts";
import { SpotifyApiError, SpotifyAuthError, createSpotifyClient, parseImages, parsePlaylistPage, pickCover, playlistLoadErrorMessage } from "../src/web/spotify-api.ts";
import { KEYS, loadTokens, saveTokens } from "../src/web/store.ts";
import { fakeFetch, json, makeDeps } from "./web-helpers.ts";

const tokenBody = (extra: object = {}) => ({ access_token: "acc-new", expires_in: 3600, token_type: "Bearer", ...extra });

async function startLogin(deps: ReturnType<typeof makeDeps>) {
  const url = new URL(await beginSpotifyLogin(deps));
  return { url, state: url.searchParams.get("state") ?? "" };
}

function callbackEnv(search: string) {
  const events: string[] = [];
  return {
    events,
    env: {
      location: { search, pathname: "/callback/spotify" },
      history: { replaceState: (_d: unknown, _u: string, url?: string) => void events.push(`replace:${url}`) },
    },
  };
}

describe("Spotify 로그인", () => {
  it("인증 주소에 PKCE S256·state·client_id만 있고 비밀 값은 없다", async () => {
    const deps = makeDeps(fakeFetch([]).fn);
    const { url } = await startLogin(deps);
    expect(url.origin + url.pathname).toBe("https://accounts.spotify.com/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    expect(url.searchParams.get("client_secret")).toBeNull();
    expect(url.searchParams.get("scope")).toBe("playlist-read-private playlist-read-collaborative");
  });

  it("콜백: 주소를 가장 먼저 정리하고 토큰 교환에는 client_id와 verifier만 보낸다", async () => {
    const f = fakeFetch([json(tokenBody({ refresh_token: "ref-1" }))]);
    const deps = makeDeps(f.fn);
    const { state } = await startLogin(deps);
    const { env, events } = callbackEnv(`?code=abc&state=${state}`);
    const wrapped = { ...deps, fetch: (u: string, i?: RequestInit) => (events.push("fetch"), f.fn(u, i)) };
    const r = await completeSpotifyLogin(wrapped, env);
    expect(r).toEqual({ ok: true });
    expect(events).toEqual(["replace:/callback/spotify", "fetch"]);
    const body = new URLSearchParams(String(f.calls[0]?.init?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("client_id")).toBe("test-client-id");
    expect(body.get("code_verifier")).toMatch(/^[A-Za-z0-9._~-]{96}$/);
    expect(body.get("client_secret")).toBeNull();
    expect(new Headers(f.calls[0]?.init?.headers).get("Authorization")).toBeNull();
    expect(loadTokens(deps.storage)?.refreshToken).toBe("ref-1");
  });

  it("state가 다르면 거부하고 네트워크를 쓰지 않는다", async () => {
    const f = fakeFetch([]);
    const deps = makeDeps(f.fn);
    await startLogin(deps);
    const { env } = callbackEnv("?code=abc&state=other");
    expect(await completeSpotifyLogin(deps, env)).toEqual({ ok: false, reason: "state" });
    expect(f.calls).toHaveLength(0);
    expect(loadTokens(deps.storage)).toBeUndefined();
  });

  it("같은 state를 다시 쓰면 거부한다", async () => {
    const f = fakeFetch([json(tokenBody())]);
    const deps = makeDeps(f.fn);
    const { state } = await startLogin(deps);
    expect((await completeSpotifyLogin(deps, callbackEnv(`?code=a&state=${state}`).env)).ok).toBe(true);
    expect(await completeSpotifyLogin(deps, callbackEnv(`?code=a&state=${state}`).env)).toEqual({ ok: false, reason: "state" });
  });

  it("시작한 적 없는 콜백(저장 값 없음)은 거부한다", async () => {
    const deps = makeDeps(fakeFetch([]).fn);
    expect(await completeSpotifyLogin(deps, callbackEnv("?code=a&state=x").env)).toEqual({ ok: false, reason: "state" });
  });

  it("10분이 지난 state는 거부한다", async () => {
    let t = 1_000_000;
    const deps = makeDeps(fakeFetch([]).fn, () => t);
    const { state } = await startLogin(deps);
    t += 10 * 60 * 1000 + 1;
    expect(await completeSpotifyLogin(deps, callbackEnv(`?code=a&state=${state}`).env)).toEqual({ ok: false, reason: "expired" });
  });

  it("사용자가 거부하면(error) 거부로 처리한다", async () => {
    const deps = makeDeps(fakeFetch([]).fn);
    const { state } = await startLogin(deps);
    expect(await completeSpotifyLogin(deps, callbackEnv(`?error=access_denied&state=${state}`).env)).toEqual({ ok: false, reason: "denied" });
  });

  it("교환이 실패하면 저장하지 않는다", async () => {
    const deps = makeDeps(fakeFetch([json({ error: "invalid_grant" }, 400)]).fn);
    const { state } = await startLogin(deps);
    expect(await completeSpotifyLogin(deps, callbackEnv(`?code=a&state=${state}`).env)).toEqual({ ok: false, reason: "exchange" });
    expect(loadTokens(deps.storage)).toBeUndefined();
  });
});

describe("토큰 갱신", () => {
  it("client_id만 보내고, 새 refresh_token이 오면 바꾸고 없으면 옛 것을 유지한다", async () => {
    const f = fakeFetch([json(tokenBody({ refresh_token: "ref-2" })), json(tokenBody())]);
    const deps = makeDeps(f.fn);
    saveTokens(deps.storage, { accessToken: "old", refreshToken: "ref-1", expiresAt: 0 });
    const a = await refreshSpotify(deps, { accessToken: "old", refreshToken: "ref-1", expiresAt: 0 });
    expect(a?.refreshToken).toBe("ref-2");
    const body = new URLSearchParams(String(f.calls[0]?.init?.body));
    expect(Object.fromEntries(body)).toEqual({ grant_type: "refresh_token", refresh_token: "ref-1", client_id: "test-client-id" });
    const b = await refreshSpotify(deps, a!);
    expect(b?.refreshToken).toBe("ref-2");
  });

  it("실패하면 저장 값을 지운다", async () => {
    const deps = makeDeps(fakeFetch([json({}, 400)]).fn);
    saveTokens(deps.storage, { accessToken: "old", refreshToken: "r", expiresAt: 0 });
    expect(await refreshSpotify(deps, { accessToken: "old", refreshToken: "r", expiresAt: 0 })).toBeUndefined();
    expect(deps.storage.getItem(KEYS.tokens)).toBeNull();
  });
});

describe("갱신 실패의 구분", () => {
  const cur = { accessToken: "old", refreshToken: "r", expiresAt: 0 };
  it.each([400, 401])("Spotify가 거절(%i)하면 로그인을 지운다", async (status) => {
    const deps = makeDeps(fakeFetch([json({ error: "invalid_grant" }, status)]).fn);
    saveTokens(deps.storage, cur);
    expect(await refreshSpotify(deps, cur)).toBeUndefined();
    expect(loadTokens(deps.storage)).toBeUndefined();
  });
  it.each([429, 500, 503, 403])("%i이면 저장 값을 두고 다시 시도하게 한다", async (status) => {
    const deps = makeDeps(fakeFetch([json({}, status)]).fn);
    saveTokens(deps.storage, cur);
    await expect(refreshSpotify(deps, cur)).rejects.toBeInstanceOf(SpotifyRetryError);
    expect(loadTokens(deps.storage)).toEqual(cur);
  });
  it("네트워크 오류도 저장 값을 둔다", async () => {
    const deps = makeDeps(fakeFetch([new TypeError("network")]).fn);
    saveTokens(deps.storage, cur);
    await expect(refreshSpotify(deps, cur)).rejects.toBeInstanceOf(SpotifyRetryError);
    expect(loadTokens(deps.storage)).toEqual(cur);
  });
  it("200인데 본문이 깨져도 저장 값을 둔다", async () => {
    const deps = makeDeps(fakeFetch([new Response("not json", { status: 200 })]).fn);
    saveTokens(deps.storage, cur);
    await expect(refreshSpotify(deps, cur)).rejects.toBeInstanceOf(SpotifyRetryError);
    expect(loadTokens(deps.storage)).toEqual(cur);
  });
  it("클라이언트: API가 401인데 갱신이 일시 오류면 로그인은 그대로 두고 재시도 오류를 낸다", async () => {
    const f = fakeFetch([json({}, 401), json({}, 503)]);
    const deps = makeDeps(f.fn);
    saveTokens(deps.storage, { accessToken: "a", refreshToken: "r", expiresAt: 10_000_000 });
    await expect(createSpotifyClient(deps).get("/me")).rejects.toBeInstanceOf(SpotifyRetryError);
    expect(loadTokens(deps.storage)?.refreshToken).toBe("r");
  });
});

describe("Spotify 클라이언트", () => {
  const fresh = { accessToken: "acc-1", refreshToken: "ref-1", expiresAt: 10_000_000 };

  it("401이면 갱신 한 번 뒤 다시 요청한다", async () => {
    const f = fakeFetch([json({}, 401), json(tokenBody()), json({ id: "me" })]);
    const deps = makeDeps(f.fn);
    saveTokens(deps.storage, fresh);
    const body = await createSpotifyClient(deps).get("/me");
    expect(body).toEqual({ id: "me" });
    expect(f.calls.map((c) => c.url)).toEqual(["https://api.spotify.com/v1/me", "https://accounts.spotify.com/api/token", "https://api.spotify.com/v1/me"]);
    expect(new Headers(f.calls[2]?.init?.headers).get("Authorization")).toBe("Bearer acc-new");
  });

  it("갱신 뒤에도 401이면 저장 값을 지우고 다시 로그인하게 한다", async () => {
    const f = fakeFetch([json({}, 401), json(tokenBody()), json({}, 401)]);
    const deps = makeDeps(f.fn);
    saveTokens(deps.storage, fresh);
    await expect(createSpotifyClient(deps).get("/me")).rejects.toBeInstanceOf(SpotifyAuthError);
    expect(deps.storage.getItem(KEYS.tokens)).toBeNull();
    expect(f.calls).toHaveLength(3);
  });

  it("갱신이 거부되면 다시 로그인하게 한다", async () => {
    const f = fakeFetch([json({}, 401), json({}, 400)]);
    const deps = makeDeps(f.fn);
    saveTokens(deps.storage, fresh);
    await expect(createSpotifyClient(deps).get("/me")).rejects.toBeInstanceOf(SpotifyAuthError);
  });

  it("만료가 임박하면 먼저 갱신한다", async () => {
    const f = fakeFetch([json(tokenBody()), json({ ok: 1 })]);
    const deps = makeDeps(f.fn);
    saveTokens(deps.storage, { ...fresh, expiresAt: deps.now() + 1000 });
    await createSpotifyClient(deps).get("/me");
    expect(f.calls[0]?.url).toContain("accounts.spotify.com");
  });

  it("토큰이 없으면 네트워크 없이 로그인을 요구한다", async () => {
    const f = fakeFetch([]);
    await expect(createSpotifyClient(makeDeps(f.fn)).get("/me")).rejects.toBeInstanceOf(SpotifyAuthError);
    expect(f.calls).toHaveLength(0);
  });

  it("Spotify API 밖의 주소에는 토큰을 보내지 않는다", async () => {
    const f = fakeFetch([]);
    const deps = makeDeps(f.fn);
    saveTokens(deps.storage, fresh);
    await expect(createSpotifyClient(deps).get("https://evil.example/x")).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
});

describe("플레이리스트 응답 해석 (지어낸 데이터)", () => {
  it("items.total을 쓰고 tracks.total은 폴백, null 항목은 건너뛴다", () => {
    const r = parsePlaylistPage({
      items: [
        { id: "p1", name: "가짜 목록 A", owner: { id: "u1" }, items: { total: 12 } },
        { id: "p2", name: "가짜 목록 B", owner: { id: "u1" }, tracks: { total: 3 } },
        { id: "p3", name: "가짜 목록 C", owner: { id: "u2" } },
        null,
      ],
      next: "https://api.spotify.com/v1/me/playlists?offset=50",
    });
    expect(r.items.map((i) => i.total)).toEqual([12, 3, undefined]);
    expect(r.next).toContain("offset=50");
  });
});

describe("localStorage", () => {
  it("로그인·갱신 전 과정에서 localStorage를 건드리지 않는다", async () => {
    const touched: string[] = [];
    const spy = new Proxy({}, { get: (_t, p) => (touched.push(String(p)), () => null) });
    Object.defineProperty(globalThis, "localStorage", { value: spy, configurable: true });
    try {
      const f = fakeFetch([json(tokenBody({ refresh_token: "r" })), json(tokenBody())]);
      const deps = makeDeps(f.fn);
      const { state } = await startLogin(deps);
      await completeSpotifyLogin(deps, callbackEnv(`?code=a&state=${state}`).env);
      await refreshSpotify(deps, loadTokens(deps.storage)!);
      expect(touched).toEqual([]);
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });
});

describe("플레이리스트 커버", () => {
  it("허용한 이미지 서버의 https 주소만 받는다", () => {
    const ok = ["https://i.scdn.co/image/a", "https://mosaic.scdn.co/640/x", "https://image-cdn-ak.spotifycdn.com/i/b", "https://image-cdn-fa.spotifycdn.com/i/c"];
    expect(parseImages(ok.map((url) => ({ url, width: 300 })))).toHaveLength(4);
    const bad = [
      "http://i.scdn.co/image/a",
      "https://i.scdn.co.example.com/image/a",
      "https://evil.example.com/i.scdn.co/a",
      "https://user:pw@i.scdn.co/image/a",
      "https://i.scdn.co:8443/image/a",
      "https://xi.scdn.co/image/a",
      "not a url",
      "",
    ];
    expect(parseImages(bad.map((url) => ({ url })))).toEqual([]);
  });
  it("문자열이 아닌 값·배열이 아닌 images는 조용히 버린다", () => {
    expect(parseImages(undefined)).toEqual([]);
    expect(parseImages("https://i.scdn.co/a")).toEqual([]);
    expect(parseImages({ url: "https://i.scdn.co/a" })).toEqual([]);
    expect(parseImages([null, 5, "x", { url: 5 }, { url: null }, { width: 3 }, ["https://i.scdn.co/a"]])).toEqual([]);
  });
  it("너비가 null·숫자가 아니면 너비 없이 받는다", () => {
    expect(parseImages([{ url: "https://i.scdn.co/a", width: null }, { url: "https://i.scdn.co/b", width: "300" }, { url: "https://i.scdn.co/c", width: 0 }, { url: "https://i.scdn.co/d", width: 64 }])).toEqual([
      { url: "https://i.scdn.co/a" },
      { url: "https://i.scdn.co/b" },
      { url: "https://i.scdn.co/c" },
      { url: "https://i.scdn.co/d", width: 64 },
    ]);
  });
  it("목록 응답에서 images를 읽고, 0장이면 필드를 넣지 않는다", () => {
    const r = parsePlaylistPage({
      items: [
        { id: "a", name: "A", owner: { id: "me" }, images: [{ url: "https://i.scdn.co/a", width: null }, { url: "https://evil.example.com/b" }] },
        { id: "b", name: "B", owner: { id: "me" }, images: [] },
        { id: "c", name: "C", owner: { id: "me" }, images: null },
        { id: "d", name: "D", owner: { id: "me" }, images: [{ url: "http://i.scdn.co/x" }] },
      ],
    });
    expect(r.items[0]?.images).toEqual([{ url: "https://i.scdn.co/a" }]);
    for (const i of r.items.slice(1)) expect("images" in i).toBe(false);
  });
  it("pickCover: 너비가 px 이상인 것 중 가장 작은 것, 없으면 가장 큰 것", () => {
    const imgs = [{ url: "L", width: 640 }, { url: "M", width: 300 }, { url: "S", width: 60 }];
    expect(pickCover(imgs, 168)?.url).toBe("M");
    expect(pickCover(imgs, 288)?.url).toBe("M");
    expect(pickCover(imgs, 301)?.url).toBe("L");
    expect(pickCover(imgs, 50)?.url).toBe("S");
    expect(pickCover(imgs, 1000)?.url).toBe("L");
    expect(pickCover(imgs, Infinity)?.url).toBe("L");
  });
  it("pickCover: 너비를 모르면 첫 장, 비어 있으면 없음", () => {
    expect(pickCover([{ url: "A" }, { url: "B" }], 168)?.url).toBe("A");
    expect(pickCover([], 168)).toBeUndefined();
    expect(pickCover(undefined, 168)).toBeUndefined();
  });
});

describe("플레이리스트 읽기 실패 안내", () => {
  const generic = "플레이리스트를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.";

  it("403이면 등록 안내를 하고 저장된 토큰은 그대로 둔다", async () => {
    const f = fakeFetch([json({ error: { message: "secret detail" } }, 403)]);
    const deps = makeDeps(f.fn);
    const tokens = { accessToken: "acc-1", refreshToken: "ref-1", expiresAt: 10_000_000 };
    saveTokens(deps.storage, tokens);
    const err = await createSpotifyClient(deps).get("/me").then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(SpotifyApiError);
    const msg = playlistLoadErrorMessage(err);
    expect(msg).toBe("이 Spotify 계정은 아직 등록되지 않았을 수 있어요. 사이트 주인에게 등록을 요청해 주세요. (오류 403)");
    expect(msg).not.toContain("secret");
    expect(loadTokens(deps.storage)).toEqual(tokens);
  });

  it("429·500은 실제 번호를 붙인다", () => {
    expect(playlistLoadErrorMessage(new SpotifyApiError(429))).toBe(`${generic} (오류 429)`);
    expect(playlistLoadErrorMessage(new SpotifyApiError(500))).toBe(`${generic} (오류 500)`);
  });

  it("status 0이거나 네트워크 오류면 번호 없이 안내한다", () => {
    expect(playlistLoadErrorMessage(new SpotifyApiError(0))).toBe(generic);
    expect(playlistLoadErrorMessage(new TypeError("network"))).toBe(generic);
  });

  it("SpotifyRetryError는 연결 문제 안내를 한다", () => {
    expect(playlistLoadErrorMessage(new SpotifyRetryError())).toBe("일시적인 문제로 Spotify에 연결하지 못했어요. 로그인은 그대로예요. 잠시 뒤 다시 시도해 주세요.");
  });
});
