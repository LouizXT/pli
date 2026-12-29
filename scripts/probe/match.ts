import { writeFileSync, mkdirSync } from "node:fs";
import { decide, type Verdict } from "../../src/core/match.ts";
import { fetchPlaylistTracks, fetchVideos, searchVideos } from "./api.ts";
import { MATCH_PATH, PROBE_DIR, clampLimit, redact, type FetchLike } from "./util.ts";

export interface MatchFile {
  createdAt: string;
  /** 중간에 호출이 실패해 끝까지 못 간 경우 true. transfer는 이 파일을 거부한다. */
  incomplete?: boolean;
  error?: string;
  playlistId: string;
  searches: number;
  skipped: { local: number; episode: number; empty: number };
  tracks: { title: string; artists: string[]; album?: string; durationMs: number; verdict: Verdict }[];
}

export async function runMatch(opts: {
  fetch: FetchLike;
  spotifyToken: string;
  googleToken: string;
  playlistId: string;
  limit?: string | true;
  write?: (path: string, data: string) => void;
  log?: (s: string) => void;
}): Promise<MatchFile> {
  const log = opts.log ?? console.log;
  const limit = clampLimit(opts.limit);
  const out: MatchFile = { createdAt: new Date().toISOString(), playlistId: opts.playlistId, searches: 0, skipped: { local: 0, episode: 0, empty: 0 }, tracks: [] };
  const write = opts.write ?? ((p, d) => { mkdirSync(PROBE_DIR, { recursive: true }); writeFileSync(p, d); });
  try {
    const { tracks, skipped } = await fetchPlaylistTracks(opts.fetch, opts.spotifyToken, opts.playlistId, limit);
    out.skipped = skipped;
    for (const t of tracks) {
      out.searches++; // 호출 전에 센다: 실패한 검색도 한도를 썼을 수 있다
      const ids = await searchVideos(opts.fetch, opts.googleToken, `${t.title} ${t.artists[0] ?? ""}`);
      const videos = ids.length ? await fetchVideos(opts.fetch, opts.googleToken, ids) : [];
      const source = { title: t.title, artists: t.artists, durationMs: t.durationMs, ...(t.album ? { album: t.album } : {}) };
      out.tracks.push({ ...source, verdict: decide(source, videos) });
    }
  } catch (e) {
    out.incomplete = true;
    out.error = e instanceof Error ? redact(e.message) : "unknown error";
    write(MATCH_PATH, JSON.stringify(out, null, 2));
    log(`중단됨: ${out.error}. 검색 ${out.searches}회 사용, 부분 결과를 ${MATCH_PATH}에 저장`);
    throw e;
  }
  write(MATCH_PATH, JSON.stringify(out, null, 2));
  for (const r of out.tracks) log(`${r.verdict.status.padEnd(9)} ${r.artists[0] ?? ""} - ${r.title}  ${r.verdict.videoId ?? ""}`);
  log(`검색 ${out.searches}회 사용. 건너뜀: 로컬 ${out.skipped.local}, 에피소드 ${out.skipped.episode}, 빈 항목 ${out.skipped.empty}`);
  return out;
}
