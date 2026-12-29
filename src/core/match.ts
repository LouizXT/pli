import { isArtTrack, parseArtTrackDescription, type VideoInfo } from "./art-track.ts";

export interface SourceTrack {
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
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

/**
 * 판정 규칙의 버전. isArtTrack·decide의 규칙이나 검색어를 바꾸면 올린다.
 * 저장된 판정 결과(곡→영상)는 이 값이 같을 때만 쓴다.
 */
export const RULES_VERSION = 1;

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
  if (!gate.ok) return { ...base, artTrack: false, outcome: "rejected", reasons: gate.reasons, codes: gate.codes };

  const reject = (code: string, reason: string): Evaluation => ({ ...base, artTrack: true, outcome: "rejected", reasons: [reason], codes: [code] });

  const parsed = parseArtTrackDescription(video.description);
  if (!parsed) return reject("no_parse", "설명란에서 제목·가수를 읽을 수 없음");
  if (typeof video.durationSec !== "number" || !Number.isFinite(video.durationSec)) {
    return reject("no_duration", "길이를 읽을 수 없음");
  }

  const sourceMarkers = versionMarkers(`${track.title} ${track.album ?? ""}`);
  const videoMarkers = versionMarkers(`${parsed.title} ${parsed.album ?? ""} ${video.title ?? ""}`);
  if (sourceMarkers !== videoMarkers) {
    return reject("version_diff", `버전 표기가 다름 (원곡: ${sourceMarkers || "없음"}, 영상: ${videoMarkers || "없음"})`);
  }

  const diff = Math.abs(video.durationSec - track.durationMs / 1000);
  const withDiff = { ...base, durationDiffSec: diff };
  const fail = (code: string, reason: string): Evaluation => ({ ...withDiff, artTrack: true, outcome: "rejected", reasons: [reason], codes: [code] });
  if (diff > DURATION_TOLERANCE_SEC) return fail("duration_diff", `길이 차이 ${diff.toFixed(1)}초`);

  const wantedArtists = track.artists.map(normalizeText).filter((a) => a !== "");
  const videoArtists = [...parsed.artists, (video.channelTitle ?? "").replace(/ - Topic$/, "")]
    .map(normalizeText)
    .filter((a) => a !== "");
  const artistOk = wantedArtists.some((a) => videoArtists.includes(a));
  const albumKnown = !!track.album && !!parsed.album;
  const albumOk = albumKnown && normalizeText(track.album ?? "") === normalizeText(parsed.album ?? "");

  const reviewReasons: string[] = [];
  const reviewCodes: string[] = [];
  const review = (code: string, reason: string) => {
    reviewCodes.push(code);
    reviewReasons.push(reason);
  };
  const want = splitTitle(track.title);
  const got = splitTitle(parsed.title);
  if (want.base !== got.base) {
    // 번역된 제목: 가수·앨범이 같고 길이 차가 2초 이하일 때만 사람이 확인
    if (!(artistOk && albumOk && diff <= 2)) return fail("title_diff", "제목이 다름");
    review("title_translated", "제목이 다름(번역 가능성) — 확인 필요");
  } else if (want.qualifiers !== got.qualifiers) {
    review("qualifier_diff", `제목 한정어가 다름 (${want.qualifiers || "없음"} / ${got.qualifiers || "없음"}) — 확인 필요`);
  }
  if (!artistOk) review("artist_diff", "가수 표기가 다름(한글/영문 등) — 확인 필요");
  if (!albumKnown) review("album_unknown", "앨범 정보를 읽을 수 없음 — 확인 필요");
  else if (!albumOk) review("album_diff", "앨범 이름이 다름 — 확인 필요");

  return reviewReasons.length === 0
    ? { ...withDiff, artTrack: true, outcome: "matched", reasons: [], codes: [] }
    : { ...withDiff, artTrack: true, outcome: "review", reasons: reviewReasons, codes: reviewCodes };
}

/**
 * 1·2차 문을 합쳐 판정. 1차 문을 통과한 후보만 matched/review가 될 수 있다.
 * 통과한 후보가 없으면 not_found — 대체 영상은 절대 고르지 않는다.
 */
export function decide(track: SourceTrack, candidates: VideoInfo[]): Verdict {
  const evaluations = candidates.map((c) => evaluate(track, c));
  // 길이 차가 가장 작은 것, 같으면 검색 순서(먼저 나온 것)
  const matched = evaluations
    .filter((e) => e.outcome === "matched")
    .reduce<Evaluation | undefined>((best, e) => (!best || (e.durationDiffSec ?? Infinity) < (best.durationDiffSec ?? Infinity) ? e : best), undefined);
  const reviewIds = evaluations.filter((e) => e.outcome === "review").map((e) => e.videoId);
  if (matched) return { status: "matched", videoId: matched.videoId, reviewIds, evaluations };
  if (reviewIds.length > 0) return { status: "review", reviewIds, evaluations };
  return { status: "not_found", reviewIds: [], evaluations };
}
