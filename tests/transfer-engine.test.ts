import { describe, expect, it } from "vitest";
import { buildDiagnostics } from "../src/transfer/diagnostics.ts";
import { previewFirstTen, resolveReview, runTransfer, runQueue } from "../src/transfer/engine.ts";
import { RULES_VERSION } from "../src/core/match.ts";
import { artFor, fakeSpotify, fakeYouTube, impostors, makeDeps, song } from "./transfer-helpers.ts";
import type { SourceItem } from "../src/transfer/types.ts";

const q = (t: SourceItem) => `${t.title} ${t.artists[0]} topic`;

/** n곡짜리 세계: 곡마다 진짜 음원 1개 + 가짜 4개. 가짜가 검색 1위. */
function world(n: number) {
  const tracks = Array.from({ length: n }, (_, i) => song(i + 1));
  const videos = tracks.flatMap((t) => [...impostors(t), artFor(t)]);
  const search: Record<string, string[]> = {};
  for (const t of tracks) search[q(t)] = [...impostors(t).map((v) => v.id), artFor(t).id];
  return { tracks, videos, search };
}

describe("음원만 넣는다", () => {
  it("검색 1위가 가짜여도 가짜는 넣지 않고 진짜 음원만 넣는다", async () => {
    const w = world(3);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("finished");
    expect(r.counts.added).toBe(3);
    const ids = yt.postsTo("playlistItems").map((p) => (p.body as { snippet: { resourceId: { videoId: string } } }).snippet.resourceId.videoId);
    expect(ids).toEqual(w.tracks.map((t) => artFor(t).id));
  });

  it("음원이 하나도 없으면 가짜로 대신하지 않고 음원 없음", async () => {
    const t = song(1);
    const yt = fakeYouTube(impostors(t), { [q(t)]: impostors(t).map((v) => v.id) });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.not_found).toBe(1);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    expect(r.stats.codes.not_topic).toBeGreaterThan(0);
  });

  it("저장된 결과가 가짜 영상이어도 넣지 않는다(추가 직전 재확인)", async () => {
    const t = song(1);
    const bad = impostors(t);
    const yt = fakeYouTube(bad, {});
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    for (const v of bad) {
      await store.putResult({ trackId: t.id, outcome: "matched", videoId: v.id, rules: RULES_VERSION, at: deps.now() });
      const r = await runTransfer(deps, { playlistId: `pl-${v.id}`, confirmed: true });
      expect(r.counts.not_found).toBe(1);
      expect(r.counts.added).toBe(0);
    }
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    expect(yt.searchCount()).toBe(0);
  });

  it("직접 붙여넣거나 고른 가짜 영상도 넣지 않는다", async () => {
    const t = song(1);
    const bad = impostors(t);
    const yt = fakeYouTube([...bad, artFor(t)], {});
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "pl1", order: [t.id], createdAt: 1, updatedAt: 1 });
    await store.putTracks([{ playlistId: "pl", trackId: t.id, status: "review", reviewIds: [], updatedAt: 1 }]);
    yt.lists.set("pl1", { description: "PLI:pl", videoIds: [] });
    for (const v of bad) {
      const r = await resolveReview(deps, "pl", t.id, { kind: "video", videoId: v.id });
      expect(r.ok).toBe(false);
    }
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    const ok = await resolveReview(deps, "pl", t.id, { kind: "video", videoId: artFor(t).id });
    expect(ok).toMatchObject({ ok: true, status: "added" });
    expect(yt.postsTo("playlistItems")).toHaveLength(1);
  });

  it("영상 정보를 읽지 못하면 거부한다", async () => {
    const t = song(1);
    const yt = fakeYouTube([], {});
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "pl1", order: [t.id], createdAt: 1, updatedAt: 1 });
    await store.putTracks([{ playlistId: "pl", trackId: t.id, status: "review", updatedAt: 1 }]);
    yt.lists.set("pl1", { description: "", videoIds: [] });
    const r = await resolveReview(deps, "pl", t.id, { kind: "video", videoId: "unknownvid1" });
    expect(r.ok).toBe(false);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });
});

describe("확인 전에는 쓰지 않는다", () => {
  it("confirmed가 아니면 아무 호출도 없이 거부", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    await expect(runTransfer(deps, { playlistId: "pl", confirmed: false })).rejects.toThrow();
    expect(yt.calls).toHaveLength(0);
  });

  it("10곡 찾아보기는 POST가 0번이고 앞 10곡만 본다", async () => {
    const w = world(14);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await previewFirstTen(deps, "pl");
    expect(r.items).toHaveLength(10);
    expect(r.items.every((i) => i.status === "matched")).toBe(true);
    expect(yt.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(yt.searchCount()).toBe(10);
    expect(await store.listJobs()).toEqual([]);
    // 찾은 결과는 저장돼 다음에 검색을 아낀다
    const again = await previewFirstTen(deps, "pl");
    expect(again.items.every((i) => i.fromCache)).toBe(true);
    expect(yt.searchCount()).toBe(10);
  });

  it("남의 플레이리스트는 거부", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks, { owner: "someone" }));
    expect((await runTransfer(deps, { playlistId: "pl", confirmed: true })).stop).toBe("not-owner");
    expect((await previewFirstTen(deps, "pl")).stop).toBe("not-owner");
    expect(yt.calls).toHaveLength(0);
  });
});

describe("끊김과 중복", () => {
  it("insert 응답을 잃고 다시 열어도 한 번만 들어간다", async () => {
    const w = world(3);
    const yt = fakeYouTube(w.videos, w.search, { insertFault: (n) => (n === 2 ? "lost" : undefined) });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(3);
    const list = yt.lists.get("pl1")?.videoIds ?? [];
    expect(list).toEqual(w.tracks.map((t) => artFor(t).id));
    // 재시도 전에 대상 플레이리스트를 읽어 확인했다(insert는 3번)
    expect(yt.insertCalls()).toBe(3);
  });

  it("5xx인데 실제로는 들어간 경우도 한 번만", async () => {
    const w = world(2);
    const yt = fakeYouTube(w.videos, w.search, { insertFault: (n) => (n === 1 ? "5xx-applied" : undefined) });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.lists.get("pl1")?.videoIds).toHaveLength(2);
    expect(yt.insertCalls()).toBe(2);
  });

  it("5xx로 안 들어갔으면 확인 뒤 다시 보낸다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search, { insertFault: (n) => (n === 1 ? "5xx-not-applied" : undefined) });
    const { deps, sleeps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(1);
    expect(yt.insertCalls()).toBe(2);
    expect(sleeps).toContain(1000);
  });

  it("rateLimitExceeded는 기다렸다 다시, 3번 넘으면 멈춘다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search, { insertFault: () => "rate" });
    const { deps, sleeps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("network");
    expect(yt.insertCalls()).toBe(4); // 처음 1번 + 다시 3번
    expect(sleeps.slice(-3)).toEqual([1000, 2000, 4000]);
    expect(r.counts.matched).toBe(1); // 처리되지 않은 게 확실하므로 다시 넣을 수 있는 상태
  });

  it("adding인 채 끊긴 곡은 플레이리스트를 읽어 복구한다", async () => {
    const w = world(2);
    const [t1, t2] = w.tracks as [SourceItem, SourceItem];
    const yt = fakeYouTube(w.videos, w.search, { playlists: [{ id: "pl1", description: "PLI:pl", videoIds: [artFor(t1).id] }] });
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    await store.putJob({ playlistId: "pl", channelId: "chan1", ytPlaylistId: "pl1", order: [t1.id, t2.id], createdAt: 1, updatedAt: 1 });
    await store.putTracks([
      { playlistId: "pl", trackId: t1.id, status: "adding", videoId: artFor(t1).id, updatedAt: 1 }, // 들어갔다
      { playlistId: "pl", trackId: t2.id, status: "adding", videoId: artFor(t2).id, updatedAt: 1 }, // 안 들어갔다
    ]);
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(2);
    expect(yt.insertCalls()).toBe(1); // t2만
    expect(yt.lists.get("pl1")?.videoIds).toEqual([artFor(t1).id, artFor(t2).id]);
  });

  it("같은 videoId는 한 플레이리스트에 한 번만", async () => {
    const a = song(1);
    const b = song(2, { title: a.title, album: a.album }); // 다른 곡 id, 같은 음원으로 맞춰짐
    const va = artFor(a);
    const yt = fakeYouTube([va], { [q(a)]: [va.id], [q(b)]: [va.id] });
    const { deps } = makeDeps(yt, fakeSpotify([a, b]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(1);
    expect(r.counts.duplicate).toBe(1);
    expect(yt.insertCalls()).toBe(1);
  });

  it("목록에 같은 곡이 두 번 있으면 한 번만 처리하고 센다", async () => {
    const a = song(1);
    const va = artFor(a);
    const yt = fakeYouTube([va], { [q(a)]: [va.id] });
    const { deps } = makeDeps(yt, fakeSpotify([a, a]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.repeats).toBe(1);
    expect(yt.insertCalls()).toBe(1);
  });
});

describe("순서와 자리", () => {
  it("나중에 고른 곡은 앞에 넣은 곡 수를 position으로 넣는다", async () => {
    const w = world(3);
    const [t1, t2, t3] = w.tracks as [SourceItem, SourceItem, SourceItem];
    // 2번 곡은 음원 후보가 애매해(앨범이 다름) 확인 필요가 된다
    const alt = { ...artFor(t2, "alt2"), durationSec: 203, description: artFor(t2).description?.replace(t2.album ?? "", "Other Album") };
    const videos = [...w.videos.filter((v) => !v.id.includes(t2.id) && v.id !== artFor(t2).id), alt];
    const search = { ...w.search, [q(t2)]: ["alt2"] };
    const yt = fakeYouTube(videos, search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ added: 2, review: 1 });
    const res = await resolveReview(deps, "pl", t2.id, { kind: "video", videoId: "alt2" });
    expect(res).toMatchObject({ ok: true, status: "added", finished: true });
    const last = yt.postsTo("playlistItems").at(-1)?.body as { snippet: { position?: number } };
    expect(last.snippet.position).toBe(1);
    expect(yt.lists.get("pl1")?.videoIds).toEqual([artFor(t1).id, "alt2", artFor(t3).id]);
  });

  it("정렬을 직접 하는 목록이 아니면(manualSortRequired) 끝에 붙이고 센다", async () => {
    const w = world(2);
    const [t1, t2] = w.tracks as [SourceItem, SourceItem];
    const alt = { ...artFor(t1, "alt1"), durationSec: 203, description: artFor(t1).description?.replace(t1.album ?? "", "Other Album") };
    const videos = [alt, artFor(t2)];
    const yt = fakeYouTube(videos, { [q(t1)]: ["alt1"], [q(t2)]: [artFor(t2).id] }, { insertFault: () => "manual-sort" });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const res = await resolveReview(deps, "pl", t1.id, { kind: "video", videoId: "alt1" });
    expect(res).toMatchObject({ ok: true, status: "added" });
    expect(yt.lists.get("pl1")?.videoIds).toEqual([artFor(t2).id, "alt1"]);
  });
});

describe("한도와 멈춤", () => {
  it("검색 한도만 차면 찾은 곡은 넣고 search-limit으로 멈춘다", async () => {
    const w = world(4);
    // 1번 곡은 미리 찾아 둔 결과가 있다
    const yt = fakeYouTube(w.videos, w.search, { searchQuota: 1 });
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    const t4 = w.tracks[3] as SourceItem;
    await store.putResult({ trackId: t4.id, outcome: "matched", videoId: artFor(t4).id, rules: RULES_VERSION, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("search-limit");
    expect(r.resetAt).toBe(Date.parse("2027-01-16T08:00:00Z"));
    expect(r.counts).toMatchObject({ added: 2, pending: 2 });
    expect(yt.searchCount()).toBe(2); // 한도 뒤에는 더 검색하지 않는다
    // 4번 곡(저장된 결과)은 넣었고, 순서가 앞선 곡이 비어 있다
    expect(yt.lists.get("pl1")?.videoIds).toContain(artFor(t4).id);
  });

  it("전체 한도가 차면 멈추고 곡은 다시 넣을 수 있는 상태로 남긴다", async () => {
    const w = world(3);
    const yt = fakeYouTube(w.videos, w.search, { insertQuota: 1 });
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("quota");
    expect(r.resetAt).toBe(Date.parse("2027-01-16T08:00:00Z"));
    expect(r.counts).toMatchObject({ added: 1, matched: 1, pending: 1 });
    expect(yt.insertCalls()).toBe(2);
    expect((await store.listJobs()).length).toBe(1);
  });

  it("Google 연결이 풀리면 auth로 멈춘다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks), { token: null });
    expect((await runTransfer(deps, { playlistId: "pl", confirmed: true })).stop).toBe("auth");
    expect(yt.calls).toHaveLength(0);
  });

  it("처음과 다른 Google 계정이면 멈춘다", async () => {
    const w = world(2);
    const first = fakeYouTube(w.videos, w.search, { channelId: "chanA", insertQuota: 1 });
    const a = makeDeps(first, fakeSpotify(w.tracks));
    expect((await runTransfer(a.deps, { playlistId: "pl", confirmed: true })).stop).toBe("quota");
    const second = fakeYouTube(w.videos, w.search, { channelId: "chanB" });
    const b = makeDeps(second, fakeSpotify(w.tracks), { store: a.store });
    expect((await runTransfer(b.deps, { playlistId: "pl", confirmed: true })).stop).toBe("account-changed");
    expect(second.posts).toHaveLength(0);
  });

  it("채널이 없으면 안내하고 아무것도 만들지 않는다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search, { channelId: null });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    expect((await runTransfer(deps, { playlistId: "pl", confirmed: true })).stop).toBe("no-channel");
    expect(yt.posts).toHaveLength(0);
  });

  it("멈추기: 다음 호출 전에 멈추고 이어서 하면 계속한다", async () => {
    const w = world(3);
    const yt = fakeYouTube(w.videos, w.search);
    const ctl = new AbortController();
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks), {
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.counts.added === 1) ctl.abort();
      },
    });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("paused");
    expect(r.counts.added).toBe(1);
    const again = makeDeps(yt, fakeSpotify(w.tracks), { store });
    const r2 = await runTransfer(again.deps, { playlistId: "pl", confirmed: true });
    expect(r2.stop).toBe("finished");
    expect(yt.lists.get("pl1")?.videoIds).toHaveLength(3);
    expect(yt.lists.size).toBe(1); // 새 플레이리스트를 또 만들지 않았다
  });

  it("읽기 호출의 5xx는 늘려 가며 3번까지 다시 해 본다", async () => {
    const w = world(1);
    const real = fakeYouTube(w.videos, w.search);
    let fails = 0;
    const flaky = {
      fetch: async (u: string, init?: RequestInit) => {
        if (new URL(u).pathname.endsWith("/channels") && fails++ < 2) return new Response("{}", { status: 503 });
        return real.fetch(u, init);
      },
    };
    const { deps, sleeps } = makeDeps(flaky, fakeSpotify(w.tracks));
    expect((await runTransfer(deps, { playlistId: "pl", confirmed: true })).stop).toBe("finished");
    expect(sleeps).toEqual([1000, 2000]);
  });

  it("2단계 이어서 하기는 같은 큐에서 첫 멈춤에서 끝낸다", async () => {
    const w = world(2);
    const yt = fakeYouTube(w.videos, w.search, { insertQuota: 0 });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks));
    const out = await runQueue(deps, ["p1", "p2"]);
    expect(out).toHaveLength(1);
    expect(out[0]?.stop).toBe("quota");
  });
});

describe("저장 값이 사라졌을 때 복구", () => {
  it("설명란 표시로 내 플레이리스트를 찾아 이어 쓰고, 이미 들어 있는 곡은 다시 넣지 않는다", async () => {
    const w = world(3);
    const [t1] = w.tracks as [SourceItem];
    const yt = fakeYouTube(w.videos, w.search, { playlists: [{ id: "old", description: "PLI:pl", videoIds: [artFor(t1).id] }] });
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks)); // 빈 저장소
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(3);
    expect(yt.postsTo("playlists")).toHaveLength(0);
    expect(yt.insertCalls()).toBe(2);
    expect(yt.searchCount()).toBe(2); // 이미 들어 있는 곡은 검색도 안 한다
    expect(yt.lists.get("old")?.videoIds).toHaveLength(3);
  });

  it("플레이리스트는 원본 이름, 비공개, 설명란에 표시를 넣어 만든다", async () => {
    const w = world(1);
    const yt = fakeYouTube(w.videos, w.search);
    const { deps } = makeDeps(yt, fakeSpotify(w.tracks, { name: "Night Drive" }));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.postsTo("playlists")[0]?.body).toEqual({ snippet: { title: "Night Drive", description: "PLI:pl" }, status: { privacyStatus: "private" } });
  });
});

describe("저장과 진단에는 곡 정보가 없다", () => {
  it("IndexedDB에 들어가는 값에 제목·가수·앨범·토큰이 없다", async () => {
    const w = world(3);
    const yt = fakeYouTube(w.videos, w.search, { insertQuota: 2 });
    const { deps, store } = makeDeps(yt, fakeSpotify(w.tracks), { token: "secret-google-token-xyz" });
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const dump = store.dump();
    expect(dump.length).toBeGreaterThan(50);
    for (const bad of ["Moonlit", "Aster Vale", "Tides", "secret-google-token-xyz", "My Mix", "@"]) expect(dump).not.toContain(bad);
  });

  it("진단 정보에는 숫자와 코드 이름만 있다", async () => {
    const t = song(1);
    const yt = fakeYouTube(impostors(t), { [q(t)]: impostors(t).map((v) => v.id) });
    const { deps } = makeDeps(yt, fakeSpotify([t], { name: "Secret List Name" }));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const text = buildDiagnostics(r.counts, r.stats);
    for (const bad of ["Moonlit", "Aster", "Tides", "Beat Player", "Lyric Channel", "game-", "mv-", "Secret List Name", "pl1"]) expect(text).not.toContain(bad);
    const parsed = JSON.parse(text) as { searches: number; candidates: number; closestCodes: Record<string, number> };
    expect(parsed.searches).toBe(3); // 첫 검색, 가수 채널 찾기, topic 없는 예전 검색어
    expect(parsed.candidates).toBe(4);
    expect(Object.keys(parsed.closestCodes)).toContain("not_topic");
  });
});
