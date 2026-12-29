import { describe, expect, it } from "vitest";
import type { VideoInfo } from "../src/core/art-track.ts";
import { buildDiagnostics } from "../src/transfer/diagnostics.ts";
import { RULES_VERSION } from "../src/core/match.ts";
import { resolveReview, runTransfer } from "../src/transfer/engine.ts";
import type { SourceItem } from "../src/transfer/types.ts";
import { artVideo } from "./helpers.ts";
import { artFor, fakeSpotify, fakeYouTube, impostors, koQuery, koSong, makeDeps, song, type FakeOptions } from "./transfer-helpers.ts";

const topic = (t: SourceItem) => `${t.title} ${t.artists[0]} topic`;
const plain = (t: SourceItem) => `${t.title} ${t.artists[0]}`;
const CH = "UCasterTopic";

/** 그 곡의 소속사·가수 공식 음원(아트 트랙이 아님) */
const officialFor = (t: SourceItem, id = `off-${t.id}`): VideoInfo =>
  artVideo({ id, title: `${t.title} (Official Audio)`, channelTitle: "Aster Vale", categoryId: "10", description: "Official audio", licensedContent: true, durationSec: t.durationMs / 1000 });

const inserted = (yt: ReturnType<typeof fakeYouTube>) =>
  yt.postsTo("playlistItems").map((p) => (p.body as { snippet: { resourceId: { videoId: string } } }).snippet.resourceId.videoId);

describe("공식 업로드: 자동으로 넣지 않고, 사람이 고르면 넣는다", () => {
  const t = song(1);
  const world = (opts: FakeOptions = {}) => fakeYouTube([officialFor(t), ...impostors(t)], { [topic(t)]: [officialFor(t).id, ...impostors(t).map((v) => v.id)] }, opts);

  it("공식 업로드만 있으면 아트 트랙을 더 찾아본 뒤 확인 필요로 끝나고, 자동 insert는 0번", async () => {
    const yt = world();
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ review: 1, added: 0 });
    expect(r.stats.searches).toBe(3); // 바로 끝내지 않고 곡당 최대 3번까지 더 찾았다
    expect(r.stats.officialUpload).toBe(1);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    expect(r.rows[0]?.reviewIds).toEqual(["off-t1"]);
  });

  it("더 찾다가 아트 트랙을 찾으면 그것을 넣는다(공식 업로드가 아니라)", async () => {
    const yt = fakeYouTube([officialFor(t), artFor(t)], { [topic(t)]: ["off-t1"], [plain(t)]: [artFor(t).id] });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(1);
    expect(inserted(yt)).toEqual([artFor(t).id]);
  });

  it("사람이 고르면 1번 넣고, 다른 플레이리스트에서는 자동으로 들어가지 않는다", async () => {
    const yt = world();
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const r = await resolveReview(deps, "pl", t.id, { kind: "video", videoId: "off-t1" });
    expect(r).toMatchObject({ ok: true, status: "added" });
    expect(inserted(yt)).toEqual(["off-t1"]);
    expect(await store.getResult(t.id, deps.now())).toMatchObject({ outcome: "review", reviewIds: ["off-t1"], rules: RULES_VERSION });
    const other = await runTransfer(deps, { playlistId: "pl2", confirmed: true });
    expect(other.counts).toMatchObject({ review: 1, added: 0 });
    expect(inserted(yt)).toEqual(["off-t1"]); // 늘지 않았다
  });

  it("사람이 고른 뒤 한도로 멈추면 confirmed로 남고, 이어서 옮기면 넣는다", async () => {
    const opts: FakeOptions = { insertQuota: 0 };
    const yt = world(opts);
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    const r = await resolveReview(deps, "pl", t.id, { kind: "video", videoId: "off-t1" });
    expect(r).toMatchObject({ ok: false, reason: "stop", stop: "quota", kept: true });
    expect((await store.listTracks("pl"))[0]).toMatchObject({ status: "matched", videoId: "off-t1", confirmed: true });
    opts.insertQuota = undefined;
    const again = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(again.counts.added).toBe(1);
    expect(yt.lists.get("pl1")?.videoIds).toEqual(["off-t1"]); // 한도로 거절된 첫 시도는 들어가지 않았다
  });

  it("자동 경로: 저장된 결과가 공식 업로드를 가리켜도(confirmed 없음) 넣지 않는다", async () => {
    const yt = world();
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await store.putResult({ trackId: t.id, outcome: "matched", videoId: "off-t1", rules: RULES_VERSION, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    expect(r.counts.not_found).toBe(1);
  });

  it("사람이 골라도 뮤직비디오·리듬게임 플레이·개인 업로드는 거부한다", async () => {
    const yt = world();
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    for (const v of impostors(t)) {
      const r = await resolveReview(deps, "pl", t.id, { kind: "video", videoId: v.id });
      expect(r).toMatchObject({ ok: false, reason: "not-audio" });
    }
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    expect((await store.listTracks("pl"))[0]).toMatchObject({ status: "review" });
    expect((await store.listTracks("pl"))[0]?.confirmed).toBeUndefined();
  });
});

describe("검색 순서와 횟수", () => {
  it("곡마다 최대 3번: 첫 검색(topic) → 다른 언어 이름 + topic → ISRC. 첫 검색어에 topic이 붙는다", async () => {
    const t = koSong(1);
    const yt = fakeYouTube([], {});
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchQueries).toEqual([koQuery(1), "Moonlit Harbor 1 Aster Vale topic", "KRABC2400001"]);
    expect(yt.channelQueries).toEqual([]); // 채널 찾기는 맨 뒤라 3번 안에서는 쓰지 않는다
    expect(r.stats.searches).toBe(3);
    expect(r.counts.not_found).toBe(1);
  });

  it("채널 안 검색에는 channelId가 붙고, 곡 언어 제목만 쓴다", async () => {
    const [a, b] = [song(1), song(2)];
    const yt = fakeYouTube([artFor(a), artFor(b)], { [topic(a)]: [artFor(a).id], [b.title]: [artFor(b).id] }, { uploads: { [CH]: { items: [] } } });
    const { deps } = makeDeps(yt, fakeSpotify([b, a]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(1 + 1);
    const searches = yt.calls.filter((c) => c.path === "search");
    expect(searches.map((c) => c.params.get("channelId"))).toEqual([null, null, CH]);
    expect(searches[2]?.params.get("q")).toBe(b.title);
    expect(searches[2]?.params.get("type")).toBe("video");
  });
});

describe("가수의 Topic 채널 찾기", () => {
  const upItems = (...ts: SourceItem[]) => ts.map((t) => ({ videoId: artFor(t).id, title: t.title }));

  it("가수마다 한 번만 찾고, 찾은 뒤 같은 가수의 다른 곡은 검색 없이 업로드 목록에서 찾는다. 이름이 다른 채널·Topic이 아닌 채널은 버린다", async () => {
    const [a, b] = [song(1), song(2)];
    // 별칭·ISRC가 없는 곡: 첫 검색(topic) → topic 없는 검색(search) → 채널 찾기(artist_channel, 맨 뒤)
    const yt = fakeYouTube([...impostors(a), ...impostors(b), artFor(a), artFor(b)], { [topic(a)]: impostors(a).map((v) => v.id), [topic(b)]: impostors(b).map((v) => v.id) }, {
      uploads: { [CH]: { items: upItems(a, b) }, UCwrong: { items: upItems(a, b) }, UCother: { items: upItems(a, b) } },
      channelSearch: {
        "Aster Vale topic": [
          { channelId: "UCwrong", title: "Aster Vale" }, // - Topic이 아님
          { channelId: "UCother", title: "Aster Valentine - Topic" }, // 다른 가수 이름
          { channelId: CH, title: "Aster Vale - Topic" },
        ],
      },
    });
    const { deps } = makeDeps(yt, fakeSpotify([a, b]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(2);
    expect(yt.channelQueries).toEqual(["Aster Vale topic"]);
    expect(yt.searchCount()).toBe(5); // 첫 검색 2 + topic 없는 검색 2 + 채널 찾기 1(b는 검색 없이 업로드 목록에서)
    const read = yt.calls.filter((c) => c.path === "channels" && c.params.get("id")).map((c) => c.params.get("id"));
    expect(read).toEqual([CH]); // 이름이 다른 채널은 읽지 않았다
    // 채널 찾기: 나온 채널 3개 중 기억한 가수 Topic 채널 1개, 찾은 횟수 1(곡을 찾은 수는 channel.found)
    expect(r.stats.methods.artist_channel).toEqual({ tried: 1, found: 1, candidates: 3, audio: 1 });
    expect(r.stats.methods.channel.found).toBe(2);
    expect(r.stats.uploadsUnreadable).toBe(0);
  });

  it("채널은 찾았는데 업로드 목록이 비어 있으면 uploadsUnreadable로 센다", async () => {
    const a = song(1);
    const yt = fakeYouTube([], {}, { uploads: { [CH]: { items: [] } }, channelSearch: { "Aster Vale topic": [{ channelId: CH, title: "Aster Vale - Topic" }] } });
    const { deps } = makeDeps(yt, fakeSpotify([a]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stats.methods.artist_channel).toMatchObject({ found: 1, candidates: 1, audio: 1 });
    expect(r.stats.uploadsUnreadable).toBe(1);
    expect(JSON.parse(buildDiagnostics(r.counts, r.stats)).uploadsUnreadable).toBe(1);
  });

  it("못 찾은 가수도 세션 동안 다시 찾지 않는다", async () => {
    const ts = [song(1), song(2), song(3)];
    const yt = fakeYouTube([], {});
    const { deps } = makeDeps(yt, fakeSpotify(ts));
    await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.channelQueries).toEqual(["Aster Vale topic"]);
  });

  it("이름이 같은 채널이 여럿이면 최대 3개까지 기억해 차례로 본다", async () => {
    const a = song(1);
    const yt = fakeYouTube([artFor(a)], {}, {
      uploads: { UC1: { items: [] }, UC2: { items: upItems(a) }, UC3: { items: [] }, UC4: { items: [] } },
      channelSearch: { "Aster Vale topic": ["UC1", "UC2", "UC3", "UC4"].map((id) => ({ channelId: id, title: "Aster Vale - Topic" })) },
    });
    const { deps } = makeDeps(yt, fakeSpotify([a]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(1);
    const read = yt.calls.filter((c) => c.path === "channels" && c.params.get("id")).map((c) => c.params.get("id"));
    expect(read).toEqual(["UC1", "UC2", "UC3"]);
  });

  it("채널 찾기에서 온 영상도 판정을 거친다: 다른 곡(길이가 다른 버전)은 넣지 않는다", async () => {
    const a = song(1);
    const wrong = { ...artFor(a, "wa"), durationSec: 230 };
    const yt = fakeYouTube([wrong], {}, {
      uploads: { [CH]: { items: [{ videoId: "wa", title: a.title }] } },
      channelSearch: { "Aster Vale topic": [{ channelId: CH, title: "Aster Vale - Topic" }] },
    });
    const { deps } = makeDeps(yt, fakeSpotify([a]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts.added).toBe(0);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });

  it("방법별 후보 수와 음원 후보 수를 센다", async () => {
    const a = song(1);
    const yt = fakeYouTube([...impostors(a), artFor(a)], { [topic(a)]: [...impostors(a).map((v) => v.id), artFor(a).id] });
    const { deps } = makeDeps(yt, fakeSpotify([a]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stats.methods.search_topic).toEqual({ tried: 1, found: 1, candidates: 5, audio: 1 });
  });
});

describe("끝난 작업의 못 찾은 곡에 링크로 넣기", () => {
  /** 1·3번은 찾고, 2·4번은 못 찾는다 */
  async function finished() {
    const tracks = [1, 2, 3, 4].map((n) => song(n));
    const found = [tracks[0], tracks[2]] as SourceItem[];
    const videos = [...tracks.flatMap((t) => [...impostors(t), artFor(t)])];
    const yt = fakeYouTube(videos, Object.fromEntries(found.map((t) => [topic(t), [artFor(t).id]])));
    const built = makeDeps(yt, fakeSpotify(tracks));
    const r = await runTransfer(built.deps, { playlistId: "pl", confirmed: true });
    return { tracks, yt, r, ...built };
  }

  it("작업이 지워져 있어도 fallback으로 되살려 원래 자리에 넣고 다시 지운다", async () => {
    const { tracks, yt, r, deps, store } = await finished();
    expect(r.counts).toMatchObject({ added: 2, not_found: 2 });
    expect(await store.listJobs()).toHaveLength(0);
    expect(r.job?.ytPlaylistId).toBe("pl1");
    const t2 = tracks[1] as SourceItem;
    expect(await resolveReview(deps, "pl", t2.id, { kind: "video", videoId: artFor(t2).id })).toEqual({ ok: false, reason: "no-job" });
    const res = await resolveReview(deps, "pl", t2.id, { kind: "video", videoId: artFor(t2).id }, { job: r.job!, rows: r.rows });
    expect(res).toMatchObject({ ok: true, status: "added" });
    expect(yt.lists.get("pl1")?.videoIds).toEqual([artFor(tracks[0] as SourceItem).id, artFor(t2).id, artFor(tracks[2] as SourceItem).id]);
    expect(await store.listJobs()).toHaveLength(0); // 모두 끝났으므로 다시 지웠다
    expect(await store.listTracks("pl")).toHaveLength(0);
  });

  it("같은 영상을 다른 곡에 또 넣으면 중복으로 처리한다(화면이 넘겨 준 기록의 videoId로)", async () => {
    const { tracks, r, deps, yt } = await finished();
    const t2 = tracks[1] as SourceItem;
    const t4 = tracks[3] as SourceItem;
    const rows = r.rows.map((x) => (x.trackId === t2.id ? { ...x, status: "added" as const, videoId: artFor(t2).id } : x));
    // 4번 곡에 2번 곡의 영상 링크를 붙여 넣었다
    yt.lists.get("pl1")?.videoIds.splice(1, 0, artFor(t2).id);
    const res = await resolveReview(deps, "pl", t4.id, { kind: "video", videoId: artFor(t2).id }, { job: r.job!, rows });
    expect(res).toMatchObject({ ok: true, status: "duplicate" });
    expect(yt.postsTo("playlistItems")).toHaveLength(2); // 새로 넣지 않았다(처음 2곡만)
  });

  it("음원이 아니면 거부하고, 더 할 일이 없으면 되살린 기록을 지운다", async () => {
    const { tracks, r, deps, store, yt } = await finished();
    const only = r.rows.map((x) => (x.trackId === (tracks[3] as SourceItem).id ? { ...x, status: "skipped" as const } : x)); // 2번 곡만 남았다
    const t2 = tracks[1] as SourceItem;
    const bad = impostors(t2)[1]?.id ?? "";
    const res = await resolveReview(deps, "pl", t2.id, { kind: "video", videoId: bad }, { job: r.job!, rows: only });
    expect(res).toMatchObject({ ok: false, reason: "not-audio" });
    expect(yt.postsTo("playlistItems")).toHaveLength(2);
    expect(await store.listJobs()).toHaveLength(0);
    expect(await store.listTracks("pl")).toHaveLength(0);
  });

  it("다른 Google 계정이면 되살려 넣지 않는다", async () => {
    const { tracks, r, deps, yt } = await finished();
    const other = makeDeps(fakeYouTube([...tracks.map((t) => artFor(t))], {}, { channelId: "otherChan", playlists: [{ id: "pl1", description: "x" }] }), fakeSpotify(tracks), { store: deps.store });
    const t2 = tracks[1] as SourceItem;
    const res = await resolveReview(other.deps, "pl", t2.id, { kind: "video", videoId: artFor(t2).id }, { job: r.job!, rows: r.rows });
    expect(res).toMatchObject({ ok: false, reason: "stop", stop: "account-changed" });
    expect(yt.postsTo("playlistItems")).toHaveLength(2);
  });
});

describe("한도로 멈춘 뒤 이어서 할 때", () => {
  it("이미 쓴 방법은 되풀이하지 않는다", async () => {
    const ts = [koSong(1), koSong(2)];
    const yt = fakeYouTube([], {}, { searchQuota: 3 }); // 첫 검색 2 + 1번 곡 다른 언어 이름 1
    const { deps, store } = makeDeps(yt, fakeSpotify(ts));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.stop).toBe("search-limit");
    const yt2 = fakeYouTube([], {}, { playlists: [{ id: "pl1", description: "PLI:pl" }] });
    const again = makeDeps(yt2, fakeSpotify(ts), { store });
    await runTransfer(again.deps, { playlistId: "pl", confirmed: true });
    const q = yt2.searchQueries;
    expect(q).not.toContain(koQuery(1));
    expect(q.filter((x) => x === "Moonlit Harbor 1 Aster Vale topic")).toHaveLength(0); // 1번 곡은 이미 썼다
    expect(q.filter((x) => x === "Moonlit Harbor 2 Aster Vale topic")).toHaveLength(1);
  });
});
