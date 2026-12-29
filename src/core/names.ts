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

/** 첫 번째 검색어: 곡의 언어로 된 제목 + 첫 번째 가수. */
export function firstQuery(track: SourceTrack): string {
  return queryOf(namesIn(track, songLang(track)));
}

const ISRC = /^[A-Za-z]{2}[A-Za-z0-9]{3}\d{7}$/;
const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export type SecondQuery = { kind: "alias" | "isrc"; q: string };

/** 두 번째 검색어: 첫 검색과 다른 언어 이름이 있으면 그 이름, 없으면 ISRC. 둘 다 없으면 undefined. */
export function secondQuery(track: SourceTrack): SecondQuery | undefined {
  const first = squash(firstQuery(track));
  const lang = songLang(track);
  for (const l of LANGS) {
    if (l === lang || !track.names?.[l]) continue;
    const q = queryOf(namesIn(track, l));
    if (q !== "" && squash(q) !== first) return { kind: "alias", q };
  }
  // 기본 이름(브라우저 언어)이 첫 검색과 다른 경우도 별칭이다.
  const primary = queryOf({ title: track.title, artist: track.artists[0] ?? "" });
  if (primary !== "" && squash(primary) !== first) return { kind: "alias", q: primary };
  return track.isrc && ISRC.test(track.isrc) ? { kind: "isrc", q: track.isrc.toUpperCase() } : undefined;
}

/** 비교에 쓰는 모든 이름(기본 이름 + 별칭). 빈 문자열은 뺀다. */
export const titlesOf = (t: SourceTrack): string[] => [t.title, ...(t.titleAliases ?? [])].filter((s) => s.trim() !== "");
export const albumsOf = (t: SourceTrack): string[] => [t.album ?? "", ...(t.albumAliases ?? [])].filter((s) => s.trim() !== "");
export const artistsOf = (t: SourceTrack): string[] => [...t.artists, ...(t.artistAliases ?? []).flat()].filter((s) => s.trim() !== "");
