import { describe, expect, it } from "vitest";
import { isOfficialAudio, isOfficialMv, type VideoInfo } from "../src/core/art-track.ts";
import { MV_LONGER_SEC, MV_SHORTER_SEC, RULES_VERSION, decide, usableResult } from "../src/core/match.ts";
import { NotAudioError, addAudio } from "../src/transfer/add-audio.ts";
import { loadReviewItems, resolveReview, runTransfer } from "../src/transfer/engine.ts";
import type { SourceItem } from "../src/transfer/types.ts";
import { createYouTube, createYtHttp } from "../src/transfer/youtube.ts";
import { artDesc, artVideo, track } from "./helpers.ts";
import { artFor, fakeSpotify, fakeYouTube, makeDeps, song } from "./transfer-helpers.ts";

/** 소속사·가수가 올린 공식 뮤직비디오 */
const mv = (over: Partial<VideoInfo> = {}): VideoInfo =>
  artVideo({ id: "mv1", title: "Song (Official Music Video)", channelTitle: "Artist", description: "Official MV of Song", categoryId: "10", licensedContent: true, durationSec: 220, ...over });
const official = (over: Partial<VideoInfo> = {}): VideoInfo =>
  artVideo({ id: "off1", title: "Song (Official Audio)", channelTitle: "Artist", description: "Official audio of Song", categoryId: "10", licensedContent: true, durationSec: 200, ...over });

describe("isOfficialMv", () => {
  it("뮤직비디오 표시가 있으면 통과", () => {
    for (const title of ["Song (MV)", "Song [M/V]", "Song (Official Music Video)", "Song (Official Video)", "Song 뮤직비디오", "Song 뮤비", "Song ミュージックビデオ", "Song ミュージック・ビデオ"]) {
      expect(isOfficialMv(mv({ title })), title).toBe(true);
    }
  });
  it("licensedContent·카테고리·제목이 없거나 맞지 않으면 탈락", () => {
    expect(isOfficialMv(mv({ licensedContent: undefined }))).toBe(false);
    expect(isOfficialMv(mv({ licensedContent: false }))).toBe(false);
    expect(isOfficialMv(mv({ categoryId: "20" }))).toBe(false);
    expect(isOfficialMv(mv({ categoryId: undefined }))).toBe(false);
    expect(isOfficialMv(mv({ title: "" }))).toBe(false);
    expect(isOfficialMv(mv({ title: "Song" }))).toBe(false);
    expect(isOfficialMv(null)).toBe(false);
  });
  it("라이브·안무·가사·커버·티저·제작 영상·비공식 영상은 탈락", () => {
    for (const t of ["Song (MV) Teaser", "Song MV Live", "Song (MV) Dance Practice", "Song (Official Music Video) Cover", "Song Lyric Video", "Song (MV) Behind", "Song MV making film", "Song MV 비하인드", "Song AMV", "Song (Unofficial MV)", "Song MV Preview", "Song MV shorts", "Song MV fan-made", "Song MMD MV", "Song MV Remix"]) {
      expect(isOfficialMv(mv({ title: t })), t).toBe(false);
    }
  });
  it("음원 표시와 함께 있는 모순된 제목은 탈락하고, 공식 음원 판정은 그대로 MV를 거부한다", () => {
    expect(isOfficialMv(mv({ title: "Song (Official Audio) MV" }))).toBe(false);
    expect(isOfficialAudio(mv({ title: "Song (Official Audio) MV" }))).toBe(false);
    expect(isOfficialAudio(mv())).toBe(false);
  });
});

describe("decide: 공식 뮤직비디오", () => {
  const art = (over: Partial<VideoInfo> = {}) => artVideo({ id: "art1", ...over });
  /** 가수·앨범이 같고 길이 차 3초: 앨범만 달라 확인 필요(가수가 같다) */
  const artSameArtistReview = () => artVideo({ id: "alt1", durationSec: 203, description: artDesc("Song", "Artist", "Other Album") });
  /** 가수가 다른 아트 트랙: 확인 필요(artist_diff) */
  const artOtherArtist = () => artVideo({ id: "oth1", channelTitle: "Someone - Topic", description: artDesc("Song", "Someone", "Album") });

  it("뮤비만 있으면 review·officialOnly·mv이고, 이유에 길이 차가 붙는다", () => {
    const v = decide(track, [mv()]);
    expect(v.status).toBe("review");
    expect(v.officialOnly).toBe(true);
    expect(v.reviewIds).toEqual(["mv1"]);
    expect(v.evaluations[0]).toMatchObject({ official: true, mv: true, artTrack: false, outcome: "review", rank: 4.2, codes: ["official_mv"] });
    expect(v.evaluations[0]?.reasons[0]).toBe("공식 음원을 못 찾아 대신 보여 주는 공식 뮤직비디오 — 들어 보고 확인 (원곡보다 20초 김)");
    expect(decide(track, [mv({ durationSec: 197 })]).evaluations[0]?.reasons[0]).toMatch(/\(원곡보다 3초 짧음\)$/);
    expect(decide(track, [mv({ durationSec: 200 })]).evaluations[0]?.reasons[0]).toMatch(/들어 보고 확인$/);
  });
  it("공식 음원이 함께 있으면 뮤비는 숨긴다", () => {
    const v = decide(track, [mv(), official()]);
    expect(v.reviewIds).toEqual(["off1"]);
    expect(v.evaluations[0]).toMatchObject({ mv: true, outcome: "rejected", rank: 0, codes: ["mv_unneeded"], reasons: ["공식 음원 후보가 있어 뮤직비디오는 보여 주지 않음"] });
  });
  it("가수가 같은 아트 트랙 확인 필요가 함께 있으면 숨긴다", () => {
    const v = decide(track, [mv(), artSameArtistReview()]);
    expect(v.reviewIds).toEqual(["alt1"]);
    expect(v.evaluations[0]).toMatchObject({ outcome: "rejected", codes: ["mv_unneeded"] });
  });
  it("가수가 다른 아트 트랙 확인 필요만 있으면 뮤비도 아트 트랙 뒤에 보인다", () => {
    const v = decide(track, [mv(), artOtherArtist()]);
    expect(v.status).toBe("review");
    expect(v.reviewIds).toEqual(["oth1", "mv1"]);
    expect(v.officialOnly).toBe(false);
  });
  it("확정(matched)이 있으면 matched이고 뮤비는 숨긴다", () => {
    const v = decide(track, [mv(), art()]);
    expect(v.status).toBe("matched");
    expect(v.videoId).toBe("art1");
    expect(v.reviewIds).toEqual([]);
  });
  it("reviewIds 순서: 아트 트랙 → 공식 업로드 → 뮤비", () => {
    const v = decide(track, [mv(), artOtherArtist()]);
    expect(v.reviewIds).toEqual(["oth1", "mv1"]);
  });
  it("길이 경계: 5초 짧은 것·90초 긴 것까지, 그 밖은 탈락", () => {
    expect(MV_SHORTER_SEC).toBe(5);
    expect(MV_LONGER_SEC).toBe(90);
    for (const d of [195, 290]) expect(decide(track, [mv({ durationSec: d })]).status, String(d)).toBe("review");
    for (const d of [194, 291]) {
      const v = decide(track, [mv({ durationSec: d })]);
      expect(v.status, String(d)).toBe("not_found");
      expect(v.evaluations[0]).toMatchObject({ outcome: "rejected", codes: ["mv_diff"] });
    }
  });
  it("다른 제목·다른 가수·다른 버전은 탈락", () => {
    expect(decide(track, [mv({ title: "Other (Official Music Video)" })]).status).toBe("not_found");
    expect(decide(track, [mv({ channelTitle: "Someone Else" })]).status).toBe("not_found");
    expect(decide({ ...track, title: "Song (Acoustic)" }, [mv()]).status).toBe("not_found");
    expect(decide(track, [mv({ durationSec: undefined })]).status).toBe("not_found");
  });
});

describe("usableResult", () => {
  it("확정·확인 필요는 호환 버전(3~현재)이면 쓰고, 못 찾음은 버전이 같을 때만 쓴다", () => {
    expect(RULES_VERSION).toBe(4);
    for (const o of ["matched", "review"] as const) {
      expect(usableResult(o, 3)).toBe(true);
      expect(usableResult(o, 4)).toBe(true);
      expect(usableResult(o, 2)).toBe(false);
      expect(usableResult(o, 0)).toBe(false);
      expect(usableResult(o, 5)).toBe(false);
    }
    expect(usableResult("not_found", 4)).toBe(true);
    expect(usableResult("not_found", 3)).toBe(false);
  });
});

describe("addAudio: 공식 뮤직비디오는 사람이 고른 경우에만", () => {
  const setup = (video: VideoInfo) => {
    const yt = fakeYouTube([video], {}, { playlists: [{ id: "p", description: "x" }] });
    const http = createYtHttp({ fetch: yt.fetch, getToken: () => "t" });
    return { yt, http, api: createYouTube(http) };
  };
  it("confirmed가 없으면 거부되고 insert가 없다", async () => {
    const { yt, http, api } = setup(mv());
    await expect(addAudio(http, api, { playlistId: "p", videoId: "mv1" })).rejects.toBeInstanceOf(NotAudioError);
    await expect(addAudio(http, api, { playlistId: "p", videoId: "mv1", confirmed: false })).rejects.toBeInstanceOf(NotAudioError);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });
  it("confirmed이고 공식 뮤직비디오면 official로 넣는다", async () => {
    const { yt, http, api } = setup(mv());
    await expect(addAudio(http, api, { playlistId: "p", videoId: "mv1", confirmed: true })).resolves.toBe("official");
    expect(yt.postsTo("playlistItems")).toHaveLength(1);
  });
  it("confirmed여도 뮤비 조건이 아니면 거부", async () => {
    const { yt, http, api } = setup(mv({ title: "Song (MV) Live" }));
    await expect(addAudio(http, api, { playlistId: "p", videoId: "mv1", confirmed: true })).rejects.toBeInstanceOf(NotAudioError);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });
});

describe("엔진: 공식 뮤직비디오", () => {
  const t = song(1);
  const topic = (x: SourceItem) => `${x.title} ${x.artists[0]} topic`;
  const plain = (x: SourceItem) => `${x.title} ${x.artists[0]}`;
  const mvFor = (x: SourceItem): VideoInfo =>
    artVideo({ id: `mv-off-${x.id}`, title: `${x.title} (Official Music Video)`, channelTitle: "Aster Vale", categoryId: "10", description: "Official MV", licensedContent: true, durationSec: x.durationMs / 1000 + 20 });
  const inserted = (yt: ReturnType<typeof fakeYouTube>) => yt.postsTo("playlistItems").map((p) => (p.body as { snippet: { resourceId: { videoId: string } } }).snippet.resourceId.videoId);

  it("뮤비만 나오면 더 찾은 뒤 확인 필요로 끝나고 자동 insert는 0번, 사람이 고르면 들어간다", async () => {
    const yt = fakeYouTube([mvFor(t)], { [topic(t)]: [mvFor(t).id] });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ review: 1, added: 0 });
    expect(r.stats.searches).toBe(3);
    expect(r.stats.officialUpload).toBe(0);
    expect(r.stats.codes.official_mv).toBe(1);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    const items = await loadReviewItems(deps, "pl", [t]);
    expect(items[0]?.candidates).toHaveLength(1);
    expect(items[0]?.candidates[0]).toMatchObject({ videoId: mvFor(t).id, official: true, mv: true });
    const res = await resolveReview(deps, "pl", t.id, { kind: "video", videoId: mvFor(t).id });
    expect(res).toMatchObject({ ok: true, status: "added" });
    expect(inserted(yt)).toEqual([mvFor(t).id]);
  });

  it("앞 검색에서 뮤비, 나중 검색에서 아트 트랙이 나오면 아트 트랙을 넣는다", async () => {
    const yt = fakeYouTube([mvFor(t), artFor(t)], { [topic(t)]: [mvFor(t).id], [plain(t)]: [artFor(t).id] });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(1);
    expect(inserted(yt)).toEqual([artFor(t).id]);
  });

  it("공식 음원이 있어 숨겨진 뮤비는 확인 필요 후보에 나오지 않는다", async () => {
    const off = artVideo({ id: "off-x", title: `${t.title} (Official Audio)`, channelTitle: "Aster Vale", categoryId: "10", description: "Official audio", licensedContent: true, durationSec: t.durationMs / 1000 });
    const yt = fakeYouTube([mvFor(t), off], { [topic(t)]: [mvFor(t).id, off.id] });
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect((await store.listTracks("pl"))[0]?.reviewIds).toEqual(["off-x"]);
    // 저장된 후보에 뮤비가 함께 들어 있어도 화면에는 공식 음원만 보인다
    await store.putTracks([{ playlistId: "pl", trackId: t.id, status: "review", reviewIds: [mvFor(t).id, "off-x"], updatedAt: deps.now() }]);
    const items = await loadReviewItems(deps, "pl", [t]);
    expect(items[0]?.candidates.map((c) => c.videoId)).toEqual(["off-x"]);
  });

  it("저장된 결과: 버전 3의 확정은 검색 없이 쓰고, 버전 3의 못 찾음은 다시 찾는다", async () => {
    const a = song(1);
    const b = song(2);
    const yt = fakeYouTube([artFor(a), mvFor(b)], { [topic(b)]: [mvFor(b).id] });
    const { deps, store } = makeDeps(yt, fakeSpotify([a, b]));
    await store.putResult({ trackId: a.id, outcome: "matched", videoId: artFor(a).id, rules: 3, at: deps.now() });
    await store.putResult({ trackId: b.id, outcome: "not_found", rules: 3, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ added: 1, review: 1 });
    expect(yt.searchQueries.filter((q) => q === topic(a))).toHaveLength(0); // a는 검색하지 않았다
    expect(yt.searchQueries).toContain(topic(b)); // b는 다시 찾았다
    expect(inserted(yt)).toEqual([artFor(a).id]);
  });
});
