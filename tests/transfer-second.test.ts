import { describe, expect, it } from "vitest";
import { RULES_VERSION } from "../src/core/match.ts";
import { previewFirstTen, runTransfer } from "../src/transfer/engine.ts";
import { enAudio, enQuery, fakeSpotify, fakeYouTube, impostors, koQuery, koSong, makeDeps, song } from "./transfer-helpers.ts";

/** 한글 검색어로는 가짜만, 영어 검색어로는 진짜가 나오는 세계 */
/** `channelHit`: 가수 채널 안에서 제목만으로 찾아도 진짜 음원이 나오는 세계 */
function koWorld(n: number, channelHit = false) {
  const tracks = Array.from({ length: n }, (_, i) => koSong(i + 1));
  const videos = tracks.flatMap((_t, i) => [...impostors(song(i + 1)).map((v) => ({ ...v, id: `${v.id}-k` })), enAudio(i + 1)]);
  const search: Record<string, string[]> = {};
  tracks.forEach((_t, i) => {
    search[koQuery(i + 1)] = impostors(song(i + 1)).map((v) => `${v.id}-k`);
    search[enQuery(i + 1)] = [enAudio(i + 1).id];
    if (channelHit) search[`달빛 항구 ${i + 1}`] = [enAudio(i + 1).id];
  });
  return { tracks, videos, search };
}

const insertedIds = (yt: ReturnType<typeof fakeYouTube>) =>
  yt.postsTo("playlistItems").map((p) => (p.body as { snippet: { resourceId: { videoId: string } } }).snippet.resourceId.videoId);

describe("나중 검색", () => {
  it("첫 검색에서 못 찾은 곡만, 모든 곡을 한 번씩 찾은 뒤, 한 차례에 곡당 한 번 찾는다(가수 채널을 알면 그 안에서 먼저)", async () => {
    const w = koWorld(3);
    // 2번 곡은 첫 검색(한글)에서 바로 나온다
    w.search[koQuery(2)] = [enAudio(2).id];
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("finished");
    expect(r.counts.added).toBe(3);
    // 2번 곡의 첫 검색에서 가수 "- Topic" 채널을 알게 됐으므로, 1·3번 곡은 그 채널 안에서 제목만으로 먼저 찾는다(여기서는 아무것도 안 나온다).
    // 그다음 차례에 다른 언어 이름 + topic으로 찾는다.
    expect(yt.searchQueries).toEqual([koQuery(1), koQuery(2), koQuery(3), "달빛 항구 1", "달빛 항구 3", enQuery(1), enQuery(3)]);
    expect(r.stats.searches).toBe(7);
    // 원본 순서대로 들어갔다(나중에 찾은 곡은 자리를 지정해 끼워 넣는다)
    expect(yt.lists.get("pl1")?.videoIds).toEqual(["ea1", "ea2", "ea3"]);
  });

  it("다른 이름이 없으면 같은 가수의 채널 찾기는 한 번만 하고, 그다음 topic 없는 검색어, ISRC 순서로 찾는다", async () => {
    const isrcSong = song(1, { isrc: "USABC2400001" });
    const noIsrc = song(2);
    const audio = enAudio(1, {
      title: isrcSong.title,
      description: enAudio(1).description?.replace("Moonlit Harbor 1", isrcSong.title).replace("Tides 1", isrcSong.album ?? ""),
    });
    const yt = fakeYouTube([audio, ...impostors(isrcSong), ...impostors(noIsrc)], { USABC2400001: [audio.id] });
    const { deps } = makeDeps(yt, fakeSpotify([noIsrc, isrcSong]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const plain = (t: { title: string }) => `${t.title} Aster Vale`;
    // 첫 검색(topic) → 1차: ISRC 없는 곡이 가수 채널 찾기, 다른 곡은 같은 가수라 건너뛰고 topic 없는 검색어 → 2차: 각자 다음 방법(ISRC가 있는 곡은 ISRC)
    expect(yt.searchQueries).toEqual([`${plain(noIsrc)} topic`, `${plain(isrcSong)} topic`, "Aster Vale topic", plain(isrcSong), plain(noIsrc), "USABC2400001"]);
    expect(yt.channelQueries).toEqual(["Aster Vale topic"]);
    expect(r.counts).toMatchObject({ added: 1, not_found: 1 });
    expect(r.stats.methods.artist_channel.tried).toBe(1);
  });

  it("나중 검색에서 온 가짜 영상도 넣지 않는다", async () => {
    const t = koSong(1);
    const bad = impostors(song(1)).map((v) => ({ ...v, id: `${v.id}-e` }));
    const yt = fakeYouTube(bad, { [koQuery(1)]: [], [enQuery(1)]: bad.map((v) => v.id) });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchQueries).toEqual([koQuery(1), "아스터 베일 topic", enQuery(1)]); // 곡당 최대 3번(채널 찾기도 1번으로 센다)
    expect(r.counts.not_found).toBe(1);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });

  it("한도가 차면 나중 검색 전으로 남기고, 다음에 이미 쓴 방법을 되풀이하지 않고 이어 한다", async () => {
    const w = koWorld(3, true);
    const yt = fakeYouTube(w.videos, w.search, { searchQuota: 4 }); // 첫 검색 3회 + 1번 곡의 가수 채널 찾기 1회
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("search-limit");
    expect(r.counts).toMatchObject({ added: 0, retry: 3 });
    expect(yt.channelQueries).toEqual(["아스터 베일 topic"]);
    const rows = await store.listTracks("pl");
    expect(rows.find((x) => x.trackId === "k1")?.tried).toEqual(["search_topic", "artist_channel"]);
    expect(rows.find((x) => x.trackId === "k2")?.tried).toEqual(["search_topic"]);
    expect(await store.listJobs()).toHaveLength(1); // 끝나지 않았으므로 남는다
    // 음원 못 찾음으로 저장하지 않는다(더 찾을 방법이 남았으므로)
    for (const t of w.tracks) expect((await store.getResult(t.id, deps.now()))?.outcome).not.toBe("not_found");

    const yt2 = fakeYouTube(w.videos, w.search, { playlists: [{ id: "pl1", description: "PLI:pl", videoIds: [] }] });
    const again = makeDeps(yt2, fakeSpotify(w.tracks), { store });
    const r2 = await runTransfer(again.deps, { playlistId: "pl", confirmed: true });
    expect(r2.stop).toBe("finished");
    // 첫 검색은 다시 하지 않는다. 새 세션이라 2번 곡이 가수 채널을 한 번 찾고(1번 곡은 이미 했으므로 되풀이하지 않는다),
    // 3번 곡이 다른 언어 이름으로 찾으면서 채널을 알게 되어, 다음 차례에 1·2번 곡은 채널 안 검색으로 찾는다.
    expect(yt2.searchQueries).toEqual(["아스터 베일 topic", enQuery(3), "달빛 항구 1", "달빛 항구 2"]);
    expect(yt2.channelQueries).toEqual(["아스터 베일 topic"]);
    expect(r2.counts.added).toBe(3);
    expect(yt2.lists.get("pl1")?.videoIds).toEqual(["ea1", "ea2", "ea3"]);
  });

  it("나중 검색까지 모두 못 찾으면 그때 음원 못 찾음으로 저장한다", async () => {
    const t = koSong(1);
    const yt = fakeYouTube([], {});
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.not_found).toBe(1);
    expect((await store.getResult(t.id, deps.now()))?.outcome).toBe("not_found");
    const again = await runTransfer(deps, { playlistId: "pl2", confirmed: true });
    expect(again.counts.not_found).toBe(1);
    expect(yt.searchCount()).toBe(3); // 첫 검색 + 가수 채널 찾기 + 다른 언어 이름. 다시 할 때는 저장된 결과를 쓴다
  });

  it("10곡 찾아보기도 나중 검색을 하고, 곡당 3번(30회) 안에서 쓴다", async () => {
    const w = koWorld(10, true);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await previewFirstTen(deps, "pl");
    expect(r.items.every((i) => i.status === "matched")).toBe(true);
    expect(yt.searchCount()).toBe(21); // 첫 검색 10 + 1번 곡의 가수 채널 찾기 1 + 다른 언어 이름 10(1번 곡은 2차)
    expect(yt.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    // 두 번째 검색은 첫 검색이 모두 끝난 뒤
    expect(yt.searchQueries.slice(0, 10)).toEqual(w.tracks.map((_t, i) => koQuery(i + 1)));
  });
});

describe("규칙 버전", () => {
  it("옛 규칙으로 음원 없음·확인 필요로 끝난 작업을 이어서 하면 다시 찾고, 넣은 곡과 건너뛴 곡은 그대로 둔다", async () => {
    const w = koWorld(4, true);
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
    expect(insertedIds(yt).sort()).toEqual(["ea2", "ea3"]);
    expect(yt.lists.get("pl1")?.videoIds).toEqual(["ea1", "ea2", "ea3"]);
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
