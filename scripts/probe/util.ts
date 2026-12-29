import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type FetchLike = typeof fetch;

export const PROBE_DIR = ".probe";
export const TOKENS_PATH = `${PROBE_DIR}/tokens.json`;
export const MATCH_PATH = `${PROBE_DIR}/match.json`;
export const MAX_LIMIT = 20;

export interface TokenSet {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
}
export interface TokenStore {
  spotify?: TokenSet;
  google?: TokenSet;
}

/** 오류 메시지에 비밀 값이 섞이지 않게 한다. */
export function redact(text: string, secrets: (string | undefined)[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  }
  return out
    .replace(/Bearer\s+[\w.~+/=-]+/gi, "Bearer [redacted]")
    .replace(/Basic\s+[\w.~+/=-]+/gi, "Basic [redacted]")
    .replace(/(access_token|refresh_token|client_secret|code_verifier|code|key)=([^&\s"]+)/gi, "$1=[redacted]")
    .replace(/AIza[\w-]{20,}/g, "[redacted]");
}

/** API 오류. 메시지에는 상태 코드와 이유 코드만 넣고, 요청 URL·헤더·본문 전체는 넣지 않는다. */
export class ApiError extends Error {
  status: number;
  reason: string;
  constructor(status: number, reason: string) {
    super(`HTTP ${status}${reason ? ` (${reason})` : ""}`);
    this.name = "ApiError";
    this.status = status;
    this.reason = reason;
  }
}

function extractReason(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const b = body as Record<string, unknown>;
  const err = b.error;
  const clean = (v: unknown) => (typeof v === "string" && /^[\w .:-]{1,80}$/.test(v) ? v : "");
  if (typeof err === "string") return clean(err);
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    const first = Array.isArray(e.errors) ? (e.errors[0] as Record<string, unknown> | undefined) : undefined;
    return clean(first?.reason) || clean(e.status);
  }
  return "";
}

export async function httpJson(fetchFn: FetchLike, url: string, init: RequestInit = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, init);
  } catch {
    throw new ApiError(0, "network error");
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok) throw new ApiError(res.status, extractReason(body));
  return body;
}

export function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export function safeMessage(err: unknown, secrets: (string | undefined)[] = []): string {
  const msg = err instanceof Error ? err.message : String(err);
  return redact(msg, secrets);
}

export function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string | true> } {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith("--")) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[name] = next;
        i++;
      } else flags[name] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

/** --limit 값 해석: 기본 10, 상한 20. */
export function clampLimit(raw: string | true | undefined, fallback = 10): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (raw === true || !Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), MAX_LIMIT);
}

export function loadEnv(path = ".env"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function missingEnv(names: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  return names.filter((n) => !env[n]);
}

export function readTokens(path = TOKENS_PATH): TokenStore {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as TokenStore;
}

export function writeTokens(store: TokenStore, path = TOKENS_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(store, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function tokenSecrets(store: TokenStore): string[] {
  return [store.spotify?.access_token, store.spotify?.refresh_token, store.google?.access_token, store.google?.refresh_token].filter(
    (s): s is string => !!s,
  );
}

/** Spotify 토큰 요청의 Authorization 헤더 값: Basic base64(id:secret) */
export function basicAuthValue(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

export function envSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const list = ["SPOTIFY_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET", "SPOTIFY_CLIENT_ID", "GOOGLE_CLIENT_ID"]
    .map((n) => env[n])
    .filter((s): s is string => !!s);
  const id = env.SPOTIFY_CLIENT_ID;
  const secret = env.SPOTIFY_CLIENT_SECRET;
  if (id && secret) list.push(basicAuthValue(id, secret).slice("Basic ".length));
  return list;
}

/** Spotify 플레이리스트 id 또는 open.spotify.com URL / spotify: URI에서 id만 뽑는다. */
export function parsePlaylistId(input: string): string {
  const s = input.trim();
  const url = /open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\/([A-Za-z0-9]+)/.exec(s);
  if (url?.[1]) return url[1];
  const uri = /^spotify:playlist:([A-Za-z0-9]+)$/.exec(s);
  if (uri?.[1]) return uri[1];
  return s;
}

export type Cmd = "login" | "spotify" | "match" | "topic" | "transfer";

/** 명령(과 login의 공급자)별로 필요한 환경 변수만. */
export function envFor(cmd: Cmd, provider?: "spotify" | "google"): string[] {
  const sp = ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"];
  const go = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
  if (cmd === "spotify") return sp;
  if (cmd === "topic" || cmd === "transfer") return go;
  if (cmd === "match") return [...sp, ...go];
  return provider === "spotify" ? sp : provider === "google" ? go : [...sp, ...go];
}
