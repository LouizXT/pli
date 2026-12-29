import type { VideoInfo } from "../src/core/art-track.ts";
import type { EngineDeps, SpotifySource } from "../src/transfer/engine.ts";
import { createMemoryStore } from "../src/transfer/store.ts";
import type { SourceItem } from "../src/transfer/types.ts";
import { YouTubeError, createYouTube, createYtHttp } from "../src/transfer/youtube.ts";
import { artDesc, artVideo } from "./helpers.ts";

/** 지어낸 곡 */
export const song = (n: number, over: Partial<SourceItem> = {}): SourceItem => ({
  id: `t${n}`,
  title: `Moonlit Harbor ${n}`,
  artists: ["Aster Vale"],
  album: `Tides ${n}`,
  durationMs: 200_000,
  ...over,
});

/** 그 곡의 진짜 음원 영상 */
export const artFor = (t: SourceItem, id = `a${t.id}`): VideoInfo =>
  artVideo({
    id,
    title: t.title,
    channelTitle: "Aster Vale - Topic",
    channelId: "UCasterTopic",
    description: artDesc(t.title, t.artists[0] ?? "", t.album ?? ""),
    durationSec: t.durationMs / 1000,
  });

/** 한글 이름이 기본이고 영어·한글 별칭을 가진 곡(ISRC는 KR). 지어낸 곡. */
export const koSong = (n: number, over: Partial<SourceItem> = {}): SourceItem => ({
  id: `k${n}`,
  title: `달빛 항구 ${n}`,
  artists: ["아스터 베일"],
  album: `물결 ${n}`,
  durationMs: 200_000,
  isrc: `KRABC240000${n}`.slice(0, 12),
  titleAliases: [`Moonlit Harbor ${n}`],
  albumAliases: [`Tides ${n}`],
  artistAliases: [["Aster Vale"]],
  names: { en: { title: `Moonlit Harbor ${n}`, artist: "Aster Vale" }, ko: { title: `달빛 항구 ${n}`, artist: "아스터 베일" } },
  ...over,
});
/** 첫 검색어: 곡의 언어 이름 + 가수 + topic */
export const koQuery = (n: number) => `달빛 항구 ${n} 아스터 베일 topic`;
/** 다른 언어(영어) 이름으로 하는 나중 검색어(검색어 뒤에 topic이 붙는다) */
export const enQuery = (n: number) => `Moonlit Harbor ${n} Aster Vale topic`;

/** 그 곡의 영어 이름 음원(Topic 채널) */
export const enAudio = (n: number, over: Partial<VideoInfo> = {}): VideoInfo =>
  artVideo({
    id: `ea${n}`,
    title: `Moonlit Harbor ${n}`,
    channelTitle: "Aster Vale - Topic",
    channelId: "UCasterTopic",
    description: artDesc(`Moonlit Harbor ${n}`, "Aster Vale", `Tides ${n}`),
    durationSec: 200,
    ...over,
  });

/** 제목·길이가 같지만 음원이 아닌 영상들 */
export function impostors(t: SourceItem): VideoInfo[] {
  const same = { title: t.title, durationSec: t.durationMs / 1000 };
  return [
    // 리듬게임 플레이 영상
    artVideo({ ...same, id: `game-${t.id}`, channelTitle: "Beat Player", categoryId: "20", description: `Playing ${t.title} on hard mode` }),
    // 뮤직비디오
    artVideo({ ...same, id: `mv-${t.id}`, channelTitle: "Aster Vale", categoryId: "10", description: `Official music video for ${t.title}` }),
    // 가사 영상
    artVideo({ ...same, id: `lyric-${t.id}`, channelTitle: "Lyric Channel", categoryId: "10", description: `${t.title} (Lyric Video)` }),
    // 개인 업로드: 채널 이름과 카테고리는 맞지만 자동 생성 설명이 없다
    artVideo({ ...same, id: `own-${t.id}`, channelTitle: "Aster Vale - Topic", categoryId: "10", description: `my upload of ${t.title}` }),
  ];
}

export interface FakeOptions {
  channelId?: string | null;
  /** 이 횟수 뒤의 검색은 한도 초과(403 quotaExceeded) */
  searchQuota?: number;
  /** 이 횟수 뒤의 insert는 전체 한도 초과 */
  insertQuota?: number;
  /** insert n번째(1부터)에 일어날 일 */
  insertFault?: (n: number) => "lost" | "5xx-applied" | "5xx-not-applied" | "rate" | "manual-sort" | undefined;
  /** 이미 있는 내 플레이리스트 */
  playlists?: { id: string; description: string; title?: string; videoIds?: string[] }[];
  /** playlistItems DELETE n번째(1부터)에 일어날 일. lost: 지워졌지만 응답을 못 받음, 5xx-not-applied: 지워지지 않았는데 5xx, 404: 이미 없음 */
  deleteFault?: (n: number) => "lost" | "5xx-applied" | "5xx-not-applied" | "rate" | "quota" | "404" | undefined;
  /** playlists.insert n번째(1부터)에 일어날 일. lost: 만들어졌지만 응답을 못 받음 */
  createFault?: (n: number) => "lost" | "5xx-applied" | "5xx-not-applied" | undefined;
  /** 새로 만든 플레이리스트가 목록 조회에 처음 몇 번은 안 보이는 지연 */
  hideNewPlaylistReads?: number;
  /** 채널 id → 업로드 목록. status가 있으면 그 오류로 거절 */
  uploads?: Record<string, { status?: number; items: { videoId: string; title: string }[] }>;
  /** 채널 찾기(search.list type=channel) 결과: 검색어 → 채널 */
  channelSearch?: Record<string, { channelId: string; title: string }[]>;
  /** 모든 요청을 이 오류로 거절(경로 접두사 → 응답) */
  failPath?: Record<string, { status: number; reason: string; details?: string }>;
}

export interface Post {
  path: string;
  body: unknown;
}

/** 가짜 YouTube 서버(fetch). 진짜 네트워크는 쓰지 않는다. */
export function fakeYouTube(videos: VideoInfo[], searchMap: Record<string, string[]>, opts: FakeOptions = {}) {
  const calls: { method: string; path: string; params: URLSearchParams }[] = [];
  const searchQueries: string[] = [];
  const channelQueries: string[] = [];
  const posts: Post[] = [];
  const lists = new Map<string, { description: string; videoIds: string[]; title?: string; hiddenUntil?: number; ids?: string[] }>();
  const deletedItems: string[] = [];
  let deletes = 0;
  /** 항목 id: 처음 보인 순서대로 매기고, 넣고 지워도 바뀌지 않는다(테스트가 videoIds를 직접 바꿔도 길이가 다르면 새로 매긴다) */
  let itemSeq = 0;
  const itemIdsOf = (l: { videoIds: string[]; ids?: string[] }): string[] => {
    if (!l.ids || l.ids.length !== l.videoIds.length) l.ids = l.videoIds.map((v) => `it:${v}#${++itemSeq}`);
    return l.ids;
  };
  let listReads = 0;
  let creates = 0;
  for (const p of opts.playlists ?? []) lists.set(p.id, { description: p.description, videoIds: [...(p.videoIds ?? [])], ...(p.title !== undefined ? { title: p.title } : {}) });
  let searches = 0;
  let inserts = 0;
  const err = (status: number, reason: string, details?: string) =>
    new Response(JSON.stringify({ error: { code: status, errors: [{ reason }], ...(details ? { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: details }] } : {}) } }), { status });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  const fetchFn = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname.replace("/youtube/v3/", "");
    const method = init?.method ?? "GET";
    calls.push({ method, path, params: url.searchParams });
    if (method === "POST") posts.push({ path, body: JSON.parse(String(init?.body)) });
    const failing = opts.failPath?.[path];
    if (failing) return err(failing.status, failing.reason, failing.details);
    if (path === "search") {
      searches++;
      searchQueries.push(url.searchParams.get("q") ?? "");
      if (opts.searchQuota !== undefined && searches > opts.searchQuota) return err(403, "quotaExceeded");
      if (url.searchParams.get("type") === "channel") {
        channelQueries.push(url.searchParams.get("q") ?? "");
        return ok({ items: (opts.channelSearch?.[url.searchParams.get("q") ?? ""] ?? []).map((c) => ({ id: { channelId: c.channelId }, snippet: { channelTitle: c.title } })) });
      }
      return ok({ items: (searchMap[url.searchParams.get("q") ?? ""] ?? []).map((id) => ({ id: { videoId: id } })) });
    }
    if (path === "videos") {
      const ids = (url.searchParams.get("id") ?? "").split(",");
      return ok({
        items: videos
          .filter((v) => ids.includes(v.id))
          .map((v) => ({
            id: v.id,
            snippet: { title: v.title, channelTitle: v.channelTitle, channelId: v.channelId, description: v.description, categoryId: v.categoryId },
            contentDetails: { duration: `PT${v.durationSec ?? 0}S`, ...(v.licensedContent !== undefined ? { licensedContent: v.licensedContent } : {}) },
          })),
      });
    }
    if (path === "channels" && url.searchParams.get("id")) {
      const cid = url.searchParams.get("id") ?? "";
      const up = opts.uploads?.[cid];
      if (up?.status) return err(up.status, "channelNotFound");
      return ok({ items: up ? [{ contentDetails: { relatedPlaylists: { uploads: `UU-${cid}` } } }] : [] });
    }
    if (path === "channels") return ok({ items: opts.channelId === null ? [] : [{ id: opts.channelId ?? "chan1" }] });
    if (path === "playlistItems" && method === "GET" && (url.searchParams.get("playlistId") ?? "").startsWith("UU-")) {
      const up = opts.uploads?.[(url.searchParams.get("playlistId") ?? "").slice(3)];
      if (!up) return err(404, "playlistNotFound");
      const size = Number(url.searchParams.get("maxResults") ?? 5);
      const from = Number(url.searchParams.get("pageToken") ?? 0);
      const page = up.items.slice(from, from + size);
      return ok({
        ...(from + size < up.items.length ? { nextPageToken: String(from + size) } : {}),
        items: page.map((i) => ({ snippet: { title: i.title }, contentDetails: { videoId: i.videoId } })),
      });
    }
    if (path === "playlists" && method === "GET") {
      listReads++;
      return ok({
        items: [...lists]
          .filter(([, l]) => listReads > (l.hiddenUntil ?? 0))
          .map(([id, l]) => ({ id, snippet: { title: l.title ?? id, description: l.description }, contentDetails: { itemCount: l.videoIds.length } })),
      });
    }
    if (path === "playlists" && method === "POST") {
      creates++;
      const fault = opts.createFault?.(creates);
      if (fault === "5xx-not-applied") return err(503, "backendError");
      const id = `pl${lists.size + 1}`;
      const b = posts[posts.length - 1]?.body as { snippet: { description: string }; status: { privacyStatus: string } };
      lists.set(id, { description: b.snippet.description, videoIds: [], hiddenUntil: listReads + (opts.hideNewPlaylistReads ?? 0) });
      if (fault === "lost") throw new TypeError("network");
      if (fault === "5xx-applied") return err(500, "backendError");
      return ok({ id });
    }
    if (path === "playlistItems" && method === "GET") {
      const l = lists.get(url.searchParams.get("playlistId") ?? "");
      if (!l) return err(404, "playlistNotFound");
      const size = Number(url.searchParams.get("maxResults") ?? 5);
      const from = Number(url.searchParams.get("pageToken") ?? 0);
      const ids = itemIdsOf(l);
      return ok({
        ...(from + size < l.videoIds.length ? { nextPageToken: String(from + size) } : {}),
        items: l.videoIds.slice(from, from + size).map((videoId, i) => ({ id: ids[from + i], contentDetails: { videoId } })),
      });
    }
    if (path === "playlistItems" && method === "POST") {
      inserts++;
      const b = JSON.parse(String(init?.body)) as { snippet: { playlistId: string; position?: number; resourceId: { videoId: string } } };
      const l = lists.get(b.snippet.playlistId);
      if (!l) return err(404, "playlistNotFound");
      if (opts.insertQuota !== undefined && inserts > opts.insertQuota) return err(403, "quotaExceeded");
      const fault = opts.insertFault?.(inserts);
      if (fault === "rate") return err(403, "rateLimitExceeded");
      if (fault === "manual-sort" && b.snippet.position !== undefined) return err(400, "manualSortRequired");
      const vid = b.snippet.resourceId.videoId;
      if (fault === "5xx-not-applied") return err(503, "backendError");
      if (l.videoIds.includes(vid)) return err(409, "videoAlreadyInPlaylist");
      const ids = itemIdsOf(l);
      if (b.snippet.position !== undefined) {
        l.videoIds.splice(b.snippet.position, 0, vid);
        ids.splice(b.snippet.position, 0, `it:${vid}#${++itemSeq}`);
      } else {
        l.videoIds.push(vid);
        ids.push(`it:${vid}#${++itemSeq}`);
      }
      if (fault === "lost") throw new TypeError("network"); // 넣어졌지만 응답을 못 받음
      if (fault === "5xx-applied") return err(500, "backendError");
      return ok({ id: "item" });
    }
    if (path === "playlistItems" && method === "DELETE") {
      deletes++;
      const itemId = url.searchParams.get("id") ?? "";
      const fault = opts.deleteFault?.(deletes);
      if (fault === "quota") return err(403, "quotaExceeded");
      if (fault === "rate") return err(403, "rateLimitExceeded");
      if (fault === "5xx-not-applied") return err(503, "backendError");
      if (fault === "404") return err(404, "playlistItemNotFound");
      for (const l of lists.values()) {
        const ids = itemIdsOf(l);
        const at = ids.indexOf(itemId);
        if (at < 0) continue;
        l.videoIds.splice(at, 1);
        ids.splice(at, 1);
        deletedItems.push(itemId);
        if (fault === "lost") throw new TypeError("network");
        if (fault === "5xx-applied") return err(500, "backendError");
        return new Response(null, { status: 204 });
      }
      return err(404, "playlistItemNotFound");
    }
    return err(400, "unexpected");
  };
  return { fetch: fetchFn, calls, posts, deletedItems, deleteCount: () => deletes, deleteCalls: () => calls.filter((c) => c.method === "DELETE"), searchQueries, channelQueries, lists, searchCount: () => searches, insertCalls: () => inserts, postsTo: (p: string) => posts.filter((x) => x.path === p) };
}

export function fakeSpotify(tracks: SourceItem[], over: { me?: string; owner?: string; name?: string; skipped?: number } = {}): SpotifySource {
  return {
    meId: async () => over.me ?? "me",
    playlist: async (id) => ({ id, name: over.name ?? "My Mix", ownerId: over.owner ?? "me" }),
    tracks: async (_id, max = Infinity) => ({ tracks: tracks.slice(0, max), skipped: over.skipped ?? 0 }),
  };
}

export function makeDeps(
  server: { fetch: (i: string, init?: RequestInit) => Promise<Response> },
  spotify: SpotifySource,
  extra: Partial<EngineDeps> & { token?: string | null } = {},
) {
  const store = extra.store ?? createMemoryStore();
  const http = createYtHttp({
    fetch: server.fetch,
    getToken: () => {
      if (extra.token === null) throw new YouTubeError("auth", 401); // Google 연결이 풀린 상태
      return extra.token ?? "test-google-token";
    },
  });
  const sleeps: number[] = [];
  const deps: EngineDeps = {
    spotify,
    yt: createYouTube(http),
    http,
    store,
    now: () => Date.parse("2027-01-15T12:00:00Z"),
    sleep: async (ms) => void sleeps.push(ms),
    ...(extra.signal ? { signal: extra.signal } : {}),
    ...(extra.onProgress ? { onProgress: extra.onProgress } : {}),
  };
  return { deps, store: store as ReturnType<typeof createMemoryStore>, sleeps };
}
