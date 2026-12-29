import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { basicAuthValue, httpJson, readTokens, writeTokens, type FetchLike, type TokenSet, type TokenStore } from "./util.ts";

export const PORT = 8787;
const HOST = "127.0.0.1";
export type Provider = "spotify" | "google";

const CFG = {
  spotify: {
    authUrl: "https://accounts.spotify.com/authorize",
    tokenUrl: "https://accounts.spotify.com/api/token",
    scope: "playlist-read-private playlist-read-collaborative user-library-read",
    idVar: "SPOTIFY_CLIENT_ID",
    secretVar: "SPOTIFY_CLIENT_SECRET",
    extra: {} as Record<string, string>,
  },
  google: {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "openid https://www.googleapis.com/auth/youtube.force-ssl",
    idVar: "GOOGLE_CLIENT_ID",
    secretVar: "GOOGLE_CLIENT_SECRET",
    extra: { access_type: "offline", prompt: "consent" } as Record<string, string>,
  },
};

export const redirectUri = (p: Provider, port: number = PORT) => `http://${HOST}:${port}/callback/${p}`;
const b64url = (b: Buffer) => b.toString("base64url");

function toTokenSet(body: unknown, prev?: TokenSet): TokenSet {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.access_token !== "string") throw new Error("토큰 응답을 읽을 수 없음");
  const expires = typeof b.expires_in === "number" ? b.expires_in : 3600;
  const refresh = typeof b.refresh_token === "string" ? b.refresh_token : prev?.refresh_token;
  return { access_token: b.access_token, ...(refresh ? { refresh_token: refresh } : {}), expires_at: Date.now() + expires * 1000 - 60_000 };
}

/**
 * 토큰 요청. Spotify(Authorization Code, 공식 문서): Authorization: Basic base64(id:secret) 헤더, 본문에는 client 정보 없음.
 * Google: client_id/client_secret을 본문에 보낸다.
 */
export async function tokenRequest(f: FetchLike, p: Provider, params: Record<string, string>, env: NodeJS.ProcessEnv): Promise<unknown> {
  const c = CFG[p];
  const id = env[c.idVar] ?? "";
  const secret = env[c.secretVar] ?? "";
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  const body = new URLSearchParams(params);
  if (p === "spotify") headers.Authorization = basicAuthValue(id, secret);
  else {
    body.set("client_id", id);
    body.set("client_secret", secret);
  }
  return httpJson(f, c.tokenUrl, { method: "POST", headers, body });
}

/** 저장된 토큰을 읽고, 만료됐으면 갱신한다. 없으면 null. */
export async function getAccessToken(f: FetchLike, p: Provider, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const store = readTokens();
  const t = store[p];
  if (!t) return null;
  if (t.expires_at > Date.now()) return t.access_token;
  if (!t.refresh_token) return null;
  const next = toTokenSet(await tokenRequest(f, p, { grant_type: "refresh_token", refresh_token: t.refresh_token }, env), t);
  writeTokens({ ...store, [p]: next });
  return next.access_token;
}

/** 공급자가 돌려준 error 값을 짧고 안전한 문장으로. */
export function describeAuthError(raw: string): string {
  const clean = raw.replace(/[^\w .:-]/g, "").slice(0, 60).trim();
  return clean === "" ? "알 수 없는 오류" : clean;
}

export async function login(
  f: FetchLike,
  providers: Provider[] = ["spotify", "google"],
  env: NodeJS.ProcessEnv = process.env,
  opts: { tokensPath?: string; log?: (s: string) => void; port?: number } = {},
): Promise<void> {
  const log = opts.log ?? console.log;
  const port = opts.port ?? PORT;
  const pending = new Map<Provider, { state: string; verifier: string }>();
  const done = new Set<Provider>();
  const urls: string[] = [];
  for (const p of providers) {
    const state = b64url(randomBytes(16));
    const verifier = b64url(randomBytes(48));
    pending.set(p, { state, verifier });
    const c = CFG[p];
    const q = new URLSearchParams({
      response_type: "code",
      client_id: env[c.idVar] ?? "",
      redirect_uri: redirectUri(p, port),
      scope: c.scope,
      state,
      ...(p === "google" ? { code_challenge_method: "S256", code_challenge: b64url(createHash("sha256").update(verifier).digest()) } : {}),
      ...c.extra,
    });
    urls.push(`[${p}] ${c.authUrl}?${q}`);
  }

  await new Promise<void>((resolve, reject) => {
    const server = createServer((req, res) => {
      void (async () => {
        const u = new URL(req.url ?? "/", `http://${HOST}:${port}`);
        const m = /^\/callback\/(spotify|google)$/.exec(u.pathname);
        const p = m?.[1] as Provider | undefined;
        const ctx = p ? pending.get(p) : undefined;
        if (!p || !ctx) {
          res.writeHead(404).end("not found");
          return;
        }
        try {
          if (u.searchParams.get("state") !== ctx.state) throw new Error("state 불일치");
          const authError = u.searchParams.get("error");
          if (authError) throw new Error(`로그인 거부/실패: ${describeAuthError(authError)}`);
          const code = u.searchParams.get("code");
          if (!code) throw new Error("code 없음");
          const body = await tokenRequest(f, p, { grant_type: "authorization_code", code, redirect_uri: redirectUri(p, port), ...(p === "google" ? { code_verifier: ctx.verifier } : {}) }, env);
          const store: TokenStore = readTokens(opts.tokensPath);
          writeTokens({ ...store, [p]: toTokenSet(body) }, opts.tokensPath);
          done.add(p);
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(`${p} 로그인 완료. 이 창을 닫아도 됩니다.`);
          log(`${p} 로그인 완료 (토큰은 .probe/tokens.json에 저장)`);
          if (done.size === providers.length) server.close(() => resolve());
        } catch (e) {
          res.writeHead(400).end("login failed");
          log(`${p} 로그인 실패: ${e instanceof Error ? e.message : "unknown"}`);
        }
      })();
    });
    server.on("error", reject);
    server.listen(port, HOST, () => {
      log(`아래 주소를 브라우저에서 차례로 여세요 (${HOST}:${port}에서 대기 중).\n`);
      for (const u of urls) log(u + "\n");
    });
  });
}
