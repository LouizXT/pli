import { refreshSpotify, type AuthDeps } from "./spotify-auth.ts";
import { clearTokens, loadTokens } from "./store.ts";

const API = "https://api.spotify.com/v1";
const EXPIRY_MARGIN_MS = 60_000;

/** 로그인이 필요함(토큰 없음·갱신 실패·거부). */
export class SpotifyAuthError extends Error {
  constructor() {
    super("Spotify 로그인이 필요해요.");
  }
}

export class SpotifyApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Spotify 요청이 실패했어요 (${status}).`);
    this.status = status;
  }
}

export interface GetOptions {
  /**
   * `Accept-Language` 값(예: `ko`). 곡·가수·앨범 이름을 그 언어로 받는다.
   * 이 헤더는 CORS 안전 목록에 있어(값이 `0-9A-Za-z *,-.;=` 128자 이하) 따로 허용을 받을 필요가 없다. `Authorization` 때문에 사전 요청은 어차피 한다.
   */
  acceptLanguage?: string;
}

export interface SpotifyClient {
  get(pathOrUrl: string, opts?: GetOptions): Promise<unknown>;
}

/** CORS 안전 목록 값 조건(Fetch 표준): 이 모양이 아니면 헤더를 붙이지 않는다. */
const SAFE_LANGUAGE = /^[0-9A-Za-z *,\-.;=]{1,128}$/;

export function createSpotifyClient(deps: AuthDeps): SpotifyClient {
  let inflight: Promise<string> | undefined;

  const refresh = (): Promise<string> => {
    inflight ??= (async () => {
      try {
        const cur = loadTokens(deps.storage);
        const next = cur && (await refreshSpotify(deps, cur));
        if (!next) throw new SpotifyAuthError();
        return next.accessToken;
      } finally {
        inflight = undefined;
      }
    })();
    return inflight;
  };

  const send = (url: string, token: string, lang?: string) =>
    deps.fetch(url, {
      headers: { Authorization: `Bearer ${token}`, ...(lang && SAFE_LANGUAGE.test(lang) ? { "Accept-Language": lang } : {}) },
      credentials: "omit",
      // 언어만 다른 같은 URL의 응답이 브라우저 캐시로 섞이지 않게 한다(응답의 Vary에 Accept-Language가 없다).
      cache: "no-store",
    });

  return {
    async get(pathOrUrl, opts) {
      const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${API}${pathOrUrl}`;
      if (!url.startsWith(`${API}/`)) throw new SpotifyApiError(0);
      const cur = loadTokens(deps.storage);
      if (!cur) throw new SpotifyAuthError();
      let token = cur.accessToken;
      if (cur.expiresAt - deps.now() < EXPIRY_MARGIN_MS) token = await refresh();
      let res = await send(url, token, opts?.acceptLanguage);
      if (res.status === 401) {
        // 갱신은 한 번만. 그래도 401이면 다시 로그인.
        token = await refresh();
        res = await send(url, token, opts?.acceptLanguage);
        if (res.status === 401) {
          clearTokens(deps.storage);
          throw new SpotifyAuthError();
        }
      }
      if (!res.ok) throw new SpotifyApiError(res.status);
      return res.json();
    },
  };
}

// ---------- 응답 해석 ----------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export interface Me {
  /** 플레이리스트 `owner.id`와 비교하는 Spotify 사용자 id */
  id: string;
  displayName?: string;
}

export function parseMe(body: unknown): Me | undefined {
  if (!isObj(body)) return undefined;
  const id = str(body.id);
  if (!id) return undefined;
  const displayName = str(body.display_name);
  return { id, ...(displayName ? { displayName } : {}) };
}

export interface PlaylistSummary {
  id: string;
  name: string;
  ownerId: string;
  /** 곡 수. 응답에 없으면 undefined */
  total?: number;
  url?: string;
}

export function parsePlaylistPage(body: unknown): { items: PlaylistSummary[]; next?: string } {
  if (!isObj(body)) return { items: [] };
  const items: PlaylistSummary[] = [];
  for (const raw of Array.isArray(body.items) ? body.items : []) {
    if (!isObj(raw)) continue; // 삭제된 항목은 null로 온다
    const id = str(raw.id);
    const name = str(raw.name);
    if (!id || !name) continue;
    const ownerId = (isObj(raw.owner) && str(raw.owner.id)) || "";
    // `items.total`이 현재 이름, `tracks.total`은 폐기 예정이라 폴백으로만 쓴다.
    const countObj = isObj(raw.items) ? raw.items : isObj(raw.tracks) ? raw.tracks : undefined;
    const total = countObj && typeof countObj.total === "number" ? countObj.total : undefined;
    const url = isObj(raw.external_urls) ? str(raw.external_urls.spotify) : undefined;
    items.push({ id, name, ownerId, ...(total !== undefined ? { total } : {}), ...(url ? { url } : {}) });
  }
  return { items, ...(str(body.next) ? { next: str(body.next) as string } : {}) };
}

export async function fetchMe(client: SpotifyClient): Promise<Me> {
  const me = parseMe(await client.get("/me"));
  if (!me) throw new SpotifyApiError(0);
  return me;
}

/** 모든 쪽을 읽는다. */
export async function fetchAllPlaylists(client: SpotifyClient): Promise<PlaylistSummary[]> {
  const out: PlaylistSummary[] = [];
  let next: string | undefined = "/me/playlists?limit=50";
  for (let guard = 0; next && guard < 200; guard++) {
    const page = parsePlaylistPage(await client.get(next));
    out.push(...page.items);
    next = page.next;
  }
  return out;
}
