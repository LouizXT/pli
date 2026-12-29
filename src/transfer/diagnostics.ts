import { RULES_VERSION } from "../core/match.ts";
import { IMPORTED_KEYS, emptyCounts, emptyMethods, METHODS, type Counts, type ImportedStats, type Stats } from "./types.ts";

/**
 * 문제를 알릴 때 복사하는 진단 정보. 숫자만 들어간다: 곡 수, 상태별 개수, 검색 횟수, 후보 수,
 * 방법별 시도 수·찾은 수·후보 수·음원 후보 수, 판정 규칙 버전, 곡마다 가장 가까웠던 후보의 이유 코드별 개수, 확인 필요로 끝난 곡의 이유 코드 조합별 곡 수, 음원 후보가 없던 곡 수, 공식 업로드 후보만 남은 곡 수, (가져온 목록 검사를 한 경우) 목록의 영상 수와 분류별 수.
 * 제목·가수·채널 이름·id는 넣지 않는다. 코드는 정해진 영문 소문자 이름만 받는다.
 */
export function buildDiagnostics(counts: Partial<Counts>, stats: Stats): string {
  const c = { ...emptyCounts(), ...counts };
  const codes: Record<string, number> = {};
  for (const [k, v] of Object.entries(stats.codes)) if (/^[a-z_]{1,32}$/.test(k) && Number.isFinite(v)) codes[k] = v;
  const reviewCodes: Record<string, number> = {};
  for (const [k, v] of Object.entries(stats.reviewCodes ?? {})) if (/^[a-z_]{1,32}(\+[a-z_]{1,32}){0,5}$/.test(k) && Number.isFinite(v)) reviewCodes[k] = v;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const methods = emptyMethods();
  for (const m of METHODS) methods[m] = { tried: num(stats.methods?.[m]?.tried), found: num(stats.methods?.[m]?.found), candidates: num(stats.methods?.[m]?.candidates), audio: num(stats.methods?.[m]?.audio) };
  const imported = stats.imported ? (Object.fromEntries(IMPORTED_KEYS.map((k) => [k, num(stats.imported?.[k])])) as unknown as ImportedStats) : undefined;
  return JSON.stringify(
    {
      version: RULES_VERSION,
      tracks: stats.tracks,
      status: c,
      searches: stats.searches,
      candidates: stats.candidates,
      appended: stats.appended,
      ...(stats.lastError && /^[A-Za-z0-9_.-]{1,60}$/.test(stats.lastError) ? { lastError: stats.lastError } : {}),
      methods,
      noAudio: num(stats.noAudio),
      officialUpload: num(stats.officialUpload),
      uploadsUnreadable: num(stats.uploadsUnreadable),
      closestCodes: codes,
      reviewCodes,
      ...(imported ? { imported } : {}),
    },
    null,
    2,
  );
}

/** 여러 플레이리스트의 합. */
export function sumStats(list: Stats[]): Stats {
  const out: Stats = { tracks: 0, searches: 0, candidates: 0, codes: {}, reviewCodes: {}, methods: emptyMethods(), noAudio: 0, officialUpload: 0, uploadsUnreadable: 0, appended: 0 };
  for (const s of list) {
    if (s.lastError) out.lastError = s.lastError;
    out.tracks += s.tracks;
    out.searches += s.searches;
    out.candidates += s.candidates;
    out.appended += s.appended;
    out.noAudio += s.noAudio;
    out.officialUpload += s.officialUpload;
    out.uploadsUnreadable += s.uploadsUnreadable;
    for (const m of METHODS) {
      out.methods[m].tried += s.methods[m].tried;
      out.methods[m].found += s.methods[m].found;
      out.methods[m].candidates += s.methods[m].candidates;
      out.methods[m].audio += s.methods[m].audio;
    }
    for (const [k, v] of Object.entries(s.codes)) out.codes[k] = (out.codes[k] ?? 0) + v;
    for (const [k, v] of Object.entries(s.reviewCodes)) out.reviewCodes[k] = (out.reviewCodes[k] ?? 0) + v;
    if (s.imported) {
      const sum = out.imported ?? (Object.fromEntries(IMPORTED_KEYS.map((k) => [k, 0])) as unknown as ImportedStats);
      for (const k of IMPORTED_KEYS) sum[k] += s.imported[k];
      out.imported = sum;
    }
  }
  return out;
}

export function sumCounts(list: Counts[]): Counts {
  const out = emptyCounts();
  for (const c of list) for (const k of Object.keys(out) as (keyof Counts)[]) out[k] += c[k];
  return out;
}
