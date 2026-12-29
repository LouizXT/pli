import { isArtTrack, parseArtTrackDescription, type VideoInfo } from "./art-track.ts";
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
  /** 앨범 이름이 같은가(앨범을 못 읽었거나 다르면 false) */
  albumOk?: boolean;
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
  /** 1차 문을 통과한 후보 중 review 대상 */
  reviewIds: string[];
  evaluations: Evaluation[];
}

export const DURATION_TOLERANCE_SEC = 5;

/** 앨범이 다르면 길이가 같아도 같은 곡이라 할 수 없는 흔한 제목(뒤에 숫자가 붙은 것 포함) */
const GENERIC_TITLE = /^(intro|outro|interlude|skit|prologue|epilogue|prelude|opening|ending|인트로|아웃트로|인터루드|스킷|프롤로그|에필로그|イントロ|アウトロ)\d*$/;

/** 앨범만 다른 같은 곡(싱글/정규 앨범)을 확정하는 길이 차(초) */
export const ALBUM_ONLY_TOLERANCE_SEC = 2;

/**
 * 판정 규칙의 버전. isArtTrack·decide의 규칙이나 검색어를 바꾸면 올린다.
 * 저장된 판정 결과(곡→영상)는 이 값이 같을 때만 쓴다.
 */
export const RULES_VERSION = 2;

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

/** 탈락 코드별 가까운 정도(통과한 단계가 많을수록 큼). 음원이 아니면 0, 확인 필요 5, 확정 6. */
const REJECT_RANK: Record<string, number> = { no_parse: 1, no_duration: 1, version_diff: 2, duration_diff: 3, title_diff: 4 };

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
  if (!gate.ok) return { ...base, artTrack: false, rank: 0, outcome: "rejected", reasons: gate.reasons, codes: gate.codes };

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

  const wantedArtists = artistsOf(track).map(normalizeText).filter((a) => a !== "");
  const videoArtists = [...parsed.artists, (video.channelTitle ?? "").replace(/ - Topic$/, "")]
    .map(normalizeText)
    .filter((a) => a !== "");
  const artistOk = wantedArtists.some((a) => videoArtists.includes(a));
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
  if (!artistOk) review("artist_diff", "가수 표기가 다름(한글/영문 등) — 확인 필요");
  if (!albumKnown) review("album_unknown", "앨범 정보를 읽을 수 없음 — 확인 필요");
  else if (!albumOk) {
    // 같은 곡이 싱글과 정규 앨범에 함께 실리는 일이 흔하다: 제목·한정어·가수가 같고 길이가 거의 같으면 앨범은 따지지 않는다.
    // (라이브·리믹스 앨범은 위의 버전 표기에서 이미 탈락했다.)
    if (!(titleExact && artistOk && diff <= ALBUM_ONLY_TOLERANCE_SEC) || GENERIC_TITLE.test(got.base)) review("album_diff", "앨범 이름이 다름 — 확인 필요");
  }

  return reviewReasons.length === 0
    ? { ...withDiff, artTrack: true, albumOk, rank: 6, outcome: "matched", reasons: [], codes: [] }
    : { ...withDiff, artTrack: true, albumOk, rank: 5, outcome: "review", reasons: reviewReasons, codes: reviewCodes };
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
  const evaluations = candidates.map((c) => evaluate(track, c));
  // 앨범이 같은 것 → 길이 차가 작은 것, 같으면 검색 순서(먼저 나온 것)
  const better = (e: Evaluation, best: Evaluation): boolean => {
    if (!!e.albumOk !== !!best.albumOk) return !!e.albumOk;
    return (e.durationDiffSec ?? Infinity) < (best.durationDiffSec ?? Infinity);
  };
  const matched = evaluations
    .filter((e) => e.outcome === "matched")
    .reduce<Evaluation | undefined>((best, e) => (!best || better(e, best) ? e : best), undefined);
  const reviewIds = evaluations.filter((e) => e.outcome === "review").map((e) => e.videoId);
  if (matched) return { status: "matched", videoId: matched.videoId, reviewIds, evaluations };
  if (reviewIds.length > 0) return { status: "review", reviewIds, evaluations };
  return { status: "not_found", reviewIds: [], evaluations };
}
