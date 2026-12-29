import { isArtTrack } from "../../src/core/art-track.ts";
import { fetchVideos, findTopicChannel, listTopicUploads } from "./api.ts";
import type { FetchLike } from "./util.ts";

export interface TopicResult {
  channel: string | null;
  total?: number | undefined;
  read: number;
  artTracks: number;
}

/** 검색 1회(채널) + channels/playlistItems/videos 조회. 업로드 중 몇 개가 1차 문을 통과하는지 센다. */
export async function runTopic(opts: { fetch: FetchLike; token: string; artist: string; log?: (s: string) => void }): Promise<TopicResult> {
  const log = opts.log ?? console.log;
  const ch = await findTopicChannel(opts.fetch, opts.token, opts.artist);
  if (!ch) {
    log("Topic 채널을 찾지 못함 (검색 1회 사용)");
    return { channel: null, read: 0, artTracks: 0 };
  }
  log(`채널: ${ch.title} (검색 1회 사용)`);
  const up = await listTopicUploads(opts.fetch, opts.token, ch.id);
  const videos = up.videoIds.length ? await fetchVideos(opts.fetch, opts.token, up.videoIds) : [];
  const artTracks = videos.filter((v) => isArtTrack(v).ok).length;
  log(`업로드 전체 ${up.total ?? "알 수 없음"}개, 읽은 ${up.videoIds.length}개 중 음원(1차 문 통과) ${artTracks}개`);
  log(`읽은 제목: ${up.titles.join(" | ")}`);
  return { channel: ch.title, total: up.total, read: up.videoIds.length, artTracks };
}
