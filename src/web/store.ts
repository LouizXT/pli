// 토큰은 sessionStorage에만 둔다. localStorage·IndexedDB·주소창·로그에는 절대 넣지 않는다.
export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SpotifyTokens {
  accessToken: string;
  refreshToken?: string;
  /** epoch ms */
  expiresAt: number;
}

export interface PendingAuth {
  state: string;
  verifier: string;
  /** epoch ms */
  createdAt: number;
}

export const KEYS = { tokens: "pli.spotify.tokens", pending: "pli.spotify.pending" } as const;
export const PENDING_TTL_MS = 10 * 60 * 1000;

function readJson(kv: KV, key: string): unknown {
  const raw = kv.getItem(key);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    kv.removeItem(key);
    return undefined;
  }
}

export function loadTokens(kv: KV): SpotifyTokens | undefined {
  const v = readJson(kv, KEYS.tokens);
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.accessToken !== "string" || typeof o.expiresAt !== "number") return undefined;
  return {
    accessToken: o.accessToken,
    expiresAt: o.expiresAt,
    ...(typeof o.refreshToken === "string" ? { refreshToken: o.refreshToken } : {}),
  };
}

export const saveTokens = (kv: KV, t: SpotifyTokens): void => kv.setItem(KEYS.tokens, JSON.stringify(t));
export const clearTokens = (kv: KV): void => kv.removeItem(KEYS.tokens);

export function savePending(kv: KV, p: PendingAuth): void {
  kv.setItem(KEYS.pending, JSON.stringify(p));
}

/** 꺼내면서 바로 지운다(한 번만 쓸 수 있다). */
export function takePending(kv: KV): PendingAuth | undefined {
  const v = readJson(kv, KEYS.pending);
  kv.removeItem(KEYS.pending);
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.state !== "string" || typeof o.verifier !== "string" || typeof o.createdAt !== "number") return undefined;
  return { state: o.state, verifier: o.verifier, createdAt: o.createdAt };
}

/** 이 사이트가 만든 모든 저장 값을 지운다. 우리는 localStorage에 아무것도 쓰지 않지만 혹시 있는 같은 이름도 지운다. */
export function wipeAll(session: KV, local?: KV): void {
  for (const k of Object.values(KEYS)) {
    session.removeItem(k);
    local?.removeItem(k);
  }
}
