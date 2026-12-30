import { isArtTrack, isOfficialAudio, isOfficialMv, parseArtTrackDescription, type VideoInfo } from "./art-track.ts";
import { albumsOf, artistsOf, titlesOf, type Lang } from "./names.ts";

/**
 * 원본 곡. 이름은 기본 이름과 다른 언어 별칭으로 나뉜다(별칭 중 하나라도 같으면 같은 것으로 본다).
 * 별칭·ISRC·언어별 이름은 메모리에서만 쓰고 저장하지 않는다.
 */
export interface SourceTrack {
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
  /** 읽기만 한다. 저장·진단에 넣지 않는다. */
  isrc?: string;
  titleAliases?: string[];
  albumAliases?: string[];
  /** `artists`와 같은 순서: 가수마다 다른 언어 이름들 */
  artistAliases?: string[][];
  /** 언어별 제목과 첫 번째 가수(검색어를 만드는 데 쓴다) */
  names?: Partial<Record<Lang, { title: string; artist: string }>>;
}

export interface Evaluation {
  videoId: string;
  channelTitle?: string;
  categoryId?: string;
  /** 수동 확인용 원본 값 */
  title?: string;
  durationSec?: number;
  description?: string;
  /** 원곡과의 길이 차(초). 읽은 경우에만 */
  durationDiffSec?: number;
  /** 1차 문(음원) 통과 여부 */
  artTrack: boolean;
  /** 아트 트랙은 아니지만 소속사·가수가 올린 공식 음원 후보(사람이 확인해야 한다. 자동으로는 절대 넣지 않는다) */
  official?: true;
  /** `official`인 후보 중 공식 뮤직비디오(공식 음원이 없을 때만 보여 준다. 사람이 직접 골라야만 들어간다) */
  mv?: true;
  /** 앨범 이름이 같은가(앨범을 못 읽었거나 다르면 false) */
  albumOk?: boolean;
  /** 가수 이름이 같은가(`artistVariants`로 만든 이름 중 하나라도 같으면 true. 같은 앨범 규칙으로 확정한 경우에도 이름은 다르므로 false) */
  artistOk?: boolean;
  /** 얼마나 가까운 후보인가(클수록 가깝다). 곡마다 가장 가까운 후보의 이유를 세는 데 쓴다. */
  rank: number;
  /** matched: 자동 확정 가능 / review: 사람이 확인 / rejected: 탈락 */
  outcome: "matched" | "review" | "rejected";
  reasons: string[];
  /** `reasons`와 같은 순서의 짧은 코드(진단 정보용) */
  codes: string[];
}

export interface Verdict {
  status: "matched" | "review" | "not_found";
  videoId?: string;
  /** 1차 문을 통과한 후보 중 review 대상(아트 트랙 후보 먼저, 공식 업로드, 공식 뮤직비디오 순) */
  reviewIds: string[];
  /** review인데 후보가 모두 공식 업로드나 공식 뮤직비디오(아트 트랙 후보 없음) */
  officialOnly: boolean;
  evaluations: Evaluation[];
}

export const DURATION_TOLERANCE_SEC = 5;

/** 앨범이 다르면 길이가 같아도 같은 곡이라 할 수 없는 흔한 제목(뒤에 숫자가 붙은 것 포함) */
const GENERIC_TITLE = /^(intro|outro|interlude|skit|prologue|epilogue|prelude|opening|ending|인트로|아웃트로|인터루드|스킷|프롤로그|에필로그|イントロ|アウトロ)\d*$/;

/** 앨범만 다른 같은 곡(싱글/정규 앨범)을 확정하는 길이 차(초) */
export const ALBUM_ONLY_TOLERANCE_SEC = 2;

/**
 * 판정 규칙의 버전. isArtTrack·decide의 규칙이나 검색어를 바꾸면 올린다.
 * 저장된 판정 결과(곡→영상)는 못 찾음이면 이 값이 같을 때만 쓴다(`usableResult`).
 * 4: 공식 음원이 없는 곡은 공식 뮤직비디오를 확인 필요로 보여 준다. 규칙이 넓어지기만 했고 저장된 확정·확인 필요는
 * 읽을 때 decide를 다시 돌리거나(findFirst) 그대로 맞으므로 버전 3 것도 계속 쓴다: 같은 곡을 다시 검색하지 않아 하루 한도를 아낀다.
 * 못 찾음은 이제 공식 뮤직비디오가 나올 수 있으므로 다시 찾는다.
 */
export const RULES_VERSION = 4;

/** 저장된 확정·확인 필요를 쓸 수 있는 가장 낮은 규칙 버전(그 뒤로 규칙이 넓어지기만 했다) */
export const COMPATIBLE_RULES = 3;

/** 저장된 판정 결과를 쓸 수 있는가: 못 찾음은 버전이 정확히 같을 때만, 확정·확인 필요는 호환되는 버전이면 된다. */
export function usableResult(outcome: "matched" | "review" | "not_found", rules: number): boolean {
  if (outcome === "not_found") return rules === RULES_VERSION;
  return rules >= COMPATIBLE_RULES && rules <= RULES_VERSION;
}

const VERSION_MARKERS: [string, RegExp][] = [
  ["live", /\blive\b|라이브|ライブ/],
  ["cover", /\bcover\b|커버/],
  ["karaoke", /\bkaraoke\b|노래방|カラオケ|\bmr\b/],
  ["remix", /\bremix\b|리믹스/],
  ["instrumental", /\binstrumental\b|\binst\b|인스트/],
  ["sped up", /\bsped\s*up\b|\bspeed\s*up\b|\bnightcore\b/],
  ["slowed", /\bslowed\b/],
  ["acoustic", /\bacoustic\b|어쿠스틱/],
];

function versionMarkers(text: string): string {
  const t = text.normalize("NFKC").toLowerCase();
  return VERSION_MARKERS.filter(([, re]) => re.test(t))
    .map(([name]) => name)
    .sort()
    .join(",");
}

const norm = (s: string): string =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** 비교용 정규화(기호·공백 제거). 괄호 안 글자는 지우지 않는다. */
export function normalizeText(s: string): string {
  return norm(s);
}

const CREDIT = /^(feat|ft|featuring|with|prod)\b\.?/i;

/**
 * 제목을 본제목과 한정어로 나눈다. 괄호 안 글자와 " - 접미사"가 한정어.
 * feat./ft./with/prod. 크레딧은 버린다.
 */
export function splitTitle(raw: string): { base: string; qualifiers: string } {
  const quals: string[] = [];
  let rest = raw.normalize("NFKC");
  rest = rest.replace(/[([{【]([^)\]}】]*)[)\]}】]/g, (_m, inner: string) => {
    if (!CREDIT.test(inner.trim())) quals.push(norm(inner));
    return " ";
  });
  const dash = rest.search(/\s-\s/);
  if (dash >= 0) {
    const suffix = rest.slice(dash + 3).trim();
    rest = rest.slice(0, dash);
    if (!CREDIT.test(suffix)) quals.push(norm(suffix));
  }
  rest = rest.replace(/\s(feat|ft|featuring)\.?\s.*$/i, " ");
  return { base: norm(rest), qualifiers: quals.filter((q) => q !== "").sort().join("|") };
}

/** 앨범이 같아도 같은 곡이라는 근거가 못 되는 흔한 앨범 이름(정규화한 것) */
const COMMON_ALBUMS = new Set(["greatest hits", "best", "the best", "best of", "single", "singles", "ep", "album", "베스트", "ベスト", "ost", "original soundtrack"].map((a) => norm(a)));

const MIN_PIECE = 2;
const MIN_PIECE_ASCII = 3;

/**
 * 이름 하나에서 비교용 이름들을 만든다(정규화한 것). 정규화한 전체 이름은 항상 들어간다.
 * 더해서: 괄호 밖·괄호 안(반각·전각·【】·[]), `CV:`·`CV.`·`CV ` 뒤의 이름, feat./ft./featuring 앞뒤,
 * `,`·`、`·`・`·`/`로 이은 이름 각각, 앞의 `The `를 뗀 이름. ` & `·` x `·` and `로는 나누지 않는다(한 팀 이름일 수 있다).
 * 조각은 2글자 이상, 영문·숫자뿐이면 3글자 이상일 때만 쓴다(전체 이름은 제한 없음).
 */
export function artistVariants(name: string): string[] {
  const out = new Set<string>();
  const add = (raw: string, full: boolean) => {
    const text = raw.trim();
    for (const t of [text, text.replace(/^the\s+/i, "")]) {
      const n = norm(t);
      if (n === "") continue;
      if (!full || t !== text) {
        if (n.length < MIN_PIECE) continue;
        if (/^[a-z0-9]+$/.test(n) && n.length < MIN_PIECE_ASCII) continue;
      }
      out.add(n);
    }
  };
  const text = name.normalize("NFKC");
  add(text, true);
  const segments: string[] = [];
  const outside = text.replace(/[([{【]([^)\]}】]*)[)\]}】]/g, (_m, inner: string) => {
    segments.push(inner);
    return " ";
  });
  segments.unshift(outside);
  for (const seg of segments) {
    for (const part of seg.split(/\bcv\s*[:.]\s*|\bcv\s+/i)) {
      for (const piece of part.split(/\s(?:feat|ft|featuring)\.?\s/i)) {
        for (const one of piece.split(/\s*[,、・/]\s*/)) add(one, false);
      }
    }
  }
  return [...out];
}

/** 이름에 쓰인 글자 종류(한글 / 가나 / 한자 / 라틴). 숫자·기호는 종류로 세지 않는다. */
function scriptsOf(names: string[]): Set<string> {
  const out = new Set<string>();
  for (const n of names) {
    const t = n.normalize("NFKC");
    if (/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/.test(t)) out.add("hangul");
    if (/[\u3040-\u30ff]/.test(t)) out.add("kana");
    if (/[\u3400-\u4dbf\u4e00-\u9fff]/.test(t)) out.add("han");
    if (/\p{Script=Latin}/u.test(t)) out.add("latin");
  }
  return out;
}

const variantsOf = (names: string[]): Set<string> => new Set(names.flatMap(artistVariants));

/** 공식 업로드는 길이 차 3초 이하일 때만 후보가 된다 */
export const OFFICIAL_TOLERANCE_SEC = 3;
/** 공식 업로드 후보의 가까운 정도: 아트 트랙 확인 필요(5)보다 낮고 아트 트랙 탈락(최대 4)보다 높다. */
const OFFICIAL_RANK = 4.5;
/** 공식 뮤직비디오 후보의 가까운 정도: 공식 업로드(4.5)보다 낮고 제목이 다른 아트 트랙 탈락(4)보다 높다. */
const MV_RANK = 4.2;
/** 뮤직비디오는 앞뒤에 장면(도입 대사·엔딩)이 붙어 원곡보다 길어지는 일이 흔하다: 원곡보다 최대 90초 긴 것까지 받는다. 짧은 쪽은 5초까지(음원 허용 오차와 같다). */
export const MV_SHORTER_SEC = 5;
export const MV_LONGER_SEC = 90;

/** 탈락 코드별 가까운 정도(통과한 단계가 많을수록 큼). 음원이 아니면 0, 확인 필요 5, 확정 6. */
const REJECT_RANK: Record<string, number> = { no_parse: 1, no_duration: 1, version_diff: 2, duration_diff: 3, title_diff: 4 };

/**
 * 공식 업로드(소속사·가수가 올린 음원)와 공식 뮤직비디오(`mv`)는 절대 matched가 되지 않는다. 최대 review.
 * 모두 만족해야 review: 영상 제목에 곡의 본제목(2글자 이상)이 들어 있음, 영상 제목이나 채널 이름에 가수 이름(2글자 이상)이 들어 있음,
 * 길이 차가 허용 안(공식 업로드는 3초 이하, 뮤직비디오는 원곡보다 5초 짧음~90초 김), 버전 표기가 같음. 아니면 rejected.
 */
function evaluateOfficial(track: SourceTrack, video: VideoInfo, base: Omit<Evaluation, "artTrack" | "rank" | "outcome" | "reasons" | "codes">, mv: boolean): Evaluation {
  const kind = mv ? "공식 뮤직비디오" : "공식 업로드";
  const no = (reason: string): Evaluation => ({ ...base, artTrack: false, ...(mv ? { mv: true as const } : {}), rank: 0, outcome: "rejected", reasons: [reason], codes: [mv ? "mv_diff" : "official_diff"] });
  if (typeof video.durationSec !== "number" || !Number.isFinite(video.durationSec)) return no(`${kind}지만 길이를 읽을 수 없음`);
  const signed = video.durationSec - track.durationMs / 1000;
  const diff = Math.abs(signed);
  const title = norm(video.title ?? "");
  const channel = norm(video.channelTitle ?? "");
  const titleOk = titlesOf(track).some((t) => {
    const b = splitTitle(t).base;
    return b.length >= 2 && title.includes(b);
  });
  const artistOk = artistsOf(track)
    .map(norm)
    .some((a) => a.length >= 2 && (title.includes(a) || channel.includes(a)));
  const versionOk = versionMarkers([...titlesOf(track), ...albumsOf(track)].join(" ")) === versionMarkers(video.title ?? "");
  const durationOk = mv ? signed >= -MV_SHORTER_SEC && signed <= MV_LONGER_SEC : diff <= OFFICIAL_TOLERANCE_SEC;
  if (!titleOk || !artistOk || !durationOk || !versionOk) return { ...no(`${kind}지만 곡과 맞지 않음(제목·가수·길이·버전)`), durationDiffSec: diff };
  if (!mv) {
    return {
      ...base,
      durationDiffSec: diff,
      artTrack: false,
      official: true,
      rank: OFFICIAL_RANK,
      outcome: "review",
      reasons: ["소속사나 가수가 올린 공식 음원 — 들어 보고 확인"],
      codes: ["official_upload"],
    };
  }
  const rounded = Math.round(diff);
  const lengthNote = rounded >= 1 ? ` (원곡보다 ${rounded}초 ${signed > 0 ? "김" : "짧음"})` : "";
  return {
    ...base,
    durationDiffSec: diff,
    artTrack: false,
    official: true,
    mv: true,
    rank: MV_RANK,
    outcome: "review",
    reasons: [`공식 음원을 못 찾아 대신 보여 주는 공식 뮤직비디오 — 들어 보고 확인${lengthNote}`],
    codes: ["official_mv"],
  };
}

function evaluate(track: SourceTrack, video: VideoInfo): Evaluation {
  const base = {
    videoId: video.id,
    channelTitle: video.channelTitle,
    categoryId: video.categoryId,
    title: video.title,
    durationSec: video.durationSec,
    description: video.description,
  };
  const gate = isArtTrack(video);
  if (!gate.ok) {
    if (isOfficialAudio(video)) return evaluateOfficial(track, video, base, false);
    if (isOfficialMv(video)) return evaluateOfficial(track, video, base, true);
    return { ...base, artTrack: false, rank: 0, outcome: "rejected", reasons: gate.reasons, codes: gate.codes };
  }

  const reject = (code: string, reason: string): Evaluation => ({ ...base, artTrack: true, rank: REJECT_RANK[code] ?? 1, outcome: "rejected", reasons: [reason], codes: [code] });

  const parsed = parseArtTrackDescription(video.description);
  if (!parsed) return reject("no_parse", "설명란에서 제목·가수를 읽을 수 없음");
  if (typeof video.durationSec !== "number" || !Number.isFinite(video.durationSec)) {
    return reject("no_duration", "길이를 읽을 수 없음");
  }

  // 버전 표기는 어느 언어 이름에든 있으면 원곡의 표기로 본다(더 엄격한 쪽). 영상 쪽과 같아야 한다.
  const sourceMarkers = versionMarkers([...titlesOf(track), ...albumsOf(track)].join(" "));
  const videoMarkers = versionMarkers(`${parsed.title} ${parsed.album ?? ""} ${video.title ?? ""}`);
  if (sourceMarkers !== videoMarkers) {
    return reject("version_diff", `버전 표기가 다름 (원곡: ${sourceMarkers || "없음"}, 영상: ${videoMarkers || "없음"})`);
  }

  const diff = Math.abs(video.durationSec - track.durationMs / 1000);
  const withDiff = { ...base, durationDiffSec: diff };
  const fail = (code: string, reason: string): Evaluation => ({ ...withDiff, artTrack: true, rank: REJECT_RANK[code] ?? 1, outcome: "rejected", reasons: [reason], codes: [code] });
  if (diff > DURATION_TOLERANCE_SEC) return fail("duration_diff", `길이 차이 ${diff.toFixed(1)}초`);

  // 가수: 이름 하나에서 만든 비교용 이름(괄호·CV·feat.·쉼표 등)이 하나라도 같으면 같은 가수(부분 포함으로는 비교하지 않는다)
  const wantedArtists = variantsOf(artistsOf(track));
  const videoArtists = variantsOf([...parsed.artists, (video.channelTitle ?? "").replace(/ - Topic$/, "")]);
  const artistOk = [...videoArtists].some((a) => wantedArtists.has(a));
  const albums = albumsOf(track).map(normalizeText);
  const albumKnown = albums.length > 0 && !!parsed.album;
  const albumOk = albumKnown && albums.includes(normalizeText(parsed.album ?? ""));

  const reviewReasons: string[] = [];
  const reviewCodes: string[] = [];
  const review = (code: string, reason: string) => {
    reviewCodes.push(code);
    reviewReasons.push(reason);
  };
  // 제목: 본제목과 한정어를 같은 이름(별칭)끼리 비교한다. 다른 별칭의 본제목과 한정어를 섞지 않는다.
  const got = splitTitle(parsed.title);
  let titleExact = false;
  let baseSame: string | undefined; // 본제목은 같고 한정어가 다른 별칭의 한정어
  for (const w of titlesOf(track)) {
    const want = splitTitle(w);
    if (want.base !== got.base) continue;
    if (want.qualifiers === got.qualifiers) titleExact = true;
    else baseSame ??= want.qualifiers;
  }
  if (!titleExact) {
    if (baseSame !== undefined) {
      review("qualifier_diff", `제목 한정어가 다름 (${baseSame || "없음"} / ${got.qualifiers || "없음"}) — 확인 필요`);
    } else {
      // 번역된 제목: 가수·앨범이 같고 길이 차가 2초 이하일 때만 사람이 확인
      if (!(artistOk && albumOk && diff <= 2)) return fail("title_diff", "제목이 다름");
      review("title_translated", "제목이 다름(번역 가능성) — 확인 필요");
    }
  }
  // 가수 표기만 다른 같은 앨범의 곡: 제목이 완전히 같고 앨범이 같고 길이 차가 2초 이하이며, 앨범 이름이 곡을 가려 줄 만할 때만 확정한다.
  // 그리고 영상 가수와 원곡 가수(별칭 포함)의 글자 종류가 하나도 겹치지 않아야 한다: 한 종류라도 겹치면 이름을 비교할 수 있었는데 달랐다는 뜻이다
  // (다른 가수가 같은 앨범 이름·같은 곡 제목으로 앨범 전체를 다시 부른 음반이 있다). 글자 종류를 못 읽으면 확정하지 않는다.
  // (제목·길이만 같고 가수·앨범이 확인되지 않은 음원은 커버나 동명이곡일 수 있어 확정하지 않는다.)
  const scriptsApart = (): boolean => {
    const a = scriptsOf(artistsOf(track));
    const b = scriptsOf([...parsed.artists, (video.channelTitle ?? "").replace(/ - Topic$/, "")]);
    return a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));
  };
  const albumTrusted = (): boolean => {
    const pa = normalizeText(parsed.album ?? "");
    if (pa.length < 3 || COMMON_ALBUMS.has(pa)) return false;
    const titleBases = new Set(titlesOf(track).map((t) => splitTitle(t).base));
    // 싱글은 앨범 이름이 곡 이름과 같아서 동명이곡을 걸러 주지 못한다
    return ![parsed.album ?? "", ...albumsOf(track)].some((a) => titleBases.has(splitTitle(a).base));
  };
  if (!artistOk && !(titleExact && albumOk && diff <= ALBUM_ONLY_TOLERANCE_SEC && !GENERIC_TITLE.test(got.base) && albumTrusted() && scriptsApart())) {
    review("artist_diff", "가수 표기가 다름(한글/영문 등) — 확인 필요");
  }
  if (!albumKnown) review("album_unknown", "앨범 정보를 읽을 수 없음 — 확인 필요");
  else if (!albumOk) {
    // 같은 곡이 싱글과 정규 앨범에 함께 실리는 일이 흔하다: 제목·한정어·가수가 같고 길이가 거의 같으면 앨범은 따지지 않는다.
    // (라이브·리믹스 앨범은 위의 버전 표기에서 이미 탈락했다.)
    if (!(titleExact && artistOk && diff <= ALBUM_ONLY_TOLERANCE_SEC) || GENERIC_TITLE.test(got.base)) review("album_diff", "앨범 이름이 다름 — 확인 필요");
  }

  return reviewReasons.length === 0
    ? { ...withDiff, artTrack: true, albumOk, artistOk, rank: 6, outcome: "matched", reasons: [], codes: [] }
    : { ...withDiff, artTrack: true, albumOk, artistOk, rank: 5, outcome: "review", reasons: reviewReasons, codes: reviewCodes };
}

/** 곡 하나의 후보들 중 가장 가까운 것(rank가 같으면 앞의 것). 후보가 없으면 undefined. */
export function closest(evals: Evaluation[]): Evaluation | undefined {
  return evals.reduce<Evaluation | undefined>((best, e) => (!best || e.rank > best.rank ? e : best), undefined);
}

/**
 * 1·2차 문을 합쳐 판정. 1차 문을 통과한 후보만 matched/review가 될 수 있다.
 * 통과한 후보가 없으면 not_found — 대체 영상은 절대 고르지 않는다.
 */
export function decide(track: SourceTrack, candidates: VideoInfo[]): Verdict {
  const all = candidates.map((c) => evaluate(track, c));
  // 공식 뮤직비디오는 공식 음원 후보(확정, 또는 아트 트랙·공식 업로드 확인 필요)가 하나도 없을 때만 보여 준다.
  // 가수가 다른 아트 트랙(artistOk 아님)만 있는 확인 필요는 가수가 올린 음원이 없는 것이라 뮤직비디오도 함께 보인다.
  const hideMv = all.some((e) => !e.mv && (e.outcome === "matched" || (e.outcome === "review" && (e.official || e.artistOk))));
  const evaluations = hideMv
    ? all.map((e): Evaluation => (e.mv && e.outcome === "review" ? { ...e, rank: 0, outcome: "rejected", reasons: ["공식 음원 후보가 있어 뮤직비디오는 보여 주지 않음"], codes: ["mv_unneeded"] } : e))
    : all;
  // 가수가 같은 것 → 앨범이 같은 것 → 길이 차가 작은 것, 같으면 검색 순서(먼저 나온 것)
  const better = (e: Evaluation, best: Evaluation): boolean => {
    if (!!e.artistOk !== !!best.artistOk) return !!e.artistOk;
    if (!!e.albumOk !== !!best.albumOk) return !!e.albumOk;
    return (e.durationDiffSec ?? Infinity) < (best.durationDiffSec ?? Infinity);
  };
  const matched = evaluations
    .filter((e) => e.outcome === "matched")
    .reduce<Evaluation | undefined>((best, e) => (!best || better(e, best) ? e : best), undefined);
  const reviews = evaluations.filter((e) => e.outcome === "review");
  // 아트 트랙 후보 먼저, 공식 업로드, 공식 뮤직비디오 순
  const reviewIds = [...reviews.filter((e) => !e.official), ...reviews.filter((e) => e.official && !e.mv), ...reviews.filter((e) => e.mv)].map((e) => e.videoId);
  if (matched) return { status: "matched", videoId: matched.videoId, reviewIds, officialOnly: false, evaluations };
  if (reviewIds.length > 0) return { status: "review", reviewIds, officialOnly: reviews.every((e) => e.official), evaluations };
  return { status: "not_found", reviewIds: [], officialOnly: false, evaluations };
}
