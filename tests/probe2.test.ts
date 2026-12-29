import { describe, expect, it } from "vitest";
import { fetchAllPlaylists } from "../scripts/probe/api.ts";
import { tokenRequest } from "../scripts/probe/auth.ts";
import { runMatch } from "../scripts/probe/match.ts";
import { runTopic } from "../scripts/probe/topic.ts";
import { runTransfer } from "../scripts/probe/transfer.ts";
import { basicAuthValue, envSecrets, parsePlaylistId, safeMessage } from "../scripts/probe/util.ts";
import { artVideo, mockFetch, ytItem } from "./helpers.ts";

describe("spotify 플레이리스트 목록", () => {
  it("모든 쪽을 읽고 이름·id·곡 수를 돌려준다", async () => {
    let n = 0;
    const { fn } = mockFetch([
      [
        "/me/playlists",
        () =>
          n++ === 0
            ? { items: [{ id: "a", name: "A", items: { total: 3 } }], next: "https://api.spotify.com/v1/me/playlists?offset=1&limit=50" }
            : { items: [{ id: "b", name: "B", tracks: { total: 7 } }, null], next: null },
      ],
    ]);
    expect(await fetchAllPlaylists(fn, "t")).toEqual([
      { id: "a", name: "A", total: 3 },
      { id: "b", name: "B", total: 7 },
    ]);
  });
  it("--playlist는 URL·URI·id 모두 받는다", () => {
    expect(parsePlaylistId("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc")).toBe("37i9dQZF1DXcBWIGoYBM5M");
    expect(parsePlaylistId("https://open.spotify.com/intl-ko/playlist/AbC123")).toBe("AbC123");
    expect(parsePlaylistId("spotify:playlist:AbC123")).toBe("AbC123");
    expect(parsePlaylistId("AbC123")).toBe("AbC123");
  });
});

describe("match.json", () => {
  const entries = [1, 2].map((i) => ({ item: { type: "track", name: `S${i}`, duration_ms: 200000, artists: [{ name: "Artist" }], album: { name: "Album" } } }));

  it("후보마다 제목·길이·설명을 남긴다", async () => {
    const v = artVideo({ id: "v1" });
    const { fn } = mockFetch([
      ["/items", () => ({ items: entries.slice(0, 1), next: null })],
      ["/search", () => ({ items: [{ id: { videoId: "v1" } }] })],
      ["/videos", () => ({ items: [ytItem(v)] })],
    ]);
    let saved = "";
    await runMatch({ fetch: fn, spotifyToken: "s", googleToken: "g", playlistId: "p", write: (_p, d) => (saved = d), log: () => {} });
    const ev = JSON.parse(saved).tracks[0].verdict.evaluations[0];
    expect(ev.title).toBe("Song");
    expect(ev.durationSec).toBe(200);
    expect(ev.description).toContain("Provided to YouTube by");
  });

  it("중간에 실패해도 파일을 쓰고(incomplete) 오류는 그대로 던진다", async () => {
    let searches = 0;
    const { fn } = mockFetch([
      ["/items", () => ({ items: entries, next: null })],
      ["/search", () => (searches++ === 0 ? { items: [] } : { status: 403, body: { error: { errors: [{ reason: "quotaExceeded" }] } } })],
    ]);
    let saved = "";
    await expect(
      runMatch({ fetch: fn, spotifyToken: "s", googleToken: "g", playlistId: "p", write: (_p, d) => (saved = d), log: () => {} }),
    ).rejects.toThrow(/quotaExceeded/);
    const file = JSON.parse(saved);
    expect(file.incomplete).toBe(true);
    expect(file.searches).toBe(2);
    expect(file.tracks).toHaveLength(1);
    expect(file.error).toContain("quotaExceeded");
  });

  it("transfer는 불완전한 파일을 거부한다", async () => {
    const { fn, calls } = mockFetch([]);
    const match = { createdAt: "x", incomplete: true, playlistId: "p", searches: 1, skipped: { local: 0, episode: 0, empty: 0 }, tracks: [] };
    await expect(runTransfer({ fetch: fn, googleToken: "t", yes: true, match, log: () => {} })).rejects.toThrow(/불완전/);
    expect(calls).toHaveLength(0);
  });
});

describe("topic", () => {
  it("전체 업로드 수와 음원 통과 개수를 출력한다", async () => {
    const good = artVideo({ id: "g" });
    const bad = artVideo({ id: "b", channelTitle: "x", description: "y" });
    const { fn } = mockFetch([
      ["/search", () => ({ items: [{ id: { channelId: "C1" }, snippet: { channelTitle: "Artist - Topic" } }] })],
      ["/channels", () => ({ items: [{ contentDetails: { relatedPlaylists: { uploads: "UP" } } }] })],
      [
        "/playlistItems",
        () => ({ pageInfo: { totalResults: 123 }, items: [{ snippet: { title: "g" }, contentDetails: { videoId: "g" } }, { snippet: { title: "b" }, contentDetails: { videoId: "b" } }] }),
      ],
      ["/videos", () => ({ items: [ytItem(good), ytItem(bad)] })],
    ]);
    const lines: string[] = [];
    const r = await runTopic({ fetch: fn, token: "t", artist: "Artist", log: (s) => lines.push(s) });
    expect(r).toMatchObject({ total: 123, read: 2, artTracks: 1 });
    expect(lines.join("\n")).toContain("123");
  });
});

describe("Spotify 토큰 요청", () => {
  const env = { SPOTIFY_CLIENT_ID: "myclientid", SPOTIFY_CLIENT_SECRET: "mysecretvalue", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret" };

  it("Basic 헤더로 보내고 본문에는 클라이언트 정보가 없다", async () => {
    const { fn, calls } = mockFetch([["accounts.spotify.com", () => ({ access_token: "a" })]]);
    await tokenRequest(fn, "spotify", { grant_type: "refresh_token", refresh_token: "r" }, env);
    const init = calls[0]?.init;
    expect((init?.headers as Record<string, string>).Authorization).toBe(basicAuthValue("myclientid", "mysecretvalue"));
    expect(String(init?.body)).not.toContain("client_secret");
    expect(String(init?.body)).not.toContain("mysecretvalue");
  });

  it("Google은 본문에 보낸다", async () => {
    const { fn, calls } = mockFetch([["oauth2.googleapis.com", () => ({ access_token: "a" })]]);
    await tokenRequest(fn, "google", { grant_type: "refresh_token", refresh_token: "r" }, env);
    expect(String(calls[0]?.init?.body)).toContain("client_secret=gsecret");
  });

  it("인코딩된 Basic 값이 오류 출력에 남지 않는다", () => {
    const basic = basicAuthValue("myclientid", "mysecretvalue");
    const msg = safeMessage(new Error(`failed with Authorization: ${basic}; raw ${basic.slice(6)}`), envSecrets(env));
    expect(msg).not.toContain(basic.slice(6));
    expect(msg).not.toContain("mysecretvalue");
  });
});
