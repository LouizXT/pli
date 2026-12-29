import type { EngineDeps } from "./engine.ts";
import { RETRIES, Stop, backoff, toStopReason } from "./stop.ts";
import type { StopReason } from "./types.ts";
import { YouTubeError, type PlaylistEntry } from "./youtube.ts";

/**
 * 플레이리스트에서 영상을 빼는(playlistItems DELETE) 유일한 곳.
 * 사용자가 목록에서 직접 고르고 한 번 더 확인한 영상만 뺀다(`confirmed: true`). 자동 경로는 이 함수를 부르지 않는다.
 * (tests/transfer-import.test.ts가 이 파일 밖에서 DELETE를 부르지 않는지 검사한다.)
 */
export interface RemoveResult {
  /** 항목을 모두 뺀 영상 id(이미 없던 것 포함) */
  removed: string[];
  stop?: StopReason;
  resetAt?: number;
  /** 멈춘 오류의 짧은 코드(영문·숫자·`_-.`뿐) */
  detail?: string;
}

type RemoveDeps = Pick<EngineDeps, "yt" | "http" | "now" | "sleep" | "signal">;

export async function removeExtras(
  deps: RemoveDeps,
  args: { ytPlaylistId: string; channelId: string; videoIds: string[]; /** 지우지 않을 영상(곡에 배정된 것) */ keep: readonly string[]; confirmed: boolean },
): Promise<RemoveResult> {
  if (args.confirmed !== true) throw new Error("확인하기 전에는 영상을 뺄 수 없어요.");
  const removed: string[] = [];
  let detail: string | undefined;
  const stopOf = (e: unknown): Stop =>
    toStopReason(e, deps.now(), (code) => {
      detail = code;
    });
  const pause = () => {
    if (deps.signal?.aborted) throw new Stop("paused");
  };
  /** 다시 해도 안전한 읽기 호출(rate·5xx·끊김은 기다렸다 다시) */
  const read = async <T>(fn: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      pause();
      try {
        return await fn();
      } catch (e) {
        if (e instanceof YouTubeError && (e.kind === "rate" || e.kind === "server" || e.kind === "network") && attempt < RETRIES) {
          await deps.sleep(backoff(attempt));
          continue;
        }
        throw stopOf(e);
      }
    }
  };
  const result = (stop?: Stop): RemoveResult => ({
    removed,
    ...(stop ? { stop: stop.reason } : {}),
    ...(stop?.resetAt !== undefined ? { resetAt: stop.resetAt } : {}),
    ...(stop && detail ? { detail } : {}),
  });

  try {
    // 지금 연결된 계정이 이 목록을 가져온 계정과 같은지 확인한다.
    const channel = await read(() => deps.yt.myChannelId());
    if (!channel) throw new Stop("no-channel");
    if (channel !== args.channelId) throw new Stop("account-changed");

    // 지우기 직전에 목록을 새로 읽는다: 고른 영상이면서 지우지 않을 영상(keep)이 아닌 항목만 지운다(같은 영상이 여러 번 있으면 모두).
    const want = new Set(args.videoIds);
    const keep = new Set(args.keep);
    const targets = (await read(() => deps.yt.playlistEntries(args.ytPlaylistId))).filter((e) => want.has(e.videoId) && !keep.has(e.videoId));
    const left = new Map<string, number>();
    for (const t of targets) left.set(t.videoId, (left.get(t.videoId) ?? 0) + 1);
    for (const t of targets) {
      await deleteOne(t);
      const n = (left.get(t.videoId) ?? 1) - 1;
      left.set(t.videoId, n);
      if (n === 0) removed.push(t.videoId);
    }
    return result();
  } catch (e) {
    return result(stopOf(e));
  }

  /** 항목 하나 지우기. 404는 이미 없는 것으로 본다. 결과를 모르는 실패는 목록을 다시 읽어 그 항목이 남아 있을 때만 다시 지운다. */
  async function deleteOne(item: PlaylistEntry): Promise<void> {
    for (let failures = 0; ; ) {
      pause();
      try {
        await deps.http.del("playlistItems", { id: item.itemId });
        return;
      } catch (e) {
        if (!(e instanceof YouTubeError)) throw e;
        if (e.kind === "not-found") return;
        if (e.kind !== "rate" && !e.outcomeUnknown) throw e; // 한도·로그인·권한 등: 지금까지 지운 것과 함께 멈춘다
        detail = e.code;
        if (e.outcomeUnknown) {
          const now = await read(() => deps.yt.playlistEntries(args.ytPlaylistId));
          if (!now.some((x) => x.itemId === item.itemId)) return; // 이미 지워졌다
        }
        if (++failures > RETRIES) throw new Stop("network");
        await deps.sleep(backoff(failures - 1));
      }
    }
  }
}
