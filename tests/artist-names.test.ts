import { describe, expect, it } from "vitest";
import { RULES_VERSION, artistVariants, decide, type SourceTrack } from "../src/core/match.ts";
import { LATER_METHODS } from "../src/core/names.ts";
import { buildDiagnostics, sumStats } from "../src/transfer/diagnostics.ts";
import { previewFirstTen, runTransfer } from "../src/transfer/engine.ts";
import { emptyStats } from "../src/transfer/types.ts";
import { artDesc, artVideo } from "./helpers.ts";
import { fakeSpotify, fakeYouTube, makeDeps, song } from "./transfer-helpers.ts";

const has = (name: string, ...expected: string[]) => {
  const v = artistVariants(name);
  for (const e of expected) expect(v).toContain(e);
  return v;
};

describe("artistVariants", () => {
  it("정규화한 전체 이름은 항상 들어간다(짧아도)", () => {
    expect(artistVariants("Li")).toEqual(["li"]);
    expect(artistVariants("Aster Vale")).toEqual(["astervale"]);
  });

  it("괄호 밖과 안(반각·전각·【】·[])", () => {
    has("Aster Vale (아스터 베일)", "astervale아스터베일", "astervale", "아스터베일");
    has("아스터 베일（Aster Vale）", "astervale", "아스터베일");
    has("Aster Vale【아스터 베일】", "astervale", "아스터베일");
    has("Aster Vale [아스터 베일]", "astervale", "아스터베일");
  });

  it("CV: · CV. · CV 뒤의 이름", () => {
    has("캐릭터(CV: 성우)", "캐릭터", "성우");
    has("캐릭터 (CV. 성우)", "캐릭터", "성우");
    has("캐릭터 (CV 성우)", "캐릭터", "성우");
  });

  it("feat. · ft. · featuring 앞뒤", () => {
    for (const w of ["feat.", "ft.", "featuring"]) has(`Aster Vale ${w} Lyra Nova`, "astervale", "lyranova");
  });

  it("쉼표·、·・·/로 이은 이름 각각", () => {
    for (const sep of [", ", "、", "・", " / ", "/"]) has(`Aster Vale${sep}Lyra Nova`, "astervale", "lyranova");
  });

  it("앞의 The를 뗀 이름도", () => {
    has("The Harbor Lights", "theharborlights", "harborlights");
  });

  it("& · x · and로는 나누지 않는다(한 팀 이름일 수 있다)", () => {
    expect(artistVariants("Salt & Pepper")).toEqual(["saltpepper"]);
    expect(artistVariants("Rock x Roll")).toEqual(["rockxroll"]);
    expect(artistVariants("Tom and Jerry")).toEqual(["tomandjerry"]);
  });

  it("짧은 조각은 쓰지 않는다(2글자 미만, 영문·숫자뿐이면 3글자 미만)", () => {
    const v = artistVariants("Aster Vale, Li, 이, 하나, Kim");
    expect(v).not.toContain("li");
    expect(v).not.toContain("이");
    expect(v).toContain("하나");
    expect(v).toContain("kim");
    expect(artistVariants("Aster Vale (AB)")).not.toContain("ab");
  });
});

const src: SourceTrack = { title: "Moonlit Harbor", artists: ["Aster Vale"], album: "Tides of Autumn", durationMs: 200_000 };
const vid = (over: { id?: string; artist?: string; album?: string; title?: string; dur?: number } = {}) => {
  const artist = over.artist ?? "다른 가수"; // 원곡은 라틴 이름뿐이라 글자 종류가 겹치지 않는다
  const title = over.title ?? "Moonlit Harbor";
  return artVideo({ id: over.id ?? "v1", title, channelTitle: `${artist} - Topic`, description: artDesc(title, artist, over.album ?? "Tides of Autumn"), durationSec: over.dur ?? 200 });
};

describe("가수 표기만 다른 같은 앨범의 곡", () => {
  it("가수가 다르고 앨범·제목·길이가 같으면 matched(가수 이름은 같지 않다고 기록)", () => {
    const v = decide(src, [vid()]);
    expect(v.status).toBe("matched");
    expect(v.evaluations[0]).toMatchObject({ artistOk: false, albumOk: true });
  });

  it("글자 종류가 겹치면(라틴 vs 라틴) 같은 앨범이어도 review: 다른 가수의 앨범 전체 재녹음일 수 있다", () => {
    const v = decide(src, [vid({ artist: "Other Name" })]);
    expect(v.status).toBe("review");
    expect(v.evaluations[0]).toMatchObject({ artistOk: false, albumOk: true });
    expect(v.evaluations[0]?.codes).toEqual(["artist_diff"]);
  });

  it("원곡에 한글 별칭이 있고 영상의 한글 이름이 다르면 review", () => {
    const withKo: SourceTrack = { ...src, artistAliases: [["아스터 베일"]] };
    expect(decide(withKo, [vid()]).status).toBe("review");
    expect(decide(src, [vid()]).status).toBe("matched"); // 별칭이 없으면 한글 vs 라틴
  });

  it("영상 가수의 글자 종류는 설명란 가수와 채널 이름의 합집합: 어느 쪽이든 겹치면 review", () => {
    const mixed = artVideo({ id: "m", title: "Moonlit Harbor", channelTitle: "Other Name - Topic", description: artDesc("Moonlit Harbor", "다른 가수", "Tides of Autumn"), durationSec: 200 });
    expect(decide(src, [mixed]).status).toBe("review");
  });

  it("글자 종류를 읽을 수 없으면(숫자·기호뿐) 확정하지 않는다", () => {
    expect(decide(src, [vid({ artist: "1234" })]).status).toBe("review");
    expect(decide({ ...src, artists: ["1234"] }, [vid()]).status).toBe("review");
  });

  it("가나·한자만 있는 영상 가수도 라틴 원곡과 겹치지 않으면 matched", () => {
    expect(decide(src, [vid({ artist: "別の歌手" })]).status).toBe("matched");
    expect(decide(src, [vid({ artist: "べつの歌手" })]).status).toBe("matched");
  });

  it("길이 차 2초까지는 matched, 3초는 review", () => {
    expect(decide(src, [vid({ dur: 202 })]).status).toBe("matched");
    const v = decide(src, [vid({ dur: 203 })]);
    expect(v.status).toBe("review");
    expect(v.evaluations[0]?.codes).toContain("artist_diff");
  });

  it("앨범 이름이 곡 제목과 같으면(싱글) review", () => {
    const v = decide(src, [vid({ album: "Moonlit Harbor" })]);
    expect(v.status).toBe("review");
    expect(decide({ ...src, album: "Moonlit Harbor (Single)" }, [vid({ album: "Moonlit Harbor (Single)" })]).status).toBe("review");
  });

  it("앨범이 다르면 review(가수·앨범 이유가 같이 남는다)", () => {
    const v = decide(src, [vid({ album: "Other Waves" })]);
    expect(v.status).toBe("review");
    expect(v.evaluations[0]?.codes.slice().sort()).toEqual(["album_diff", "artist_diff"]);
  });

  for (const album of ["Greatest Hits", "Best", "The Best", "Best of", "Single", "Singles", "EP", "Album", "베스트", "ベスト", "OST", "Original Soundtrack"]) {
    it(`흔한 앨범 이름 "${album}"은 review`, () => {
      expect(decide({ ...src, album }, [vid({ album })]).status).toBe("review");
    });
  }

  it("앨범 이름이 3글자 미만이면 review", () => {
    expect(decide({ ...src, album: "Ab" }, [vid({ album: "Ab" })]).status).toBe("review");
  });

  it("흔한 제목(Intro 등)은 review", () => {
    expect(decide({ ...src, title: "Intro" }, [vid({ title: "Intro" })]).status).toBe("review");
  });

  it("제목이 완전히 같지 않으면(한정어 다름) review", () => {
    expect(decide(src, [vid({ title: "Moonlit Harbor (Japanese Ver.)" })]).status).toBe("review");
  });

  it("커버(제목·길이 같고 가수·앨범 다름)는 review", () => {
    const v = decide(src, [vid({ artist: "Cover Band", album: "Covers Vol. 2" })]);
    expect(v.status).toBe("review");
    expect(v.videoId).toBeUndefined();
  });

  it("부분 포함으로는 같은 가수로 보지 않는다", () => {
    const v = decide(src, [vid({ artist: "Aster Valentine", album: "Other Waves" })]);
    expect(v.evaluations[0]?.artistOk).toBe(false);
    expect(v.status).toBe("review");
    expect(decide({ ...src, artists: ["Aster"] }, [vid({ artist: "Aster Vale", album: "Other Waves" })]).evaluations[0]?.artistOk).toBe(false);
  });

  it("괄호·feat. 표기가 달라도 가수 이름이 맞으면 artistOk", () => {
    expect(decide({ ...src, artists: ["Aster Vale (아스터 베일)"] }, [vid({ artist: "아스터 베일" })]).evaluations[0]?.artistOk).toBe(true);
    expect(decide({ ...src, artists: ["Aster Vale"] }, [vid({ artist: "Aster Vale feat. Lyra Nova" })]).evaluations[0]?.artistOk).toBe(true);
  });

  it("가수가 같은 후보를 먼저 고른다(앨범이 같은 다른 가수 후보보다)", () => {
    const other = vid({ id: "other" }); // 가수 다름, 앨범 같음 → matched
    const same = vid({ id: "same", artist: "Aster Vale", album: "Autumn Remastered Set" }); // 가수 같음, 앨범 다름 → matched
    expect(decide(src, [other, same]).videoId).toBe("same");
    expect(decide(src, [same, other]).videoId).toBe("same");
  });
});

describe("검색 순서", () => {
  it("채널 안 → 다른 언어 이름 → ISRC → topic 없이 → 채널 찾기", () => {
    expect(LATER_METHODS).toEqual(["search_channel", "search_alias", "search_isrc", "search", "artist_channel"]);
  });
});

describe("엔진", () => {
  const t = song(1);
  const topic = `${t.title} Aster Vale topic`;
  const otherArtist = (id: string, album: string, artist = "다른 가수") =>
    artVideo({ id, title: t.title, channelTitle: `${artist} - Topic`, channelId: "UCother", description: artDesc(t.title, artist, album), durationSec: 200 });

  it("커버는 자동으로 넣지 않고, 확인 필요 이유 조합을 센다", async () => {
    const cover = otherArtist("cover1", "Covers Vol. 2");
    const yt = fakeYouTube([cover], { [topic]: [cover.id] });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ review: 1, added: 0 });
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    expect(r.stats.reviewCodes).toEqual({ "album_diff+artist_diff": 1 });
    const parsed = JSON.parse(buildDiagnostics(r.counts, r.stats)) as { reviewCodes: Record<string, number> };
    expect(parsed.reviewCodes).toEqual({ "album_diff+artist_diff": 1 });
  });

  it("같은 앨범·제목·길이의 라틴 이름 다른 가수(앨범 전체 재녹음)는 자동으로 넣지 않는다", async () => {
    const redo = otherArtist("redo1", t.album ?? "", "Other Name");
    const yt = fakeYouTube([redo], { [topic]: [redo.id] });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(r.counts).toMatchObject({ review: 1, added: 0 });
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
    expect(r.stats.reviewCodes).toEqual({ artist_diff: 1 });
  });

  it("미리보기에서도 가수만 다른 같은 앨범 음원은 확정, 커버는 확인 필요", async () => {
    const same = otherArtist("same1", t.album ?? "");
    const yt = fakeYouTube([same], { [topic]: [same.id] });
    const { deps } = makeDeps(yt, fakeSpotify([t]));
    const pv = await previewFirstTen(deps, "pl");
    expect(pv.items.map((i) => i.status)).toEqual(["matched"]);
  });

  it("저장된 확인 필요(artist_diff)는 새 규칙으로 다시 판정해 검색 없이 확정한다", async () => {
    const same = otherArtist("same1", t.album ?? "");
    const yt = fakeYouTube([same], {});
    const { deps, store } = makeDeps(yt, fakeSpotify([t]));
    await store.putResult({ trackId: t.id, outcome: "review", reviewIds: [same.id], rules: RULES_VERSION, at: deps.now() });
    const r = await runTransfer(deps, { playlistId: "pl", confirmed: true });
    expect(yt.searchCount()).toBe(0);
    expect(r.counts).toMatchObject({ added: 1, review: 0 });
    expect(yt.postsTo("playlistItems")).toHaveLength(1);
  });

  it("진단의 reviewCodes는 정해진 모양의 키만 받고, 합계는 더한다", () => {
    const s = { ...emptyStats(), reviewCodes: { "album_diff+artist_diff": 2, "Bad Key+x": 1, "a+b+c+d+e+f+g": 1, artist_diff: 3 } };
    const parsed = JSON.parse(buildDiagnostics({}, s)) as { reviewCodes: Record<string, number> };
    expect(parsed.reviewCodes).toEqual({ "album_diff+artist_diff": 2, artist_diff: 3 });
    expect(sumStats([s, s]).reviewCodes.artist_diff).toBe(6);
  });
});
