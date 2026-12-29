import { isArtTrack, parseArtTrackDescription, type VideoInfo } from "../core/art-track.ts";
import { RULES_VERSION, closest, decide, normalizeText, splitTitle, type Evaluation, type Verdict } from "../core/match.ts";
import { artistsOf, firstQuery, secondQuery, titlesOf } from "../core/names.ts";
import { SpotifyApiError, SpotifyAuthError } from "../web/spotify-api.ts";
import { nextPacificMidnight } from "../web/quota.ts";
import { NotAudioError, addAudio } from "./add-audio.ts";
import type { JobRecord, TrackRecord, TransferStore } from "./store.ts";
import { SETTLED, emptyCounts, emptyStats, type Counts, type Method, type SourceItem, type Stats, type StopReason, type TrackStatus } from "./types.ts";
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
  /** 정규화한 가수 이름 → 그 가수의 "- Topic" 채널 id. 세션 동안 메모리에만 둔다. */
  channels: Map<string, string>;
  /** 채널 id → 업로드 목록(읽지 못해 포기한 채널은 null) */
  uploads: Map<string, UploadIndex | null>;
  /** 채널 방법을 이미 써 본 곡 */
  channelTried: Set<string>;
  tallied: boolean;
}
const makeCtx = (deps: EngineDeps): Ctx => ({
  deps,
  stats: emptyStats(),
  searchBlocked: false,
  searched: new Set(),
  best: new Map(),
  channels: new Map(),
  uploads: new Map(),
  channelTried: new Set(),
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

const countRows = (rows: Iterable<TrackRecord>): Counts => {
  const c = emptyCounts();
  for (const r of rows) c[r.status]++;
  return c;
};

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
  private build(id: string, status: TrackStatus, extra: { videoId?: string; reviewIds?: string[]; clearVideo?: boolean }): TrackRecord {
    const prev = this.rows.get(id);
    const videoId = extra.clearVideo ? undefined : (extra.videoId ?? prev?.videoId);
    // 확인 필요 후보는 곡이 끝날 때까지 남긴다(고른 영상이 거부돼도 다시 고를 수 있게).
    const reviewIds = extra.reviewIds ?? (SETTLED.has(status) ? undefined : prev?.reviewIds);
    return {
      playlistId: this.job.playlistId,
      trackId: id,
      status,
      ...(videoId ? { videoId } : {}),
      ...(reviewIds ? { reviewIds } : {}),
      updatedAt: this.ctx.deps.now(),
    };
  }
  async set(id: string, status: TrackStatus, extra: { videoId?: string; reviewIds?: string[]; clearVideo?: boolean } = {}) {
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
  | { kind: "verdict"; verdict: Verdict; fromCache: boolean }
  | { kind: "blocked" };

const NOT_FOUND_VERDICT: Verdict = { status: "not_found", reviewIds: [], evaluations: [] };

/** 판정 결과를 저장한다(찾음·확인 필요·음원 없음). 음원 없음은 두 번째 검색까지 끝낸 뒤에만 저장한다. */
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

/** 검색 결과에서 원하는 가수의 "- Topic" 채널 id를 기억한다(이름이 같은 다른 가수일 수 있어 확정에는 쓰지 않는다: 영상은 판정을 따로 거친다). */
function learnChannels(ctx: Ctx, track: SourceItem, videos: VideoInfo[]) {
  const wanted = new Set(artistsOf(track).map(normalizeText).filter((a) => a !== ""));
  for (const v of videos) {
    if (!v.channelId || !isArtTrack(v).ok) continue;
    const name = normalizeText((v.channelTitle ?? "").replace(/ - Topic$/, ""));
    if (wanted.has(name) && !ctx.channels.has(name)) ctx.channels.set(name, v.channelId);
  }
}

const CHANNEL_MAX_IDS = 20;

async function uploadIndex(ctx: Ctx, channelId: string): Promise<UploadIndex | undefined> {
  if (ctx.uploads.has(channelId)) return ctx.uploads.get(channelId) ?? undefined;
  const list = await read(ctx, () => ctx.deps.yt.channelUploads(channelId));
  if (list.length === 0) {
    ctx.uploads.set(channelId, null); // 비었거나 읽을 수 없다: 이 채널은 포기한다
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
  if (ctx.channelTried.has(track.id)) return undefined;
  const channelId = artistsOf(track)
    .map((a) => ctx.channels.get(normalizeText(a)))
    .find((c): c is string => !!c);
  if (!channelId) return undefined;
  ctx.channelTried.add(track.id);
  count(ctx, "channel");
  const index = await uploadIndex(ctx, channelId);
  if (!index) return [];
  const ids = [...new Set(titlesOf(track).flatMap((t) => index.get(splitTitle(t).base) ?? []))].slice(0, CHANNEL_MAX_IDS);
  const videos = ids.length > 0 ? await read(ctx, () => ctx.deps.yt.videos(ids)) : [];
  ctx.stats.candidates += videos.length;
  return videos;
}

/** search.list 1회 + videos.list. 검색 한도가 찼으면 undefined. */
async function searchVideos(ctx: Ctx, query: string): Promise<VideoInfo[] | undefined> {
  const { yt } = ctx.deps;
  ctx.stats.searches++; // 호출 전에 센다: 실패한 검색도 한도를 썼을 수 있다
  let ids: string[];
  try {
    ids = await read(ctx, () => yt.search(query), true);
  } catch (e) {
    if (e instanceof SearchLimit) {
      ctx.searchBlocked = true;
      return undefined;
    }
    throw e;
  }
  const videos: VideoInfo[] = ids.length > 0 ? await read(ctx, () => yt.videos(ids)) : [];
  ctx.stats.candidates += videos.length;
  return videos;
}

/**
 * 첫 찾기: 저장된 판정 → 가수 채널 → 검색 1회 → videos.list → decide(). YouTube에 아무것도 쓰지 않는다.
 * 저장된 판정(찾음·확인 필요·음원 없음)은 규칙 버전이 같을 때만 쓴다. 확인 필요 후보는 쓰기 전에 videos.list와 1차 문으로 다시 확인한다.
 * 새로 찾은 not_found는 저장하지 않는다(두 번째 검색이 남아 있다). `fromCache: false`인 not_found가 그 표시다.
 */
async function findFirst(ctx: Ctx, track: SourceItem): Promise<Lookup> {
  const { store, now, yt } = ctx.deps;
  const hit = await store.getResult(track.id, now());
  if (hit) {
    if (hit.rules !== RULES_VERSION) await store.deleteResult(track.id);
    else if (hit.outcome === "matched" && hit.videoId) return { kind: "cached", videoId: hit.videoId };
    else if (hit.outcome === "not_found") return { kind: "verdict", verdict: NOT_FOUND_VERDICT, fromCache: true };
    else if (hit.outcome === "review" && hit.reviewIds) {
      const ids = hit.reviewIds;
      const ok = (await read(ctx, () => yt.videos(ids))).filter((v) => isArtTrack(v).ok);
      const verdict = ok.length > 0 ? decide(track, ok) : NOT_FOUND_VERDICT;
      if (verdict.status !== "not_found") return { kind: "verdict", verdict, fromCache: true };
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
      return { kind: "verdict", verdict: v, fromCache: false };
    }
    pool = viaCh;
  }
  if (ctx.searchBlocked) return { kind: "blocked" };
  count(ctx, "search");
  const found = await searchVideos(ctx, firstQuery(track));
  if (!found) return { kind: "blocked" };
  learnChannels(ctx, track, found);
  const verdict = judge(ctx, track, mergeVideos(pool, found));
  if (verdict.status !== "not_found") count(ctx, "search", true);
  if (verdict.status !== "not_found") await persist(ctx, track, verdict);
  return { kind: "verdict", verdict, fromCache: false };
}

/**
 * 두 번째 찾기(첫 검색에서 not_found였던 곡, 모든 곡을 한 번씩 찾은 뒤, 곡당 최대 1번): 그 사이 알게 된 가수 채널 → 다른 언어 이름으로 검색, 없으면 ISRC로 검색.
 * 결과(음원 없음 포함)는 여기서 저장한다. 검색 한도가 찼으면 blocked(저장하지 않는다: 두 번째 검색 전으로 남는다).
 */
async function findSecond(ctx: Ctx, track: SourceItem): Promise<Lookup> {
  let pool: VideoInfo[] = [];
  const viaCh = await viaChannel(ctx, track);
  if (viaCh && viaCh.length > 0) {
    const v = judge(ctx, track, viaCh);
    if (v.status === "matched") {
      count(ctx, "channel", true);
      await persist(ctx, track, v);
      return { kind: "verdict", verdict: v, fromCache: false };
    }
    pool = viaCh;
  }
  const sq = secondQuery(track);
  let verdict: Verdict = pool.length > 0 ? judge(ctx, track, pool) : NOT_FOUND_VERDICT;
  if (sq) {
    if (ctx.searchBlocked) return { kind: "blocked" };
    const method: Method = sq.kind === "alias" ? "search2_alias" : "search2_isrc";
    count(ctx, method);
    const found = await searchVideos(ctx, sq.q);
    if (!found) return { kind: "blocked" };
    learnChannels(ctx, track, found);
    verdict = judge(ctx, track, mergeVideos(pool, found));
    if (verdict.status !== "not_found") count(ctx, method, true);
  }
  await persist(ctx, track, verdict);
  return { kind: "verdict", verdict, fromCache: false };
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
    tally(ctx, e?.codes[0] ?? "no_candidates");
  }
}

// ---------- 곡 넣기 ----------

type Insert = { kind: "added" } | { kind: "duplicate" } | { kind: "rejected"; reasons: string[] };

/**
 * 넣기(addAudio)와 재시도. 응답을 못 받은(끊김·5xx) insert는 바로 다시 보내지 않고 대상 플레이리스트를 읽어
 * 이미 들어갔는지 확인한 뒤에만 다시 시도한다. 처리되지 않았다고 확실한 오류(rateLimitExceeded)만 기다렸다가 다시 한다.
 */
async function insertWithRetry(run: Run, trackId: string, videoId: string, ytPlaylistId: string): Promise<Insert> {
  const ctx = run.ctx;
  let position = run.positionFor(trackId);
  let unknown = false;
  try {
    for (let failures = 0; ; ) {
      checkPause(ctx);
      try {
        await addAudio(ctx.deps.http, ctx.deps.yt, { playlistId: ytPlaylistId, videoId, ...(position !== undefined ? { position } : {}) });
        return { kind: "added" };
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

/** 넣기 결과를 곡 상태에 반영한다. */
async function applyInsert(run: Run, trackId: string, videoId: string, r: Insert) {
  const { store } = run.ctx.deps;
  if (r.kind === "added") {
    run.inPlaylist.add(videoId);
    await run.set(trackId, "added", { videoId });
    await store.putResult({ trackId, outcome: "matched", videoId, rules: RULES_VERSION, at: run.ctx.deps.now() });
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
  await applyInsert(run, track.id, videoId, await insertWithRetry(run, track.id, videoId, ytPlaylistId));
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
    // 옛 규칙으로 끝난 작업을 이어서 하면 옛 "음원 없음"·"확인 필요"·"두 번째 검색 전" 곡을 다시 찾는다. 넣은 곡과 사용자가 건너뛴 곡은 그대로 둔다.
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
    // 결과를 곡 상태에 반영한다. 새로 찾은 not_found는 retry(두 번째 검색 전), 두 번째 검색 뒤의 not_found는 최종이다.
    const apply = async (t: SourceItem, f: Lookup, second: boolean) => {
      if (f.kind === "blocked") return; // 검색 한도: 이미 찾은 곡의 추가는 계속한다
      if (f.kind === "cached") await runRef.set(t.id, "matched", { videoId: f.videoId });
      else if (f.verdict.status === "matched" && f.verdict.videoId) await runRef.set(t.id, "matched", { videoId: f.verdict.videoId });
      else if (f.verdict.status === "review") await runRef.set(t.id, "review", { reviewIds: f.verdict.reviewIds });
      else await runRef.set(t.id, f.fromCache || second ? "not_found" : "retry");
    };
    for (const t of tracks) {
      checkPause(ctx);
      let row = run.rows.get(t.id);
      if (!row || SETTLED.has(row.status) || row.status === "review") continue;
      if (row.status === "pending") {
        await apply(t, await findFirst(ctx, t), false);
        row = run.rows.get(t.id);
      }
      if (row?.status === "matched") await addRow(run, t, ytPlaylistId);
    }

    // 두 번째 검색: 모든 곡을 한 번씩 찾은 뒤에, 첫 검색에서 못 찾은 곡만, 곡당 한 번.
    const unfinished = () => [...runRef.rows.values()].filter((r) => r.status === "pending" || r.status === "retry").length;
    if (![...run.rows.values()].some((r) => r.status === "pending")) {
      for (const t of tracks) {
        checkPause(ctx);
        if (run.rows.get(t.id)?.status !== "retry") continue;
        await apply(t, await findSecond(ctx, t), true);
        if (run.rows.get(t.id)?.status === "matched") await addRow(run, t, ytPlaylistId);
      }
    }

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
  reasons: string[];
}

export interface PreviewItem {
  track: SourceItem;
  status: "matched" | "review" | "not_found" | "blocked";
  videoId?: string;
  fromCache: boolean;
  /** 1차 문을 통과한 후보(음원) */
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
      const cands = v.evaluations.filter((e) => e.artTrack && e.outcome !== "rejected").map(toCandidate);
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
    // 첫 찾기를 모두 마친 뒤, 새로 못 찾은 곡만 두 번째로 찾는다(곡당 한 번이라 검색은 최대 PREVIEW_COUNT × 2회).
    const again: number[] = [];
    for (const track of first) {
      checkPause(ctx);
      const f = await findFirst(ctx, track);
      items.push(toItem(track, f));
      if (f.kind === "verdict" && f.verdict.status === "not_found" && !f.fromCache) again.push(items.length - 1);
    }
    for (const i of again) {
      checkPause(ctx);
      const track = (items[i] as PreviewItem).track;
      const f = await findSecond(ctx, track);
      items[i] = toItem(track, f);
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
    const cands = (row.reviewIds ?? []).map((id) => byId.get(id)).filter((v): v is VideoInfo => !!v && isArtTrack(v).ok);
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

/** 확인 필요 곡 처리. 고른 후보도 붙여넣은 링크도 addAudio의 1차 문을 거친다. */
export async function resolveReview(deps: EngineDeps, playlistId: string, trackId: string, choice: ResolveChoice): Promise<ResolveResult> {
  const ctx = makeCtx(deps);
  const job = await deps.store.getJob(playlistId);
  const rows = await deps.store.listTracks(playlistId);
  const row = rows.find((r) => r.trackId === trackId);
  if (!job || !row || (row.status !== "review" && row.status !== "not_found")) return { ok: false, reason: "no-job" };
  const run = new Run(ctx, job, "");
  for (const r of rows) run.rows.set(r.trackId, r);
  for (const r of rows) if (r.status === "added" && r.videoId) run.inPlaylist.add(r.videoId);
  const done = async (status: "added" | "duplicate" | "skipped"): Promise<ResolveResult> => {
    const finished = run.settled();
    if (finished) await deps.store.deleteJob(playlistId);
    return { ok: true, status, finished };
  };
  try {
    if (choice.kind === "skip") {
      await run.set(trackId, "skipped");
      return await done("skipped");
    }
    if (!job.ytPlaylistId) return { ok: false, reason: "no-job" };
    await ensureChannel(ctx, job);
    const { videoId } = choice;
    if (run.inPlaylist.has(videoId)) {
      await run.set(trackId, "duplicate", { videoId });
      return await done("duplicate");
    }
    const prev = row.status;
    await run.set(trackId, "adding", { videoId });
    const r = await insertWithRetry(run, trackId, videoId, job.ytPlaylistId);
    if (r.kind === "rejected") {
      await run.set(trackId, prev, { clearVideo: true }); // 후보는 그대로 두고 거부된 영상만 지운다
      return { ok: false, reason: "not-audio", reasons: r.reasons };
    }
    await applyInsert(run, trackId, videoId, r);
    return await done(r.kind === "added" ? "added" : "duplicate");
  } catch (e) {
    const s = toStop(ctx, e);
    // 넣지 못했다고 확실하면 matched, 넣었는지 모르면 adding으로 영상 id와 함께 남아 있다(insertWithRetry). 이어서 옮기기에서 처리한다.
    const cur = run.rows.get(trackId)?.status;
    const kept = cur === "matched" || cur === "adding";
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
