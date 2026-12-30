import { useState } from "react";
import { buildDiagnostics } from "../transfer/diagnostics.ts";
import type { LockManagerLike } from "../transfer/locks.ts";
import type { emptyCounts, StopReason } from "../transfer/types.ts";
import { Button } from "./ui.tsx";

// 옮기기·결과·가져온 목록 검사 화면이 함께 쓰는 문구와 작은 조각.

export const YT_WATCH = "https://www.youtube.com/watch?v=";
export const MUSIC_SEARCH = "https://music.youtube.com/search?q=";
export const YT_TERMS = "https://www.youtube.com/t/terms";
export const NOT_FOUND_NOTE = "앱이 찾지 못한 곡이에요. 유튜브 뮤직에는 있을 수 있어요. 뮤직비디오나 다른 영상으로 대신하지 않아요.";

export const STOP_TEXT: Record<StopReason, (resetText: string) => string> = {
  finished: () => "",
  paused: () => "멈췄어요. 「이어서 옮기기」를 누르면 계속해요.",
  quota: (t) => `오늘 YouTube 하루 한도를 다 썼어요. ${t} 이후에 「이어서 옮기기」를 눌러 주세요.`,
  "search-limit": (t) => `오늘 찾기 한도를 다 썼어요. 이미 찾은 곡은 넣었어요. 못 찾은 곡의 나머지 검색은 ${t} 이후에 「이어서 옮기기」를 누르면 이어서 해요.`,
  auth: () => "Google 연결이 풀렸어요. 다시 연결한 뒤 「이어서 옮기기」를 눌러 주세요.",
  "account-changed": () => "처음 시작할 때와 다른 Google 계정이에요. 원래 계정으로 다시 연결해 주세요.",
  "no-channel": () => "이 Google 계정에는 YouTube 채널이 없어요. YouTube에서 채널을 먼저 만든 뒤 다시 해 주세요.",
  "not-owner": () => "내가 만든 플레이리스트가 아니라서 옮기지 않았어요.",
  "target-missing": () => "고른 YouTube 플레이리스트가 내 목록에 없어요. 지웠거나 다른 Google 계정일 수 있어요. 「가져온 목록 검사하기」를 처음부터 다시 해 주세요.",
  network: () => "네트워크나 YouTube 문제로 멈췄어요. 잠시 뒤 「이어서 옮기기」를 눌러 주세요.",
  "api-disabled": () => "이 사이트의 Google 프로젝트에서 YouTube Data API가 꺼져 있어요. Google Cloud 콘솔에서 「YouTube Data API v3」를 사용 설정한 뒤(몇 분 걸릴 수 있어요) 다시 해 주세요.",
  permission: () => "YouTube 권한이 부족해요. Google을 다시 연결하고 요청하는 권한을 모두 허용해 주세요.",
  "spotify-auth": () => "Spotify 로그인이 풀렸어요. 다시 로그인한 뒤 「이어서 옮기기」를 눌러 주세요.",
  error: () => "예상하지 못한 문제로 멈췄어요. 잠시 뒤 다시 해 주세요.",
};
/** 멈춤 화면의 제목. 설명은 STOP_TEXT를 그대로 쓴다. */
export const STOP_TITLE: Record<StopReason, string> = {
  finished: "",
  paused: "멈췄어요",
  quota: "오늘 YouTube 한도를 다 썼어요",
  "search-limit": "오늘 찾기 한도를 다 썼어요",
  auth: "Google 연결이 풀렸어요",
  "account-changed": "다른 Google 계정이에요",
  "no-channel": "YouTube 채널이 없어요",
  "not-owner": "옮길 수 없는 플레이리스트예요",
  "target-missing": "고른 YouTube 플레이리스트가 없어요",
  network: "잠시 연결이 끊겼어요",
  "api-disabled": "YouTube Data API가 꺼져 있어요",
  permission: "YouTube 권한이 부족해요",
  "spotify-auth": "Spotify 로그인이 풀렸어요",
  error: "예상하지 못한 문제로 멈췄어요",
};
/** 제목과 같은 뜻을 되풀이하는 설명의 첫 문장을 뺀다(남는 게 없으면 STOP_TEXT 그대로). STOP_TEXT 자체는 다른 곳에서 그대로 쓴다. */
const FIRST_SENTENCE_IS_TITLE: ReadonlySet<StopReason> = new Set(["paused", "quota", "search-limit", "auth", "account-changed", "no-channel", "target-missing", "api-disabled", "permission", "spotify-auth", "error"]);
export function stopBody(stop: StopReason, resetText: string): string {
  const full = STOP_TEXT[stop](resetText);
  if (!FIRST_SENTENCE_IS_TITLE.has(stop)) return full;
  const i = full.indexOf(". ");
  const rest = i < 0 ? "" : full.slice(i + 2).trim();
  return rest || full;
}
export const NEEDS_GOOGLE: ReadonlySet<StopReason> = new Set(["auth", "account-changed", "permission"]);
/** 오류 코드를 같이 보여 줄 멈춤(곡 정보·토큰이 없는 짧은 코드) */
export const SHOWS_CODE: ReadonlySet<StopReason> = new Set(["network", "error", "api-disabled", "permission", "spotify-auth", "auth"]);

/** 탭끼리 동시에 쓰지 않게 하는 Web Locks(없으면 undefined) */
export const lockManager = (): LockManagerLike | undefined => (typeof navigator !== "undefined" && "locks" in navigator ? (navigator.locks as unknown as LockManagerLike) : undefined);

export const fmtDur = (s?: number) => (s === undefined ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);
export const artistLine = (a: string[]) => a.join(", ");

export function Diagnostics({ counts, stats }: { counts: ReturnType<typeof emptyCounts>; stats: Parameters<typeof buildDiagnostics>[1] }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(buildDiagnostics(counts, stats));
      setState("ok");
    } catch {
      setState("fail");
    }
  };
  return (
    <div className="diag">
      <Button small onClick={() => void copy()}>
        진단 정보 복사
      </Button>
      <span className="muted small" role="status">
        {state === "ok" && " 복사했어요. 곡 정보는 들어 있지 않아요."}
        {state === "fail" && " 복사하지 못했어요."}
      </span>
    </div>
  );
}

