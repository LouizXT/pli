import type { SourceTrack } from "../core/match.ts";

/** 곡 하나의 진행 상태 */
export type TrackStatus =
  | "pending" //   아직 안 찾음
  | "matched" //   음원을 찾았고 아직 안 넣음
  | "adding" //    넣는 중(응답을 못 받고 끊겼을 수 있음)
  | "added" //     넣음
  | "review" //    사람이 확인해야 함
  | "not_found" // 음원 없음
  | "skipped" //   건너뜀
  | "duplicate"; // 같은 음원이 이미 이 플레이리스트에 있음

export const SETTLED: ReadonlySet<TrackStatus> = new Set(["added", "not_found", "skipped", "duplicate"]);

export interface SourceItem extends SourceTrack {
  /** Spotify 곡 id */
  id: string;
}

export type Counts = Record<TrackStatus, number>;
export const emptyCounts = (): Counts => ({ pending: 0, matched: 0, adding: 0, added: 0, review: 0, not_found: 0, skipped: 0, duplicate: 0 });

/** 멈춘 이유 */
export type StopReason =
  | "finished" //        더 할 일이 없음(확인 필요 곡은 남을 수 있음)
  | "paused" //          사용자가 멈춤
  | "quota" //           하루 전체 한도
  | "search-limit" //    검색 한도(찾은 곡 추가는 마쳤다)
  | "auth" //            Google 연결이 풀림
  | "account-changed" // 처음과 다른 Google 계정
  | "no-channel" //      YouTube 채널 없음
  | "not-owner" //       내 플레이리스트가 아님
  | "network" //         재시도 끝에 멈춤
  | "api-disabled" //    이 사이트의 Google 프로젝트에서 YouTube Data API가 꺼져 있음
  | "permission" //      Google 권한(scope)이 모자람
  | "spotify-auth" //    Spotify 로그인이 풀림
  | "error";

/** 진단 정보에 쓰는 숫자만. 곡·채널 이름이나 id는 들어가지 않는다. */
export interface Stats {
  tracks: number;
  searches: number;
  candidates: number;
  /** 탈락 이유 코드별 개수 */
  codes: Record<string, number>;
  /** 순서를 못 지키고 끝에 붙인 곡 수 */
  appended: number;
  /** 마지막으로 멈춘 오류의 짧은 코드(예: `yt-403-accessNotConfigured`). 영문·숫자·`_-.`뿐 */
  lastError?: string;
}
export const emptyStats = (): Stats => ({ tracks: 0, searches: 0, candidates: 0, codes: {}, appended: 0 });
