import { describe, expect, it } from "vitest";
import { KEYS } from "../src/web/store.ts";
import { createSpotifyClient, type GetOptions, type SpotifyClient } from "../src/web/spotify-api.ts";
import { createSpotifySource } from "../src/web/spotify-tracks.ts";
import { laterQuery, songLang, topicQuery } from "../src/core/names.ts";
import { fakeFetch, json, makeDeps } from "./web-helpers.ts";

// 지어낸 곡. 같은 곡을 언어별 이름으로 돌려주는 가짜 Spotify
type Names = { title: string; album: string; artists: [string, string][]; isrc?: string };
const NAMES: Record<string, Names> = {
  en: { title: "Moonlit Harbor", album: "Tides", artists: [["a1", "Aster Vale"], ["a2", "Lyra Nova"]], isrc: "KRABC2400001" },
  ko: { title: "달빛 항구", album: "물결", artists: [["a1", "아스터 베일"], ["a2", "리라 노바"]], isrc: "KRABC2400001" },
  ja: { title: "月明かりの港", album: "潮", artists: [["a1", "アスター・ヴェイル"], ["a2", "リラ・ノヴァ"]], isrc: "KRABC2400001" },
};
const entry = (n: Names, id = "s1") => ({
  item: { id, type: "track", name: n.title, duration_ms: 200_000, artists: n.artists.map(([i, name]) => ({ id: i, name })), album: { name: n.album }, external_ids: n.isrc ? { isrc: n.isrc } : {} },
});

function fakeClient(opts: { failLang?: string[]; defaultLang?: string } = {}) {
  const seen: (string | undefined)[] = [];
  const client: SpotifyClient = {
    async get(_path: string, o?: GetOptions) {
      seen.push(o?.acceptLanguage);
      const lang = o?.acceptLanguage ?? opts.defaultLang ?? "en";
      if (opts.failLang?.includes(lang) && o?.acceptLanguage) throw new TypeError("network");
      return { items: [entry(NAMES[lang] as Names), { item: null }] };
    },
  };
  return { client, seen };
}

describe("Spotify 여러 언어 이름", () => {
  it("en·ko·ja로 읽어 곡 id 기준으로 합친다(제목·앨범은 별칭, 가수는 가수 id별)", async () => {
    const { client, seen } = fakeClient({ defaultLang: "ko" });
    const { tracks, skipped } = await createSpotifySource(client).tracks("pl");
    expect(seen).toEqual([undefined, "en", "ko", "ja"]);
    expect(skipped).toBe(1); // 빈 항목 수는 기본 읽기의 값
    const t = tracks[0];
    expect(t).toMatchObject({ id: "s1", title: "달빛 항구", artists: ["아스터 베일", "리라 노바"], album: "물결", isrc: "KRABC2400001" });
    expect(t?.titleAliases).toEqual(["Moonlit Harbor", "月明かりの港"]);
    expect(t?.albumAliases).toEqual(["Tides", "潮"]);
    expect(t?.artistAliases).toEqual([["Aster Vale", "アスター・ヴェイル"], ["Lyra Nova", "リラ・ノヴァ"]]);
    expect(t?.names?.en).toEqual({ title: "Moonlit Harbor", artist: "Aster Vale" });
    expect(t?.names?.ja).toEqual({ title: "月明かりの港", artist: "アスター・ヴェイル" });
  });

  it("한 언어가 실패해도 나머지로 계속한다. 모두 실패해도 기본 이름으로 읽는다", async () => {
    const some = await createSpotifySource(fakeClient({ failLang: ["ja"] }).client).tracks("pl");
    expect(some.tracks[0]?.titleAliases).toEqual(["달빛 항구"]); // en(기본)과 같은 이름은 별칭이 아니다
    expect(some.tracks[0]?.names?.ja).toBeUndefined();
    expect(some.tracks[0]?.names?.ko).toBeDefined();
    const none = await createSpotifySource(fakeClient({ failLang: ["en", "ko", "ja"] }).client).tracks("pl");
    expect(none.tracks).toHaveLength(1);
    expect(none.tracks[0]?.titleAliases).toBeUndefined();
    expect(none.tracks[0]?.names).toBeUndefined();
  });

  it("max를 지켜 일부만 읽어도 합친다", async () => {
    const { tracks } = await createSpotifySource(fakeClient().client).tracks("pl", 1);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.titleAliases).toContain("달빛 항구");
  });
});

describe("Accept-Language 헤더", () => {
  it("값은 en·ko·ja뿐이고 CORS 안전 목록 조건(영숫자와 공백 *,-.;=, 128자 이하)을 지킨다", async () => {
    const f = fakeFetch([json({ items: [] }), json({ items: [] }), json({ items: [] }), json({ items: [] })]);
    const deps = makeDeps(f.fn);
    deps.storage.setItem(KEYS.tokens, JSON.stringify({ accessToken: "a", refreshToken: "r", expiresAt: 10_000_000 }));
    const client = createSpotifyClient(deps);
    for (const lang of ["en", "ko", "ja"]) await client.get("/me", { acceptLanguage: lang });
    await client.get("/me");
    const langs = f.calls.map((c) => (c.init?.headers as Record<string, string> | undefined)?.["Accept-Language"]);
    expect(langs).toEqual(["en", "ko", "ja", undefined]);
    for (const l of langs) if (l) expect(l).toMatch(/^[0-9A-Za-z *,\-.;=]{1,128}$/);
    // Authorization 외에 사전 요청을 더 일으킬 헤더는 없다
    const names = Object.keys((f.calls[0]?.init?.headers ?? {}) as object).map((k) => k.toLowerCase());
    expect(names.sort()).toEqual(["accept-language", "authorization"]);
  });

  it("모든 요청에 cache: no-store (언어만 다른 같은 URL이 캐시로 섞이지 않게)", async () => {
    const f = fakeFetch([json({}), json({})]);
    const deps = makeDeps(f.fn);
    deps.storage.setItem(KEYS.tokens, JSON.stringify({ accessToken: "a", refreshToken: "r", expiresAt: 10_000_000 }));
    const client = createSpotifyClient(deps);
    await client.get("/me", { acceptLanguage: "ko" });
    await client.get("/me");
    expect(f.calls.map((c) => c.init?.cache)).toEqual(["no-store", "no-store"]);
  });

  it("안전하지 않은 값은 붙이지 않는다", async () => {
    const f = fakeFetch([json({})]);
    const deps = makeDeps(f.fn);
    deps.storage.setItem(KEYS.tokens, JSON.stringify({ accessToken: "a", refreshToken: "r", expiresAt: 10_000_000 }));
    await createSpotifyClient(deps).get("/me", { acceptLanguage: "ko\r\nX-Evil: 1" });
    expect((f.calls[0]?.init?.headers as Record<string, string>)["Accept-Language"]).toBeUndefined();
  });
});

describe("검색어", () => {
  const base = { title: "달빛 항구", artists: ["아스터 베일"], durationMs: 1 };
  it("곡의 언어: ISRC 앞 두 글자 → 제목 글자 → en", () => {
    expect(songLang({ title: "Song", isrc: "KRABC2400001" })).toBe("ko");
    expect(songLang({ title: "Song", isrc: "JPABC2400001" })).toBe("ja");
    expect(songLang({ title: "달빛", isrc: "USABC2400001" })).toBe("ko");
    expect(songLang({ title: "月明かり" })).toBe("ja");
    expect(songLang({ title: "Moonlit" })).toBe("en");
  });
  it("나중 검색어: 가수 채널 안(곡 언어 제목만) / 다른 언어 이름 + topic / 첫 검색어 + topic / ISRC", () => {
    const names = { en: { title: "Moonlit Harbor", artist: "Aster Vale" }, ko: { title: "달빛 항구", artist: "아스터 베일" } };
    const t = { ...base, isrc: "KRABC2400001", names };
    expect(laterQuery(t, "search_channel")).toBe("달빛 항구");
    expect(laterQuery(t, "search_alias")).toBe("Moonlit Harbor Aster Vale topic");
    expect(laterQuery(t, "artist_channel")).toBe("아스터 베일 topic");
    expect(laterQuery(t, "search")).toBe("달빛 항구 아스터 베일");
    expect(topicQuery(t)).toBe("달빛 항구 아스터 베일 topic");
    expect(laterQuery(t, "search_isrc")).toBe("KRABC2400001");
    expect(laterQuery({ ...base }, "search_alias")).toBeUndefined();
    expect(laterQuery({ ...base }, "search_isrc")).toBeUndefined();
    expect(laterQuery({ ...base, isrc: "not-an-isrc" }, "search_isrc")).toBeUndefined();
  });
});
