import { parseIsoDuration, type VideoInfo } from "../../src/core/art-track.ts";
import type { SourceTrack } from "../../src/core/match.ts";
import { authHeaders, httpJson, type FetchLike } from "./util.ts";

const SPOTIFY = "https://api.spotify.com/v1";
const YT = "https://www.googleapis.com/youtube/v3";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

// ---------- Spotify ----------

export interface PlaylistTracks {
  tracks: (SourceTrack & { isrc?: string })[];
  skipped: { local: number; episode: number; empty: number };
}

/** 항목 하나 해석. 2026-02 이후 곡 객체는 `item`, 예전 이름 `track`은 폴백. */
export function parsePlaylistEntry(entry: unknown): { track?: SourceTrack & { isrc?: string }; skip?: "local" | "episode" | "empty" } {
  if (!isObj(entry)) return { skip: "empty" };
  const item = entry.item ?? entry.track;
  if (!isObj(item)) return { skip: "empty" };
  if (entry.is_local === true || item.is_local === true) return { skip: "local" };
  if (item.type === "episode") return { skip: "episode" };
  const title = str(item.name);
  const dur = item.duration_ms;
  if (item.type !== "track" || !title || typeof dur !== "number") return { skip: "empty" };
  const artists = (Array.isArray(item.artists) ? item.artists : []).map((a) => (isObj(a) ? str(a.name) : undefined)).filter((n): n is string => !!n);
  if (artists.length === 0) return { skip: "empty" };
  const album = isObj(item.album) ? str(item.album.name) : undefined;
  const ext = isObj(item.external_ids) ? str(item.external_ids.isrc) : undefined;
  return { track: { title, artists, durationMs: dur, ...(album ? { album } : {}), ...(ext ? { isrc: ext } : {}) } };
}

export async function fetchPlaylistTracks(f: FetchLike, token: string, playlistId: string, limit: number): Promise<PlaylistTracks> {
  const out: PlaylistTracks = { tracks: [], skipped: { local: 0, episode: 0, empty: 0 } };
  let url: string | undefined = `${SPOTIFY}/playlists/${encodeURIComponent(playlistId)}/items?limit=100`;
  while (url && out.tracks.length < limit) {
    const page = await httpJson(f, url, { headers: authHeaders(token) });
    if (!isObj(page) || !Array.isArray(page.items)) break;
    for (const entry of page.items) {
      const r = parsePlaylistEntry(entry);
      if (r.skip) out.skipped[r.skip]++;
      else if (r.track && out.tracks.length < limit) out.tracks.push(r.track);
    }
    url = str(page.next);
  }
  return out;
}

export async function fetchTotal(f: FetchLike, token: string, path: string): Promise<{ total: number; names: string[] }> {
  const page = await httpJson(f, `${SPOTIFY}${path}${path.includes("?") ? "&" : "?"}limit=50`, { headers: authHeaders(token) });
  if (!isObj(page)) return { total: 0, names: [] };
  const items = Array.isArray(page.items) ? page.items : [];
  const names = items.map((i) => (isObj(i) ? str(i.name) : undefined)).filter((n): n is string => !!n);
  return { total: typeof page.total === "number" ? page.total : items.length, names };
}

// ---------- YouTube ----------

export async function searchVideos(f: FetchLike, token: string, q: string): Promise<string[]> {
  const p = new URLSearchParams({ part: "snippet", type: "video", videoCategoryId: "10", maxResults: "25", q });
  const body = await httpJson(f, `${YT}/search?${p}`, { headers: authHeaders(token) });
  const items = isObj(body) && Array.isArray(body.items) ? body.items : [];
  return items
    .map((i) => (isObj(i) && isObj(i.id) ? str(i.id.videoId) : undefined))
    .filter((id): id is string => !!id);
}

/** videos.list. 읽지 못한 필드는 undefined로 둔다(1차 문이 탈락시킨다). */
export async function fetchVideos(f: FetchLike, token: string, ids: string[]): Promise<VideoInfo[]> {
  const result: VideoInfo[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const p = new URLSearchParams({ part: "snippet,contentDetails", id: chunk.join(","), maxResults: "50" });
    const body = await httpJson(f, `${YT}/videos?${p}`, { headers: authHeaders(token) });
    const items = isObj(body) && Array.isArray(body.items) ? body.items : [];
    for (const it of items) {
      if (!isObj(it)) continue;
      const id = str(it.id);
      if (!id) continue;
      const sn = isObj(it.snippet) ? it.snippet : {};
      const cd = isObj(it.contentDetails) ? it.contentDetails : {};
      const durationSec = parseIsoDuration(cd.duration);
      result.push({
        id,
        title: str(sn.title),
        channelTitle: str(sn.channelTitle),
        description: str(sn.description),
        categoryId: str(sn.categoryId),
        ...(durationSec !== undefined ? { durationSec } : {}),
      });
    }
  }
  return result;
}

export async function createPrivatePlaylist(f: FetchLike, token: string, title: string): Promise<string> {
  const body = await httpJson(f, `${YT}/playlists?part=snippet,status`, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { title }, status: { privacyStatus: "private" } }),
  });
  const id = isObj(body) ? str(body.id) : undefined;
  if (!id) throw new Error("플레이리스트 id를 읽을 수 없음");
  return id;
}

export async function addToPlaylist(f: FetchLike, token: string, playlistId: string, videoId: string): Promise<void> {
  await httpJson(f, `${YT}/playlistItems?part=snippet`, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } }),
  });
}

export async function findTopicChannel(f: FetchLike, token: string, artist: string): Promise<{ id: string; title: string } | null> {
  const p = new URLSearchParams({ part: "snippet", type: "channel", maxResults: "10", q: `${artist} - Topic` });
  const body = await httpJson(f, `${YT}/search?${p}`, { headers: authHeaders(token) });
  const items = isObj(body) && Array.isArray(body.items) ? body.items : [];
  for (const it of items) {
    if (!isObj(it) || !isObj(it.snippet) || !isObj(it.id)) continue;
    const title = str(it.snippet.channelTitle) ?? str(it.snippet.title);
    const id = str(it.id.channelId);
    if (id && title && title.endsWith(" - Topic")) return { id, title };
  }
  return null;
}

export interface TopicUploads {
  total: number | undefined;
  titles: string[];
  videoIds: string[];
}

export async function listTopicUploads(f: FetchLike, token: string, channelId: string): Promise<TopicUploads> {
  const ch = await httpJson(f, `${YT}/channels?${new URLSearchParams({ part: "contentDetails", id: channelId })}`, { headers: authHeaders(token) });
  const first = isObj(ch) && Array.isArray(ch.items) ? ch.items[0] : undefined;
  const cd = isObj(first) && isObj(first.contentDetails) ? first.contentDetails : undefined;
  const uploads = cd && isObj(cd.relatedPlaylists) ? str(cd.relatedPlaylists.uploads) : undefined;
  if (!uploads) throw new Error("업로드 목록 id를 읽을 수 없음");
  const pl = await httpJson(f, `${YT}/playlistItems?${new URLSearchParams({ part: "snippet,contentDetails", playlistId: uploads, maxResults: "10" })}`, { headers: authHeaders(token) });
  const items = isObj(pl) && Array.isArray(pl.items) ? pl.items : [];
  const titles: string[] = [];
  const videoIds: string[] = [];
  for (const i of items) {
    if (!isObj(i)) continue;
    const sn = isObj(i.snippet) ? i.snippet : {};
    const title = str(sn.title);
    if (title) titles.push(title);
    const vid = (isObj(i.contentDetails) ? str(i.contentDetails.videoId) : undefined) ?? (isObj(sn.resourceId) ? str(sn.resourceId.videoId) : undefined);
    if (vid) videoIds.push(vid);
  }
  const total = isObj(pl) && isObj(pl.pageInfo) && typeof pl.pageInfo.totalResults === "number" ? pl.pageInfo.totalResults : undefined;
  return { total, titles, videoIds };
}

export interface PlaylistSummary {
  id: string;
  name: string;
  total: number | undefined;
}

/** 내 플레이리스트 전체(모든 쪽). 곡 수는 `items.total`, 예전 이름 `tracks.total`은 폴백. */
export async function fetchAllPlaylists(f: FetchLike, token: string): Promise<PlaylistSummary[]> {
  const out: PlaylistSummary[] = [];
  let url: string | undefined = `${SPOTIFY}/me/playlists?limit=50`;
  while (url) {
    const page = await httpJson(f, url, { headers: authHeaders(token) });
    if (!isObj(page) || !Array.isArray(page.items)) break;
    for (const it of page.items) {
      if (!isObj(it)) continue;
      const id = str(it.id);
      if (!id) continue;
      const count = (v: unknown) => (isObj(v) && typeof v.total === "number" ? v.total : undefined);
      out.push({ id, name: str(it.name) ?? "(이름 없음)", total: count(it.items) ?? count(it.tracks) });
    }
    url = str(page.next);
  }
  return out;
}
