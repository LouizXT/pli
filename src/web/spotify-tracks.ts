import { LANGS, type Lang } from "../core/names.ts";
import type { SourceItem } from "../transfer/types.ts";
import type { SpotifySource } from "../transfer/engine.ts";
import { fetchMe, type SpotifyClient } from "./spotify-api.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** 곡 항목 하나(앨범 표지 등 나머지 값은 읽지 않는다). 공식 문서 기준 곡 객체는 `item`(`track`은 폐기 예정이라 폴백). 곡 id가 없으면 건너뛴다. */
export function parseEntry(entry: unknown): { track?: SourceItem; skip?: "local" | "episode" | "empty"; /** `track.artists`와 같은 순서의 가수 id(없으면 빈 문자열) */ artistIds?: string[] } {
  if (!isObj(entry)) return { skip: "empty" };
  const item = entry.item ?? entry.track;
  if (!isObj(item)) return { skip: "empty" };
  if (entry.is_local === true || item.is_local === true) return { skip: "local" };
  if (item.type === "episode") return { skip: "episode" };
  const id = str(item.id);
  const title = str(item.name);
  const dur = item.duration_ms;
  if (item.type !== "track" || !id || !title || typeof dur !== "number") return { skip: "empty" };
  const artists: string[] = [];
  const artistIds: string[] = [];
  for (const a of Array.isArray(item.artists) ? item.artists : []) {
    const name = isObj(a) ? str(a.name) : undefined;
    if (!isObj(a) || !name) continue;
    artists.push(name);
    artistIds.push(str(a.id) ?? "");
  }
  if (artists.length === 0) return { skip: "empty" };
  const album = isObj(item.album) ? str(item.album.name) : undefined;
  const isrc = isObj(item.external_ids) ? str(item.external_ids.isrc) : undefined;
  return { track: { id, title, artists, durationMs: dur, ...(album ? { album } : {}), ...(isrc ? { isrc } : {}) }, artistIds };
}

interface Parsed {
  track: SourceItem;
  artistIds: string[];
}

const uniq = (list: (string | undefined)[], not: string | undefined): string[] => [...new Set(list.filter((s): s is string => !!s && s !== not))];

/**
 * 기본 언어로 읽은 곡에 다른 언어로 읽은 이름을 별칭으로 붙인다(곡 id 기준). 가수는 가수 id가 같은 것끼리.
 * 어느 언어에서든 못 읽은 곡은 별칭 없이 둔다. 메모리에서만 쓴다.
 */
export function mergeNames(base: Parsed[], others: [Lang, Parsed[]][]): SourceItem[] {
  const maps = others.map(([lang, list]) => [lang, new Map(list.map((p) => [p.track.id, p] as const))] as const);
  return base.map(({ track, artistIds }) => {
    const found = maps.flatMap(([lang, m]) => {
      const p = m.get(track.id);
      return p ? [[lang, p] as const] : [];
    });
    if (found.length === 0) return track;
    const titleAliases = uniq(found.map(([, p]) => p.track.title), track.title);
    const albumAliases = uniq(found.map(([, p]) => p.track.album), track.album);
    const artistAliases = track.artists.map((name, i) => {
      const id = artistIds[i];
      return uniq(found.map(([, p]) => (id ? p.track.artists[p.artistIds.indexOf(id)] : undefined)), name);
    });
    const names: NonNullable<SourceItem["names"]> = {};
    for (const [lang, p] of found) names[lang] = { title: p.track.title, artist: p.track.artists[0] ?? "" };
    return {
      ...track,
      ...(titleAliases.length > 0 ? { titleAliases } : {}),
      ...(albumAliases.length > 0 ? { albumAliases } : {}),
      ...(artistAliases.some((a) => a.length > 0) ? { artistAliases } : {}),
      names,
    };
  });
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
      const read = async (lang?: Lang) => {
        const out: Parsed[] = [];
        let skipped = 0;
        let next: string | undefined = `/playlists/${encodeURIComponent(id)}/items?limit=100`;
        for (let guard = 0; next && guard < 200 && out.length < max; guard++) {
          const page: unknown = lang ? await client.get(next, { acceptLanguage: lang }) : await client.get(next);
          if (!isObj(page)) break;
          for (const entry of Array.isArray(page.items) ? page.items : []) {
            const r = parseEntry(entry);
            if (r.track) {
              if (out.length < max) out.push({ track: r.track, artistIds: r.artistIds ?? [] });
            } else skipped++;
          }
          next = str(page.next);
        }
        return { out, skipped };
      };
      // 기본 읽기는 지금처럼(브라우저 언어). 실패하면 그대로 오류.
      const base = await read();
      // 이름이 언어마다 다르다: en·ko·ja로도 읽어 별칭으로 합친다. 한 언어가 실패해도(네트워크·제한 등) 나머지로 계속한다.
      const others: [Lang, Parsed[]][] = [];
      for (const lang of LANGS) {
        try {
          others.push([lang, (await read(lang)).out]);
        } catch {
          /* 별칭이 줄 뿐이다 */
        }
      }
      return { tracks: mergeNames(base.out, others), skipped: base.skipped };
    },
  };
}
