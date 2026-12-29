import { describe, expect, it } from "vitest";
import { RULES_VERSION } from "../src/core/match.ts";
import { previewFirstTen, runTransfer } from "../src/transfer/engine.ts";
import { enAudio, enQuery, fakeSpotify, fakeYouTube, impostors, koQuery, koSong, makeDeps, song } from "./transfer-helpers.ts";

/** 한글 검색어로는 가짜만, 영어 검색어로는 진짜가 나오는 세계 */
function koWorld(n: number) {
  const tracks = Array.from({ length: n }, (_, i) => koSong(i + 1));
  const videos = tracks.flatMap((_t, i) => [...impostors(song(i + 1)).map((v) => ({ ...v, id: `${v.id}-k` })), enAudio(i + 1)]);
  const search: Record<string, string[]> = {};
  tracks.forEach((_t, i) => {
    search[koQuery(i + 1)] = impostors(song(i + 1)).map((v) => `${v.id}-k`);
    search[enQuery(i + 1)] = [enAudio(i + 1).id];
  });
  return { tracks, videos, search };
}

const insertedIds = (yt: ReturnType<typeof fakeYouTube>) =>
  yt.postsTo("playlistItems").map((p) => (p.body as { snippet: { resourceId: { videoId: string } } }).snippet.resourceId.videoId);

describe("두 번째 검색", () => {
  it("첫 검색이 not_found인 곡만, 모든 곡을 한 번씩 찾은 뒤, 곡당 한 번 다른 언어 이름으로 찾는다", async () => {
    const w = koWorld(3);
    // 2번 곡은 첫 검색(한글)에서 바로 나온다
    w.search[koQuery(2)] = [enAudio(2).id];
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("finished");
    expect(r.counts.added).toBe(3);
    expect(yt.searchQueries).toEqual([koQuery(1), koQuery(2), koQuery(3), enQuery(1), enQuery(3)]);
    expect(r.stats.searches).toBe(5);
    // 원본 순서대로 들어갔다(나중에 찾은 곡은 자리를 지정해 끼워 넣는다)
    expect(yt.lists.get("pl1")?.videoIds).toEqual(["ea1", "ea2", "ea3"]);
  });

  it("다른 이름이 없으면 ISRC로 한 번 더 찾고, 그것도 없으면 더 찾지 않는다", async () => {
    const isrcSong = song(1, { isrc: "USABC2400001" });
    const noIsrc = song(2);
    const audio = enAudio(1, {
      title: isrcSong.title,
      description: enAudio(1).description?.replace("Moonlit Harbor 1", isrcSong.title).replace("Tides 1", isrcSong.album ?? ""),
    });
    const yt = fakeYouTube([audio, ...impostors(isrcSong), ...impostors(noIsrc)], { USABC2400001: [audio.id] });
    const { deps } = makeDeps(yt, fakeSpotify([isrcSong, noIsrc]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchQueries).toEqual([`${isrcSong.title} Aster Vale`, `${noIsrc.title} Aster Vale`, "USABC2400001"]);
    expect(r.counts).toMatchObject({ added: 1, not_found: 1 });
  });

  it("두 번째 검색에서 온 가짜 영상도 넣지 않는다", async () => {
    const t = koSong(1);
    const bad = impostors(song(1)).map((v) => ({ ...v, id: `${v.id}-e` }));
    const yt = fakeYouTube(bad, { [koQuery(1)]: [], [enQuery(1)]: bad.map((v) => v.id) });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchQueries).toHaveLength(2);
    expect(r.counts.not_found).toBe(1);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });

  it("한도가 차면 두 번째 검색 전으로 남기고, 다음에 첫 검색을 되풀이하지 않고 이어 한다", async () => {
    const w = koWorld(3);
    const yt = fakeYouTube(w.videos, w.search, { searchQuota: 4 }); // 첫 검색 3회 + 두 번째 1회
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("search-limit");
    expect(r.counts).toMatchObject({ added: 1, retry: 2 });
    expect(await store.listJobs()).toHaveLength(1); // 끝나지 않았으므로 남는다
    // 음원 없음으로 저장하지 않는다(두 번째 검색 전이므로)
    for (const t of w.tracks) expect((await store.getResult(t.id, deps.now()))?.outcome).not.toBe("not_found");

    const yt2 = fakeYouTube(w.videos, w.search, { playlists: [{ id: "pl1", description: "PLI:pl", videoIds: ["ea1"] }] });
    const again = makeDeps(yt2, fakeSpotify(w.tracks), { store });
    const r2 = await runTransfer(again.deps, { playlistId: "pl", confirmed: true });
    expect(r2.stop).toBe("finished");
    expect(yt2.searchQueries).toEqual([enQuery(2), enQuery(3)]); // 한글 검색은 다시 하지 않는다
    expect(r2.counts.added).toBe(3);
    expect(yt2.lists.get("pl1")?.videoIds).toEqual(["ea1", "ea2", "ea3"]);
  });

  it("두 번째 검색까지 못 찾으면 그때 음원 없음으로 저장한다", async () => {
    const t = koSong(1);
    const yt = fakeYouTube([], {});
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.not_found).toBe(1);
    expect((await store.getResult(t.id, deps.now()))?.outcome).toBe("not_found");
    const again = await runTransfer(deps, { playlistId: "pl2", confirmed: true });
    expect(again.counts.not_found).toBe(1);
    expect(yt.searchCount()).toBe(2); // 저장된 결과를 쓴다
  });

  it("10곡 찾아보기도 두 번째 검색을 하고 최대 20회까지 쓴다", async () => {
    const w = koWorld(10);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await previewFirstTen(deps, "pl");
    expect(r.items.every((i) => i.status === "matched")).toBe(true);
    expect(yt.searchCount()).toBe(20);
    expect(yt.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    // 두 번째 검색은 첫 검색이 모두 끝난 뒤
    expect(yt.searchQueries.slice(0, 10)).toEqual(w.tracks.map((_t, i) => koQuery(i + 1)));
  });
});

describe("규칙 버전", () => {
  it("옛 규칙으로 음원 없음·확인 필요로 끝난 작업을 이어서 하면 다시 찾고, 넣은 곡과 건너뛴 곡은 그대로 둔다", async () => {
    const w = koWorld(4);
    const yt = fakeYouTube(w.videos, w.search, { playlists: [{ id: "pl1", description: "PLI:pl", videoIds: ["ea1"] }] });
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "pl1", order: w.tracks.map((t) => t.id), createdAt: 1, updatedAt: 1 });
    await store.putTracks([
      { playlistId: "pl", trackId: "k1", status: "added", videoId: "ea1", updatedAt: 1 },
      { playlistId: "pl", trackId: "k2", status: "not_found", updatedAt: 1 },
      { playlistId: "pl", trackId: "k3", status: "review", reviewIds: ["x"], updatedAt: 1 },
      { playlistId: "pl", trackId: "k4", status: "skipped", updatedAt: 1 },
    ]);
    await store.putResult({ trackId: "k2", outcome: "not_found", rules: RULES_VERSION - 1, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ added: 3, skipped: 1 });
    expect(insertedIds(yt)).toEqual(["ea2", "ea3"]);
  });

  it("규칙 버전이 같은 작업의 음원 없음은 다시 찾지 않는다", async () => {
    const w = koWorld(2);
    const yt = fakeYouTube(w.videos, w.search, { playlists: [{ id: "pl1", description: "PLI:pl", videoIds: [] }] });
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "pl1", order: w.tracks.map((t) => t.id), rules: RULES_VERSION, createdAt: 1, updatedAt: 1 });
    await store.putTracks([
      { playlistId: "pl", trackId: "k1", status: "not_found", updatedAt: 1 },
      { playlistId: "pl", trackId: "k2", status: "pending", updatedAt: 1 },
    ]);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ not_found: 1, added: 1 });
    expect(yt.searchQueries).not.toContain(koQuery(1));
  });
});
