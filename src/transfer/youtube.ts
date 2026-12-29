import { parseIsoDuration, type VideoInfo } from "../core/art-track.ts";

// YouTube Data API v3 (공식 문서의 주소·필드만 쓴다). 토큰은 호출할 때마다 getToken()으로 받는다(저장하지 않는다).
const API = "https://www.googleapis.com/youtube/v3";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type YouTubeErrorKind =
  | "quota" //          403 quotaExceeded (검색이면 검색 한도, 그 밖에는 전체 한도)
  | "rate" //           403 rateLimitExceeded, 429: 처리되지 않았다. 기다렸다 다시
  | "auth" //           401, 토큰 없음·만료
  | "no-channel" //     401 youtubeSignupRequired: 계정에 YouTube 채널이 없다
  | "duplicate" //      409 videoAlreadyInPlaylist
  | "manual-sort" //    400 manualSortRequired: position을 쓸 수 없는 플레이리스트
  | "not-found" //      404
  | "not-enabled" //    403 accessNotConfigured / SERVICE_DISABLED: 프로젝트에서 YouTube Data API가 꺼져 있다
  | "permission" //     403 insufficientPermissions: 토큰의 권한(scope)이 모자란다
  | "forbidden" //      그 밖의 403
  | "bad-request" //    그 밖의 400
  | "server" //         5xx: 처리됐는지 모른다
  | "network"; //       응답을 못 받음: 처리됐는지 모른다

/** 화면·진단 정보에 보여 줄 수 있게 영문·숫자·`_-.`만 남기고 짧게 자른다. 곡 정보나 토큰이 섞일 틈이 없다. */
export function sanitizeCode(s: string, max = 60): string {
  return s.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, max);
}

export class YouTubeError extends Error {
  readonly kind: YouTubeErrorKind;
  readonly status: number;
  readonly reason: string;
  constructor(kind: YouTubeErrorKind, status: number, reason = "") {
    super(`YouTube 요청이 실패했어요 (${status}${reason ? ` ${reason}` : ""}).`);
    this.kind = kind;
    this.status = status;
    this.reason = reason;
  }
  /** 짧은 오류 코드. 예: `yt-403-accessNotConfigured`, 응답이 없으면 `yt-network` */
  get code(): string {
    return this.status === 0 ? `yt-${this.kind}` : sanitizeCode(`yt-${this.status}${this.reason ? `-${this.reason}` : ""}`);
  }
  /** 서버가 요청을 처리했는지 모르는 경우(응답을 못 받았거나 5xx). */
  get outcomeUnknown(): boolean {
    return this.kind === "network" || this.kind === "server";
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

const NOT_ENABLED = new Set(["accessNotConfigured", "SERVICE_DISABLED"]);
const NO_PERMISSION = new Set(["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"]);

/** `reason`은 `error.errors[0].reason`, `detail`은 `error.details[].reason`(ErrorInfo). 둘 다 본다. */
export function classify(status: number, reason: string, detail = ""): YouTubeErrorKind {
  if (NOT_ENABLED.has(reason) || NOT_ENABLED.has(detail)) return "not-enabled";
  if (NO_PERMISSION.has(reason) || NO_PERMISSION.has(detail)) return "permission";
  if (status === 401) return reason === "youtubeSignupRequired" ? "no-channel" : "auth";
  if (status === 409 || reason === "videoAlreadyInPlaylist") return "duplicate";
  if (reason === "manualSortRequired") return "manual-sort";
  if (reason === "quotaExceeded") return "quota";
  if (reason === "rateLimitExceeded" || reason === "RATE_LIMIT_EXCEEDED" || status === 429) return "rate";
  if (status === 404) return "not-found";
  if (status >= 500) return "server";
  if (status === 403) return "forbidden";
  return "bad-request";
}

/** 응답 본문에서 오류 이유(`error.errors[0].reason`, `error.details[].reason`)만 읽는다. 다른 값은 쓰지 않는다. */
async function readReason(res: Response): Promise<{ reason: string; detail: string }> {
  try {
    const body: unknown = await res.json();
    const err = isObj(body) && isObj(body.error) ? body.error : undefined;
    const first = err && Array.isArray(err.errors) ? err.errors[0] : undefined;
    const det = err && Array.isArray(err.details) ? err.details.map((d) => (isObj(d) ? str(d.reason) : undefined)).find((r) => !!r) : undefined;
    return { reason: sanitizeCode((isObj(first) && str(first.reason)) || (err && str(err.status)) || "", 40), detail: sanitizeCode(det ?? "", 40) };
  } catch {
    return { reason: "", detail: "" };
  }
}

export interface YtHttp {
  get(path: string, params: Record<string, string>): Promise<unknown>;
  post(path: string, params: Record<string, string>, body: unknown): Promise<unknown>;
  /** DELETE. 성공(204)이면 본문이 없다. 지우는 함수는 remove-item.ts에만 있다. */
  del(path: string, params: Record<string, string>): Promise<void>;
}

export interface HttpDeps {
  fetch: FetchFn;
  /** 연결돼 있지 않으면 YouTubeError("auth")를 던진다. */
  getToken: () => string;
}

export function createYtHttp(deps: HttpDeps): YtHttp {
  /** 공통: 토큰을 붙여 보내고 오류를 분류한다. 성공이면 응답을 돌려준다(본문은 부르는 쪽이 읽는다). */
  const call = async (url: string, init: RequestInit): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${deps.getToken()}`);
    let res: Response;
    try {
      res = await deps.fetch(url, { ...init, headers, credentials: "omit" });
    } catch {
      throw new YouTubeError("network", 0);
    }
    if (!res.ok) {
      const { reason, detail } = await readReason(res);
      throw new YouTubeError(classify(res.status, reason, detail), res.status, reason || detail);
    }
    return res;
  };
  const send = async (url: string, init: RequestInit): Promise<unknown> => {
    const res = await call(url, init);
    try {
      return await res.json();
    } catch {
      // 2xx인데 본문을 못 읽음: 쓰기였다면 처리됐을 수 있다.
      throw new YouTubeError("server", res.status, "unreadable");
    }
  };
  return {
    get: (path, params) => send(`${API}/${path}?${new URLSearchParams(params)}`, { method: "GET" }),
    post: (path, params, body) =>
      send(`${API}/${path}?${new URLSearchParams(params)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    // 204는 본문이 없으므로 읽지 않는다.
    del: async (path, params) => void (await call(`${API}/${path}?${new URLSearchParams(params)}`, { method: "DELETE" })),
  };
}

export interface ChannelHit {
  channelId: string;
  title: string;
}

/** 채널 업로드 목록의 한 항목(제목과 영상 id만) */
export interface UploadItem {
  videoId: string;
  title: string;
}

/** 채널 하나에서 읽는 업로드 목록의 쪽 수 상한(50개씩) */
export const MAX_UPLOAD_PAGES = 10;

export interface MyPlaylist {
  id: string;
  description: string;
  title: string;
  /** 들어 있는 영상 수(읽지 못했으면 없음) */
  count?: number;
}

/** 플레이리스트 항목 하나: 항목 id(지울 때 쓴다)와 영상 id */
export interface PlaylistEntry {
  itemId: string;
  videoId: string;
}

/** 읽기와 플레이리스트 만들기. 곡을 넣는 함수는 여기 없다(add-audio.ts에만 있다). */
export interface YouTube {
  /** search.list 1회(검색 한도). 영상 id만 돌려준다. channelId가 있으면 그 채널 안에서만 찾는다. */
  search(query: string, channelId?: string): Promise<string[]>;
  /** search.list type=channel 1회(검색 한도). 채널 id와 이름만 돌려준다. */
  findChannels(query: string): Promise<ChannelHit[]>;
  /**
   * 채널의 업로드 목록(channels.list contentDetails → playlistItems.list), 최대 10쪽. 검색 한도를 쓰지 않는다.
   * 문서에 없는 동작이라 목록이 없거나(404)·막혀 있거나(403)·비어 있으면 읽은 만큼(없으면 빈 목록)만 돌려준다.
   */
  channelUploads(channelId: string): Promise<UploadItem[]>;
  /** videos.list. 읽지 못한 값은 undefined로 둔다(1차 문이 탈락시킨다). 50개씩 나눠 부른다. */
  videos(ids: string[]): Promise<VideoInfo[]>;
  /** channels.list(mine=true). 채널이 없으면 undefined. */
  myChannelId(): Promise<string | undefined>;
  /** playlists.list(mine=true) 전체 */
  myPlaylists(): Promise<MyPlaylist[]>;
  /** playlists.insert, 비공개 */
  createPrivatePlaylist(title: string, description: string): Promise<string>;
  /** playlistItems.list 전체의 videoId (순서대로) */
  playlistVideoIds(playlistId: string): Promise<string[]>;
  /** playlistItems.list 전체의 항목 id와 videoId (순서대로) */
  playlistEntries(playlistId: string): Promise<PlaylistEntry[]>;
}

export function createYouTube(http: YtHttp): YouTube {
  const playlistEntries = async (playlistId: string): Promise<PlaylistEntry[]> => {
    const out: PlaylistEntry[] = [];
    let pageToken: string | undefined;
    for (let guard = 0; guard < 200; guard++) {
      const body = await http.get("playlistItems", {
        part: "id,contentDetails",
        playlistId,
        maxResults: "50",
        fields: "nextPageToken,items(id,contentDetails(videoId))",
        ...(pageToken ? { pageToken } : {}),
      });
      for (const it of isObj(body) && Array.isArray(body.items) ? body.items : []) {
        const videoId = isObj(it) && isObj(it.contentDetails) ? str(it.contentDetails.videoId) : undefined;
        const itemId = isObj(it) ? str(it.id) : undefined;
        if (videoId && itemId) out.push({ itemId, videoId });
      }
      pageToken = isObj(body) ? str(body.nextPageToken) : undefined;
      if (!pageToken) break;
    }
    return out;
  };
  return {
    async search(query, channelId) {
      const body = await http.get("search", {
        part: "snippet",
        type: "video",
        ...(channelId ? { channelId } : {}),
        videoCategoryId: "10",
        maxResults: "50",
        q: query,
        fields: "items(id(videoId))",
      });
      const items = isObj(body) && Array.isArray(body.items) ? body.items : [];
      return items.map((i) => (isObj(i) && isObj(i.id) ? str(i.id.videoId) : undefined)).filter((id): id is string => !!id);
    },
    async findChannels(query) {
      const body = await http.get("search", {
        part: "snippet",
        type: "channel",
        maxResults: "50",
        q: query,
        fields: "items(id(channelId),snippet(channelTitle,title))",
      });
      const out: ChannelHit[] = [];
      for (const it of isObj(body) && Array.isArray(body.items) ? body.items : []) {
        if (!isObj(it)) continue;
        const channelId = isObj(it.id) ? str(it.id.channelId) : undefined;
        const sn = isObj(it.snippet) ? it.snippet : {};
        const title = str(sn.channelTitle) ?? str(sn.title);
        if (channelId && title) out.push({ channelId, title });
      }
      return out;
    },
    async videos(ids) {
      const out: VideoInfo[] = [];
      for (let i = 0; i < ids.length; i += 50) {
        const body = await http.get("videos", {
          part: "snippet,contentDetails",
          id: ids.slice(i, i + 50).join(","),
          maxResults: "50",
          fields: "items(id,snippet(title,channelTitle,channelId,description,categoryId),contentDetails(duration,licensedContent))",
        });
        for (const it of isObj(body) && Array.isArray(body.items) ? body.items : []) {
          if (!isObj(it)) continue;
          const id = str(it.id);
          if (!id) continue;
          const sn = isObj(it.snippet) ? it.snippet : {};
          const cd = isObj(it.contentDetails) ? it.contentDetails : {};
          const durationSec = parseIsoDuration(cd.duration);
          const licensed = typeof cd.licensedContent === "boolean" ? cd.licensedContent : undefined;
          out.push({
            id,
            title: str(sn.title),
            channelTitle: str(sn.channelTitle),
            ...(str(sn.channelId) ? { channelId: str(sn.channelId) } : {}),
            description: str(sn.description),
            categoryId: str(sn.categoryId),
            ...(durationSec !== undefined ? { durationSec } : {}),
            ...(licensed !== undefined ? { licensedContent: licensed } : {}),
          });
        }
      }
      return out;
    },
    async channelUploads(channelId) {
      const out: UploadItem[] = [];
      try {
        const ch = await http.get("channels", { part: "contentDetails", id: channelId, fields: "items(contentDetails(relatedPlaylists(uploads)))" });
        const first = isObj(ch) && Array.isArray(ch.items) ? ch.items[0] : undefined;
        const related = isObj(first) && isObj(first.contentDetails) && isObj(first.contentDetails.relatedPlaylists) ? first.contentDetails.relatedPlaylists : undefined;
        const uploads = related ? str(related.uploads) : undefined;
        if (!uploads) return out;
        let pageToken: string | undefined;
        for (let page = 0; page < MAX_UPLOAD_PAGES; page++) {
          const body = await http.get("playlistItems", {
            part: "snippet,contentDetails",
            playlistId: uploads,
            maxResults: "50",
            fields: "nextPageToken,items(snippet(title),contentDetails(videoId))",
            ...(pageToken ? { pageToken } : {}),
          });
          for (const it of isObj(body) && Array.isArray(body.items) ? body.items : []) {
            const videoId = isObj(it) && isObj(it.contentDetails) ? str(it.contentDetails.videoId) : undefined;
            const title = isObj(it) && isObj(it.snippet) ? str(it.snippet.title) : undefined;
            if (videoId && title) out.push({ videoId, title });
          }
          pageToken = isObj(body) ? str(body.nextPageToken) : undefined;
          if (!pageToken) break;
        }
      } catch (e) {
        // 업로드 목록은 문서에 없는 동작이다: 없거나 막혀 있으면 포기한다. 한도·로그인·네트워크 오류는 그대로 올린다.
        if (e instanceof YouTubeError && (e.kind === "not-found" || e.kind === "forbidden" || e.kind === "bad-request")) return out;
        throw e;
      }
      return out;
    },
    async myChannelId() {
      const body = await http.get("channels", { part: "id", mine: "true", fields: "items(id)" });
      const first = isObj(body) && Array.isArray(body.items) ? body.items[0] : undefined;
      return isObj(first) ? str(first.id) : undefined;
    },
    async myPlaylists() {
      const out: MyPlaylist[] = [];
      let pageToken: string | undefined;
      for (let guard = 0; guard < 100; guard++) {
        const body = await http.get("playlists", {
          part: "snippet,contentDetails",
          mine: "true",
          maxResults: "50",
          fields: "nextPageToken,items(id,snippet(title,description),contentDetails(itemCount))",
          ...(pageToken ? { pageToken } : {}),
        });
        for (const it of isObj(body) && Array.isArray(body.items) ? body.items : []) {
          if (!isObj(it)) continue;
          const id = str(it.id);
          if (!id) continue;
          const count = isObj(it.contentDetails) && typeof it.contentDetails.itemCount === "number" ? it.contentDetails.itemCount : undefined;
          out.push({
            id,
            description: (isObj(it.snippet) && str(it.snippet.description)) || "",
            title: (isObj(it.snippet) && str(it.snippet.title)) || "",
            ...(count !== undefined ? { count } : {}),
          });
        }
        pageToken = isObj(body) ? str(body.nextPageToken) : undefined;
        if (!pageToken) break;
      }
      return out;
    },
    async createPrivatePlaylist(title, description) {
      const body = await http.post(
        "playlists",
        { part: "snippet,status" },
        { snippet: { title: playlistTitle(title), description }, status: { privacyStatus: "private" } },
      );
      const id = isObj(body) ? str(body.id) : undefined;
      if (!id) throw new YouTubeError("server", 200, "no-id");
      return id;
    },
    playlistEntries,
    async playlistVideoIds(playlistId) {
      return (await playlistEntries(playlistId)).map((e) => e.videoId);
    },
  };
}

/** 원본 이름 그대로. 다만 제목에 쓸 수 없는 `<` `>`를 빼고, 길이 상한(150자)과 빈 이름을 맞춘다. */
export function playlistTitle(name: string): string {
  const t = name.replace(/[<>]/g, "").trim().slice(0, 150);
  return t === "" ? "PLI" : t;
}

/** 만든 플레이리스트 설명란의 표시. 저장 값이 없을 때 이 표시로 다시 찾는다. */
export const MARKER_PREFIX = "PLI:";
export const markerFor = (spotifyPlaylistId: string): string => `${MARKER_PREFIX}${spotifyPlaylistId}`;
export function hasMarker(description: string, spotifyPlaylistId: string): boolean {
  return description.split(/\s+/).includes(markerFor(spotifyPlaylistId));
}

/** 붙여넣은 링크에서 영상 id를 뽑는다. YouTube 주소가 아니면 undefined. */
export function parseVideoId(input: string): string | undefined {
  const text = input.trim();
  if (/^[\w-]{11}$/.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase();
  let id: string | null | undefined;
  if (host === "youtu.be") id = url.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host.endsWith(".youtube.com")) id = url.searchParams.get("v");
  return id && /^[\w-]{11}$/.test(id) ? id : undefined;
}
