import { nextPacificMidnight } from "../web/quota.ts";
import { SpotifyApiError, SpotifyAuthError } from "../web/spotify-api.ts";
import type { StopReason } from "./types.ts";
import { YouTubeError, sanitizeCode } from "./youtube.ts";

// 엔진(engine.ts)과 빼기(remove-item.ts)가 함께 쓰는 멈춤 처리. engine.ts에서 옮겨 왔을 뿐 동작은 그대로다.

/** 멈춘 이유를 담아 던지는 오류 */
export class Stop extends Error {
  readonly reason: StopReason;
  readonly resetAt?: number;
  constructor(reason: StopReason, resetAt?: number) {
    super(reason);
    this.reason = reason;
    if (resetAt !== undefined) this.resetAt = resetAt;
  }
}

export const RETRIES = 3;
export const backoff = (n: number) => 1000 * 2 ** n;

/**
 * 멈춘 이유를 담은 Stop으로 바꾼다. 화면·진단에 쓸 짧은 오류 코드는 `note`로 남긴다(영문·숫자·`_-.`뿐).
 * `now`는 한도 때문에 멈췄을 때 다시 되는 시각(태평양 시간 자정)을 구하는 데 쓴다.
 */
export function toStopReason(e: unknown, now: number, note: (code: string) => void): Stop {
  if (e instanceof Stop) return e;
  if (e instanceof YouTubeError) {
    note(e.code);
    switch (e.kind) {
      case "quota":
        return new Stop("quota", nextPacificMidnight(now));
      case "auth":
        return new Stop("auth");
      case "no-channel":
        return new Stop("no-channel");
      case "not-enabled":
        return new Stop("api-disabled");
      case "permission":
        return new Stop("permission");
      case "rate":
      case "server":
      case "network":
        return new Stop("network");
      default:
        return new Stop("error");
    }
  }
  if (e instanceof SpotifyAuthError) {
    note("sp-auth");
    return new Stop("spotify-auth");
  }
  if (e instanceof SpotifyApiError) {
    note(`sp-${e.status}`);
    return new Stop("error");
  }
  // 예상하지 못한 오류: 이름만 남긴다(메시지에는 무엇이 섞여 있을지 모른다).
  note(`app-${sanitizeCode(e instanceof Error ? e.name : "unknown", 30)}`);
  return new Stop("error");
}
