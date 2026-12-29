import { describe, expect, it, vi } from "vitest";
import { RULES_VERSION, decide } from "../src/core/match.ts";
import { buildDiagnostics } from "../src/transfer/diagnostics.ts";
import { matchExisting, previewFirstTen, resetNotFound, runTransfer } from "../src/transfer/engine.ts";
import { DB_VERSION, NOT_FOUND_TTL_MS, RESULT_TTL_MS, upgradeDb, type TrackRecord, type UpgradeDb, type UpgradeTx } from "../src/transfer/store.ts";
import type { SourceItem } from "../src/transfer/types.ts";
import { SpotifyAuthError } from "../src/web/spotify-api.ts";
import { artFor, fakeSpotify, fakeYouTube, impostors, makeDeps, song } from "./transfer-helpers.ts";

const q = (t: SourceItem) => `${t.title} ${t.artists[0]} topic`;

/** 1번: 찾음, 2번: 확인 필요(앨범 다름), 3번: 음원 없음(가짜만) */
function mixed() {
  const [t1, t2, t3] = [song(1), song(2), song(3)] as [SourceItem, SourceItem, SourceItem];
  const alt = { ...artFor(t2, "alt2"), durationSec: 203, description: artFor(t2).description?.replace(t2.album ?? "", "Other Album") };
  const videos = [...impostors(t1), artFor(t1), alt, ...impostors(t2), ...impostors(t3)];
  const search = {
    [q(t1)]: [...impostors(t1).map((v) => v.id), artFor(t1).id],
    [q(t2)]: ["alt2", ...impostors(t2).map((v) => v.id)],
    [q(t3)]: impostors(t3).map((v) => v.id),
  };
  return { tracks: [t1, t2, t3], videos, search };
}

describe("판정 저장(찾음·확인 필요·음원 없음)", () => {
  it("10곡 찾아보기의 결과를 전체 옮기기가 다시 검색하지 않고 쓴다", async () => {
    const w = mixed();
    const yt = fakeYouTube(w.videos, w.search);
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    const pv = await previewFirstTen(deps, "pl");
    expect(pv.items.map((i) => i.status)).toEqual(["matched", "review", "not_found"]);
    // 3번 곡은 못 찾아서 3번 찾았다: 첫 검색, 가수 채널 안(1·2번 곡에서 채널을 알았다), topic 없는 예전 검색어
    expect(yt.searchCount()).toBe(5);
    const results = await Promise.all(w.tracks.map((t) => store.getResult(t.id, deps.now())));
    expect(results.map((r) => r?.outcome)).toEqual(["matched", "review", "not_found"]);
    expect(results[1]).toMatchObject({ reviewIds: ["alt2"], rules: RULES_VERSION });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchCount()).toBe(5); // 늘지 않았다
    expect(r.counts).toMatchObject({ added: 1, review: 1, not_found: 1 });
    expect(r.stats.searches).toBe(0);
  });

  it("저장된 값에는 영상 id·상태만 있고 곡 정보가 없다", async () => {
    const w = mixed();
    const { deps, store } = makeDeps(fakeYouTube(w.videos, w.search), fakeSpotify(w.tracks));
    await previewFirstTen(deps, "pl");
    for (const bad of ["Moonlit", "Aster Vale", "Tides", "Other Album"]) expect(store.dump()).not.toContain(bad);
  });

  it("규칙 버전이 다르면 저장된 판정을 무시하고 다시 찾는다", async () => {
    const w = mixed();
    const yt = fakeYouTube(w.videos, w.search);
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    for (const t of w.tracks) await store.putResult({ trackId: t.id, outcome: "not_found", rules: RULES_VERSION - 1, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchCount()).toBe(5);
    expect(r.counts).toMatchObject({ added: 1, review: 1, not_found: 1 });
  });

  it("음원 없음은 7일, 나머지는 30일 뒤 만료된다", async () => {
    const w = mixed();
    const { deps, store } = makeDeps(fakeYouTube(w.videos, w.search), fakeSpotify(w.tracks));
    const at = deps.now();
    await store.putResult({ trackId: "nf", outcome: "not_found", rules: RULES_VERSION, at });
    await store.putResult({ trackId: "m", outcome: "matched", videoId: "v", rules: RULES_VERSION, at });
    await store.putResult({ trackId: "r", outcome: "review", reviewIds: ["x"], rules: RULES_VERSION, at });
    const later = at + NOT_FOUND_TTL_MS + 1;
    expect(await store.getResult("nf", later)).toBeUndefined();
    expect((await store.getResult("m", later))?.videoId).toBe("v");
    expect(await store.getResult("r", later)).toBeDefined();
    expect(await store.purgeExpired(at + RESULT_TTL_MS + 1)).toBe(2);
  });

  it("저장된 확인 필요 후보는 videos.list와 1차 문으로 다시 확인하고, 더는 음원이 아니면 다시 찾는다", async () => {
    const w = mixed();
    const t2 = w.tracks[1] as SourceItem;
    const yt = fakeYouTube(w.videos, w.search);
    const { deps, store } = makeDeps(yt, fakeSpotify([t2]));
    // 저장된 후보가 가짜 영상(1차 문 탈락)이 된 경우
    const fake = impostors(t2)[0]?.id ?? "";
    await store.putResult({ trackId: t2.id, outcome: "review", reviewIds: [fake], rules: RULES_VERSION, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.calls.some((c) => c.path === "videos" && c.params.get("id") === fake)).toBe(true); // 다시 확인했다
    expect(yt.searchCount()).toBe(1); // 후보가 탈락해 다시 검색했다
    expect(r.counts.review).toBe(1);
    expect((await store.getResult(t2.id, deps.now()))?.reviewIds).toEqual(["alt2"]);
  });

  it("저장된 확인 필요 후보가 아직 음원이면 검색 없이 확인 필요로 둔다", async () => {
    const w = mixed();
    const t2 = w.tracks[1] as SourceItem;
    const yt = fakeYouTube(w.videos, w.search);
    const { deps, store } = makeDeps(yt, fakeSpotify([t2]));
    await store.putResult({ trackId: t2.id, outcome: "review", reviewIds: ["alt2"], rules: RULES_VERSION, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchCount()).toBe(0);
    expect(r.counts.review).toBe(1);
  });

  it("「음원 없음 곡 다시 찾기」는 저장된 판정을 지워 다시 검색하게 한다", async () => {
    const w = mixed();
    const t3 = w.tracks[2] as SourceItem;
    const yt = fakeYouTube(w.videos, w.search);
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    const first = await runTransfer(deps, { playlistId: "pl", confirmed: true }); // 2번이 review라 작업이 남는다
    expect(first.counts.not_found).toBe(1);
    expect(yt.searchCount()).toBe(5);
    await resetNotFound(store, "pl", [t3.id], deps.now());
    const again = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    // 3번 곡만 다시 검색: 채널을 모르니 첫 검색 → topic 없는 예전 검색어 → 가수 채널 찾기(맨 뒤)
    expect(yt.searchCount()).toBe(8);
    expect(yt.channelQueries).toEqual(["Aster Vale topic"]);
    expect(again.counts.not_found).toBe(1);
  });
});

describe("초기 pending 기록은 한 번에", () => {
  it("곡마다 트랜잭션을 쓰지 않고 putTracks 한 번, 진행 알림 한 번", async () => {
    const tracks = Array.from({ length: 50 }, (_, i) => song(i + 1));
    const yt = fakeYouTube([], {});
    let puts = 0;
    let progress = 0;
    const ctl = new AbortController();
    const built = makeDeps(yt, fakeSpotify(tracks), {
      signal: ctl.signal,
      onProgress: () => {
        progress++;
        ctl.abort(); // 첫 알림 직후 멈춘다
      },
    });
    const orig = built.store.putTracks.bind(built.store);
    built.store.putTracks = async (r: TrackRecord[]) => {
      puts++;
      return orig(r);
    };
    const r = await runTransfer(built.deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("paused");
    expect(r.counts.pending).toBe(50);
    expect(puts).toBe(1);
    expect(progress).toBe(1);
  });
});

describe("저장된 플레이리스트와 맞춰 보기", () => {
  it("곡 1,500개 × 영상 1,500개여도 decide() 호출은 본제목이 같은 쌍으로만 한정된다", async () => {
    const tracks = Array.from({ length: 1500 }, (_, i) => song(i + 1, { title: `Song Number ${i + 1}`, album: `Album ${i + 1}` }));
    const videos = tracks.map((t) => artFor(t));
    const spy = vi.fn(decide);
    const yt = { videos: async (ids: string[]) => videos.filter((v) => ids.includes(v.id)) };
    const found = await matchExisting(yt, tracks, videos.map((v) => v.id), undefined, spy);
    expect(found.size).toBe(1500);
    expect(found.get("t77")).toBe("at77");
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1500); // 곱(2,250,000)이 아니다
  });

  it("음원이 아닌 영상과 본제목이 다른 영상은 비교조차 하지 않는다", async () => {
    const t = song(1);
    const other = song(2, { title: "Totally Different" });
    const spy = vi.fn(decide);
    const vids = [...impostors(t), artFor(other)];
    const found = await matchExisting({ videos: async () => vids }, [t], vids.map((v) => v.id), undefined, spy);
    expect(found.size).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("오류 코드와 안내", () => {
  const w = mixed();
  const run = async (failPath: Record<string, { status: number; reason: string; details?: string }>) => {
    const yt = fakeYouTube(w.videos, w.search, { failPath });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    return runTransfer(deps, { playlistId: "pl", confirmed: true });
  };
  it("YouTube Data API가 꺼져 있으면 api-disabled와 코드", async () => {
    const r = await run({ channels: { status: 403, reason: "accessNotConfigured" } });
    expect(r.stop).toBe("api-disabled");
    expect(r.stats.lastError).toBe("yt-403-accessNotConfigured");
  });
  it("SERVICE_DISABLED(details)도 같은 안내", async () => {
    const r = await run({ channels: { status: 403, reason: "forbidden", details: "SERVICE_DISABLED" } });
    expect(r.stop).toBe("api-disabled");
  });
  it("권한 부족이면 permission", async () => {
    expect((await run({ channels: { status: 403, reason: "insufficientPermissions" } })).stop).toBe("permission");
    expect((await run({ channels: { status: 403, reason: "forbidden", details: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" } })).stop).toBe("permission");
  });
  it("그 밖의 예상 못한 오류도 상태와 이유 코드를 남긴다", async () => {
    const r = await run({ channels: { status: 400, reason: "badRequest" } });
    expect(r).toMatchObject({ stop: "error" });
    expect(r.stats.lastError).toBe("yt-400-badRequest");
  });
  it("Spotify 로그인이 풀리면 spotify-auth", async () => {
    const yt = fakeYouTube(w.videos, w.search);
    const sp = { ...fakeSpotify(w.tracks), meId: async () => Promise.reject(new SpotifyAuthError()) };
    const { deps } = makeDeps(yt, sp);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("spotify-auth");
    expect(yt.calls).toHaveLength(0);
    expect((await previewFirstTen(deps, "pl")).stop).toBe("spotify-auth");
  });
  it("진단 정보에 코드가 들어가고 곡 정보·토큰은 없다", async () => {
    const r = await run({ channels: { status: 403, reason: "accessNotConfigured" } });
    const text = buildDiagnostics(r.counts, r.stats);
    expect(JSON.parse(text)).toMatchObject({ lastError: "yt-403-accessNotConfigured" });
    for (const bad of ["Moonlit", "Aster", "test-google-token", "Bearer"]) expect(text).not.toContain(bad);
  });
  it("이유 값에 이상한 글자가 섞여도 코드에는 안전한 글자만 남는다", async () => {
    const r = await run({ channels: { status: 403, reason: "x <script>alert(1)</script> Moonlit Harbor" } });
    expect(r.stats.lastError).toMatch(/^[A-Za-z0-9_.-]{1,60}$/);
  });
});

describe("IndexedDB 업그레이드", () => {
  function fakeDb() {
    const log: string[] = [];
    const store = (name: string) => ({
      indexNames: { contains: (n: string) => log.includes(`index ${name}.${n}`) },
      createIndex: (n: string) => void log.push(`index ${name}.${n}`),
    });
    const db: UpgradeDb = { createObjectStore: (name) => (log.push(`create ${name}`), store(name)) };
    const tx: UpgradeTx = { objectStore: (name) => store(name) };
    return { db, tx, log };
  }
  it("버전 0 → 새로 만든다", () => {
    const { db, tx, log } = fakeDb();
    upgradeDb(db, 0, tx);
    expect(log).toEqual(["create jobs", "create tracks", "index tracks.byPlaylist", "create results", "index results.byAt"]);
  });
  it("버전 1 → 색인만 더하고 저장소나 값은 건드리지 않는다", () => {
    const { db, tx, log } = fakeDb();
    upgradeDb(db, 1, tx);
    expect(log).toEqual(["index results.byAt"]);
  });
  it("현재 버전은 2", () => {
    expect(DB_VERSION).toBe(2);
  });
});
