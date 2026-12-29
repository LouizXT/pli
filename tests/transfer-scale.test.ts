import { describe, expect, it, vi } from "vitest";

// decide() 호출 수를 센다(실제 구현은 그대로 부른다)
const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock("../src/core/match.ts", async (orig) => {
  const mod = await orig<typeof import("../src/core/match.ts")>();
  return {
    ...mod,
    decide: ((...args: Parameters<typeof mod.decide>) => {
      calls.n++;
      return mod.decide(...args);
    }) as typeof mod.decide,
  };
});

const { runTransfer } = await import("../src/transfer/engine.ts");
const { artFor, fakeSpotify, fakeYouTube, impostors, makeDeps, song } = await import("./transfer-helpers.ts");

describe("규모", () => {
  it("1,500곡에서 decide() 호출 수가 곡 수에 비례한다(곡당 상수 번)", async () => {
    const N = 1500;
    const tracks = Array.from({ length: N }, (_, i) => song(i + 1));
    const videos = tracks.flatMap((t) => [...impostors(t), artFor(t)]);
    const search: Record<string, string[]> = {};
    for (const t of tracks) search[`${t.title} ${t.artists[0]} topic`] = [...impostors(t).map((v) => v.id), artFor(t).id];
    const yt = fakeYouTube(videos, search);
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    calls.n = 0;
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(N);
    // 곡마다 가수 채널(모를 때는 건너뜀) → 첫 판정 1번. 채널로 찾은 곡은 판정이 1번이다.
    expect(calls.n).toBeLessThanOrEqual(N * 2);
    expect(calls.n).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("못 찾는 곡도 곡당 판정은 세 번 이하(첫 검색·채널·두 번째 검색)", async () => {
    const N = 300;
    const tracks = Array.from({ length: N }, (_, i) => song(i + 1, { isrc: "USABC2400001" }));
    const yt = fakeYouTube(tracks.flatMap((t) => impostors(t)), Object.fromEntries(tracks.map((t) => [`${t.title} ${t.artists[0]}`, impostors(t).map((v) => v.id)])));
    const { deps } = makeDeps(yt, fakeSpotify(tracks));
    calls.n = 0;
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.not_found).toBe(N);
    expect(calls.n).toBeLessThanOrEqual(N * 3);
  }, 60_000);
});
