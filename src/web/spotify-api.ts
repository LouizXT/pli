import { SPOTIFY_IMAGE_HOSTS } from "./cover-hosts.ts";
import { SpotifyRetryError, refreshSpotify, type AuthDeps } from "./spotify-auth.ts";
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

/**
 * 목록 읽기 실패를 원인별 안내 문구로 바꾼다(번호만 보이고 응답 본문·계정 정보는 쓰지 않는다).
 * 403: 개발 모드 앱은 등록하지 않은 계정이 로그인돼도 API가 403을 준다. 주인의 Premium이 끊겨도 403이라 "없을 수 있어요"로만 말한다.
 */
export function playlistLoadErrorMessage(e: unknown): string {
  if (e instanceof SpotifyRetryError) return "일시적인 문제로 Spotify에 연결하지 못했어요. 로그인은 그대로예요. 잠시 뒤 다시 시도해 주세요.";
  if (e instanceof SpotifyApiError && e.status === 403) return "이 Spotify 계정은 아직 등록되지 않았을 수 있어요. 사이트 주인에게 등록을 요청해 주세요. (오류 403)";
  const base = "플레이리스트를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.";
  return e instanceof SpotifyApiError && e.status > 0 ? `${base} (오류 ${e.status})` : base;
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

/** 플레이리스트 커버 한 장. `url`은 하루 안에 만료되므로 저장하지 않고 메모리에서만 쓴다. */
export interface CoverImage {
  url: string;
  /** 너비(px). 응답이 null이면 없다 */
  width?: number;
}

/** 허용한 Spotify 이미지 서버(https, 호스트 정확히 일치, 사용자 정보·포트 없음)의 주소만 받는다. */
function trustedImageUrl(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || u.port || !SPOTIFY_IMAGE_HOSTS.includes(u.hostname)) return undefined;
    return v;
  } catch {
    return undefined;
  }
}

/** `images`는 큰 것부터 최대 3장이고 비어 있을 수 있다. 잘못된 항목은 조용히 버린다. */
export function parseImages(v: unknown): CoverImage[] {
  const out: CoverImage[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    if (!isObj(raw)) continue;
    const url = trustedImageUrl(raw.url);
    if (!url) continue;
    const w = raw.width;
    out.push({ url, ...(typeof w === "number" && Number.isFinite(w) && w > 0 ? { width: w } : {}) });
  }
  return out;
}

/**
 * 화면에 맞는 커버 한 장: 너비가 px 이상인 것 중 가장 작은 것. 없으면 너비를 모르는 첫 장(가장 큰 것), 그것도 없으면 가장 큰 것.
 * 너비를 모르는 것만 있으면 첫 장이다. 비어 있으면 undefined.
 */
export function pickCover(images: readonly CoverImage[] | undefined, px: number): CoverImage | undefined {
  if (!images || images.length === 0) return undefined;
  let fit: CoverImage | undefined;
  let biggest: CoverImage | undefined;
  for (const img of images) {
    if (img.width === undefined) continue;
    if (img.width >= px && (!fit || img.width < (fit.width ?? Infinity))) fit = img;
    if (!biggest || img.width > (biggest.width ?? 0)) biggest = img;
  }
  return fit ?? images.find((i) => i.width === undefined) ?? biggest ?? images[0];
}

export interface PlaylistSummary {
  id: string;
  name: string;
  ownerId: string;
  /** 곡 수. 응답에 없으면 undefined */
  total?: number;
  url?: string;
  /** 커버(허용한 이미지 서버의 것만). 없으면 필드가 없다 */
  images?: CoverImage[];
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
    const images = parseImages(raw.images);
    items.push({ id, name, ownerId, ...(total !== undefined ? { total } : {}), ...(url ? { url } : {}), ...(images.length > 0 ? { images } : {}) });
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
