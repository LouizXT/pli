import { readFileSync } from "node:fs";
import { isArtTrack } from "../../src/core/art-track.ts";
import { addToPlaylist, createPrivatePlaylist, fetchVideos } from "./api.ts";
import type { MatchFile } from "./match.ts";
import { MATCH_PATH, type FetchLike } from "./util.ts";

export interface TransferResult {
  planned: string[];
  added: string[];
  rejected: { videoId: string; reasons: string[] }[];
  playlistId?: string;
}

/** matched만 넣는다. 넣기 직전에 1차 문을 다시 확인하고, --yes 없이는 쓰기 호출을 하지 않는다. */
export async function runTransfer(opts: {
  fetch: FetchLike;
  googleToken: string;
  yes: boolean;
  match?: MatchFile;
  log?: (s: string) => void;
}): Promise<TransferResult> {
  const log = opts.log ?? console.log;
  const match = opts.match ?? (JSON.parse(readFileSync(MATCH_PATH, "utf8")) as MatchFile);
  if (match.incomplete) throw new Error("match.json이 불완전합니다(중간에 실패). 'pnpm probe match'를 다시 실행하세요");
  const planned = match.tracks.flatMap((t) => (t.verdict.status === "matched" && t.verdict.videoId ? [t.verdict.videoId] : []));
  const result: TransferResult = { planned, added: [], rejected: [] };
  log(`넣을 곡 ${planned.length}개:`);
  for (const t of match.tracks) if (t.verdict.status === "matched") log(`  ${t.artists[0] ?? ""} - ${t.title}  ${t.verdict.videoId}`);
  if (!opts.yes) {
    log("--yes가 없어 아무것도 넣지 않았습니다.");
    return result;
  }
  if (planned.length === 0) return result;

  const fresh = await fetchVideos(opts.fetch, opts.googleToken, planned);
  const byId = new Map(fresh.map((v) => [v.id, v]));
  const ok: string[] = [];
  for (const id of planned) {
    const gate = isArtTrack(byId.get(id));
    if (gate.ok) ok.push(id);
    else result.rejected.push({ videoId: id, reasons: gate.reasons });
  }
  for (const r of result.rejected) log(`탈락(추가 직전 재확인): ${r.videoId} — ${r.reasons.join("; ")}`);
  if (ok.length === 0) return result;

  const playlistId = await createPrivatePlaylist(opts.fetch, opts.googleToken, `PLI probe ${new Date().toISOString().slice(0, 10)}`);
  result.playlistId = playlistId;
  for (const id of ok) {
    await addToPlaylist(opts.fetch, opts.googleToken, playlistId, id);
    result.added.push(id);
  }
  log(`비공개 플레이리스트 ${playlistId}에 ${result.added.length}곡 추가`);
  return result;
}
