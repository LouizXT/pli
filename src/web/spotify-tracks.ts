import type { SourceItem } from "../transfer/types.ts";
import type { SpotifySource } from "../transfer/engine.ts";
import { fetchMe, type SpotifyClient } from "./spotify-api.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** 곡 항목 하나(앨범 표지 등 나머지 값은 읽지 않는다). 공식 문서 기준 곡 객체는 `item`(`track`은 폐기 예정이라 폴백). 곡 id가 없으면 건너뛴다. */
export function parseEntry(entry: unknown): { track?: SourceItem; skip?: "local" | "episode" | "empty" } {
  if (!isObj(entry)) return { skip: "empty" };
  const item = entry.item ?? entry.track;
  if (!isObj(item)) return { skip: "empty" };
  if (entry.is_local === true || item.is_local === true) return { skip: "local" };
  if (item.type === "episode") return { skip: "episode" };
  const id = str(item.id);
  const title = str(item.name);
  const dur = item.duration_ms;
  if (item.type !== "track" || !id || !title || typeof dur !== "number") return { skip: "empty" };
  const artists = (Array.isArray(item.artists) ? item.artists : []).map((a) => (isObj(a) ? str(a.name) : undefined)).filter((n): n is string => !!n);
  if (artists.length === 0) return { skip: "empty" };
  const album = isObj(item.album) ? str(item.album.name) : undefined;
  return { track: { id, title, artists, durationMs: dur, ...(album ? { album } : {}) } };
}

export function createSpotifySource(client: SpotifyClient): SpotifySource {
  return {
    async meId() {
      return (await fetchMe(client)).id;
    },
    async playlist(id) {
      const body = await client.get(`/playlists/${encodeURIComponent(id)}?fields=id,name,owner(id)`);
      const o = isObj(body) ? body : {};
      const owner = isObj(o.owner) ? str(o.owner.id) : undefined;
      const name = str(o.name);
      if (!name || !owner) throw new Error("플레이리스트 정보를 읽을 수 없음");
      return { id, name, ownerId: owner };
    },
    async tracks(id, max = Infinity) {
      const out: SourceItem[] = [];
      let skipped = 0;
      let next: string | undefined = `/playlists/${encodeURIComponent(id)}/items?limit=100`;
      for (let guard = 0; next && guard < 200 && out.length < max; guard++) {
        const page: unknown = await client.get(next);
        if (!isObj(page)) break;
        for (const entry of Array.isArray(page.items) ? page.items : []) {
          const r = parseEntry(entry);
          if (r.track) {
            if (out.length < max) out.push(r.track);
          } else skipped++;
        }
        next = str(page.next);
      }
      return { tracks: out, skipped };
    },
  };
}
