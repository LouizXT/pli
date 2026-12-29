import { createServer } from "node:net";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeAuthError, login } from "../scripts/probe/auth.ts";
import { runSpotify } from "../scripts/probe/spotify.ts";
import { envFor, missingEnv } from "../scripts/probe/util.ts";
import { mockFetch } from "./helpers.ts";

describe("명령별 필요한 환경 변수", () => {
  it("spotify는 SPOTIFY만, topic/transfer는 GOOGLE만, match는 넷 다", () => {
    expect(envFor("spotify")).toEqual(["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"]);
    expect(envFor("topic")).toEqual(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
    expect(envFor("transfer")).toEqual(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
    expect(envFor("match")).toHaveLength(4);
  });
  it("login은 공급자별, 생략하면 둘 다", () => {
    expect(envFor("login", "spotify")).toEqual(["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"]);
    expect(envFor("login", "google")).toEqual(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
    expect(envFor("login")).toHaveLength(4);
  });
  it("Spotify 키만 있으면 spotify 명령은 통과, match는 Google 값을 지목", () => {
    const env = { SPOTIFY_CLIENT_ID: "a", SPOTIFY_CLIENT_SECRET: "b" };
    expect(missingEnv(envFor("spotify"), env)).toEqual([]);
    expect(missingEnv(envFor("match"), env)).toEqual(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
  });
});

describe("describeAuthError", () => {
  it("짧게 줄이고 특수문자를 없앤다", () => {
    expect(describeAuthError("access_denied")).toBe("access_denied");
    expect(describeAuthError("<script>x</script>".repeat(20)).length).toBeLessThanOrEqual(60);
    expect(describeAuthError("<>")).toBe("알 수 없는 오류");
  });
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

describe("login spotify (로컬 서버 127.0.0.1, 빈 포트)", () => {
  it("Spotify URL만 출력하고, error 사유를 보여 주고, 끝나면 종료하며 Google 토큰을 보존", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pli-login-"));
    const tokensPath = join(dir, "tokens.json");
    writeFileSync(tokensPath, JSON.stringify({ google: { access_token: "G", refresh_token: "GR", expires_at: 1 } }));
    const { fn } = mockFetch([["accounts.spotify.com", () => ({ access_token: "SA", refresh_token: "SR", expires_in: 3600 })]]);
    const lines: string[] = [];
    const port = await freePort();
    const done = login(fn, ["spotify"], { SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csec" }, { tokensPath, port, log: (s) => lines.push(s) });
    await new Promise((r) => setTimeout(r, 150));
    const out = lines.join("\n");
    expect(out).toContain("[spotify]");
    expect(out).not.toContain("[google]");
    expect(out).not.toContain("code_challenge"); // Spotify는 Authorization Code(Basic) 흐름
    const state = /state=([\w-]+)/.exec(out)?.[1] ?? "";
    expect(state).not.toBe("");

    const denied = await fetch(`http://127.0.0.1:${port}/callback/spotify?state=${state}&error=access_denied`);
    expect(denied.status).toBe(400);
    expect(lines.join("\n")).toContain("access_denied");
    expect(lines.join("\n")).not.toContain("code 없음");

    const bad = await fetch(`http://127.0.0.1:${port}/callback/spotify?state=wrong&error=access_denied`);
    expect(bad.status).toBe(400);
    expect(lines.join("\n")).toContain("state 불일치");

    const ok = await fetch(`http://127.0.0.1:${port}/callback/spotify?state=${state}&code=abc`);
    expect(ok.status).toBe(200);
    await done; // Spotify 하나만 요청했으므로 여기서 끝난다
    const saved = JSON.parse(readFileSync(tokensPath, "utf8"));
    expect(saved.spotify.access_token).toBe("SA");
    expect(saved.google.access_token).toBe("G");
    expect(saved.google.refresh_token).toBe("GR");
  });
});

describe("spotify --playlist", () => {
  it("첫 곡들의 제목·가수·앨범·길이와 건너뜀 개수를 출력 (limit 상한 20)", async () => {
    const entries = [
      ...Array.from({ length: 30 }, (_, i) => ({
        item: { type: "track", name: `S${i}`, duration_ms: 185000, artists: [{ name: "A" }, { name: "B" }], album: { name: "Alb" } },
      })),
      { is_local: true, item: { type: "track", is_local: true } },
    ];
    const { fn, calls } = mockFetch([
      ["/me/playlists", () => ({ items: [{ id: "P1", name: "내 플리", items: { total: 31 } }], next: null })],
      ["/me/tracks", () => ({ total: 42, items: [] })],
      ["/playlists/P1/items", () => ({ items: entries, next: null })],
    ]);
    const lines: string[] = [];
    await runSpotify({ fetch: fn, token: "t", playlist: "https://open.spotify.com/playlist/P1?si=x", limit: "99", log: (s) => lines.push(s) });
    const out = lines.join("\n");
    expect(out).toContain("P1  31곡  내 플리");
    expect(out).toContain("좋아요 곡 42개");
    expect(out).toContain("S0 | A, B | Alb | 3:05");
    expect(out).toContain("첫 20곡");
    expect(out).not.toContain("S20 ");
    expect(out).toContain("건너뜀: 로컬");
    expect(calls.every((c) => !c.url.includes("googleapis"))).toBe(true);
  });

  it("--playlist 없으면 곡 목록은 읽지 않는다", async () => {
    const { fn, calls } = mockFetch([
      ["/me/playlists", () => ({ items: [], next: null })],
      ["/me/tracks", () => ({ total: 0, items: [] })],
    ]);
    await runSpotify({ fetch: fn, token: "t", log: () => {} });
    expect(calls.some((c) => c.url.includes("/items"))).toBe(false);
  });
});
