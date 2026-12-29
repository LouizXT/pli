import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CSP_DIRECTIVES } from "../scripts/csp.ts";
import { createScreenLock, withTransferLock, type DocLike, type LockManagerLike } from "../src/transfer/locks.ts";
import { cleanTrack, createMemoryStore, RESULT_TTL_MS } from "../src/transfer/store.ts";
import { YouTubeError, classify, hasMarker, markerFor, parseVideoId, playlistTitle } from "../src/transfer/youtube.ts";
import { createGoogleSession, type GisLike } from "../src/web/google.ts";
import { parseEntry } from "../src/web/spotify-tracks.ts";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

describe("쓰기 함수는 하나", () => {
  it("playlistItems에 POST하는 코드는 add-audio.ts에만 있다", () => {
    const hits = sources("src").filter((f) => /\.post\(\s*["'`]\/?playlistItems/.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([join("src", "transfer", "add-audio.ts")]);
  });
  it("YouTube 클라이언트 인터페이스에는 곡을 넣는 함수가 없다", () => {
    const src = readFileSync("src/transfer/youtube.ts", "utf8");
    const iface = /export interface YouTube \{[\s\S]*?\n\}/.exec(src)?.[0] ?? "";
    expect(iface).toContain("search(");
    expect(iface).not.toMatch(/^\s+(add|insert)\w*\(/im);
  });
});

describe("youtube 도우미", () => {
  it("오류 분류", () => {
    expect(classify(403, "quotaExceeded")).toBe("quota");
    expect(classify(403, "rateLimitExceeded")).toBe("rate");
    expect(classify(409, "videoAlreadyInPlaylist")).toBe("duplicate");
    expect(classify(400, "manualSortRequired")).toBe("manual-sort");
    expect(classify(401, "youtubeSignupRequired")).toBe("no-channel");
    expect(classify(401, "authError")).toBe("auth");
    expect(classify(503, "")).toBe("server");
    expect(classify(403, "forbidden")).toBe("forbidden");
    expect(new YouTubeError("network", 0).outcomeUnknown).toBe(true);
    expect(new YouTubeError("rate", 403).outcomeUnknown).toBe(false);
  });
  it("링크에서 영상 id", () => {
    const id = "abcDEF12345";
    expect(parseVideoId(`https://www.youtube.com/watch?v=${id}&t=3`)).toBe(id);
    expect(parseVideoId(`https://music.youtube.com/watch?v=${id}`)).toBe(id);
    expect(parseVideoId(`https://youtu.be/${id}?si=x`)).toBe(id);
    expect(parseVideoId(id)).toBe(id);
    expect(parseVideoId("https://evil.example/watch?v=abcDEF12345")).toBeUndefined();
    expect(parseVideoId("https://notyoutube.com/watch?v=abcDEF12345")).toBeUndefined();
    expect(parseVideoId("javascript:alert(1)")).toBeUndefined();
    expect(parseVideoId("")).toBeUndefined();
  });
  it("설명란 표시와 제목", () => {
    expect(hasMarker(`${markerFor("abc")}`, "abc")).toBe(true);
    expect(hasMarker("PLI:abcd", "abc")).toBe(false);
    expect(playlistTitle("a<b>")).toBe("ab");
    expect(playlistTitle("x".repeat(300))).toHaveLength(150);
    expect(playlistTitle("<>")).toBe("PLI");
  });
});

describe("저장소 검증", () => {
  it("허용하지 않은 이름은 버린다", () => {
    const r = cleanTrack({ playlistId: "p", trackId: "t", status: "added", updatedAt: 1, title: "Secret", artist: "X", token: "tok" });
    expect(r).toEqual({ playlistId: "p", trackId: "t", status: "added", updatedAt: 1 });
    expect(cleanTrack({ playlistId: "p", trackId: "t", status: "weird", updatedAt: 1 })).toBeUndefined();
  });
  it("결과는 30일 뒤 지워진다", async () => {
    const s = createMemoryStore();
    await s.putResult({ trackId: "t", outcome: "matched", videoId: "v", rules: 1, at: 1000 });
    expect(await s.getResult("t", 1000 + RESULT_TTL_MS)).toBeDefined();
    expect(await s.getResult("t", 1001 + RESULT_TTL_MS)).toBeUndefined();
  });
  it("작업을 지워도 곡→영상 결과는 남고, 모두 삭제하면 다 지워진다", async () => {
    const s = createMemoryStore();
    await s.putJob({ playlistId: "p", channelId: "c", order: ["t"], createdAt: 1, updatedAt: 1 });
    await s.putTracks([{ playlistId: "p", trackId: "t", status: "added", updatedAt: 1 }]);
    await s.putResult({ trackId: "t", outcome: "matched", videoId: "v", rules: 1, at: 1 });
    await s.deleteJob("p");
    expect(await s.listTracks("p")).toEqual([]);
    expect(await s.getResult("t", 2)).toBeDefined();
    await s.clearAll();
    expect(JSON.parse(s.dump())).toEqual({ jobs: [], tracks: [], results: [] });
  });
});

describe("잠금", () => {
  it("다른 탭이 쥐고 있으면 busy, 아니면 실행하고 놓는다", async () => {
    let held = false;
    const locks: LockManagerLike = {
      async request(_n, _o, cb) {
        return cb(held ? null : {}) as never;
      },
    };
    const ran: number[] = [];
    expect(await withTransferLock(locks, async () => ran.push(1))).toMatchObject({ status: "ran" });
    held = true;
    expect(await withTransferLock(locks, async () => ran.push(2))).toEqual({ status: "busy" });
    expect(ran).toEqual([1]);
  });
  it("Web Locks가 없으면 unsupported로 알리고 실행한다", async () => {
    expect(await withTransferLock(undefined, async () => 7)).toEqual({ status: "unsupported", value: 7 });
  });
  it("화면 켜 두기: 지원 안 하면 false, 다시 보이면 다시 얻는다", async () => {
    const listeners: (() => void)[] = [];
    const doc: DocLike = {
      visibilityState: "visible",
      addEventListener: (_t, cb) => void listeners.push(cb),
      removeEventListener: (_t, cb) => void listeners.splice(listeners.indexOf(cb), 1),
    };
    const none = createScreenLock(undefined, doc);
    expect(await none.acquire()).toBe(false);
    await none.release();
    let requests = 0;
    const lock = createScreenLock({ request: async () => (requests++, { release: async () => {} }) }, doc);
    expect(await lock.acquire()).toBe(true);
    listeners.forEach((l) => l());
    expect(requests).toBe(2);
    await lock.release();
    expect(listeners).toHaveLength(0);
    const denied = createScreenLock({ request: async () => Promise.reject(new Error("battery")) }, doc);
    expect(await denied.acquire()).toBe(false);
    await denied.release();
  });
});

describe("Spotify 곡 항목", () => {
  const entry = (over: Record<string, unknown> = {}) => ({ item: { id: "s1", type: "track", name: "Song", duration_ms: 1000, artists: [{ name: "A" }], album: { name: "Al" } }, ...over });
  it("item을 읽고 폐기 예정인 track은 폴백", () => {
    expect(parseEntry(entry()).track).toEqual({ id: "s1", title: "Song", artists: ["A"], album: "Al", durationMs: 1000 });
    expect(parseEntry({ track: entry().item }).track?.id).toBe("s1");
  });
  it("로컬 파일·에피소드·id 없음은 건너뛴다", () => {
    expect(parseEntry(entry({ is_local: true })).skip).toBe("local");
    expect(parseEntry({ item: { type: "episode" } }).skip).toBe("episode");
    expect(parseEntry({ item: { type: "track", name: "x", duration_ms: 1, artists: [{ name: "A" }] } }).skip).toBe("empty");
    expect(parseEntry(null).skip).toBe("empty");
  });
});

describe("연결 설정", () => {
  it("CSP connect-src에 YouTube Data API가 있다", () => {
    expect(CSP_DIRECTIVES["connect-src"]).toContain("https://www.googleapis.com");
  });
  it("Google 세션은 유효한 토큰만 꺼내 준다", () => {
    let now = 0;
    let cb: Parameters<GisLike["initTokenClient"]>[0]["callback"] = () => {};
    const gis: GisLike = {
      initTokenClient: (c) => {
        cb = c.callback;
        return { requestAccessToken: () => cb({ access_token: "tok", expires_in: 10, scope: c.scope }) };
      },
      hasGrantedAllScopes: () => true,
      revoke: (_t, d) => d(),
    };
    const s = createGoogleSession({ clientId: "id", gis, now: () => now });
    expect(s.accessToken()).toBeUndefined();
    void s.request();
    expect(s.accessToken()).toBe("tok");
    now = 11_000;
    expect(s.accessToken()).toBeUndefined();
  });
});
