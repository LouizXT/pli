import { isArtTrack, isOfficialAudio, parseArtTrackDescription, type VideoInfo } from "../core/art-track.ts";
import { RULES_VERSION, closest, decide, normalizeText, splitTitle, type Evaluation, type Verdict } from "../core/match.ts";
import { LATER_METHODS, artistsOf, laterQuery, titlesOf, topicQuery, type LaterMethod } from "../core/names.ts";
import { SpotifyApiError, SpotifyAuthError } from "../web/spotify-api.ts";
import { nextPacificMidnight } from "../web/quota.ts";
import { NotAudioError, addAudio } from "./add-audio.ts";
import type { JobRecord, TrackRecord, TransferStore } from "./store.ts";
import { MAX_SEARCHES, SETTLED, emptyCounts, emptyStats, type Counts, type Method, type SourceItem, type Stats, type StopReason, type TrackStatus } from "./types.ts";
import { YouTubeError, hasMarker, markerFor, sanitizeCode, type YouTube, type YtHttp } from "./youtube.ts";

export interface SpotifySource {
  /** 로그인한 사용자의 Spotify id */
  meId(): Promise<string>;
  playlist(id: string): Promise<{ id: string; name: string; ownerId: string }>;
  /** 로컬 파일·에피소드·빈 항목은 건너뛰고 그 수를 돌려준다. */
  tracks(id: string, max?: number): Promise<{ tracks: SourceItem[]; skipped: number }>;
}

export interface EngineDeps {
  spotify: SpotifySource;
  yt: YouTube;
  http: YtHttp;
  store: TransferStore;
  now: () => number;
  /** 기다리는 함수(테스트에서는 즉시 끝나는 가짜) */
  sleep: (ms: number) => Promise<void>;
  /** abort되면 다음 호출 전에 멈춘다. */
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
}

export interface Progress {
  playlistId: string;
  name: string;
  total: number;
  counts: Counts;
  searches: number;
}

export interface RunResult {
  playlistId: string;
  name: string;
  stop: StopReason;
  /** 한도 때문에 멈췄을 때 다시 되는 시각(epoch ms) */
  resetAt?: number;
  counts: Counts;
  tracks: SourceItem[];
  rows: TrackRecord[];
  skippedLocal: number;
  /** 같은 곡이 목록에 여러 번 있어서 한 번만 처리한 수 */
  repeats: number;
  stats: Stats;
  /** 이 작업(대상 YouTube 플레이리스트 id 포함). 끝난 작업은 저장 값이 지워져서, 못 찾은 곡에 링크로 넣을 때 되살리는 데 쓴다. */
  job?: JobRecord;
}

class Stop extends Error {
  readonly reason: StopReason;
  readonly resetAt?: number;
  constructor(reason: StopReason, resetAt?: number) {
    super(reason);
    this.reason = reason;
    if (resetAt !== undefined) this.resetAt = resetAt;
  }
}
class SearchLimit extends Error {}

const RETRIES = 3;
const backoff = (n: number) => 1000 * 2 ** n;

/** 가수 채널의 업로드 목록: 본제목 → 영상 id들 */
type UploadIndex = Map<string, string[]>;

interface Ctx {
  deps: EngineDeps;
  stats: Stats;
  searchBlocked: boolean;
  /** 이번에 찾아 본 곡(진단용). 곡마다 가장 가까웠던 후보를 함께 기억한다. */
  searched: Set<string>;
  best: Map<string, Evaluation>;
  /** 정규화한 가수 이름 → 그 가수의 "- Topic" 채널 id들(최대 3개). 세션 동안 메모리에만 둔다. */
  channels: Map<string, string[]>;
  /** 채널 찾기(artist_channel)를 이미 한 가수(찾지 못한 가수도): 가수마다 한 번만 한다 */
  artistsSearched: Set<string>;
  /** 채널 id → 업로드 목록(읽지 못해 포기한 채널은 null) */
  uploads: Map<string, UploadIndex | null>;
  /** 채널 방법을 이미 써 본 곡 → 그때 알던 채널들(새 채널을 알게 되면 다시 쓸 수 있다) */
  channelTried: Map<string, string>;
  tallied: boolean;
}
const makeCtx = (deps: EngineDeps): Ctx => ({
  deps,
  stats: emptyStats(),
  searchBlocked: false,
  searched: new Set(),
  best: new Map(),
  channels: new Map(),
  artistsSearched: new Set(),
  uploads: new Map(),
  channelTried: new Map(),
  tallied: false,
});

const checkPause = (ctx: Ctx) => {
  if (ctx.deps.signal?.aborted) throw new Stop("paused");
};
const tally = (ctx: Ctx, code: string) => {
  ctx.stats.codes[code] = (ctx.stats.codes[code] ?? 0) + 1;
};
const resetAt = (ctx: Ctx) => nextPacificMidnight(ctx.deps.now());

/** 멈춘 이유를 담은 Stop으로 바꾼다. 화면·진단에 쓸 짧은 오류 코드도 남긴다(영문·숫자·`_-.`뿐). */
function toStop(ctx: Ctx, e: unknown): Stop {
  if (e instanceof Stop) return e;
  if (e instanceof YouTubeError) {
    ctx.stats.lastError = e.code;
    switch (e.kind) {
      case "quota":
        return new Stop("quota", resetAt(ctx));
      case "auth":
        return new Stop("auth");
      case "no-channel":
        return new Stop("no-channel");
      case "not-enabled":
        return new Stop("api-disabled");
      case "permission":
        return new Stop("permission");
      case "rate":
      case "server":
      case "network":
        return new Stop("network");
      default:
        return new Stop("error");
    }
  }
  if (e instanceof SpotifyAuthError) {
    ctx.stats.lastError = "sp-auth";
    return new Stop("spotify-auth");
  }
  if (e instanceof SpotifyApiError) {
    ctx.stats.lastError = `sp-${e.status}`;
    return new Stop("error");
  }
  // 예상하지 못한 오류: 이름만 남긴다(메시지에는 무엇이 섞여 있을지 모른다).
  ctx.stats.lastError = `app-${sanitizeCode(e instanceof Error ? e.name : "unknown", 30)}`;
  return new Stop("error");
}

/** 다시 해도 안전한 읽기 호출. 점점 늘려 가며 최대 3번 다시 해 본다. */
async function read<T>(ctx: Ctx, fn: () => Promise<T>, isSearch = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    checkPause(ctx);
    try {
      return await fn();
    } catch (e) {
      if (e instanceof YouTubeError) {
        if (e.kind === "quota" && isSearch) throw new SearchLimit();
        if ((e.kind === "rate" || e.kind === "server" || e.kind === "network") && attempt < RETRIES) {
          await ctx.deps.sleep(backoff(attempt));
          continue;
        }
      }
      throw toStop(ctx, e);
    }
  }
}

/** retry 곡이 지금까지 쓴 검색 방법(기록이 없으면 첫 검색만 한 것으로 본다) */
const triedOf = (r: TrackRecord): Method[] => (r.tried && r.tried.length > 0 ? r.tried : ["search_topic"]);

const countRows = (rows: Iterable<TrackRecord>): Counts => {
  const c = emptyCounts();
  for (const r of rows) c[r.status]++;
  return c;
};

interface RowExtra {
  videoId?: string;
  reviewIds?: string[];
  clearVideo?: boolean;
  tried?: Method[];
  confirmed?: boolean;
}

/** 한 플레이리스트의 작업 상태(메모리). 바꿀 때마다 저장하고 진행을 알린다. */
class Run {
  readonly rows = new Map<string, TrackRecord>();
  readonly index = new Map<string, number>();
  readonly inPlaylist = new Set<string>();
  readonly ctx: Ctx;
  readonly job: JobRecord;
  readonly name: string;
  constructor(ctx: Ctx, job: JobRecord, name: string) {
    this.ctx = ctx;
    this.job = job;
    this.name = name;
    job.order.forEach((id, i) => this.index.set(id, i));
  }
  progress() {
    this.ctx.deps.onProgress?.({
      playlistId: this.job.playlistId,
      name: this.name,
      total: this.job.order.length,
      counts: countRows(this.rows.values()),
      searches: this.ctx.stats.searches,
    });
  }
  private build(id: string, status: TrackStatus, extra: RowExtra): TrackRecord {
    const prev = this.rows.get(id);
    const videoId = extra.clearVideo ? undefined : (extra.videoId ?? prev?.videoId);
    // 확인 필요 후보는 곡이 끝날 때까지 남긴다(고른 영상이 거부돼도 다시 고를 수 있게).
    const reviewIds = extra.reviewIds ?? (SETTLED.has(status) ? undefined : prev?.reviewIds);
    // 시도한 방법은 retry일 때만, 직접 골랐다는 표시는 matched·adding일 때만 남긴다(다른 상태로 돌아가면 지운다).
    const tried = status === "retry" ? (extra.tried ?? prev?.tried) : undefined;
    const confirmed = status === "matched" || status === "adding" ? (extra.confirmed ?? prev?.confirmed) : undefined;
    return {
      playlistId: this.job.playlistId,
      trackId: id,
      status,
      ...(videoId ? { videoId } : {}),
      ...(reviewIds && reviewIds.length > 0 ? { reviewIds } : {}),
      ...(tried && tried.length > 0 ? { tried } : {}),
      ...(confirmed ? { confirmed: true as const } : {}),
      updatedAt: this.ctx.deps.now(),
    };
  }
  async set(id: string, status: TrackStatus, extra: RowExtra = {}) {
    const next = this.build(id, status, extra);
    this.rows.set(id, next);
    await this.ctx.deps.store.putTracks([next]);
    this.progress();
  }
  /** 여러 곡을 한 번에 저장한다(진행 알림은 부르는 쪽이 한 번만). */
  async setMany(entries: { id: string; status: TrackStatus; videoId?: string }[]) {
    const batch = entries.map((e) => this.build(e.id, e.status, e.videoId ? { videoId: e.videoId } : {}));
    for (const r of batch) this.rows.set(r.trackId, r);
    await this.ctx.deps.store.putTracks(batch);
  }
  /** 이 곡을 끼워 넣을 자리. 뒤에 이미 넣은 곡이 있을 때만 정한다(없으면 끝에 붙이면 된다). */
  positionFor(id: string): number | undefined {
    const i = this.index.get(id);
    if (i === undefined) return undefined;
    let before = 0;
    let laterAdded = false;
    for (const [rid, r] of this.rows) {
      if (r.status !== "added") continue;
      const j = this.index.get(rid);
      if (j === undefined) continue;
      if (j < i) before++;
      else if (j > i) laterAdded = true;
    }
    return laterAdded ? before : undefined;
  }
  settled(): boolean {
    return [...this.rows.values()].every((r) => SETTLED.has(r.status));
  }
}

// ---------- 곡 찾기 ----------

type Lookup =
  | { kind: "cached"; videoId: string }
  | {
      kind: "verdict";
      verdict: Verdict;
      fromCache: boolean;
      /** false면 더 찾을 방법이 남았다(곡은 retry로 남고, `tried`가 지금까지 쓴 검색 방법이다). */
      final: boolean;
      tried?: Method[];
    }
  | { kind: "blocked" };

const NOT_FOUND_VERDICT: Verdict = { status: "not_found", reviewIds: [], officialOnly: false, evaluations: [] };

/** 판정 결과를 저장한다(찾음·확인 필요·음원 못 찾음). 끝난 판정만 저장한다: 더 찾을 방법이 남은 곡은 저장하지 않는다. */
async function persist(ctx: Ctx, track: SourceItem, verdict: Verdict) {
  const { store, now } = ctx.deps;
  const at = now();
  if (verdict.status === "matched" && verdict.videoId) await store.putResult({ trackId: track.id, outcome: "matched", videoId: verdict.videoId, rules: RULES_VERSION, at });
  else if (verdict.status === "review" && verdict.reviewIds.length > 0) await store.putResult({ trackId: track.id, outcome: "review", reviewIds: verdict.reviewIds, rules: RULES_VERSION, at });
  else if (verdict.status === "not_found") await store.putResult({ trackId: track.id, outcome: "not_found", rules: RULES_VERSION, at });
}

/** 판정하고 곡마다 가장 가까웠던 후보를 기억한다. */
function judge(ctx: Ctx, track: SourceItem, videos: VideoInfo[]): Verdict {
  const verdict = decide(track, videos);
  ctx.searched.add(track.id);
  const c = closest(verdict.evaluations);
  const cur = ctx.best.get(track.id);
  if (c && (!cur || c.rank > cur.rank)) ctx.best.set(track.id, c);
  return verdict;
}

const mergeVideos = (a: VideoInfo[], b: VideoInfo[]): VideoInfo[] => {
  const seen = new Set(a.map((v) => v.id));
  return [...a, ...b.filter((v) => !seen.has(v.id))];
};

/** 더 찾지 않아도 되는 판정: 확정이거나 아트 트랙 후보가 있는 확인 필요. 공식 업로드만 있으면 더 찾아본다. */
const good = (v: Verdict): boolean => v.status === "matched" || (v.status === "review" && !v.officialOnly);

const TOPIC_SUFFIX = / - Topic$/;

const MAX_CHANNELS_PER_ARTIST = 3;

function rememberChannel(ctx: Ctx, name: string, channelId: string) {
  const list = ctx.channels.get(name) ?? [];
  if (!list.includes(channelId) && list.length < MAX_CHANNELS_PER_ARTIST) ctx.channels.set(name, [...list, channelId]);
}

/**
 * 검색 결과에서 원하는 가수의 "- Topic" 채널 id를 기억한다(이름이 같은 다른 가수일 수 있어 확정에는 쓰지 않는다: 영상은 판정을 따로 거친다).
 * 이름이 " - Topic"으로 끝나는 채널만 배운다: licensedContent로 통과한 가수 채널은 뮤직비디오가 섞여 있어 배우지 않는다.
 */
function learnChannels(ctx: Ctx, track: SourceItem, videos: VideoInfo[]) {
  const wanted = new Set(artistsOf(track).map(normalizeText).filter((a) => a !== ""));
  for (const v of videos) {
    if (!v.channelId || !TOPIC_SUFFIX.test(v.channelTitle ?? "") || !isArtTrack(v).ok) continue;
    const name = normalizeText((v.channelTitle ?? "").replace(TOPIC_SUFFIX, ""));
    if (wanted.has(name)) rememberChannel(ctx, name, v.channelId);
  }
}

/** 이 곡의 가수 "- Topic" 채널 id들(아직 모르면 빈 목록, 최대 3개) */
const channelsFor = (ctx: Ctx, track: SourceItem): string[] =>
  [...new Set(artistsOf(track).flatMap((a) => ctx.channels.get(normalizeText(a)) ?? []))].slice(0, MAX_CHANNELS_PER_ARTIST);
const channelFor = (ctx: Ctx, track: SourceItem): string | undefined => channelsFor(ctx, track)[0];
/** 채널 찾기를 가수마다 한 번만 하기 위한 열쇠(곡의 첫 번째 가수) */
const artistKey = (track: SourceItem): string => normalizeText(track.artists[0] ?? "");

/** 방법별 후보 수와 그 중 음원(isArtTrack 통과) 수를 센다. */
function tallyCandidates(ctx: Ctx, m: Method, videos: VideoInfo[]) {
  const st = ctx.stats.methods[m];
  st.candidates += videos.length;
  st.audio += videos.filter((v) => isArtTrack(v).ok).length;
}

const CHANNEL_MAX_IDS = 20;

async function uploadIndex(ctx: Ctx, channelId: string): Promise<UploadIndex | undefined> {
  if (ctx.uploads.has(channelId)) return ctx.uploads.get(channelId) ?? undefined;
  const list = await read(ctx, () => ctx.deps.yt.channelUploads(channelId));
  if (list.length === 0) {
    ctx.uploads.set(channelId, null); // 비었거나 읽을 수 없다: 이 채널은 포기한다
    ctx.stats.uploadsUnreadable++;
    return undefined;
  }
  const index: UploadIndex = new Map();
  for (const u of list) {
    const base = splitTitle(u.title).base;
    const ids = index.get(base);
    if (ids) ids.push(u.videoId);
    else index.set(base, [u.videoId]);
  }
  ctx.uploads.set(channelId, index);
  return index;
}

const count = (ctx: Ctx, m: Method, found?: boolean) => {
  const st = ctx.stats.methods[m];
  if (found === undefined) st.tried++;
  else if (found) st.found++;
};

/**
 * 가수 채널 방법(검색 한도를 쓰지 않는다): 곡의 가수 "- Topic" 채널을 알고 있으면 그 업로드 목록에서 제목이 맞는 영상만 골라 videos.list로 읽는다.
 * 곡마다 한 번만 쓴다. 채널을 모르거나 이미 썼으면 undefined, 목록을 못 읽었으면 빈 배열.
 */
async function viaChannel(ctx: Ctx, track: SourceItem): Promise<VideoInfo[] | undefined> {
  const channelIds = channelsFor(ctx, track);
  if (channelIds.length === 0) return undefined;
  const sig = channelIds.join(",");
  if (ctx.channelTried.get(track.id) === sig) return undefined;
  ctx.channelTried.set(track.id, sig);
  count(ctx, "channel");
  const ids: string[] = [];
  for (const channelId of channelIds) {
    const index = await uploadIndex(ctx, channelId);
    if (index) ids.push(...titlesOf(track).flatMap((t) => index.get(splitTitle(t).base) ?? []));
  }
  const unique = [...new Set(ids)].slice(0, CHANNEL_MAX_IDS);
  const videos = unique.length > 0 ? await read(ctx, () => ctx.deps.yt.videos(unique)) : [];
  ctx.stats.candidates += videos.length;
  tallyCandidates(ctx, "channel", videos);
  return videos;
}

/** search.list 1회 + videos.list. 검색 한도가 찼으면 undefined. */
async function searchVideos(ctx: Ctx, method: Method, query: string, channelId?: string): Promise<VideoInfo[] | undefined> {
  const { yt } = ctx.deps;
  ctx.stats.searches++; // 호출 전에 센다: 실패한 검색도 한도를 썼을 수 있다
  let ids: string[];
  try {
    ids = await read(ctx, () => yt.search(query, channelId), true);
  } catch (e) {
    if (e instanceof SearchLimit) {
      ctx.searchBlocked = true;
      return undefined;
    }
    throw e;
  }
  const videos: VideoInfo[] = ids.length > 0 ? await read(ctx, () => yt.videos(ids)) : [];
  ctx.stats.candidates += videos.length;
  tallyCandidates(ctx, method, videos);
  return videos;
}

/** 가수의 "- Topic" 채널 찾기: search.list type=channel 1회(검색 한도). 이름이 `가수 - Topic`과 정규화해서 똑같은 채널만 기억한다(최대 3개). 한도가 찼으면 false. */
async function findArtistChannels(ctx: Ctx, track: SourceItem, query: string): Promise<boolean> {
  const { yt } = ctx.deps;
  ctx.stats.searches++; // 호출 전에 센다
  ctx.artistsSearched.add(artistKey(track)); // 찾지 못해도 이 가수는 다시 찾지 않는다
  let hits: { channelId: string; title: string }[];
  try {
    hits = await read(ctx, () => yt.findChannels(query), true);
  } catch (e) {
    if (e instanceof SearchLimit) {
      ctx.searchBlocked = true;
      ctx.artistsSearched.delete(artistKey(track));
      return false;
    }
    throw e;
  }
  const wanted = new Set(artistsOf(track).map(normalizeText).filter((a) => a !== ""));
  const st = ctx.stats.methods.artist_channel;
  st.candidates += hits.length; // 채널 찾기로 나온 채널 수
  let kept = 0;
  for (const h of hits) {
    if (!TOPIC_SUFFIX.test(h.title)) continue;
    const name = normalizeText(h.title.replace(TOPIC_SUFFIX, ""));
    if (!wanted.has(name)) continue;
    rememberChannel(ctx, name, h.channelId);
    kept++;
  }
  st.audio += kept; // 그중 기억한 가수 "- Topic" 채널 수
  if (kept > 0) st.found++; // 그런 채널을 하나라도 찾은 횟수
  return true;
}

/**
 * 첫 찾기: 저장된 판정 → 가수 채널 → 검색 1회 → videos.list → decide(). YouTube에 아무것도 쓰지 않는다.
 * 저장된 판정(찾음·확인 필요·음원 못 찾음)은 규칙 버전이 같을 때만 쓴다. 확인 필요 후보는 쓰기 전에 videos.list와 1차 문으로 다시 확인한다.
 * 새로 찾은 not_found와 공식 업로드만 있는 확인 필요는 저장하지 않는다(나중 검색이 남아 있다). `final: false`가 그 표시다.
 */
async function findFirst(ctx: Ctx, track: SourceItem): Promise<Lookup> {
  const { store, now, yt } = ctx.deps;
  const hit = await store.getResult(track.id, now());
  if (hit) {
    if (hit.rules !== RULES_VERSION) await store.deleteResult(track.id);
    else if (hit.outcome === "matched" && hit.videoId) return { kind: "cached", videoId: hit.videoId };
    else if (hit.outcome === "not_found") return { kind: "verdict", verdict: NOT_FOUND_VERDICT, fromCache: true, final: true };
    else if (hit.outcome === "review" && hit.reviewIds) {
      const ids = hit.reviewIds;
      const ok = (await read(ctx, () => yt.videos(ids))).filter((v) => isArtTrack(v).ok || isOfficialAudio(v));
      const verdict = ok.length > 0 ? decide(track, ok) : NOT_FOUND_VERDICT;
      if (verdict.status !== "not_found") return { kind: "verdict", verdict, fromCache: true, final: true };
      await store.deleteResult(track.id); // 후보가 더는 음원이 아니다: 저장된 판정을 버리고 다시 찾는다
    } else await store.deleteResult(track.id);
  }
  let pool: VideoInfo[] = [];
  const viaCh = await viaChannel(ctx, track);
  if (viaCh && viaCh.length > 0) {
    const v = judge(ctx, track, viaCh);
    if (v.status === "matched") {
      count(ctx, "channel", true);
      await persist(ctx, track, v);
      return { kind: "verdict", verdict: v, fromCache: false, final: true };
    }
    pool = viaCh;
  }
  if (ctx.searchBlocked) return { kind: "blocked" };
  count(ctx, "search_topic");
  const found = await searchVideos(ctx, "search_topic", topicQuery(track));
  if (!found) return { kind: "blocked" };
  learnChannels(ctx, track, found);
  const verdict = judge(ctx, track, mergeVideos(pool, found));
  if (good(verdict)) count(ctx, "search_topic", true);
  const tried: Method[] = ["search_topic"];
  if (good(verdict) || !nextSearch(ctx, track, tried)) {
    await persist(ctx, track, verdict);
    return { kind: "verdict", verdict, fromCache: false, final: true };
  }
  return { kind: "verdict", verdict, fromCache: false, final: false, tried };
}

/**
 * 다음에 쓸 나중 검색: 아직 안 쓴 것을 순서대로(가수 채널 안 → 다른 언어 이름 → ISRC → topic 없이 → 채널 찾기).
 * 3번을 다 썼거나 쓸 방법이 없으면 undefined. 채널 안 검색은 채널을 알 때만, 채널 찾기는 채널을 모르고 이 가수를 아직 안 찾았을 때만 쓴다.
 */
function nextSearch(ctx: Ctx, track: SourceItem, tried: Method[]): { method: LaterMethod; query: string; channelId?: string } | undefined {
  if (tried.length >= MAX_SEARCHES) return undefined;
  const known = channelFor(ctx, track);
  for (const method of LATER_METHODS) {
    if (tried.includes(method)) continue;
    if (method === "search_channel" && !known) continue;
    if (method === "artist_channel" && (known || ctx.artistsSearched.has(artistKey(track)))) continue;
    const query = laterQuery(track, method);
    if (query) return { method, query, ...(method === "search_channel" && known ? { channelId: known } : {}) };
  }
  return undefined;
}

/**
 * 나중 찾기(첫 검색에서 아트 트랙 후보를 못 찾은 곡만, 앞 차례를 모두 끝낸 뒤에): 그 사이 알게 된 가수 채널 업로드 목록 → 아직 안 쓴 검색 방법 하나.
 * 채널 찾기(artist_channel)는 채널을 알게 되면 바로 그 업로드 목록을 읽는다(검색 한도를 쓰지 않는다).
 * `prior`는 앞 검색에서 나온 공식 업로드 후보 id다. 다시 읽어 이번 후보와 합쳐 판정한다(중복은 한 번만).
 * 끝난 결과만 저장한다. 검색 한도가 찼으면 blocked(저장하지 않는다: 같은 방법이 그대로 남는다).
 */
async function findLater(ctx: Ctx, track: SourceItem, tried: Method[], prior: string[]): Promise<Lookup> {
  let pool: VideoInfo[] = prior.length > 0 ? await read(ctx, () => ctx.deps.yt.videos(prior)) : [];
  // 채널 업로드 목록으로 찾아 확정이면 거기서 끝낸다(한도를 쓰지 않았다).
  const viaUploads = async (): Promise<Lookup | undefined> => {
    const viaCh = await viaChannel(ctx, track);
    if (!viaCh || viaCh.length === 0) return undefined;
    const v = judge(ctx, track, viaCh);
    if (v.status === "matched") {
      count(ctx, "channel", true);
      await persist(ctx, track, v);
      return { kind: "verdict", verdict: v, fromCache: false, final: true };
    }
    pool = mergeVideos(pool, viaCh);
    return undefined;
  };
  const early = await viaUploads();
  if (early) return early;
  const next = nextSearch(ctx, track, tried);
  let verdict: Verdict = pool.length > 0 ? judge(ctx, track, pool) : NOT_FOUND_VERDICT;
  let used = tried;
  if (next) {
    if (ctx.searchBlocked) return { kind: "blocked" };
    count(ctx, next.method);
    if (next.method === "artist_channel") {
      if (!(await findArtistChannels(ctx, track, next.query))) return { kind: "blocked" };
      const after = await viaUploads(); // 채널을 찾았으면 바로 업로드 목록에서 고른다
      if (after) return after;
      if (pool.length > 0) verdict = judge(ctx, track, pool);
    } else {
      const found = await searchVideos(ctx, next.method, next.query, next.channelId);
      if (!found) return { kind: "blocked" };
      learnChannels(ctx, track, found);
      verdict = judge(ctx, track, mergeVideos(pool, found));
    }
    // artist_channel의 found는 채널을 찾았는지다(곡을 찾았는지는 channel.found로 센다).
    if (next.method !== "artist_channel" && good(verdict)) count(ctx, next.method, true);
    used = [...tried, next.method];
  }
  if (good(verdict) || !nextSearch(ctx, track, used)) {
    await persist(ctx, track, verdict);
    return { kind: "verdict", verdict, fromCache: false, final: true };
  }
  return { kind: "verdict", verdict, fromCache: false, final: false, tried: used };
}

/** 못 찾았거나 확인 필요로 끝난 곡마다 가장 가까웠던 후보의 이유 하나를 센다. 음원 후보가 없던 곡은 따로 센다. */
function tallyClosest(ctx: Ctx, statusOf: (id: string) => TrackStatus | undefined) {
  if (ctx.tallied) return;
  ctx.tallied = true;
  for (const id of ctx.searched) {
    const st = statusOf(id);
    if (st !== "review" && st !== "not_found") continue;
    const e = ctx.best.get(id);
    if (!e || !e.artTrack) ctx.stats.noAudio++;
    if (st === "review" && e?.official) ctx.stats.officialUpload++;
    tally(ctx, e?.codes[0] ?? "no_candidates");
    // 확인 필요로 끝난 곡: 가장 가까운 후보가 가진 이유 코드 조합(예 `album_diff+artist_diff`)
    if (st === "review" && e && e.codes.length > 0) {
      const key = [...e.codes].sort().join("+");
      ctx.stats.reviewCodes[key] = (ctx.stats.reviewCodes[key] ?? 0) + 1;
    }
  }
}

// ---------- 곡 넣기 ----------

/** `via`: addAudio가 어느 검사로 통과시켰는지(응답을 못 받아 목록에서 확인한 경우처럼 모르면 없다) */
type Insert = { kind: "added"; via?: "art" | "official" } | { kind: "duplicate" } | { kind: "rejected"; reasons: string[] };

/**
 * 넣기(addAudio)와 재시도. 응답을 못 받은(끊김·5xx) insert는 바로 다시 보내지 않고 대상 플레이리스트를 읽어
 * 이미 들어갔는지 확인한 뒤에만 다시 시도한다. 처리되지 않았다고 확실한 오류(rateLimitExceeded)만 기다렸다가 다시 한다.
 */
async function insertWithRetry(run: Run, trackId: string, videoId: string, ytPlaylistId: string, confirmed = false): Promise<Insert> {
  const ctx = run.ctx;
  let position = run.positionFor(trackId);
  let unknown = false;
  try {
    for (let failures = 0; ; ) {
      checkPause(ctx);
      try {
        const via = await addAudio(ctx.deps.http, ctx.deps.yt, { playlistId: ytPlaylistId, videoId, ...(position !== undefined ? { position } : {}), ...(confirmed ? { confirmed: true } : {}) });
        return { kind: "added", via };
      } catch (e) {
        if (e instanceof Stop) throw e;
        if (e instanceof NotAudioError) {
          for (const c of e.codes) tally(ctx, `add_${c}`);
          return { kind: "rejected", reasons: e.reasons };
        }
        if (!(e instanceof YouTubeError)) throw toStop(ctx, e);
        if (e.kind === "duplicate") return { kind: "duplicate" };
        if (e.kind === "not-found" && e.reason === "videoNotFound") return { kind: "rejected", reasons: ["영상을 찾을 수 없음"] };
        if (e.kind === "manual-sort" && position !== undefined) {
          position = undefined; // 직접 정렬하는 목록이 아니라 자리를 정할 수 없다. 끝에 붙인다.
          ctx.stats.appended++;
          continue;
        }
        if (e.kind !== "rate" && !e.outcomeUnknown) throw toStop(ctx, e); // 한도·로그인·권한·API 꺼짐 등
        ctx.stats.lastError = e.code;
        if (e.outcomeUnknown) {
          unknown = true;
          const present = await read(ctx, () => ctx.deps.yt.playlistVideoIds(ytPlaylistId));
          if (present.includes(videoId)) return { kind: "added" };
          unknown = false;
        }
        if (++failures > RETRIES) throw new Stop("network");
        await ctx.deps.sleep(backoff(failures - 1));
      }
    }
  } catch (e) {
    // 넣었는지 모르는 채로 멈추면 adding으로 남겨 다시 열었을 때 확인한다. 아니면 다시 넣을 수 있는 상태로 되돌린다.
    await run.set(trackId, unknown ? "adding" : "matched");
    throw e;
  }
}

/**
 * 넣기 결과를 곡 상태에 반영한다.
 * 결과 저장: 아트 트랙은 matched. 사람이 확인해 넣은 공식 업로드는 matched로 저장하지 않는다(다른 플레이리스트에서 자동으로 들어가면 안 된다):
 * review + [videoId]로 저장한다. 종류를 모르는 경우(응답을 못 받아 목록에서 확인)는 사람이 고른 곡이면 저장하지 않는다.
 */
async function applyInsert(run: Run, trackId: string, videoId: string, r: Insert, confirmed = false) {
  const { store } = run.ctx.deps;
  if (r.kind === "added") {
    run.inPlaylist.add(videoId);
    await run.set(trackId, "added", { videoId });
    const at = run.ctx.deps.now();
    if (r.via === "official") await store.putResult({ trackId, outcome: "review", reviewIds: [videoId], rules: RULES_VERSION, at });
    else if (r.via === "art" || !confirmed) await store.putResult({ trackId, outcome: "matched", videoId, rules: RULES_VERSION, at });
  } else if (r.kind === "duplicate") {
    run.inPlaylist.add(videoId);
    await run.set(trackId, "duplicate", { videoId });
  } else {
    // 음원이 아니거나 없는 영상: 저장된 결과를 버리고 음원 없음으로 둔다. 다른 영상으로 대신하지 않는다.
    await store.deleteResult(trackId);
    await run.set(trackId, "not_found");
  }
}

async function addRow(run: Run, track: SourceItem, ytPlaylistId: string) {
  const row = run.rows.get(track.id);
  const videoId = row?.videoId;
  if (!row || !videoId) return;
  if (run.inPlaylist.has(videoId)) return run.set(track.id, "duplicate", { videoId });
  await run.set(track.id, "adding", { videoId });
  // 사람이 골라 둔 곡만 confirmed다(저장된 표시). 자동 경로는 true가 될 수 없다.
  const confirmed = row.confirmed === true;
  await applyInsert(run, track.id, videoId, await insertWithRetry(run, track.id, videoId, ytPlaylistId, confirmed), confirmed);
}

// ---------- 이미 들어 있는 곡 알아내기 ----------

/**
 * 저장 값이 없을 때: 플레이리스트에 이미 들어 있는 음원을 원본 곡과 맞춰 본다. 확정(matched)인 것만 옮긴 곡으로 친다.
 * decide()가 matched가 되려면 본제목(splitTitle의 base)이 같아야 하므로(별칭 중 하나), 본제목으로 곡을 먼저 묶어 두고
 * 영상마다 같은 본제목의 곡하고만 비교한다(곡 수 × 영상 수 비교를 하지 않는다).
 */
export async function matchExisting(
  yt: Pick<YouTube, "videos">,
  tracks: SourceItem[],
  videoIds: string[],
  read1: <T>(fn: () => Promise<T>) => Promise<T> = (f) => f(),
  decideFn: typeof decide = decide,
): Promise<Map<string, string>> {
  const unique = [...new Set(videoIds)];
  const videos = unique.length > 0 ? await read1(() => yt.videos(unique)) : [];
  const byBase = new Map<string, SourceItem[]>();
  for (const t of tracks) {
    for (const base of new Set(titlesOf(t).map((x) => splitTitle(x).base))) {
      const list = byBase.get(base);
      if (list) list.push(t);
      else byBase.set(base, [t]);
    }
  }
  const found = new Map<string, string>();
  for (const v of videos) {
    if (!isArtTrack(v).ok) continue;
    const parsed = parseArtTrackDescription(v.description);
    if (!parsed) continue;
    for (const t of byBase.get(splitTitle(parsed.title).base) ?? []) {
      if (found.has(t.id)) continue;
      if (decideFn(t, [v]).status === "matched") {
        found.set(t.id, v.id); // 영상 하나는 곡 하나에만 붙인다
        break;
      }
    }
  }
  return found;
}

/** 플레이리스트를 만든다. 결과를 모르는 실패(끊김·5xx)는 바로 다시 만들지 않고 설명란 표시로 먼저 찾아본다. */
async function createPlaylistSafely(ctx: Ctx, name: string, spotifyPlaylistId: string): Promise<string> {
  const { yt, sleep } = ctx.deps;
  for (let attempt = 0; attempt < 3; attempt++) {
    checkPause(ctx);
    try {
      return await yt.createPrivatePlaylist(name, markerFor(spotifyPlaylistId));
    } catch (e) {
      if (!(e instanceof YouTubeError)) throw toStop(ctx, e);
      if (e.kind === "rate") {
        ctx.stats.lastError = e.code;
        await sleep(backoff(attempt));
        continue;
      }
      if (!e.outcomeUnknown) throw toStop(ctx, e);
      ctx.stats.lastError = e.code;
      // 만들어졌는지 모른다. 목록에 늦게 보일 수 있어 사이를 두고 두 번 찾아본다. 없다고 확인되면 다시 만든다.
      for (let look = 0; look < 2; look++) {
        await sleep(1000 * (look + 1));
        const mine = await read(ctx, () => yt.myPlaylists());
        const id = mine.find((p) => hasMarker(p.description, spotifyPlaylistId))?.id;
        if (id) return id;
      }
    }
  }
  throw new Stop("network");
}

/** 음원 없음으로 저장된 판정을 지우고, 작업이 남아 있으면 그 곡을 다시 찾을 수 있게 되돌린다. */
export async function resetNotFound(store: TransferStore, playlistId: string, trackIds: string[], now: number): Promise<void> {
  const ids = new Set(trackIds);
  for (const id of ids) await store.deleteResult(id);
  const rows = (await store.listTracks(playlistId)).filter((r) => r.status === "not_found" && ids.has(r.trackId));
  if (rows.length > 0) await store.putTracks(rows.map((r) => ({ playlistId: r.playlistId, trackId: r.trackId, status: "pending" as const, updatedAt: now })));
}

// ---------- 옮기기 ----------

export interface RunOptions {
  playlistId: string;
  /** 사용자가 "플레이리스트를 만들고 곡을 넣어요"를 확인했는가. false면 아무 쓰기도 하지 않고 거부한다. */
  confirmed: boolean;
}

async function ensureChannel(ctx: Ctx, job: JobRecord | undefined): Promise<string> {
  const id = await read(ctx, () => ctx.deps.yt.myChannelId());
  if (!id) throw new Stop("no-channel");
  if (job && job.channelId !== id) throw new Stop("account-changed");
  return id;
}

export async function runTransfer(deps: EngineDeps, opts: RunOptions): Promise<RunResult> {
  if (!opts.confirmed) throw new Error("확인하기 전에는 옮길 수 없어요.");
  const ctx = makeCtx(deps);
  const empty = (name: string): RunResult => ({
    playlistId: opts.playlistId,
    name,
    stop: "error",
    counts: emptyCounts(),
    tracks: [],
    rows: [],
    skippedLocal: 0,
    repeats: 0,
    stats: ctx.stats,
  });
  let name = "";
  const tracks: SourceItem[] = [];
  let skippedLocal = 0;
  let repeats = 0;
  let run: Run | undefined;
  const finish = (stop: StopReason, at?: number): RunResult => {
    tallyClosest(ctx, (id) => run?.rows.get(id)?.status);
    return {
      ...empty(name),
      stop,
      ...(at !== undefined ? { resetAt: at } : {}),
      counts: run ? countRows(run.rows.values()) : emptyCounts(),
      tracks,
      rows: run ? [...run.rows.values()] : [],
      skippedLocal,
      repeats,
      ...(run ? { job: { ...run.job } } : {}),
    };
  };

  try {
    // 소유권: 옮기기 직전에 Spotify에서 다시 읽는다.
    const [me, pl] = await Promise.all([deps.spotify.meId(), deps.spotify.playlist(opts.playlistId)]).catch((e: unknown) => {
      throw toStop(ctx, e);
    });
    name = pl.name;
    if (!me || pl.ownerId !== me) throw new Stop("not-owner");
    const src = await deps.spotify.tracks(opts.playlistId).catch((e: unknown) => {
      throw toStop(ctx, e);
    });
    skippedLocal = src.skipped;
    const seen = new Set<string>();
    for (const t of src.tracks) {
      if (seen.has(t.id)) repeats++;
      else {
        seen.add(t.id);
        tracks.push(t);
      }
    }
    ctx.stats.tracks = tracks.length;

    let job = await deps.store.getJob(opts.playlistId);
    const channelId = await ensureChannel(ctx, job);
    const now = deps.now();
    // 옛 규칙으로 끝난 작업을 이어서 하면 옛 "음원 못 찾음"·"확인 필요"·"더 찾을 곡"(시도한 방법 기록 포함)을 지우고 다시 찾는다. 넣은 곡과 사용자가 건너뛴 곡은 그대로 둔다.
    const stale = job !== undefined && job.rules !== RULES_VERSION;
    job = { playlistId: opts.playlistId, channelId, rules: RULES_VERSION, order: tracks.map((t) => t.id), createdAt: job?.createdAt ?? now, updatedAt: now, ...(job?.ytPlaylistId ? { ytPlaylistId: job.ytPlaylistId } : {}) };
    const stored = await deps.store.listTracks(opts.playlistId);
    await deps.store.putJob(job);
    run = new Run(ctx, job, name);
    const reset: TrackRecord[] = [];
    for (const r of stored) {
      if (!run.index.has(r.trackId)) continue;
      if (stale && (r.status === "not_found" || r.status === "review" || r.status === "retry")) {
        const again: TrackRecord = { playlistId: r.playlistId, trackId: r.trackId, status: "pending", updatedAt: now };
        reset.push(again);
        run.rows.set(r.trackId, again);
      } else run.rows.set(r.trackId, r);
    }
    if (reset.length > 0) await deps.store.putTracks(reset);
    const runRef = run;
    await run.setMany(tracks.filter((t) => !runRef.rows.has(t.id)).map((t) => ({ id: t.id, status: "pending" as const })));
    for (const r of run.rows.values()) if (r.status === "added" && r.videoId) run.inPlaylist.add(r.videoId);

    // 대상 플레이리스트: 저장된 id → 설명란 표시로 찾기 → 새로 만들기
    let ytId = job.ytPlaylistId;
    let present: string[] | undefined;
    if (!ytId) {
      const mine = await read(ctx, () => deps.yt.myPlaylists());
      ytId = mine.find((p) => hasMarker(p.description, opts.playlistId))?.id;
      if (ytId) {
        // 저장 값이 없는 상태에서 이어 쓰기: 들어 있는 영상을 원본 곡과 맞춰 이미 옮긴 곡으로 표시한다.
        const id = ytId;
        present = await read(ctx, () => deps.yt.playlistVideoIds(id));
        const found = await matchExisting(deps.yt, tracks, present, (f) => read(ctx, f));
        const marked: { id: string; status: "added"; videoId: string }[] = [];
        for (const t of tracks) {
          const v = found.get(t.id);
          const cur = run.rows.get(t.id);
          if (v && cur && !SETTLED.has(cur.status)) {
            run.inPlaylist.add(v);
            marked.push({ id: t.id, status: "added", videoId: v });
          }
        }
        await run.setMany(marked);
      } else {
        ytId = await createPlaylistSafely(ctx, name, opts.playlistId);
      }
      job = { ...job, ytPlaylistId: ytId };
      run.job.ytPlaylistId = ytId;
      await deps.store.putJob(job);
    }
    const ytPlaylistId = ytId;
    for (const v of present ?? []) run.inPlaylist.add(v);

    // 넣는 중에 끊긴 곡: 대상 플레이리스트를 읽어 있으면 added, 없으면 다시 시도할 수 있게 matched
    const adding = [...run.rows.values()].filter((r) => r.status === "adding");
    if (adding.length > 0) {
      const ids = new Set(present ?? (await read(ctx, () => deps.yt.playlistVideoIds(ytPlaylistId))));
      for (const r of adding) {
        if (r.videoId && ids.has(r.videoId)) {
          run.inPlaylist.add(r.videoId);
          await run.set(r.trackId, "added");
        } else await run.set(r.trackId, r.videoId ? "matched" : "pending");
      }
    }

    run.progress();
    // 결과를 곡 상태에 반영한다. 더 찾을 방법이 남았으면(final: false) retry로 두고 지금까지 쓴 방법과 공식 업로드 후보를 저장한다.
    const apply = async (t: SourceItem, f: Lookup) => {
      if (f.kind === "blocked") return; // 검색 한도: 이미 찾은 곡의 추가는 계속한다
      if (f.kind === "cached") return runRef.set(t.id, "matched", { videoId: f.videoId });
      const v = f.verdict;
      if (!f.final) return runRef.set(t.id, "retry", { ...(f.tried ? { tried: f.tried } : {}), reviewIds: v.officialOnly ? v.reviewIds : [] });
      if (v.status === "matched" && v.videoId) await runRef.set(t.id, "matched", { videoId: v.videoId });
      else if (v.status === "review") await runRef.set(t.id, "review", { reviewIds: v.reviewIds });
      else await runRef.set(t.id, "not_found");
    };
    for (const t of tracks) {
      checkPause(ctx);
      let row = run.rows.get(t.id);
      if (!row || SETTLED.has(row.status) || row.status === "review") continue;
      if (row.status === "pending") {
        await apply(t, await findFirst(ctx, t));
        row = run.rows.get(t.id);
      }
      if (row?.status === "matched") await addRow(run, t, ytPlaylistId);
    }

    // 나중 검색: 모든 곡이 앞 차례를 끝낸 뒤에, 아트 트랙 후보를 못 찾은 곡만, 한 차례에 한 곡당 한 번(곡당 모두 MAX_SEARCHES번까지).
    // 앞 차례에 한도로 못 끝낸 곡이 있으면 다음 차례로 넘어가지 않는다.
    for (let round = 1; round < MAX_SEARCHES; round++) {
      if ([...runRef.rows.values()].some((r) => r.status === "pending" || (r.status === "retry" && triedOf(r).length < round))) break;
      for (const t of tracks) {
        checkPause(ctx);
        const r = run.rows.get(t.id);
        if (r?.status !== "retry" || triedOf(r).length !== round) continue;
        await apply(t, await findLater(ctx, t, triedOf(r), r.reviewIds ?? []));
        if (run.rows.get(t.id)?.status === "matched") await addRow(run, t, ytPlaylistId);
      }
    }
    const unfinished = () => [...runRef.rows.values()].filter((r) => r.status === "pending" || r.status === "retry").length;

    if (unfinished() > 0) throw new Stop("search-limit", resetAt(ctx));
    const result = finish("finished");
    if (run.settled()) await deps.store.deleteJob(opts.playlistId); // 끝났으면 저장 값을 지운다
    return result;
  } catch (e) {
    const s = toStop(ctx, e);
    return finish(s.reason, s.resetAt);
  }
}

/** 여러 플레이리스트를 차례로. 멈춘 이유가 finished가 아니면 거기서 멈춘다. */
export async function runQueue(deps: EngineDeps, ids: string[], onResult?: (r: RunResult) => void): Promise<RunResult[]> {
  const out: RunResult[] = [];
  for (const playlistId of ids) {
    const r = await runTransfer(deps, { playlistId, confirmed: true });
    out.push(r);
    onResult?.(r);
    if (r.stop !== "finished") break;
  }
  return out;
}

// ---------- 먼저 10곡만 찾아보기 (YouTube에 아무것도 쓰지 않는다) ----------

export const PREVIEW_COUNT = 10;

export interface Candidate {
  videoId: string;
  title?: string;
  channelTitle?: string;
  durationSec?: number;
  /** 아트 트랙이 아니라 소속사·가수가 올린 공식 음원(직접 들어 보고 골라야 한다) */
  official?: boolean;
  reasons: string[];
}

export interface PreviewItem {
  track: SourceItem;
  status: "matched" | "review" | "not_found" | "blocked";
  videoId?: string;
  fromCache: boolean;
  /** 1차 문을 통과한 후보(음원)와 공식 업로드 후보 */
  candidates: Candidate[];
  /** 모든 후보가 탈락한 이유 몇 가지 */
  rejectedReasons: string[];
}

export interface PreviewResult {
  items: PreviewItem[];
  stop?: StopReason;
  resetAt?: number;
  stats: Stats;
}

const toCandidate = (e: Evaluation): Candidate => ({
  videoId: e.videoId,
  ...(e.title !== undefined ? { title: e.title } : {}),
  ...(e.channelTitle !== undefined ? { channelTitle: e.channelTitle } : {}),
  ...(e.durationSec !== undefined ? { durationSec: e.durationSec } : {}),
  ...(e.official ? { official: true } : {}),
  reasons: e.reasons,
});

export async function previewFirstTen(deps: EngineDeps, playlistId: string): Promise<PreviewResult> {
  const ctx = makeCtx(deps);
  const items: PreviewItem[] = [];
  try {
    const [me, pl] = await Promise.all([deps.spotify.meId(), deps.spotify.playlist(playlistId)]).catch((e: unknown) => {
      throw toStop(ctx, e);
    });
    if (!me || pl.ownerId !== me) throw new Stop("not-owner");
    const { tracks } = await deps.spotify.tracks(playlistId, PREVIEW_COUNT).catch((e: unknown) => {
      throw toStop(ctx, e);
    });
    const first = tracks.slice(0, PREVIEW_COUNT);
    ctx.stats.tracks = first.length;
    const toItem = (track: SourceItem, f: Lookup): PreviewItem => {
      if (f.kind === "blocked") return { track, status: "blocked", fromCache: false, candidates: [], rejectedReasons: [] };
      if (f.kind === "cached") return { track, status: "matched", videoId: f.videoId, fromCache: true, candidates: [], rejectedReasons: [] };
      const v = f.verdict;
      const cands = v.evaluations.filter((e) => (e.artTrack || e.official) && e.outcome !== "rejected").map(toCandidate);
      const why = [...new Set(v.evaluations.filter((e) => e.outcome === "rejected").flatMap((e) => e.reasons))].slice(0, 3);
      return {
        track,
        status: v.status,
        ...(v.status === "matched" && v.videoId ? { videoId: v.videoId } : {}),
        fromCache: f.fromCache,
        candidates: cands,
        rejectedReasons: why,
      };
    };
    // 첫 찾기를 모두 마친 뒤, 아트 트랙 후보를 못 찾은 곡만 나중 검색을 한다(전체 옮기기와 같은 차례: 곡당 검색은 최대 3번이라 PREVIEW_COUNT × 3회).
    const state = new Map<number, { tried: Method[]; prior: string[] }>();
    for (const track of first) {
      checkPause(ctx);
      const f = await findFirst(ctx, track);
      items.push(toItem(track, f));
      if (f.kind === "verdict" && !f.final) state.set(items.length - 1, { tried: f.tried ?? ["search_topic"], prior: f.verdict.officialOnly ? f.verdict.reviewIds : [] });
    }
    for (let round = 1; round < MAX_SEARCHES; round++) {
      for (const [i, st] of [...state]) {
        if (st.tried.length !== round) continue;
        checkPause(ctx);
        const track = (items[i] as PreviewItem).track;
        const f = await findLater(ctx, track, st.tried, st.prior);
        items[i] = toItem(track, f);
        if (f.kind === "verdict" && !f.final) state.set(i, { tried: f.tried ?? st.tried, prior: f.verdict.officialOnly ? f.verdict.reviewIds : [] });
        else state.delete(i);
      }
      if (items.some((it) => it.status === "blocked")) break;
    }
    tallyClosest(ctx, (id) => items.find((it) => it.track.id === id)?.status as TrackStatus | undefined);
    const blocked = items.some((i) => i.status === "blocked");
    return { items, ...(blocked ? { stop: "search-limit" as const, resetAt: resetAt(ctx) } : {}), stats: ctx.stats };
  } catch (e) {
    const s = toStop(ctx, e);
    tallyClosest(ctx, (id) => items.find((it) => it.track.id === id)?.status as TrackStatus | undefined);
    return { items, stop: s.reason, ...(s.resetAt !== undefined ? { resetAt: s.resetAt } : {}), stats: ctx.stats };
  }
}

// ---------- 직접 확인 ----------

export interface ReviewItem {
  track: SourceItem;
  candidates: Candidate[];
}

/** review 곡의 후보를 다시 읽어 1차 문을 한 번 더 적용한 뒤 보여 줄 정보를 만든다. */
export async function loadReviewItems(deps: EngineDeps, playlistId: string, tracks: SourceItem[]): Promise<ReviewItem[]> {
  const ctx = makeCtx(deps);
  const rows = (await deps.store.listTracks(playlistId)).filter((r) => r.status === "review");
  const ids = [...new Set(rows.flatMap((r) => r.reviewIds ?? []))];
  const videos = ids.length > 0 ? await read(ctx, () => deps.yt.videos(ids)) : [];
  const byId = new Map(videos.map((v) => [v.id, v]));
  const out: ReviewItem[] = [];
  for (const row of rows) {
    const track = tracks.find((t) => t.id === row.trackId);
    if (!track) continue;
    const cands = (row.reviewIds ?? []).map((id) => byId.get(id)).filter((v): v is VideoInfo => !!v && (isArtTrack(v).ok || isOfficialAudio(v)));
    const evals = decide(track, cands).evaluations;
    out.push({ track, candidates: evals.map(toCandidate) });
  }
  return out;
}

export type ResolveChoice = { kind: "video"; videoId: string } | { kind: "skip" };

export type ResolveResult =
  | { ok: true; status: "added" | "duplicate" | "skipped"; finished: boolean }
  | { ok: false; reason: "not-audio"; reasons: string[] }
  | { ok: false; reason: "stop"; stop: StopReason; resetAt?: number; detail?: string; /** 고른 영상을 기억해 뒀다(이어서 옮기기에서 넣는다) */ kept: boolean }
  | { ok: false; reason: "no-job" };

/**
 * 확인 필요·못 찾은 곡 처리. 고른 후보도 붙여넣은 링크도 addAudio를 거친다: 아트 트랙이거나, 사람이 직접 고른 공식 업로드일 때만 들어간다.
 * 끝난 작업은 저장 값이 지워져 있다. 저장된 작업이 없을 때만 `fallback`(결과 화면이 들고 있는 작업과 곡 기록)으로 되살려 같은 길로 처리하고,
 * 모두 끝나면(settled) 다시 지운다.
 */
export async function resolveReview(
  deps: EngineDeps,
  playlistId: string,
  trackId: string,
  choice: ResolveChoice,
  fallback?: { job: JobRecord; rows: TrackRecord[] },
): Promise<ResolveResult> {
  const ctx = makeCtx(deps);
  let job = await deps.store.getJob(playlistId);
  let rows = await deps.store.listTracks(playlistId);
  let restored = false;
  if (!job && fallback && fallback.job.playlistId === playlistId) {
    job = fallback.job;
    rows = fallback.rows.filter((r) => r.playlistId === playlistId);
    restored = true;
  }
  const row = rows.find((r) => r.trackId === trackId);
  if (!job || !row || (row.status !== "review" && row.status !== "not_found")) return { ok: false, reason: "no-job" };
  if (choice.kind === "video" && !job.ytPlaylistId) return { ok: false, reason: "no-job" };
  if (restored) {
    await deps.store.putJob(job);
    await deps.store.putTracks(rows);
  }
  const run = new Run(ctx, job, "");
  for (const r of rows) run.rows.set(r.trackId, r);
  for (const r of rows) if (r.status === "added" && r.videoId) run.inPlaylist.add(r.videoId);
  // 모두 끝났으면 작업 기록을 지운다(되살린 작업이 남지 않게, 멈추거나 거부된 경우에도 확인한다).
  const cleanup = async (): Promise<boolean> => {
    const finished = run.settled();
    if (finished) await deps.store.deleteJob(playlistId);
    return finished;
  };
  const done = async (status: "added" | "duplicate" | "skipped"): Promise<ResolveResult> => ({ ok: true, status, finished: await cleanup() });
  try {
    if (choice.kind === "skip") {
      await run.set(trackId, "skipped");
      return await done("skipped");
    }
    const ytPlaylistId = job.ytPlaylistId;
    if (!ytPlaylistId) return { ok: false, reason: "no-job" };
    await ensureChannel(ctx, job);
    const { videoId } = choice;
    if (run.inPlaylist.has(videoId)) {
      await run.set(trackId, "duplicate", { videoId });
      return await done("duplicate");
    }
    const prev = row.status;
    // 사람이 고른 영상이라는 표시를 남긴다: 멈춰도 이어서 옮길 때 공식 업로드를 넣을 수 있다.
    await run.set(trackId, "adding", { videoId, confirmed: true });
    const r = await insertWithRetry(run, trackId, videoId, ytPlaylistId, true);
    if (r.kind === "rejected") {
      await run.set(trackId, prev, { clearVideo: true }); // 후보는 그대로 두고 거부된 영상만 지운다
      await cleanup();
      return { ok: false, reason: "not-audio", reasons: r.reasons };
    }
    await applyInsert(run, trackId, videoId, r, true);
    return await done(r.kind === "added" ? "added" : "duplicate");
  } catch (e) {
    const s = toStop(ctx, e);
    // 넣지 못했다고 확실하면 matched, 넣었는지 모르면 adding으로 영상 id와 함께 남아 있다(insertWithRetry). 이어서 옮기기에서 처리한다.
    const cur = run.rows.get(trackId)?.status;
    const kept = cur === "matched" || cur === "adding";
    if (!kept) await cleanup();
    return {
      ok: false,
      reason: "stop",
      stop: s.reason,
      ...(s.resetAt !== undefined ? { resetAt: s.resetAt } : {}),
      ...(ctx.stats.lastError ? { detail: ctx.stats.lastError } : {}),
      kept,
    };
  }
}
