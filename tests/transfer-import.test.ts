import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { VideoInfo } from "../src/core/art-track.ts";
import { artVideo, artDesc } from "./helpers.ts";
import { buildDiagnostics, sumStats } from "../src/transfer/diagnostics.ts";
import { inspectImported, resolveReview, runQueue, runTransfer } from "../src/transfer/engine.ts";
import { inspectPlaylist, listExtras } from "../src/transfer/inspect.ts";
import { removeExtras } from "../src/transfer/remove-item.ts";
import { cleanJob } from "../src/transfer/store.ts";
import { emptyCounts, emptyStats, type SourceItem } from "../src/transfer/types.ts";
import { YouTubeError, createYtHttp } from "../src/transfer/youtube.ts";
import { artFor, fakeSpotify, fakeYouTube, impostors, makeDeps, song, type FakeOptions } from "./transfer-helpers.ts";

// 가져온 플레이리스트(YouTube Music 앱으로 먼저 옮긴 목록)를 검사하고 보충하는 6단계. 곡·영상은 모두 지어낸 것이다.

const q = (t: SourceItem) => `${t.title} ${t.artists[0]} topic`;
const IMP = "imp1";
const mv = (t: SourceItem) => `mv-${t.id}`;
const own = (t: SourceItem) => `own-${t.id}`;

function setup(count: number, listed: string[], extra: Partial<FakeOptions> = {}, searchFor: number[] = []) {
  const opts: FakeOptions = { playlists: [{ id: IMP, description: "", title: "My Mix", videoIds: listed }], ...extra };
  const tracks = Array.from({ length: count }, (_, i) => song(i + 1));
  const videos = tracks.flatMap((t) => [...impostors(t), artFor(t)]);
  const search: Record<string, string[]> = {};
  for (const n of searchFor) {
    const t = tracks[n - 1] as SourceItem;
    search[q(t)] = [...impostors(t).map((v) => v.id), artFor(t).id];
  }
  const yt = fakeYouTube(videos, search, opts);
  return { tracks, videos, yt, opts };
}
const listOf = (yt: ReturnType<typeof fakeYouTube>) => yt.lists.get(IMP)?.videoIds ?? [];
const insertedIds = (yt: ReturnType<typeof fakeYouTube>) => yt.postsTo("playlistItems").map((p) => (p.body as { snippet: { resourceId: { videoId: string } } }).snippet.resourceId.videoId);

describe("inspectPlaylist / listExtras (순수 함수)", () => {
  const t1 = song(1);
  const t2 = song(2);
  it("영상 하나는 곡 하나에만 배정하고, 같은 곡이 두 번이면 두 번째는 duplicate", () => {
    const again: SourceItem = { ...t1, id: "t1b" };
    const r = inspectPlaylist([t1, again, t2], [artFor(t1).id, artFor(t2).id], [artFor(t1), artFor(t2)]);
    expect(r.matched.get(t1.id)).toBe("at1");
    expect(r.matched.get(t2.id)).toBe("at2");
    expect(r.duplicates.get("t1b")).toBe("at1");
    expect(r.missing).toEqual([]);
  });
  it("1차를 모든 곡에 끝낸 뒤에 2차를 한다: 앞 곡이 쓴 영상을 뒤 곡이 먼저 가져가지 않는다", () => {
    const again: SourceItem = { ...t1, id: "t0" };
    // t0(같은 곡)이 원본 순서에서 앞에 있어도, 영상은 한 곡만 갖고 나머지는 duplicate
    const r = inspectPlaylist([again, t1], ["at1"], [artFor(t1)]);
    expect(r.matched.size).toBe(1);
    expect(r.duplicates.size).toBe(1);
  });
  it("번역된 제목은 가수·앨범·길이가 같으면 확인 필요(review)로 보고 이유 코드를 센다", () => {
    const ko: SourceItem = { id: "k1", title: "달빛 항구", artists: ["Aster Vale"], album: "Tides", durationMs: 200_000 };
    const v = artVideo({ id: "en1", title: "Moonlit Harbor", channelTitle: "Aster Vale - Topic", description: artDesc("Moonlit Harbor", "Aster Vale", "Tides"), durationSec: 200 });
    const r = inspectPlaylist([ko], ["en1"], [v]);
    expect(r.review.get("k1")).toEqual(["en1"]);
    expect(r.reviewCodes).toEqual({ title_translated: 1 });
    expect(r.matched.size + r.missing.length).toBe(0);
  });
  it("음원이 아닌 영상만 있으면 missing", () => {
    const r = inspectPlaylist([t1], [mv(t1)], impostors(t1));
    expect(r.missing).toEqual([t1.id]);
  });
  it("listExtras: 종류를 나누고 곡에 배정된 영상은 뺀다", () => {
    const off: VideoInfo = artVideo({ id: "off1", title: "Moonlit Harbor 1 (Official Audio)", channelTitle: "Aster Vale", description: "Official audio", licensedContent: true });
    const other = artVideo({ id: "oth1", title: "Else", channelTitle: "Else - Topic", description: artDesc("Else", "Else", "X") });
    const all = [...impostors(t1), artFor(t1), off, other];
    const extras = listExtras(["at1", mv(t1), own(t1), "off1", "oth1", "gone", mv(t1)], new Map(all.map((v) => [v.id, v])), new Set(["at1"]));
    expect(extras.map((e) => [e.videoId, e.kind])).toEqual([
      [mv(t1), "not_audio"],
      [own(t1), "not_audio"],
      ["off1", "official"],
      ["oth1", "other_audio"],
      ["gone", "unavailable"],
    ]);
  });
});

describe("inspectImported: 읽기만 한다", () => {
  it("쓰기·검색 0회, 저장소 변화 없음, 분류와 남는 영상", async () => {
    const { tracks, yt } = setup(3, [artFor(song(1)).id, artFor(song(2)).id, mv(song(3)), own(song(3)), "gone0000001"]);
    const again: SourceItem = { ...song(1), id: "t1b" };
    const { deps, store } = makeDeps(yt, fakeSpotify([...tracks, again]));
    const before = store.dump();
    const r = await inspectImported(deps, { playlistId: "pl", ytPlaylistId: IMP });
    expect(r.stop).toBeUndefined();
    expect(r.counts).toEqual({ matched: 2, review: 0, missing: 1, duplicate: 1 });
    expect(r.missing.map((t) => t.id)).toEqual(["t3"]);
    expect(r.extras.map((e) => [e.videoId, e.kind])).toEqual([
      [mv(song(3)), "not_audio"],
      [own(song(3)), "not_audio"],
      ["gone0000001", "unavailable"],
    ]);
    expect(r.usedIds.sort()).toEqual(["at1", "at2"]);
    expect(r.channelId).toBe("chan1");
    expect(yt.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
    expect(yt.searchCount()).toBe(0);
    expect(store.dump()).toBe(before);
    expect(r.stats.imported).toMatchObject({ videos: 5, matched: 2, missing: 1, duplicate: 1, notAudio: 2, unavailable: 1 });
  });

  it("50곡이 넘는 목록은 쪽을 나눠 모두 읽는다", async () => {
    const n = 120;
    const tracks = Array.from({ length: n }, (_, i) => song(i + 1));
    const yt = fakeYouTube(tracks.map((t) => artFor(t)), {}, { playlists: [{ id: IMP, description: "", videoIds: tracks.map((t) => artFor(t).id) }] });
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await inspectImported(deps, { playlistId: "pl", ytPlaylistId: IMP });
    expect(r.counts.matched).toBe(n);
    const pages = yt.calls.filter((c) => c.path === "playlistItems" && c.method === "GET");
    expect(pages).toHaveLength(3);
    expect(pages.map((c) => c.params.get("maxResults"))).toEqual(["50", "50", "50"]);
    expect(yt.calls.filter((c) => c.path === "videos")).toHaveLength(3);
  });

  it("고른 플레이리스트가 내 목록에 없으면 target-missing", async () => {
    const { tracks, yt } = setup(1, []);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await inspectImported(deps, { playlistId: "pl", ytPlaylistId: "nope" });
    expect(r.stop).toBe("target-missing");
    expect(yt.calls.filter((c) => c.path === "playlistItems")).toHaveLength(0);
  });

  it("내 플레이리스트가 아니면 not-owner, 채널이 없으면 no-channel", async () => {
    const { tracks, yt } = setup(1, []);
    expect((await inspectImported(makeDeps(yt, fakeSpotify(tracks, { owner: "someone" })).deps, { playlistId: "pl", ytPlaylistId: IMP })).stop).toBe("not-owner");
    const none = fakeYouTube([], {}, { channelId: null });
    expect((await inspectImported(makeDeps(none, fakeSpotify(tracks)).deps, { playlistId: "pl", ytPlaylistId: IMP })).stop).toBe("no-channel");
  });
});

describe("가져온 목록에 이어 넣기", () => {
  it("새 플레이리스트를 만들지 않고, 맞는 곡은 검색·insert 없이 빠진 곡만 찾아 앞 곡 바로 뒤에 넣는다", async () => {
    const { tracks, yt } = setup(4, ["at1", "at2", mv(song(3)), "at4"], {}, [3]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.stop).toBe("finished");
    expect(yt.postsTo("playlists")).toHaveLength(0);
    expect(yt.searchCount()).toBe(1);
    expect(insertedIds(yt)).toEqual(["at3"]);
    expect(listOf(yt)).toEqual(["at1", "at2", "at3", mv(song(3)), "at4"]);
    expect(r.counts.added).toBe(4);
    expect(r.job?.adopted).toBe(true);
    expect(r.job?.ytPlaylistId).toBe(IMP);
    expect(r.extras?.map((e) => [e.videoId, e.kind])).toEqual([[mv(song(3)), "not_audio"]]);
    expect(await store.getJob("pl")).toBeUndefined(); // 모두 끝나서 기록을 지웠다
    // 설명란도 바꾸지 않았다
    expect(yt.lists.get(IMP)?.description).toBe("");
    expect(yt.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });

  it("남는 영상이 섞여 있어도 각 곡은 원본 순서에서 가장 가까운 앞 곡의 영상 바로 뒤에 들어간다", async () => {
    const { tracks, yt } = setup(4, ["at1", mv(song(2)), own(song(2)), "at4"], {}, [2, 3]);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.counts.added).toBe(4);
    expect(listOf(yt)).toEqual(["at1", "at2", "at3", mv(song(2)), own(song(2)), "at4"]);
  });

  it("앞 곡이 하나도 없으면 맨 앞에 넣는다", async () => {
    const { tracks, yt } = setup(2, ["at2"], {}, [1]);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(listOf(yt)).toEqual(["at1", "at2"]);
  });

  it("검색 한도로 멈춘 뒤 이어서 하면 adopted가 유지되고 중복 insert가 없다", async () => {
    const { tracks, yt, opts } = setup(4, ["at1", "at2"], { searchQuota: 1 }, [3, 4]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    const first = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(first.stop).toBe("search-limit");
    expect(first.counts.added).toBe(3);
    const job = await store.getJob("pl");
    expect(job).toMatchObject({ adopted: true, ytPlaylistId: IMP });
    opts.searchQuota = 100;
    // 이어서 옮기기: adoptYtPlaylistId 없이도 저장된 adopted로 이어진다
    const second = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(second.stop).toBe("finished");
    expect(second.counts.added).toBe(4);
    expect(insertedIds(yt)).toEqual(["at3", "at4"]);
    expect(listOf(yt)).toEqual(["at1", "at2", "at3", "at4"]);
    expect(yt.postsTo("playlists")).toHaveLength(0);
  });

  it("insert 응답을 잃어도 중복해서 넣지 않는다", async () => {
    const { tracks, yt } = setup(2, ["at1"], { insertFault: (n) => (n === 1 ? "lost" : undefined) }, [2]);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.counts.added).toBe(2);
    expect(listOf(yt)).toEqual(["at1", "at2"]);
    expect(yt.insertCalls()).toBe(1);
  });

  it("넣는 중에 멈춘 곡(adding)은 목록을 읽어 이미 들어 있으면 added로 둔다", async () => {
    const { tracks, yt } = setup(2, ["at1", "at2"]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: IMP, adopted: true, order: ["t1", "t2"], createdAt: 1, updatedAt: 1 });
    await store.putTracks([{ playlistId: "pl", trackId: "t2", status: "adding", videoId: "at2", updatedAt: 1 }]);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(2);
    expect(yt.insertCalls()).toBe(0);
    expect(yt.searchCount()).toBe(0);
  });

  it("확인 필요(번역 제목 후보)는 review로 두고 넣지 않는다", async () => {
    const ko: SourceItem = { id: "k1", title: "달빛 항구", artists: ["Aster Vale"], album: "Tides", durationMs: 200_000 };
    const v = artVideo({ id: "en1", title: "Moonlit Harbor", channelTitle: "Aster Vale - Topic", description: artDesc("Moonlit Harbor", "Aster Vale", "Tides"), durationSec: 200 });
    const yt = fakeYouTube([v], {}, { playlists: [{ id: IMP, description: "", videoIds: ["en1"] }] });
    const { deps, store } = makeDeps(yt, fakeSpotify([ko]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.counts.review).toBe(1);
    expect(r.rows[0]?.reviewIds).toEqual(["en1"]);
    expect(yt.insertCalls()).toBe(0);
    expect(yt.searchCount()).toBe(0);
    expect(r.extras).toEqual([]); // review 후보는 남는 영상이 아니다
    expect(r.stats.reviewCodes).toEqual({ title_translated: 1 });
    expect((await store.getJob("pl"))?.adopted).toBe(true);
  });

  it("이미 added인 곡의 영상은 다른 곡에 배정하지 않는다", async () => {
    // t2는 이미 at1을 가진 같은 곡의 두 번째: 이어 할 때도 at1은 t1의 것이다
    const again: SourceItem = { ...song(1), id: "t1b" };
    const { yt } = setup(1, ["at1"], {}, []);
    const { deps, store } = makeDeps(yt, fakeSpotify([song(1), again]));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: IMP, adopted: true, order: ["t1", "t1b"], createdAt: 1, updatedAt: 1 });
    await store.putTracks([{ playlistId: "pl", trackId: "t1b", status: "added", videoId: "at1", updatedAt: 1 }]);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const row = (id: string) => r.rows.find((x) => x.trackId === id);
    expect(row("t1b")?.status).toBe("added");
    expect(row("t1")?.status).toBe("duplicate"); // 영상은 그대로 t1b의 것이고, 다시 넣지 않는다
    expect(yt.insertCalls()).toBe(0);
    expect(yt.searchCount()).toBe(0); // 검색 없이 duplicate
  });

  it("사람이 골라 둔 영상이 이미 목록에 있고 음원이면 insert 없이 added, 음원이 아니면 거부한다", async () => {
    for (const [videoId, status] of [["at2", "added"], [mv(song(2)), "not_found"]] as const) {
      const { tracks, yt } = setup(2, ["at1", videoId]);
      const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
      await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: IMP, adopted: true, order: ["t1", "t2"], createdAt: 1, updatedAt: 1 });
      await store.putTracks([{ playlistId: "pl", trackId: "t2", status: "matched", videoId, confirmed: true, updatedAt: 1 }]);
      const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
      expect(r.rows.find((x) => x.trackId === "t2")?.status, videoId).toBe(status);
      expect(yt.insertCalls()).toBe(0);
    }
  });

  it("검색 한도가 0이어도 이미 맞는 곡은 모두 끝낸다", async () => {
    const { tracks, yt } = setup(3, ["at1", "at2", "at3"], { searchQuota: 0 });
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.stop).toBe("finished");
    expect(yt.searchCount()).toBe(0);
  });
});

describe("대상 확인", () => {
  it("대상이 내 목록에 없으면 target-missing이고 옛 작업 기록은 남는다", async () => {
    const { tracks, yt } = setup(2, ["at1"], {}, [2]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "old1", order: ["t1", "t2"], createdAt: 1, updatedAt: 1 });
    await store.putTracks([{ playlistId: "pl", trackId: "t1", status: "added", videoId: "x", updatedAt: 1 }]);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: "nope" });
    expect(r.stop).toBe("target-missing");
    expect((await store.getJob("pl"))?.ytPlaylistId).toBe("old1");
    expect(await store.listTracks("pl")).toHaveLength(1);
    expect(yt.postsTo("playlists")).toHaveLength(0);
    expect(yt.searchCount()).toBe(0);
  });

  it("다른 계정이면 옛 작업은 지우지 않는다", async () => {
    const { tracks, yt } = setup(1, ["at1"]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", adopted: true, ytPlaylistId: IMP, order: ["t1"], createdAt: 1, updatedAt: 1 });
    const other = fakeYouTube([], {}, { channelId: "chanX", playlists: [{ id: IMP, description: "" }] });
    const r = await runTransfer({ ...deps, http: makeDeps(other, fakeSpotify(tracks)).deps.http, yt: makeDeps(other, fakeSpotify(tracks)).deps.yt }, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.stop).toBe("account-changed");
    expect(await store.getJob("pl")).toBeDefined();
  });

  it("저장된 adopted 작업이 이어질 때도 대상이 없으면 target-missing(만들지 않는다)", async () => {
    const { tracks, yt } = setup(1, []);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "deleted", adopted: true, order: ["t1"], createdAt: 1, updatedAt: 1 });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("target-missing");
    expect(yt.postsTo("playlists")).toHaveLength(0);
    expect(await store.getJob("pl")).toBeDefined();
  });

  it("다른 대상으로 바꾸면 확인한 뒤에 옛 기록을 지우고 새로 시작한다", async () => {
    const { tracks, yt } = setup(2, ["at1", "at2"], { playlists: [{ id: IMP, description: "", videoIds: ["at1", "at2"] }, { id: "old1", description: "PLI:pl", videoIds: [] }] });
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "old1", order: ["t1", "t2"], createdAt: 1, updatedAt: 1 });
    await store.putTracks([{ playlistId: "pl", trackId: "t1", status: "review", reviewIds: ["zzz"], updatedAt: 1 }]);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.stop).toBe("finished");
    expect(r.job?.ytPlaylistId).toBe(IMP);
    expect(r.counts.added).toBe(2);
    expect(yt.postsTo("playlists")).toHaveLength(0);
    expect(yt.lists.get("old1")?.videoIds).toEqual([]);
  });

  it("같은 대상이면 이어서 한다(옛 기록을 지우지 않는다)", async () => {
    const { tracks, yt } = setup(2, ["at1"], {}, []);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: IMP, adopted: true, order: ["t1", "t2"], createdAt: 5, updatedAt: 5 });
    await store.putTracks([{ playlistId: "pl", trackId: "t2", status: "skipped", updatedAt: 1 }]);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    expect(r.rows.find((x) => x.trackId === "t2")?.status).toBe("skipped");
    expect(r.job?.createdAt).toBe(5);
  });
});

describe("resolveReview(가져온 목록)", () => {
  const seed = async (store: ReturnType<typeof makeDeps>["store"], rows: { id: string; status: "review" | "added"; videoId?: string; reviewIds?: string[] }[]) => {
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: IMP, adopted: true, order: rows.map((r) => r.id), createdAt: 1, updatedAt: 1 });
    await store.putTracks(rows.map((r) => ({ playlistId: "pl", trackId: r.id, status: r.status, ...(r.videoId ? { videoId: r.videoId } : {}), ...(r.reviewIds ? { reviewIds: r.reviewIds } : {}), updatedAt: 1 })));
  };

  it("후보가 이미 목록에 있으면 insert 없이 added로 표시한다", async () => {
    const { tracks, yt } = setup(1, ["at1"]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await seed(store, [{ id: "t1", status: "review", reviewIds: ["at1"] }]);
    const r = await resolveReview(deps, "pl", "t1", { kind: "video", videoId: "at1" });
    expect(r).toMatchObject({ ok: true, status: "added" });
    expect(yt.insertCalls()).toBe(0);
  });

  it("목록에 있는 음원이 아닌 영상을 링크로 골라도 거부한다", async () => {
    const { tracks, yt } = setup(1, [mv(song(1))]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await seed(store, [{ id: "t1", status: "review", reviewIds: ["at1"] }]);
    const r = await resolveReview(deps, "pl", "t1", { kind: "video", videoId: mv(song(1)) });
    expect(r).toMatchObject({ ok: false, reason: "not-audio" });
    expect(yt.insertCalls()).toBe(0);
    expect(listOf(yt)).toEqual([mv(song(1))]);
  });

  it("목록에 없는 영상은 목록의 실제 순서에 맞춰 앞 곡 바로 뒤에 넣는다", async () => {
    const { tracks, yt } = setup(3, ["at1", own(song(2)), "at3"]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await seed(store, [
      { id: "t1", status: "added", videoId: "at1" },
      { id: "t2", status: "review", reviewIds: ["at2"] },
      { id: "t3", status: "added", videoId: "at3" },
    ]);
    const r = await resolveReview(deps, "pl", "t2", { kind: "video", videoId: "at2" });
    expect(r).toMatchObject({ ok: true, status: "added" });
    expect(listOf(yt)).toEqual(["at1", "at2", own(song(2)), "at3"]);
  });

  it("이미 다른 곡에 배정된 영상이면 duplicate", async () => {
    const { tracks, yt } = setup(2, ["at1"]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await seed(store, [
      { id: "t1", status: "added", videoId: "at1" },
      { id: "t2", status: "review", reviewIds: ["at1"] },
    ]);
    const r = await resolveReview(deps, "pl", "t2", { kind: "video", videoId: "at1" });
    expect(r).toMatchObject({ ok: true, status: "duplicate" });
    expect(yt.insertCalls()).toBe(0);
  });
});

describe("끝난 가져온 목록 작업을 다시 실행", () => {
  it("adoptYtPlaylistId로 다시 실행하면 새 플레이리스트를 만들지 않는다", async () => {
    const { tracks, yt } = setup(2, ["at1"], {}, []);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    const [first] = await runQueue(deps, ["pl"], undefined, { pl: IMP });
    expect(first?.counts.not_found).toBe(1);
    expect(await store.getJob("pl")).toBeUndefined(); // 끝나서 기록이 지워졌다
    expect(first?.job?.adopted).toBe(true);
    // 「음원 못 찾은 곡 다시 찾기」: 대상을 다시 알려 준다
    const again = await runTransfer(deps, { playlistId: "pl", confirmed: true, ...(first?.job?.ytPlaylistId ? { adoptYtPlaylistId: first.job.ytPlaylistId } : {}) });
    expect(again.job?.ytPlaylistId).toBe(IMP);
    expect(yt.postsTo("playlists")).toHaveLength(0);
  });
});

describe("removeExtras: 빼는 함수는 하나, 확인한 것만", () => {
  const base = { ytPlaylistId: IMP, channelId: "chan1" };
  it("확인이 없으면 던지고 아무것도 부르지 않는다", async () => {
    const { tracks, yt } = setup(1, [mv(song(1))]);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    await expect(removeExtras(deps, { ...base, videoIds: [mv(song(1))], keep: [], confirmed: false })).rejects.toThrow();
    expect(yt.calls).toHaveLength(0);
  });

  it("keep은 지우지 않고, 고르지 않은 영상은 그대로 두며, 같은 영상이 여러 번 있으면 모두 지운다", async () => {
    const { tracks, yt } = setup(2, ["at1", mv(song(1)), "at2", mv(song(2)), mv(song(1)), own(song(1))]);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await removeExtras(deps, { ...base, videoIds: [mv(song(1)), "at2", mv(song(2))], keep: ["at2", mv(song(2))], confirmed: true });
    expect(r.stop).toBeUndefined();
    expect(r.removed).toEqual([mv(song(1))]);
    expect(listOf(yt)).toEqual(["at1", "at2", mv(song(2)), own(song(1))]);
    expect(yt.deleteCount()).toBe(2);
  });

  it("다른 계정이면 하나도 지우지 않는다", async () => {
    const { tracks, yt } = setup(1, [mv(song(1))]);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await removeExtras(deps, { ...base, channelId: "someoneElse", videoIds: [mv(song(1))], keep: [], confirmed: true });
    expect(r).toMatchObject({ removed: [], stop: "account-changed" });
    expect(yt.deleteCount()).toBe(0);
    expect(yt.calls.filter((c) => c.path === "playlistItems")).toHaveLength(0);
  });

  it("지워졌지만 응답을 잃으면 목록을 다시 읽어 중복해서 지우지 않는다", async () => {
    const { tracks, yt } = setup(2, [mv(song(1)), mv(song(2))], { deleteFault: (n) => (n === 1 ? "lost" : undefined) });
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await removeExtras(deps, { ...base, videoIds: [mv(song(1)), mv(song(2))], keep: [], confirmed: true });
    expect(r.removed).toEqual([mv(song(1)), mv(song(2))]);
    expect(yt.deleteCount()).toBe(2);
    expect(listOf(yt)).toEqual([]);
  });

  it("지워지지 않았다고 확인되면 다시 지운다(5xx), rate는 기다렸다 다시", async () => {
    const { tracks, yt } = setup(2, [mv(song(1)), mv(song(2))], { deleteFault: (n) => (n === 1 ? "5xx-not-applied" : n === 2 ? "rate" : undefined) });
    const { deps, sleeps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await removeExtras(deps, { ...base, videoIds: [mv(song(1)), mv(song(2))], keep: [], confirmed: true });
    expect(r.removed).toEqual([mv(song(1)), mv(song(2))]);
    expect(yt.deleteCount()).toBe(4);
    expect(sleeps.length).toBeGreaterThanOrEqual(2);
  });

  it("404는 이미 없는 것으로 본다", async () => {
    const { tracks, yt } = setup(1, [mv(song(1))], { deleteFault: () => "404" });
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await removeExtras(deps, { ...base, videoIds: [mv(song(1))], keep: [], confirmed: true });
    expect(r).toEqual({ removed: [mv(song(1))] });
  });

  it("한도에서 멈추면 그때까지 지운 것과 멈춘 이유를 돌려준다", async () => {
    const { tracks, yt } = setup(3, [mv(song(1)), mv(song(2)), mv(song(3))], { deleteFault: (n) => (n >= 2 ? "quota" : undefined) });
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    const r = await removeExtras(deps, { ...base, videoIds: [mv(song(1)), mv(song(2)), mv(song(3))], keep: [], confirmed: true });
    expect(r.removed).toEqual([mv(song(1))]);
    expect(r.stop).toBe("quota");
    expect(r.resetAt).toBeGreaterThan(0);
    expect(r.detail).toBe("yt-403-quotaExceeded");
    expect(listOf(yt)).toEqual([mv(song(2)), mv(song(3))]);
  });

  it("Google 연결이 풀리면 auth로 멈춘다", async () => {
    const { tracks, yt } = setup(1, [mv(song(1))]);
    const { deps } = makeDeps(yt, fakeSpotify(tracks), { token: null });
    const r = await removeExtras(deps, { ...base, videoIds: [mv(song(1))], keep: [], confirmed: true });
    expect(r.stop).toBe("auth");
    expect(r.removed).toEqual([]);
  });
});

describe("http.del과 소스 검사", () => {
  it("204 응답은 본문을 읽지 않고, 오류는 기존 분류를 따른다", async () => {
    const ok = createYtHttp({ fetch: async () => new Response(null, { status: 204 }), getToken: () => "t" });
    await expect(ok.del("playlistItems", { id: "x" })).resolves.toBeUndefined();
    const quota = createYtHttp({ fetch: async () => new Response(JSON.stringify({ error: { errors: [{ reason: "quotaExceeded" }] } }), { status: 403 }), getToken: () => "t" });
    await expect(quota.del("playlistItems", { id: "x" })).rejects.toMatchObject({ kind: "quota" });
    const lost = createYtHttp({ fetch: async () => Promise.reject(new TypeError("net")), getToken: () => "t" });
    await expect(lost.del("playlistItems", { id: "x" })).rejects.toBeInstanceOf(YouTubeError);
  });

  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [p] : [];
    });
  it("DELETE를 부르는 코드는 remove-item.ts에만 있다", () => {
    const callers = sources("src").filter((f) => /\.del\(\s*["'`]/.test(readFileSync(f, "utf8")));
    expect(callers).toEqual([join("src", "transfer", "remove-item.ts")]);
    // YouTube 클라이언트 인터페이스에는 지우는 함수가 없다
    const iface = /export interface YouTube \{[\s\S]*?\n\}/.exec(readFileSync("src/transfer/youtube.ts", "utf8"))?.[0] ?? "";
    expect(iface).not.toMatch(/^\s+(delete|remove)\w*\(/im);
  });
  it("자동 경로는 removeExtras를 부르지 않는다(화면의 확인 흐름에서만)", () => {
    const callers = sources("src").filter((f) => /removeExtras\(/.test(readFileSync(f, "utf8")));
    expect(callers.sort()).toEqual([join("src", "transfer", "remove-item.ts"), join("src", "web", "ImportCheck.tsx")].sort());
  });
});

describe("저장과 진단에는 곡 정보가 없다", () => {
  it("cleanJob은 adopted가 true일 때만 받는다", () => {
    const job = { playlistId: "p", channelId: "c", order: ["a"], createdAt: 1, updatedAt: 1 };
    expect(cleanJob({ ...job, adopted: true })?.adopted).toBe(true);
    expect(cleanJob({ ...job, adopted: "yes" })).not.toHaveProperty("adopted");
    expect(cleanJob({ ...job, adopted: false })).not.toHaveProperty("adopted");
  });

  it("진단 정보와 저장소 dump에 제목·가수·영상 id가 없다", async () => {
    const { tracks, yt } = setup(3, ["at1", mv(song(2)), "gone0000001"], {}, [3]);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true, adoptYtPlaylistId: IMP });
    const diag = buildDiagnostics(r.counts, r.stats);
    const insp = await inspectImported(deps, { playlistId: "pl", ytPlaylistId: IMP });
    const diag2 = buildDiagnostics({ ...emptyCounts(), matched: insp.counts.matched }, insp.stats);
    for (const text of [diag, diag2, store.dump()]) {
      for (const secret of ["Moonlit", "Aster", "Tides", "at1", "mv-t2", "gone0000001"]) expect(text, secret).not.toContain(secret);
    }
    expect(JSON.parse(diag).imported).toMatchObject({ videos: 3, matched: 1 });
    // 숫자만
    for (const v of Object.values(JSON.parse(diag2).imported as Record<string, unknown>)) expect(typeof v).toBe("number");
  });

  it("sumStats는 imported를 더하고, 없으면 만들지 않는다", () => {
    const a = emptyStats();
    const b = emptyStats();
    expect(sumStats([a, b]).imported).toBeUndefined();
    a.imported = { videos: 1, matched: 1, review: 0, missing: 0, duplicate: 0, notAudio: 0, official: 0, otherAudio: 0, unavailable: 0 };
    b.imported = { videos: 2, matched: 0, review: 1, missing: 1, duplicate: 0, notAudio: 1, official: 0, otherAudio: 0, unavailable: 0 };
    expect(sumStats([a, b]).imported).toMatchObject({ videos: 3, matched: 1, review: 1, missing: 1, notAudio: 1 });
  });
});
