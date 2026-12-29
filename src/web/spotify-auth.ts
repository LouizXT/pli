import { codeChallenge, randomString } from "./pkce.ts";
import { PENDING_TTL_MS, clearTokens, saveTokens, savePending, takePending, type KV, type SpotifyTokens } from "./store.ts";
import { SPOTIFY_SCOPES } from "./config.ts";

const AUTHORIZE = "https://accounts.spotify.com/authorize";
const TOKEN = "https://accounts.spotify.com/api/token";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface AuthDeps {
  clientId: string;
  redirectUri: string;
  storage: KV;
  fetch: FetchFn;
  now: () => number;
}

/** 로그인 주소를 만들고 verifier·state를 sessionStorage에 둔다. */
export async function beginSpotifyLogin(deps: Pick<AuthDeps, "clientId" | "redirectUri" | "storage" | "now">): Promise<string> {
  const state = randomString(32);
  const verifier = randomString(96);
  savePending(deps.storage, { state, verifier, createdAt: deps.now() });
  const p = new URLSearchParams({
    client_id: deps.clientId,
    response_type: "code",
    redirect_uri: deps.redirectUri,
    state,
    scope: SPOTIFY_SCOPES,
    code_challenge_method: "S256",
    code_challenge: await codeChallenge(verifier),
  });
  return `${AUTHORIZE}?${p}`;
}

type TokenBody = { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };

function toTokens(body: TokenBody, now: number, previousRefresh?: string): SpotifyTokens | undefined {
  if (typeof body.access_token !== "string" || typeof body.expires_in !== "number") return undefined;
  // 갱신 응답에 refresh_token이 있으면 바꾸고(옛 것은 못 쓴다), 없으면 옛 것을 계속 쓴다.
  const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : previousRefresh;
  return { accessToken: body.access_token, expiresAt: now + body.expires_in * 1000, ...(refreshToken ? { refreshToken } : {}) };
}

/** 일시적인 문제(네트워크 오류, 429, 5xx 등). 저장된 로그인은 그대로 두고 다시 시도하게 한다. */
export class SpotifyRetryError extends Error {
  constructor() {
    super("일시적인 문제로 Spotify에 연결하지 못했어요.");
  }
}

interface TokenReply {
  status: number;
  body?: TokenBody;
}

/** 네트워크 오류는 status 0으로 돌려준다. */
async function postToken(deps: AuthDeps, form: Record<string, string>): Promise<TokenReply> {
  try {
    const res = await deps.fetch(TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      credentials: "omit",
    });
    const body: unknown = res.ok ? await res.json().catch(() => undefined) : undefined;
    return { status: res.status, ...(body && typeof body === "object" ? { body: body as TokenBody } : {}) };
  } catch {
    return { status: 0 };
  }
}

export type CallbackResult = { ok: true } | { ok: false; reason: "denied" | "state" | "expired" | "exchange" };

export interface CallbackEnv {
  location: { search: string; pathname: string };
  history: { replaceState(data: unknown, unused: string, url?: string): void };
}

/**
 * 콜백 처리. 가장 먼저 주소창에서 code·state를 지운다.
 * state는 한 번만 쓸 수 있고(꺼내면서 삭제), 10분이 지나면 거부한다.
 */
export async function completeSpotifyLogin(deps: AuthDeps, env: CallbackEnv): Promise<CallbackResult> {
  const params = new URLSearchParams(env.location.search);
  env.history.replaceState(null, "", env.location.pathname);
  const pending = takePending(deps.storage);
  const state = params.get("state");
  if (!pending || !state || state !== pending.state) return { ok: false, reason: "state" };
  if (deps.now() - pending.createdAt > PENDING_TTL_MS) return { ok: false, reason: "expired" };
  const code = params.get("code");
  if (params.get("error") || !code) return { ok: false, reason: "denied" };
  const reply = await postToken(deps, {
    grant_type: "authorization_code",
    code,
    redirect_uri: deps.redirectUri,
    client_id: deps.clientId,
    code_verifier: pending.verifier,
  });
  const tokens = reply.body && toTokens(reply.body, deps.now());
  if (!tokens) return { ok: false, reason: "exchange" };
  saveTokens(deps.storage, tokens);
  return { ok: true };
}

/**
 * 갱신. 성공하면 저장하고 새 토큰을 돌려준다.
 * Spotify가 토큰을 거절(HTTP 400/401, 예: invalid_grant)했을 때만 저장 값을 지우고 undefined를 돌려준다.
 * 네트워크 오류·429·5xx 등은 저장 값을 두고 SpotifyRetryError를 던진다.
 */
export async function refreshSpotify(deps: AuthDeps, current: SpotifyTokens): Promise<SpotifyTokens | undefined> {
  if (!current.refreshToken) {
    clearTokens(deps.storage);
    return undefined;
  }
  const reply = await postToken(deps, {
    grant_type: "refresh_token",
    refresh_token: current.refreshToken,
    client_id: deps.clientId,
  });
  if (reply.status === 400 || reply.status === 401) {
    clearTokens(deps.storage);
    return undefined;
  }
  const next = reply.body && toTokens(reply.body, deps.now(), current.refreshToken);
  if (!next) throw new SpotifyRetryError();
  saveTokens(deps.storage, next);
  return next;
}
