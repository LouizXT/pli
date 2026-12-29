import { describe, expect, it } from "vitest";
import { loadReviewItems, resolveReview, runTransfer } from "../src/transfer/engine.ts";
import type { SourceItem } from "../src/transfer/types.ts";
import { artFor, fakeSpotify, fakeYouTube, impostors, makeDeps, song, type FakeOptions } from "./transfer-helpers.ts";

const q = (t: SourceItem) => `${t.title} ${t.artists[0]} topic`;

function world(n: number) {
  const tracks = Array.from({ length: n }, (_, i) => song(i + 1));
  const videos = tracks.flatMap((t) => [...impostors(t), artFor(t)]);
  const search: Record<string, string[]> = {};
  for (const t of tracks) search[q(t)] = [...impostors(t).map((v) => v.id), artFor(t).id];
  return { tracks, videos, search };
}

/** 2번 곡이 앨범이 달라 확인 필요(review)가 되는 세계 */
function reviewWorld(opts: FakeOptions = {}) {
  const w = world(3);
  const t2 = w.tracks[1] as SourceItem;
  const alt = { ...artFor(t2, "alt2"), durationSec: 203, description: artFor(t2).description?.replace(t2.album ?? "", "Other Album") };
  const videos = [...w.videos.filter((v) => !v.id.includes(t2.id) && v.id !== artFor(t2).id), alt, ...impostors(t2)];
  const yt = fakeYouTube(videos, { ...w.search, [q(t2)]: ["alt2", ...impostors(t2).map((v) => v.id)] }, opts);
  return { ...w, t2, yt };
}

describe("플레이리스트 만들기 — 결과를 모를 때 두 번 만들지 않는다", () => {
  it("응답을 잃어도 표시로 찾아 한 번만 만든다", async () => {
    const w = world(2);
    const yt = fakeYouTube(w.videos, w.search, { createFault: (n) => (n === 1 ? "lost" : undefined) });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("finished");
    expect(yt.postsTo("playlists")).toHaveLength(1);
    expect(yt.lists.size).toBe(1);
    expect([...yt.lists.values()][0]?.videoIds).toHaveLength(2);
  });

  it("5xx로 실제로는 만들어졌어도, 목록에 늦게 보여도 한 번만 만든다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search, { createFault: () => "5xx-applied", hideNewPlaylistReads: 1 });
    const { deps, sleeps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("finished");
    expect(yt.postsTo("playlists")).toHaveLength(1);
    expect(sleeps.length).toBeGreaterThan(0); // 잠깐 기다렸다 다시 찾았다
  });

  it("만들어지지 않았다고 확인되면 다시 만든다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search, { createFault: (n) => (n === 1 ? "5xx-not-applied" : undefined) });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("finished");
    expect(yt.lists.size).toBe(1);
  });

  it("계속 알 수 없으면 network로 멈추고 무한히 만들지 않는다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search, { createFault: () => "5xx-not-applied" });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("network");
    expect(yt.postsTo("playlists").length).toBeLessThanOrEqual(3);
    expect(yt.lists.size).toBe(0);
  });
});

describe("확인 필요 곡의 후보와 선택", () => {
  it("거부된 선택 뒤에도 후보가 남고, 거부된 videoId는 지워진다", async () => {
    const { tracks, t2, yt } = reviewWorld();
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    expect((await runTransfer(deps, { playlistId: "pl", confirmed: true })).counts.review).toBe(1);
    const bad = impostors(t2)[1]?.id ?? "";
    const r = await resolveReview(deps, "pl", t2.id, { kind: "video", videoId: bad });
    expect(r.ok).toBe(false);
    const row = (await store.listTracks("pl")).find((x) => x.trackId === t2.id);
    expect(row).toMatchObject({ status: "review", reviewIds: ["alt2"] });
    expect(row?.videoId).toBeUndefined();
    // 다시 열어도 후보가 보인다
    const items = await loadReviewItems(deps, "pl", tracks);
    expect(items[0]?.candidates.map((c) => c.videoId)).toEqual(["alt2"]);
  });

  it("한도로 멈추면 고른 영상을 matched로 남기고 이어서 하면 넣는다", async () => {
    const opts: FakeOptions = { insertQuota: 2 };
    const { tracks, t2, yt } = reviewWorld(opts);
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await runTransfer(deps, { playlistId: "pl", confirmed: true }); // 1·3번 곡 넣음
    const r = await resolveReview(deps, "pl", t2.id, { kind: "video", videoId: "alt2" });
    expect(r).toMatchObject({ ok: false, reason: "stop", stop: "quota", kept: true });
    const row = (await store.listTracks("pl")).find((x) => x.trackId === t2.id);
    expect(row).toMatchObject({ status: "matched", videoId: "alt2" });
    opts.insertQuota = undefined;
    const again = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(again.counts.added).toBe(3);
    expect(yt.lists.get("pl1")?.videoIds).toContain("alt2");
    expect(yt.lists.get("pl1")?.videoIds[1]).toBe("alt2"); // 원래 자리
  });
});
