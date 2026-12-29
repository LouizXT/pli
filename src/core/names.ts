import type { SourceTrack } from "./match.ts";

/** 이름을 읽어 오는 Spotify 언어. 같은 곡도 언어에 따라 가수·제목·앨범 이름이 다르다. */
export type Lang = "en" | "ko" | "ja";
export const LANGS: readonly Lang[] = ["en", "ko", "ja"];

const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const KANA = /[\u3040-\u30ff]/;

/**
 * 곡의 언어: ISRC 앞 두 글자(KR→ko, JP→ja), 그 밖은 제목 글자의 종류(한글→ko, 가나→ja), 없으면 en.
 * ISRC는 여기서 읽기만 한다(저장하거나 진단에 넣지 않는다).
 */
export function songLang(track: Pick<SourceTrack, "isrc" | "title">): Lang {
  const cc = track.isrc?.slice(0, 2).toUpperCase();
  if (cc === "KR") return "ko";
  if (cc === "JP") return "ja";
  if (HANGUL.test(track.title)) return "ko";
  if (KANA.test(track.title)) return "ja";
  return "en";
}

/** 그 언어의 제목과 첫 번째 가수. 그 언어로 읽은 이름이 없으면 기본 이름. */
export function namesIn(track: SourceTrack, lang: Lang): { title: string; artist: string } {
  return track.names?.[lang] ?? { title: track.title, artist: track.artists[0] ?? "" };
}

export const queryOf = (n: { title: string; artist: string }): string => `${n.title} ${n.artist}`.trim().replace(/\s+/g, " ");

/** 곡의 언어로 된 제목 + 첫 번째 가수(topic을 붙이지 않은 검색어. 유튜브 뮤직에서 직접 찾을 때도 이걸 쓴다). */
export function firstQuery(track: SourceTrack): string {
  return queryOf(namesIn(track, songLang(track)));
}

/** 첫 검색어(search_topic): 곡의 언어로 된 제목 + 첫 번째 가수 + topic. 자동 생성 음원은 "- Topic" 채널에 올라오므로 topic을 붙여 본다. 실제로 잘 나오는지는 진단(방법별 audio·candidates)으로 비교한다. */
export function topicQuery(track: SourceTrack): string {
  const q = firstQuery(track);
  return q === "" ? "" : `${q} topic`;
}

const ISRC = /^[A-Za-z]{2}[A-Za-z0-9]{3}\d{7}$/;
const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** 다른 언어 이름으로 만든 검색어(첫 검색과 다른 것만). 없으면 undefined. */
export function aliasQuery(track: SourceTrack): string | undefined {
  const first = squash(firstQuery(track));
  const lang = songLang(track);
  for (const l of LANGS) {
    if (l === lang || !track.names?.[l]) continue;
    const q = queryOf(namesIn(track, l));
    if (q !== "" && squash(q) !== first) return q;
  }
  // 기본 이름(브라우저 언어)이 첫 검색과 다른 경우도 별칭이다.
  const primary = queryOf({ title: track.title, artist: track.artists[0] ?? "" });
  return primary !== "" && squash(primary) !== first ? primary : undefined;
}

/** 첫 검색(search_topic) 뒤에 쓰는 방법(순서대로 아직 안 쓴 것) */
export type LaterMethod = "search_channel" | "artist_channel" | "search_alias" | "search" | "search_isrc";
/** 채널 찾기(artist_channel)와 예전 검색어(search)는 진단에서 효과가 없어 뒤로 보냈다. */
export const LATER_METHODS: readonly LaterMethod[] = ["search_channel", "search_alias", "search_isrc", "search", "artist_channel"];

/**
 * 나중 검색어. 쓸 수 없으면 undefined.
 * search_channel: 가수 채널 안에서 곡의 언어 제목만(채널 id는 부르는 쪽이 붙인다) / artist_channel: 가수의 "- Topic" 채널 찾기용 `가수 topic` /
 * search_alias: 다른 언어 이름 + topic / search: topic 없는 첫 검색어(예전 방식) / search_isrc: ISRC.
 */
export function laterQuery(track: SourceTrack, method: LaterMethod): string | undefined {
  switch (method) {
    case "search_channel": {
      const t = namesIn(track, songLang(track)).title.trim();
      return t === "" ? undefined : t;
    }
    case "artist_channel": {
      const a = namesIn(track, songLang(track)).artist.trim();
      return a === "" ? undefined : `${a} topic`.replace(/\s+/g, " ");
    }
    case "search_alias": {
      const q = aliasQuery(track);
      return q ? `${q} topic` : undefined;
    }
    case "search": {
      const q = firstQuery(track);
      return q === "" ? undefined : q;
    }
    case "search_isrc":
      return track.isrc && ISRC.test(track.isrc) ? track.isrc.toUpperCase() : undefined;
  }
}

/** 비교에 쓰는 모든 이름(기본 이름 + 별칭). 빈 문자열은 뺀다. */
export const titlesOf = (t: SourceTrack): string[] => [t.title, ...(t.titleAliases ?? [])].filter((s) => s.trim() !== "");
export const albumsOf = (t: SourceTrack): string[] => [t.album ?? "", ...(t.albumAliases ?? [])].filter((s) => s.trim() !== "");
export const artistsOf = (t: SourceTrack): string[] => [...t.artists, ...(t.artistAliases ?? []).flat()].filter((s) => s.trim() !== "");
