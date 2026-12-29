import { describe, expect, it } from "vitest";
import { addToPlaylist, fetchPlaylistTracks, parsePlaylistEntry } from "../scripts/probe/api.ts";
import { runMatch } from "../scripts/probe/match.ts";
import { runTransfer } from "../scripts/probe/transfer.ts";
import { ApiError, clampLimit, httpJson, redact, safeMessage } from "../scripts/probe/util.ts";
import type { MatchFile } from "../scripts/probe/match.ts";
import { artVideo, mockFetch, track, ytItem } from "./helpers.ts";

const matchFile = (ids: string[]): MatchFile => ({
  createdAt: "x",
  playlistId: "p",
  searches: ids.length,
  skipped: { local: 0, episode: 0, empty: 0 },
  tracks: ids.map((id) => ({ ...track, verdict: { status: "matched", videoId: id, reviewIds: [], officialOnly: false, evaluations: [] } })),
});

describe("transfer", () => {
  const silent = () => {};

  it("--yes 없으면 쓰기 호출 없이 목록만 보여 준다", async () => {
    const { fn, calls } = mockFetch([]);
    const r = await runTransfer({ fetch: fn, googleToken: "tok", yes: false, match: matchFile(["a"]), log: silent });
    expect(calls).toHaveLength(0);
    expect(r.planned).toEqual(["a"]);
    expect(r.added).toEqual([]);
  });

  it("추가 직전에 1차 문을 다시 확인하고, 이제 음원이 아니면 넣지 않는다", async () => {
    const bad = artVideo({ id: "a", channelTitle: "user", description: "swapped" });
    const { fn, calls } = mockFetch([["/videos", () => ({ items: [ytItem(bad)] })]]);
    const r = await runTransfer({ fetch: fn, googleToken: "tok", yes: true, match: matchFile(["a"]), log: silent });
    expect(r.added).toEqual([]);
    expect(r.rejected[0]?.videoId).toBe("a");
    expect(calls.some((c) => c.init?.method === "POST")).toBe(false);
  });

  it("영상이 조회되지 않아도(삭제 등) 넣지 않는다", async () => {
    const { fn, calls } = mockFetch([["/videos", () => ({ items: [] })]]);
    const r = await runTransfer({ fetch: fn, googleToken: "tok", yes: true, match: matchFile(["gone"]), log: silent });
    expect(r.added).toEqual([]);
    expect(calls.some((c) => c.init?.method === "POST")).toBe(false);
  });

  it("음원이 확인되면 비공개 플리를 만들고 추가", async () => {
    const good = artVideo({ id: "a" });
    const { fn, calls } = mockFetch([
      ["/videos", () => ({ items: [ytItem(good)] })],
      ["/playlists?", () => ({ id: "PL1" })],
      ["/playlistItems", () => ({ id: "i" })],
    ]);
    const r = await runTransfer({ fetch: fn, googleToken: "tok", yes: true, match: matchFile(["a"]), log: silent });
    expect(r.added).toEqual(["a"]);
    const create = calls.find((c) => c.url.includes("/playlists?"));
    expect(JSON.parse(String(create?.init?.body)).status.privacyStatus).toBe("private");
  });
});

describe("--limit", () => {
  it("상한 20", () => {
    expect(clampLimit("100")).toBe(20);
    expect(clampLimit("5")).toBe(5);
    expect(clampLimit(undefined)).toBe(10);
    expect(clampLimit("abc")).toBe(10);
    expect(clampLimit("0")).toBe(10);
  });

  it("match는 곡이 많아도 최대 20곡·검색 20회", async () => {
    const entries = Array.from({ length: 50 }, (_, i) => ({
      is_local: false,
      item: { type: "track", name: `S${i}`, duration_ms: 200000, artists: [{ name: "Artist" }], album: { name: "Album" } },
    }));
    const { fn, calls } = mockFetch([
      ["/playlists/", () => ({ items: entries, next: null })],
      ["/search", () => ({ items: [] })],
    ]);
    const out = await runMatch({ fetch: fn, spotifyToken: "s", googleToken: "g", playlistId: "p", limit: "999", write: () => {}, log: () => {} });
    expect(out.tracks).toHaveLength(20);
    expect(out.searches).toBe(20);
    expect(calls.filter((c) => c.url.includes("/search"))).toHaveLength(20);
    expect(calls.some((c) => c.url.includes("/items"))).toBe(true);
  });
});

describe("Spotify 항목", () => {
  it("로컬·에피소드·null은 건너뛰고 센다", async () => {
    const good = { is_local: false, item: { type: "track", name: "S", duration_ms: 1000, artists: [{ name: "A" }] } };
    const { fn } = mockFetch([
      [
        "/items",
        () => ({
          items: [good, { is_local: true, item: { type: "track", name: "L", is_local: true } }, { item: { type: "episode", name: "E" } }, { item: null }, null],
          next: null,
        }),
      ],
    ]);
    const r = await fetchPlaylistTracks(fn, "t", "pid", 20);
    expect(r.tracks).toHaveLength(1);
    expect(r.skipped).toEqual({ local: 1, episode: 1, empty: 2 });
  });

  it("예전 이름 track도 읽는다", () => {
    expect(parsePlaylistEntry({ track: { type: "track", name: "S", duration_ms: 1, artists: [{ name: "A" }] } }).track?.title).toBe("S");
  });
});

describe("오류 출력에 비밀이 없다", () => {
  it("API 오류 본문에 토큰이 있어도 메시지에 나오지 않는다", async () => {
    const secret = "ya29.SUPERSECRETTOKEN";
    const { fn } = mockFetch([["/x", () => ({ status: 401, body: { error: { message: `bad Bearer ${secret}`, status: "UNAUTHENTICATED" } } })]]);
    const err = await httpJson(fn, "https://example.test/x?key=AIzaSyABCDEFGHIJKLMNOPQRSTUV", { headers: { Authorization: `Bearer ${secret}` } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const msg = safeMessage(err, [secret]);
    expect(msg).not.toContain(secret);
    expect(msg).not.toContain("AIza");
    expect(msg).toContain("401");
  });

  it("네트워크 오류 메시지에도 URL·토큰이 없다", async () => {
    const fn = (async () => {
      throw new Error("connect failed https://x.test/?access_token=SECRETVALUE");
    }) as typeof fetch;
    const err = await addToPlaylist(fn, "SECRETVALUE", "p", "v").catch((e: unknown) => e);
    expect(safeMessage(err, ["SECRETVALUE"])).not.toContain("SECRETVALUE");
  });

  it("redact는 알려진 비밀과 패턴을 지운다", () => {
    const s = redact("Bearer abc.def client_secret=xyz refresh_token=qq mysecretvalue", ["mysecretvalue"]);
    expect(s).not.toMatch(/abc\.def|xyz|qq|mysecretvalue/);
  });
});
