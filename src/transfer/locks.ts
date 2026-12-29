// 탭 두 개에서 동시에 옮기지 않게 Web Locks로 막고, 옮기는 동안 Screen Wake Lock으로 화면이 꺼지지 않게 한다.
// 둘 다 브라우저가 지원하지 않을 수 있으므로 없으면 사용자에게 알릴 수 있게 결과로 돌려준다.

export interface LockManagerLike {
  request<T>(name: string, options: { ifAvailable: true }, cb: (lock: unknown) => Promise<T>): Promise<T>;
}

export const LOCK_NAME = "pli-transfer";

/** 잠금을 얻으면 fn을 실행하고 끝나면 놓는다. 다른 탭이 쥐고 있으면 "busy". 지원하지 않으면 잠금 없이 실행한다("unsupported"로 표시). */
export async function withTransferLock<T>(
  locks: LockManagerLike | undefined,
  fn: () => Promise<T>,
): Promise<{ status: "ran" | "unsupported"; value: T } | { status: "busy" }> {
  if (!locks) return { status: "unsupported", value: await fn() };
  const r = await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => (lock === null ? undefined : { value: await fn() }));
  return r ? { status: "ran", value: r.value } : { status: "busy" };
}

export interface WakeLockSentinelLike {
  release(): Promise<void>;
}
export interface WakeLockLike {
  request(type: "screen"): Promise<WakeLockSentinelLike>;
}
export interface DocLike {
  visibilityState: string;
  addEventListener(type: "visibilitychange", cb: () => void): void;
  removeEventListener(type: "visibilitychange", cb: () => void): void;
}

export interface ScreenLock {
  /** 얻지 못하면 false(화면을 켜 두라고 안내한다). */
  acquire(): Promise<boolean>;
  release(): Promise<void>;
}

/** 화면이 다시 보이면 다시 얻는다(숨겨지면 브라우저가 자동으로 놓는다). */
export function createScreenLock(wake: WakeLockLike | undefined, doc: DocLike): ScreenLock {
  let sentinel: WakeLockSentinelLike | undefined;
  let wanted = false;
  const grab = async (): Promise<boolean> => {
    if (!wake) return false;
    try {
      sentinel = await wake.request("screen");
      return true;
    } catch {
      return false;
    }
  };
  const onVisible = () => {
    if (wanted && doc.visibilityState === "visible") void grab();
  };
  return {
    async acquire() {
      wanted = true;
      doc.addEventListener("visibilitychange", onVisible);
      return grab();
    },
    async release() {
      wanted = false;
      doc.removeEventListener("visibilitychange", onVisible);
      const s = sentinel;
      sentinel = undefined;
      try {
        await s?.release();
      } catch {
        /* 이미 놓였다 */
      }
    },
  };
}
