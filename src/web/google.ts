import { GOOGLE_SCOPE } from "./config.ts";

const GSI_SRC = "https://accounts.google.com/gsi/client";

/** 쓰는 GIS 부분만 좁게 정의한다(테스트에서 가짜로 바꾸기 쉽게). */
export interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
}
export interface GisLike {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (r: GisTokenResponse) => void;
    error_callback?: (e: { type?: string }) => void;
  }): { requestAccessToken(overrideConfig?: { prompt?: string }): void };
  hasGrantedAllScopes(r: GisTokenResponse, first: string, ...rest: string[]): boolean;
  revoke(token: string, done: () => void): void;
}

export type GoogleFailure = "no-client-id" | "not-ready" | "closed" | "blocked" | "denied" | "scope" | "error";
export type GoogleResult = { ok: true } | { ok: false; reason: GoogleFailure };

const gisOf = () => (globalThis as { google?: { accounts?: { oauth2?: GisLike } } }).google?.accounts?.oauth2;

/**
 * GIS 스크립트를 미리 읽어 둔다. 팝업은 사용자가 누른 순간에 바로 열려야 하므로 누르기 전에 불러야 한다.
 * 실패하면 그 script 요소를 지우고 undefined를 돌려준다. 다시 부르면 새 요소로 다시 시도한다.
 */
export function loadGoogleScript(doc: Document = document): Promise<GisLike | undefined> {
  if (gisOf()) return Promise.resolve(gisOf());
  // 이전에 실패했거나 아직 끝나지 않은 요소는 버리고 새로 만든다(실패한 요소는 다시 읽지 않는다).
  for (const old of Array.from(doc.querySelectorAll(`script[src="${GSI_SRC}"]`))) old.remove();
  return new Promise((resolve) => {
    const s = doc.createElement("script");
    const fail = () => {
      s.remove();
      resolve(undefined);
    };
    s.addEventListener("load", () => {
      const g = gisOf();
      if (g) resolve(g);
      else fail();
    });
    s.addEventListener("error", fail);
    s.src = GSI_SRC;
    s.async = true;
    doc.head.appendChild(s);
  });
}

export interface GoogleSession {
  /** 준비가 끝났는지(토큰 클라이언트 생성됨) */
  readonly ready: boolean;
  /** 사용자가 누른 핸들러 안에서 바로 불러야 한다. await 뒤에 부르면 팝업이 막힌다. */
  request(): Promise<GoogleResult>;
  connected(): boolean;
  /** 유효한 토큰. 연결돼 있지 않거나 만료됐으면 undefined. 저장하지 말고 호출할 때마다 받는다. */
  accessToken(): string | undefined;
  /** 연결 해제. 성공 여부와 무관하게 메모리의 토큰은 지운다. */
  disconnect(): Promise<boolean>;
}

export function createGoogleSession(opts: { clientId: string; gis: GisLike | undefined; now?: () => number }): GoogleSession {
  const now = opts.now ?? Date.now;
  // 메모리에만 둔다.
  let token: { value: string; expiresAt: number } | undefined;
  let pending: ((r: GoogleResult) => void) | undefined;

  const settle = (r: GoogleResult) => {
    const p = pending;
    pending = undefined;
    p?.(r);
  };

  const gis = opts.gis;
  const client =
    gis && opts.clientId
      ? gis.initTokenClient({
          client_id: opts.clientId,
          scope: GOOGLE_SCOPE,
          callback: (r) => {
            if (r.error || !r.access_token) return settle({ ok: false, reason: r.error === "access_denied" ? "denied" : "error" });
            if (!gis.hasGrantedAllScopes(r, GOOGLE_SCOPE)) {
              // 필요한 권한이 빠졌다. 받은 토큰은 쓰지 않고 철회한다.
              gis.revoke(r.access_token, () => {});
              return settle({ ok: false, reason: "scope" });
            }
            token = { value: r.access_token, expiresAt: now() + (Number(r.expires_in) || 3600) * 1000 };
            settle({ ok: true });
          },
          error_callback: (e) => settle({ ok: false, reason: e.type === "popup_failed_to_open" ? "blocked" : e.type === "popup_closed" ? "closed" : "error" }),
        })
      : undefined;

  return {
    get ready() {
      return !!client;
    },
    request() {
      if (!opts.clientId) return Promise.resolve({ ok: false, reason: "no-client-id" });
      if (!client) return Promise.resolve({ ok: false, reason: "not-ready" });
      const done = new Promise<GoogleResult>((resolve) => {
        pending = resolve;
      });
      client.requestAccessToken(); // 동기 호출: 사용자 탭 안에서 팝업이 열린다.
      return done;
    },
    connected: () => !!token && token.expiresAt > now(),
    accessToken: () => (token && token.expiresAt > now() ? token.value : undefined),
    disconnect() {
      const t = token;
      token = undefined;
      if (!t || !gis) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        let finished = false;
        const end = (ok: boolean) => {
          if (!finished) {
            finished = true;
            resolve(ok);
          }
        };
        setTimeout(() => end(false), 8000);
        try {
          gis.revoke(t.value, () => end(true));
        } catch {
          end(false);
        }
      });
    },
  };
}
