import type { SourceTrack } from "../core/match.ts";

/** 곡 하나의 진행 상태 */
export type TrackStatus =
  | "pending" //   아직 안 찾음
  | "matched" //   음원을 찾았고 아직 안 넣음
  | "adding" //    넣는 중(응답을 못 받고 끊겼을 수 있음)
  | "added" //     넣음
  | "retry" //     못 찾았지만 더 찾을 방법이 남음(곡당 검색은 최대 3번)
  | "review" //    사람이 확인해야 함
  | "not_found" // 음원 못 찾음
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
  | "target-missing" //  고른 YouTube 플레이리스트가 내 목록에 없음
  | "network" //         재시도 끝에 멈춤
  | "api-disabled" //    이 사이트의 Google 프로젝트에서 YouTube Data API가 꺼져 있음
  | "permission" //      Google 권한(scope)이 모자람
  | "spotify-auth" //    Spotify 로그인이 풀림
  | "error";

/**
 * 찾는 방법. 첫 검색(search_topic: 제목 가수 topic), 가수 채널 업로드 목록(channel, 검색 한도를 쓰지 않음), 나중 검색
 * (search_channel: 가수 채널 안 / artist_channel: 가수의 "- Topic" 채널 찾기 / search_alias: 다른 언어 이름 + topic / search: topic 없이 / search_isrc: ISRC)
 */
export type Method = "search_topic" | "channel" | "search_channel" | "artist_channel" | "search_alias" | "search" | "search_isrc";
export const METHODS: readonly Method[] = ["search_topic", "channel", "search_channel", "artist_channel", "search_alias", "search", "search_isrc"];
/** 곡마다 검색(search.list, 채널 찾기 포함)은 최대 이만큼: 첫 검색 1번 + 나중 검색 최대 2번 */
export const MAX_SEARCHES = 3;
/**
 * tried: 시도한 곡 수, found: 확정 또는 아트 트랙 확인 필요 후보가 나온 곡 수(channel은 확정만),
 * candidates: 그 방법으로 나온 후보(영상) 수, audio: 그 중 음원(isArtTrack)을 통과한 수. 어떤 검색어가 음원을 잘 내놓는지 비교하는 데 쓴다.
 * artist_channel만 다르다: candidates = 채널 찾기로 나온 채널 수, audio = 그중 기억한 가수 "- Topic" 채널 수,
 * found = 그런 채널을 하나라도 찾은 횟수(곡을 찾았는지는 channel.found로 센다).
 */
export interface MethodStat {
  tried: number;
  found: number;
  candidates: number;
  audio: number;
}
export const emptyMethods = (): Record<Method, MethodStat> => Object.fromEntries(METHODS.map((m) => [m, { tried: 0, found: 0, candidates: 0, audio: 0 }])) as Record<Method, MethodStat>;

/** 가져온 플레이리스트 검사 결과: 목록의 영상 수, 곡 쪽 분류, 남는 영상의 종류별 수 */
export interface ImportedStats {
  videos: number;
  matched: number;
  review: number;
  missing: number;
  duplicate: number;
  notAudio: number;
  official: number;
  otherAudio: number;
  unavailable: number;
}
export const IMPORTED_KEYS: readonly (keyof ImportedStats)[] = ["videos", "matched", "review", "missing", "duplicate", "notAudio", "official", "otherAudio", "unavailable"];

/** 진단 정보에 쓰는 숫자만. 곡·채널 이름이나 id는 들어가지 않는다. */
export interface Stats {
  tracks: number;
  searches: number;
  candidates: number;
  /** 곡마다 가장 가까웠던 후보의 탈락·확인 이유 코드 하나씩 센 개수(못 찾았거나 확인 필요인 곡만). 넣기 직전 거부는 `add_` 접두사 */
  codes: Record<string, number>;
  /** 확인 필요로 끝난 곡마다 가장 가까웠던 후보의 이유 코드 조합(정렬해 `+`로 이음)별 곡 수 */
  reviewCodes: Record<string, number>;
  /** 방법별 시도 수와 찾은 수 */
  methods: Record<Method, MethodStat>;
  /** 음원(1차 문 통과) 후보가 하나도 없던 곡 수 */
  noAudio: number;
  /** 업로드 목록이 비었거나 막혀 포기한 채널 수 */
  uploadsUnreadable: number;
  /** 공식 업로드 후보만 남아 확인 필요로 끝난 곡 수 */
  officialUpload: number;
  /** 순서를 못 지키고 끝에 붙인 곡 수 */
  appended: number;
  /** 가져온 플레이리스트를 검사한 결과의 숫자들(가져온 목록에 이어 쓴 작업만). 곡·영상 정보는 없다. */
  imported?: ImportedStats;
  /** 마지막으로 멈춘 오류의 짧은 코드(예: `yt-403-accessNotConfigured`). 영문·숫자·`_-.`뿐 */
  lastError?: string;
}
export const emptyStats = (): Stats => ({ tracks: 0, searches: 0, candidates: 0, codes: {}, reviewCodes: {}, methods: emptyMethods(), noAudio: 0, officialUpload: 0, uploadsUnreadable: 0, appended: 0 });
