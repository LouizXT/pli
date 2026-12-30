import { METHODS, type Method, type TrackStatus } from "./types.ts";

// 이 기기에 남기는 값(IndexedDB). Spotify 플레이리스트 id·곡 id, YouTube 영상 id·플레이리스트 id·채널 id, 상태, 시각만.
// 제목·가수·앨범·이메일·토큰은 넣지 않는다. 아래 검증 함수가 허용한 이름 외의 값은 저장 전에 버린다.

export interface JobRecord {
  playlistId: string;
  channelId: string;
  ytPlaylistId?: string;
  /** 이 작업을 마지막으로 이어 한 판정 규칙 버전(RULES_VERSION). 없거나 다르면 옛 음원 없음·확인 필요 곡을 다시 찾는다(저장된 판정 결과가 호환되면 검색 없이 다시 읽는다). */
  rules?: number;
  /** 앱에서 가져온 플레이리스트(YouTube Music 앱으로 먼저 옮긴 목록)에 이어 쓰는 작업. 새 플레이리스트를 만들지 않는다. */
  adopted?: true;
  /** 원본 순서의 Spotify 곡 id */
  order: string[];
  createdAt: number;
  updatedAt: number;
}

export interface TrackRecord {
  playlistId: string;
  trackId: string;
  status: TrackStatus;
  videoId?: string;
  /** review 후보(1차 문을 통과한 영상 id) */
  reviewIds?: string[];
  /** retry 상태에서 이미 쓴 검색 방법의 이름(첫 검색 포함). 곡 정보는 아니다. */
  tried?: Method[];
  /** 사람이 이 영상을 직접 골랐다(matched·adding일 때만). 이어서 옮길 때 공식 업로드도 넣을 수 있게 한다. */
  confirmed?: true;
  updatedAt: number;
}

export type Outcome = "matched" | "review" | "not_found";

/** 곡 id → 판정 결과(id와 상태만). 플레이리스트끼리 함께 쓰고, 같은 곡을 다시 검색하지 않는 데 쓴다. */
export interface ResultRecord {
  trackId: string;
  outcome: Outcome;
  /** matched일 때 */
  videoId?: string;
  /** review일 때 1차 문을 통과했던 후보 id */
  reviewIds?: string[];
  /** 판정 규칙 버전(RULES_VERSION). 못 찾음은 같을 때만, 확정·확인 필요는 호환되는 옛 버전도 쓴다(`usableResult`). */
  rules: number;
  at: number;
}

export const RESULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const NOT_FOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ttlOf = (o: Outcome): number => (o === "not_found" ? NOT_FOUND_TTL_MS : RESULT_TTL_MS);
const expired = (r: ResultRecord, now: number) => now - r.at > ttlOf(r.outcome);

export interface TransferStore {
  getJob(playlistId: string): Promise<JobRecord | undefined>;
  putJob(job: JobRecord): Promise<void>;
  listJobs(): Promise<JobRecord[]>;
  /** 작업과 그 곡 기록을 지운다(곡→영상 결과는 남긴다). */
  deleteJob(playlistId: string): Promise<void>;
  listTracks(playlistId: string): Promise<TrackRecord[]>;
  putTracks(records: TrackRecord[]): Promise<void>;
  /** 만료된 결과는 지우고 undefined. 규칙 버전 확인은 부르는 쪽이 한다. */
  getResult(trackId: string, now: number): Promise<ResultRecord | undefined>;
  putResult(r: ResultRecord): Promise<void>;
  deleteResult(trackId: string): Promise<void>;
  /** 만료된 결과를 모두 지우고 지운 개수를 돌려준다. */
  purgeExpired(now: number): Promise<number>;
  /** 모든 기록 삭제 */
  clearAll(): Promise<void>;
}

const STATUSES: readonly TrackStatus[] = ["pending", "retry", "matched", "adding", "added", "review", "not_found", "skipped", "duplicate"];
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length < 200;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 허용한 이름만 복사한다. 모양이 틀리면 undefined. */
export function cleanJob(v: unknown): JobRecord | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (!isStr(o.playlistId) || !isStr(o.channelId) || !Array.isArray(o.order) || !o.order.every(isStr)) return undefined;
  if (!isNum(o.createdAt) || !isNum(o.updatedAt)) return undefined;
  return {
    playlistId: o.playlistId,
    channelId: o.channelId,
    ...(isStr(o.ytPlaylistId) ? { ytPlaylistId: o.ytPlaylistId } : {}),
    ...(isNum(o.rules) ? { rules: o.rules } : {}),
    ...(o.adopted === true ? { adopted: true as const } : {}),
    order: [...o.order],
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

export function cleanTrack(v: unknown): TrackRecord | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (!isStr(o.playlistId) || !isStr(o.trackId) || !isNum(o.updatedAt)) return undefined;
  if (typeof o.status !== "string" || !STATUSES.includes(o.status as TrackStatus)) return undefined;
  const reviewIds = Array.isArray(o.reviewIds) && o.reviewIds.every(isStr) ? [...o.reviewIds] : undefined;
  // 아는 이름만 받는다(모르는 이름이 섞이면 버린다).
  const tried = Array.isArray(o.tried) ? (o.tried.filter((m): m is Method => METHODS.includes(m as Method)) as Method[]) : undefined;
  return {
    playlistId: o.playlistId,
    trackId: o.trackId,
    status: o.status as TrackStatus,
    ...(isStr(o.videoId) ? { videoId: o.videoId } : {}),
    ...(reviewIds ? { reviewIds } : {}),
    ...(tried && tried.length > 0 ? { tried } : {}),
    ...(o.confirmed === true ? { confirmed: true as const } : {}),
    updatedAt: o.updatedAt,
  };
}

export function cleanResult(v: unknown): ResultRecord | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (!isStr(o.trackId) || !isNum(o.at)) return undefined;
  // 버전 1에서 저장한 값은 outcome·rules가 없다: 규칙 버전 0인 matched로 읽는다(규칙 버전이 달라 쓰이지 않고 곧 지워진다).
  const outcome = o.outcome === undefined ? "matched" : o.outcome;
  const rules = o.rules === undefined ? 0 : o.rules;
  if (!isNum(rules)) return undefined;
  if (outcome === "matched") return isStr(o.videoId) ? { trackId: o.trackId, outcome, videoId: o.videoId, rules, at: o.at } : undefined;
  if (outcome === "review") {
    return Array.isArray(o.reviewIds) && o.reviewIds.length > 0 && o.reviewIds.every(isStr)
      ? { trackId: o.trackId, outcome, reviewIds: [...o.reviewIds], rules, at: o.at }
      : undefined;
  }
  if (outcome === "not_found") return { trackId: o.trackId, outcome, rules, at: o.at };
  return undefined;
}

const must = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new Error(`저장할 수 없는 ${what}`);
  return v;
};

// ---------- 메모리(테스트용) ----------

export function createMemoryStore(): TransferStore & { dump(): string } {
  const jobs = new Map<string, JobRecord>();
  const tracks = new Map<string, TrackRecord>();
  const results = new Map<string, ResultRecord>();
  const tk = (p: string, t: string) => `${p}\u0000${t}`;
  return {
    async getJob(id) {
      return jobs.get(id);
    },
    async putJob(job) {
      const c = must(cleanJob(job), "작업");
      jobs.set(c.playlistId, c);
    },
    async listJobs() {
      return [...jobs.values()];
    },
    async deleteJob(id) {
      jobs.delete(id);
      for (const [k, r] of tracks) if (r.playlistId === id) tracks.delete(k);
    },
    async listTracks(id) {
      return [...tracks.values()].filter((r) => r.playlistId === id);
    },
    async putTracks(records) {
      for (const r of records) {
        const c = must(cleanTrack(r), "곡 기록");
        tracks.set(tk(c.playlistId, c.trackId), c);
      }
    },
    async getResult(id, now) {
      const r = results.get(id);
      if (r && expired(r, now)) {
        results.delete(id);
        return undefined;
      }
      return r;
    },
    async purgeExpired(now) {
      let n = 0;
      for (const [k, r] of results) {
        if (!expired(r, now)) continue;
        results.delete(k);
        n++;
      }
      return n;
    },
    async putResult(r) {
      const c = must(cleanResult(r), "결과");
      results.set(c.trackId, c);
    },
    async deleteResult(id) {
      results.delete(id);
    },
    async clearAll() {
      jobs.clear();
      tracks.clear();
      results.clear();
    },
    dump: () => JSON.stringify({ jobs: [...jobs.values()], tracks: [...tracks.values()], results: [...results.values()] }),
  };
}

// ---------- IndexedDB ----------

const DB_NAME = "pli";
/**
 * 스키마 버전. 모양을 바꾸면 올리고 `upgradeDb`에 그 버전으로 가는 단계를 더한다(앞 단계는 그대로 둔다).
 * 1: jobs, tracks(+byPlaylist), results
 * 2: results에 byAt 색인(만료된 결과 정리). 기존 값은 건드리지 않는다.
 * (6단계: 작업에 선택 필드 `adopted`(가져온 목록에 이어 쓰는 작업인지)가 늘었을 뿐이고, 값은 true일 때만 받는다. 저장소·색인은 그대로라 버전을 올리지 않는다.
 *  옛 코드는 모르는 필드를 버리므로 안전하다.)
 * (4단계: 곡 기록에 선택 필드 `tried`(시도한 검색 방법 이름)와 `confirmed`(직접 골랐는지)가 늘었을 뿐이라 버전을 올리지 않는다.
 *  옛 코드는 모르는 필드를 버리므로 안전하다.)
 * (3단계: 저장소·색인은 그대로다. 작업에 선택 필드 `rules`, 곡 상태에 값 `retry`가 늘었을 뿐이고, 읽는 쪽이 없는 값을 허용하므로 버전을 올리지 않는다.
 *  옛 코드가 새 값을 읽으면 모르는 상태의 곡 기록만 건너뛰어 처음부터 다시 찾는다.)
 */
export const DB_VERSION = 2;

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB 오류"));
  });
const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB 오류"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB 중단"));
  });

export interface UpgradeStore {
  indexNames: { contains(name: string): boolean };
  createIndex(name: string, keyPath: string): unknown;
}
export interface UpgradeDb {
  createObjectStore(name: string, options: { keyPath: string | string[] }): UpgradeStore;
}
export interface UpgradeTx {
  objectStore(name: string): UpgradeStore;
}

/** 이미 있는 저장소와 값은 지우지 않고 필요한 단계만 더한다. 이전 버전을 쓰는 브라우저의 데이터가 그대로 남는다. */
export function upgradeDb(db: UpgradeDb, oldVersion: number, tx: UpgradeTx): void {
  if (oldVersion < 1) {
    db.createObjectStore("jobs", { keyPath: "playlistId" });
    db.createObjectStore("tracks", { keyPath: ["playlistId", "trackId"] }).createIndex("byPlaylist", "playlistId");
    db.createObjectStore("results", { keyPath: "trackId" });
  }
  if (oldVersion < 2) {
    const results = tx.objectStore("results");
    if (!results.indexNames.contains("byAt")) results.createIndex("byAt", "at");
  }
}

export async function createIdbStore(factory: IDBFactory): Promise<TransferStore> {
  const open = factory.open(DB_NAME, DB_VERSION);
  open.onupgradeneeded = (e) => {
    if (!open.transaction) return;
    upgradeDb(open.result as unknown as UpgradeDb, e.oldVersion, open.transaction as unknown as UpgradeTx);
  };
  // 이전 버전을 연 다른 탭이 있으면 업그레이드가 기다린다. 오래 막히면 사용자에게 알릴 수 있게 실패로 돌려준다.
  const blocked = new Promise<never>((_, reject) => {
    open.onblocked = () => reject(new Error("다른 탭이 저장 공간을 쓰고 있어요"));
  });
  const db = await Promise.race([req(open), blocked]);
  db.onversionchange = () => db.close(); // 앞으로 버전이 또 올라가도 이 탭이 막지 않는다
  const tx = (names: string[], mode: IDBTransactionMode) => db.transaction(names, mode);

  return {
    async getJob(id) {
      return cleanJob(await req(tx(["jobs"], "readonly").objectStore("jobs").get(id)));
    },
    async putJob(job) {
      const t = tx(["jobs"], "readwrite");
      t.objectStore("jobs").put(must(cleanJob(job), "작업"));
      await done(t);
    },
    async listJobs() {
      const all: unknown[] = await req(tx(["jobs"], "readonly").objectStore("jobs").getAll());
      return all.map(cleanJob).filter((j): j is JobRecord => !!j);
    },
    async deleteJob(id) {
      const t = tx(["jobs", "tracks"], "readwrite");
      t.objectStore("jobs").delete(id);
      t.objectStore("tracks").delete(IDBKeyRange.bound([id, ""], [id, "\uffff"]));
      await done(t);
    },
    async listTracks(id) {
      const all: unknown[] = await req(tx(["tracks"], "readonly").objectStore("tracks").index("byPlaylist").getAll(id));
      return all.map(cleanTrack).filter((r): r is TrackRecord => !!r);
    },
    async putTracks(records) {
      const t = tx(["tracks"], "readwrite");
      for (const r of records) t.objectStore("tracks").put(must(cleanTrack(r), "곡 기록"));
      await done(t);
    },
    async purgeExpired(now) {
      const t = tx(["results"], "readwrite");
      const all: unknown[] = await req(t.objectStore("results").index("byAt").getAll(IDBKeyRange.upperBound(now - NOT_FOUND_TTL_MS)));
      let n = 0;
      for (const raw of all) {
        const r = cleanResult(raw);
        const key = (raw as { trackId?: unknown } | undefined)?.trackId;
        if ((!r || expired(r, now)) && typeof key === "string") {
          t.objectStore("results").delete(key);
          n++;
        }
      }
      await done(t);
      return n;
    },
    async getResult(id, now) {
      const r = cleanResult(await req(tx(["results"], "readonly").objectStore("results").get(id)));
      if (r && expired(r, now)) {
        const t = tx(["results"], "readwrite");
        t.objectStore("results").delete(id);
        await done(t);
        return undefined;
      }
      return r;
    },
    async putResult(r) {
      const t = tx(["results"], "readwrite");
      t.objectStore("results").put(must(cleanResult(r), "결과"));
      await done(t);
    },
    async deleteResult(id) {
      const t = tx(["results"], "readwrite");
      t.objectStore("results").delete(id);
      await done(t);
    },
    async clearAll() {
      const t = tx(["jobs", "tracks", "results"], "readwrite");
      for (const n of ["jobs", "tracks", "results"]) t.objectStore(n).clear();
      await done(t);
    },
  };
}
