import { isArtTrack, isOfficialAudio, isOfficialMv } from "../core/art-track.ts";
import type { YouTube, YtHttp } from "./youtube.ts";

/**
 * 플레이리스트에 영상을 넣는 유일한 함수.
 * 넣기 직전에 videos.list를 새로 읽어 1차 문(isArtTrack)을 확인하고, 통과해야만 playlistItems.insert를 부른다.
 * 저장된 결과, 검색 1위, 사용자가 고른 후보, 붙여넣은 링크 모두 같은 검사를 거친다. 값이 없으면 거부한다.
 * 단 하나의 예외: 사람이 직접 고른 경우(`confirmed: true`)에는 소속사·가수가 올린 공식 음원(isOfficialAudio)이나 공식 뮤직비디오(isOfficialMv)도 넣는다.
 * 자동 경로는 `confirmed`를 절대 true로 보내지 않는다.
 * (tests/audio-criteria.test.ts가 이 파일 밖에서 insert를 부르지 않는지 검사한다.)
 */
export class NotAudioError extends Error {
  readonly reasons: string[];
  readonly codes: string[];
  constructor(reasons: string[], codes: string[]) {
    super("음원 영상이 아니라서 넣지 않았어요.");
    this.reasons = reasons;
    this.codes = codes;
  }
}

export async function addAudio(
  http: YtHttp,
  yt: Pick<YouTube, "videos">,
  args: { playlistId: string; videoId: string; position?: number; confirmed?: boolean },
): Promise<"art" | "official"> {
  const video = (await yt.videos([args.videoId])).find((v) => v.id === args.videoId);
  if (!video) throw new NotAudioError(["영상 정보를 읽을 수 없음"], ["no_info"]);
  const gate = isArtTrack(video);
  let via: "art" | "official";
  if (gate.ok) via = "art";
  else if (args.confirmed === true && (isOfficialAudio(video) || isOfficialMv(video))) via = "official";
  else throw new NotAudioError(gate.reasons, gate.codes);
  await http.post(
    "playlistItems",
    { part: "snippet" },
    {
      snippet: {
        playlistId: args.playlistId,
        resourceId: { kind: "youtube#video", videoId: args.videoId },
        ...(args.position !== undefined ? { position: args.position } : {}),
      },
    },
  );
  return via;
}
