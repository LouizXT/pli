import { describe, expect, it } from "vitest";
import { runTransfer } from "../src/transfer/engine.ts";
import { artDesc, artVideo } from "./helpers.ts";
import type { SourceItem } from "../src/transfer/types.ts";
import { artFor, fakeSpotify, fakeYouTube, impostors, makeDeps, song } from "./transfer-helpers.ts";

const q = (t: { title: string; artists: string[] }) => `${t.title} ${t.artists[0]} topic`;
const CH = "UCasterTopic";
const upItems = (...ts: SourceItem[]) => ts.map((t) => ({ videoId: artFor(t).id, title: t.title }));
const channelCalls = (yt: ReturnType<typeof fakeYouTube>) => yt.calls.filter((c) => (c.path === "channels" && c.params.get("id")) || (c.path === "playlistItems" && (c.params.get("playlistId") ?? "").startsWith("UU-")));

describe("가수 채널(검색 한도를 쓰지 않음)", () => {
  it("검색에서 알게 된 가수 채널로 같은 가수의 다음 곡을 검색 없이 찾는다", async () => {
    const [a, b] = [song(1), song(2)];
    const yt = fakeYouTube([...impostors(a), artFor(a), artFor(b), ...impostors(b)], { [q(a)]: [...impostors(a).map((v) => v.id), artFor(a).id] }, { uploads: { [CH]: { items: upItems(a, b) } } });
    const { deps } = makeDeps(yt, fakeSpotify([a, b]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(2);
    expect(yt.searchCount()).toBe(1); // b는 채널에서 찾았다
    expect(yt.lists.get("pl1")?.videoIds).toEqual([artFor(a).id, artFor(b).id]);
    expect(r.stats.methods.channel).toMatchObject({ tried: 1, found: 1 });
  });

  it("검색보다 나중에 채널을 알게 되면, 못 찾은 곡은 두 번째 검색 전에 채널로 찾는다", async () => {
    const [b, a] = [song(2), song(1)]; // b가 먼저 나오고 못 찾는다
    const yt = fakeYouTube([...impostors(b), artFor(a), artFor(b)], { [q(a)]: [artFor(a).id], [q(b)]: impostors(b).map((v) => v.id) }, { uploads: { [CH]: { items: upItems(a, b) } } });
    const { deps } = makeDeps(yt, fakeSpotify([b, a]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(2);
    expect(yt.searchCount()).toBe(2);
    expect(yt.searchQueries).toEqual([q(b), q(a)]);
  });

  it("채널 업로드 목록의 가짜·다른 가수·다른 버전 영상은 넣지 않는다", async () => {
    const [a, b] = [song(1), song(2)];
    const wrongArtist = artVideo({ id: "wa", title: b.title, channelTitle: "Someone Else - Topic", channelId: CH, description: artDesc(b.title, "Someone Else", b.album ?? ""), durationSec: 200 });
    const fakeUp = impostors(b)[3]!; // 개인 업로드: 제목·채널 이름은 같지만 자동 생성 설명이 없다
    const live = artVideo({ id: "lv", title: `${b.title} (Live)`, channelTitle: "Aster Vale - Topic", channelId: CH, description: artDesc(`${b.title} (Live)`, "Aster Vale", "Live Tides"), durationSec: 200 });
    const yt = fakeYouTube([artFor(a), wrongArtist, fakeUp, live], { [q(a)]: [artFor(a).id] }, {
      uploads: { [CH]: { items: [{ videoId: "wa", title: b.title }, { videoId: fakeUp.id, title: b.title }, { videoId: "lv", title: `${b.title} (Live)` }] } },
    });
    const { deps } = makeDeps(yt, fakeSpotify([a, b]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(1);
    expect(r.counts.review + r.counts.not_found).toBe(1); // 다른 가수는 사람이 확인할 뿐 자동으로 넣지 않는다
    expect(yt.lists.get("pl1")?.videoIds).toEqual([artFor(a).id]);
    expect(yt.postsTo("playlistItems")).toHaveLength(1);
  });

  const bad: [string, { status?: number; items: { videoId: string; title: string }[] }][] = [
    ["404", { status: 404, items: [] }],
    ["빈 목록", { items: [] }],
    ["403", { status: 403, items: [] }],
  ];
  for (const [name, uploads] of bad) {
    it(`업로드 목록이 ${name}이면 조용히 포기하고 검색으로 계속한다`, async () => {
      const [a, b] = [song(1), song(2)];
      const yt = fakeYouTube([artFor(a), artFor(b)], { [q(a)]: [artFor(a).id], [q(b)]: [artFor(b).id] }, { uploads: { [CH]: uploads } });
      const { deps } = makeDeps(yt, fakeSpotify([a, b]));
      const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
      expect(r.stop).toBe("finished");
      expect(r.counts.added).toBe(2);
      expect(yt.searchCount()).toBe(2);
      expect(r.stats.lastError).toBeUndefined();
    });
  }

  it("채널당 업로드 목록은 한 번만 읽고 최대 10쪽까지만 읽는다", async () => {
    const [a = song(1), ...rest] = [1, 2, 3, 4].map((n) => song(n));
    const filler = Array.from({ length: 700 }, (_, i) => ({ videoId: `f${i}`, title: `Other ${i}` }));
    const yt = fakeYouTube([artFor(a)], { [q(a)]: [artFor(a).id] }, { uploads: { [CH]: { items: filler } } });
    const { deps } = makeDeps(yt, fakeSpotify([a, ...rest]));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const pages = yt.calls.filter((c) => c.path === "playlistItems" && (c.params.get("playlistId") ?? "").startsWith("UU-"));
    expect(pages).toHaveLength(10); // 700곡이어도 10쪽(50개씩)에서 멈춘다
    expect(pages.every((p) => p.params.get("maxResults") === "50")).toBe(true);
    expect(yt.calls.filter((c) => c.path === "channels" && c.params.get("id"))).toHaveLength(1);
  });

  it("이름만 같은 다른 채널은 알려 주지 않는다: 가수 이름이 다르면 채널을 기억하지 않는다", async () => {
    const [a, b] = [song(1), song(2, { artists: ["Different Band"] })];
    const yt = fakeYouTube([artFor(a), artFor(b)], { [q(a)]: [artFor(a).id], [q(b)]: [] }, { uploads: { [CH]: { items: upItems(b) } } });
    const { deps } = makeDeps(yt, fakeSpotify([a, b]));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    // b의 가수는 다르므로 Aster Vale 채널을 뒤지지 않는다
    expect(channelCalls(yt)).toHaveLength(0);
    expect(yt.lists.get("pl1")?.videoIds ?? []).toEqual([artFor(a).id]);
  });
});
