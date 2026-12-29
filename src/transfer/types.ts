import type { SourceTrack } from "../core/match.ts";

/** 곡 하나의 진행 상태 */
export type TrackStatus =
  | "pending" //   아직 안 찾음
  | "matched" //   음원을 찾았고 아직 안 넣음
  | "adding" //    넣는 중(응답을 못 받고 끊겼을 수 있음)
  | "added" //     넣음
  | "retry" //     첫 검색에서 못 찾았고 두 번째 검색 전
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
export const emptyCounts = (): Counts => ({ pending: 0, retry: 0, matched: 0, adding: 0, added: 0, review: 0, not_found: 0, skipped: 0, duplicate: 0 });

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

/** 찾는 방법. 첫 검색, 가수 채널 업로드 목록, 두 번째 검색(다른 언어 이름 / ISRC) */
export type Method = "search" | "channel" | "search2_alias" | "search2_isrc";
export const METHODS: readonly Method[] = ["search", "channel", "search2_alias", "search2_isrc"];
/** tried: 시도한 곡 수, found: 확정 또는 확인 필요 후보가 나온 곡 수(채널은 확정만) */
export interface MethodStat {
  tried: number;
  found: number;
}
export const emptyMethods = (): Record<Method, MethodStat> => ({ search: { tried: 0, found: 0 }, channel: { tried: 0, found: 0 }, search2_alias: { tried: 0, found: 0 }, search2_isrc: { tried: 0, found: 0 } });

/** 진단 정보에 쓰는 숫자만. 곡·채널 이름이나 id는 들어가지 않는다. */
export interface Stats {
  tracks: number;
  searches: number;
  candidates: number;
  /** 곡마다 가장 가까웠던 후보의 탈락·확인 이유 코드 하나씩 센 개수(못 찾았거나 확인 필요인 곡만). 넣기 직전 거부는 `add_` 접두사 */
  codes: Record<string, number>;
  /** 방법별 시도 수와 찾은 수 */
  methods: Record<Method, MethodStat>;
  /** 음원(1차 문 통과) 후보가 하나도 없던 곡 수 */
  noAudio: number;
  /** 순서를 못 지키고 끝에 붙인 곡 수 */
  appended: number;
  /** 마지막으로 멈춘 오류의 짧은 코드(예: `yt-403-accessNotConfigured`). 영문·숫자·`_-.`뿐 */
  lastError?: string;
}
export const emptyStats = (): Stats => ({ tracks: 0, searches: 0, candidates: 0, codes: {}, methods: emptyMethods(), noAudio: 0, appended: 0 });
