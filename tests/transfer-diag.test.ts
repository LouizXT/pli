import { describe, expect, it } from "vitest";
import { buildDiagnostics, sumStats } from "../src/transfer/diagnostics.ts";
import { runTransfer } from "../src/transfer/engine.ts";
import { cleanJob, cleanTrack } from "../src/transfer/store.ts";
import { emptyStats } from "../src/transfer/types.ts";
import { enAudio, enQuery, fakeSpotify, fakeYouTube, impostors, koQuery, koSong, makeDeps, song } from "./transfer-helpers.ts";

describe("진단: 방법별 표와 가장 가까운 후보의 이유", () => {
  it("방법별 시도·찾은 수, 곡마다 가장 가까운 이유 하나, 음원 후보가 없던 곡 수", async () => {
    // 1번: 두 번째 검색(별칭)으로 찾음. 2번: 음원이 하나도 없음. 3번: 음원은 있지만 길이가 달라 탈락.
    const t1 = koSong(1);
    const t2 = koSong(2);
    const t3 = koSong(3);
    const far = enAudio(3, { durationSec: 230 });
    const yt = fakeYouTube([enAudio(1), ...impostors(song(2)), far], {
      [koQuery(1)]: [],
      [enQuery(1)]: [enAudio(1).id],
      [koQuery(2)]: impostors(song(2)).map((v) => v.id),
      [enQuery(2)]: impostors(song(2)).map((v) => v.id),
      [koQuery(3)]: [far.id],
      [enQuery(3)]: [far.id],
    });
    const { deps } = makeDeps(yt, fakeSpotify([t1, t2, t3]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ added: 1, not_found: 2 });
    // 3번 곡의 첫 검색에서 가수 채널을 알게 되어 나머지 곡은 채널 안 검색을 먼저 쓴다. 그다음 다른 언어 이름 + topic.
    expect(r.stats.methods.search_topic).toEqual({ tried: 3, found: 0, candidates: 5, audio: 1 }); // 후보 5개 중 음원은 1개
    expect(r.stats.methods.search_channel).toMatchObject({ tried: 3, found: 0 });
    expect(r.stats.methods.search_alias).toEqual({ tried: 3, found: 1, candidates: 6, audio: 2 });
    expect(r.stats.methods.search_isrc.tried).toBe(0);
    expect(r.stats.searches).toBe(9);
    expect(r.stats.noAudio).toBe(1);
    // 곡마다 하나씩: 2번은 가짜 중 첫 이유, 3번은 길이 차
    expect(r.stats.codes.duration_diff).toBe(1);
    expect(Object.values(r.stats.codes).reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("진단 정보에는 숫자와 정해진 코드뿐: 이름·ISRC·채널·id가 없다", async () => {
    const t = koSong(1);
    const yt = fakeYouTube([enAudio(1, { durationSec: 230 })], { [koQuery(1)]: ["ea1"], [enQuery(1)]: ["ea1"] });
    const { deps } = makeDeps(yt, fakeSpotify([t], { name: "Secret List Name" }));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const text = buildDiagnostics(r.counts, r.stats);
    for (const bad of ["달빛", "Moonlit", "Aster", "아스터", "Tides", "물결", "KRABC", "UCaster", "ea1", "Secret List Name", "pl1"]) expect(text).not.toContain(bad);
    const parsed = JSON.parse(text) as { methods: Record<string, { tried: number; found: number }>; closestCodes: Record<string, number>; noAudio: number };
    expect(Object.keys(parsed.methods).sort()).toEqual(["artist_channel", "channel", "search", "search_alias", "search_channel", "search_isrc", "search_topic"]);
    expect(parsed.noAudio).toBe(0);
    expect(parsed.closestCodes).toEqual({ duration_diff: 1 });
  });

  it("합계는 방법별로 더한다", () => {
    const a = { ...emptyStats(), tracks: 1, searches: 1, candidates: 1, codes: { x: 1 }, noAudio: 1, officialUpload: 1 };
    a.methods.search_topic = { tried: 1, found: 1, candidates: 4, audio: 2 };
    const sum = sumStats([a, a]);
    expect(sum.methods.search_topic).toEqual({ tried: 2, found: 2, candidates: 8, audio: 4 });
    expect(sum.noAudio).toBe(2);
    expect(sum.officialUpload).toBe(2);
    expect(sum.codes.x).toBe(2);
  });
});

describe("저장에는 이름·별칭·ISRC가 없다", () => {
  it("별칭이 있는 곡을 옮겨도 IndexedDB 값에는 ID와 상태뿐", async () => {
    const tracks = [koSong(1), koSong(2)];
    const yt = fakeYouTube([enAudio(1)], { [koQuery(1)]: [], [enQuery(1)]: ["ea1"], [koQuery(2)]: [], [enQuery(2)]: [] }, { insertQuota: 1 });
    const { deps, store } = makeDeps(yt, fakeSpotify(tracks));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const dump = store.dump();
    expect(dump.length).toBeGreaterThan(50);
    for (const bad of ["달빛", "Moonlit", "Aster", "아스터", "Tides", "물결", "KRABC", "isrc", "alias"]) expect(dump).not.toContain(bad);
  });

  it("retry 상태와 작업의 rules 값을 읽고 쓰며, 모르는 상태·값은 버린다", () => {
    expect(cleanTrack({ playlistId: "p", trackId: "t", status: "retry", updatedAt: 1 })?.status).toBe("retry");
    expect(cleanTrack({ playlistId: "p", trackId: "t", status: "bogus", updatedAt: 1 })).toBeUndefined();
    const job = { playlistId: "p", channelId: "c", order: ["a"], createdAt: 1, updatedAt: 1 };
    expect(cleanJob({ ...job, rules: 2 })?.rules).toBe(2);
    expect(cleanJob(job)?.rules).toBeUndefined(); // 옛 작업(rules 없음)도 읽는다
    expect(cleanJob({ ...job, rules: "x", title: "Moonlit" })).toEqual(job); // 허용하지 않은 이름은 버린다
  });
});
