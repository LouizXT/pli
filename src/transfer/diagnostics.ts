import { emptyCounts, type Counts, type Stats } from "./types.ts";

/**
 * 문제를 알릴 때 복사하는 진단 정보. 숫자만 들어간다: 곡 수, 상태별 개수, 검색 횟수, 후보 수, 탈락 이유 코드별 개수.
 * 제목·가수·채널 이름·id는 넣지 않는다. 코드는 정해진 영문 소문자 이름만 받는다.
 */
export function buildDiagnostics(counts: Partial<Counts>, stats: Stats): string {
  const c = { ...emptyCounts(), ...counts };
  const codes: Record<string, number> = {};
  for (const [k, v] of Object.entries(stats.codes)) if (/^[a-z_]{1,32}$/.test(k) && Number.isFinite(v)) codes[k] = v;
  return JSON.stringify({ tracks: stats.tracks, status: c, searches: stats.searches, candidates: stats.candidates, appended: stats.appended, ...(stats.lastError && /^[A-Za-z0-9_.-]{1,60}$/.test(stats.lastError) ? { lastError: stats.lastError } : {}), rejectCodes: codes }, null, 2);
}

/** 여러 플레이리스트의 합. */
export function sumStats(list: Stats[]): Stats {
  const out: Stats = { tracks: 0, searches: 0, candidates: 0, codes: {}, appended: 0 };
  for (const s of list) {
    if (s.lastError) out.lastError = s.lastError;
    out.tracks += s.tracks;
    out.searches += s.searches;
    out.candidates += s.candidates;
    out.appended += s.appended;
    for (const [k, v] of Object.entries(s.codes)) out.codes[k] = (out.codes[k] ?? 0) + v;
  }
  return out;
}

export function sumCounts(list: Counts[]): Counts {
  const out = emptyCounts();
  for (const c of list) for (const k of Object.keys(out) as (keyof Counts)[]) out[k] += c[k];
  return out;
}
