import { fetchAllPlaylists, fetchPlaylistTracks, fetchTotal } from "./api.ts";
import { clampLimit, parsePlaylistId, type FetchLike } from "./util.ts";

const fmtDur = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

/** Spotify만으로 플리 목록·좋아요 수를 보고, --playlist가 있으면 첫 곡들을 읽어 파싱을 확인한다. */
export async function runSpotify(opts: {
  fetch: FetchLike;
  token: string;
  playlist?: string | true;
  limit?: string | true;
  log?: (s: string) => void;
}): Promise<void> {
  const log = opts.log ?? console.log;
  const pls = await fetchAllPlaylists(opts.fetch, opts.token);
  const liked = await fetchTotal(opts.fetch, opts.token, "/me/tracks");
  log(`플레이리스트 ${pls.length}개:`);
  for (const p of pls) log(`  ${p.id}  ${p.total ?? "?"}곡  ${p.name}`);
  log(`좋아요 곡 ${liked.total}개`);
  if (typeof opts.playlist === "string") {
    const id = parsePlaylistId(opts.playlist);
    const { tracks, skipped } = await fetchPlaylistTracks(opts.fetch, opts.token, id, clampLimit(opts.limit));
    log(`\n${id}의 첫 ${tracks.length}곡:`);
    for (const t of tracks) log(`  ${t.title} | ${t.artists.join(", ")} | ${t.album ?? "-"} | ${fmtDur(t.durationMs)}`);
    log(`건너뜀: 로컬 ${skipped.local}, 에피소드 ${skipped.episode}, 빈 항목 ${skipped.empty}`);
  }
}
