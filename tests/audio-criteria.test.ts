import { describe, expect, it } from "vitest";
import { isArtTrack, isOfficialAudio } from "../src/core/art-track.ts";
import { decide } from "../src/core/match.ts";
import { NotAudioError, addAudio } from "../src/transfer/add-audio.ts";
import { cleanTrack } from "../src/transfer/store.ts";
import { createYouTube, createYtHttp, parseVideoId } from "../src/transfer/youtube.ts";
import { artDesc, artVideo, track } from "./helpers.ts";
import { fakeYouTube } from "./transfer-helpers.ts";

/** 소속사·가수가 직접 올린 공식 음원(아트 트랙이 아님) */
const official = (over = {}) =>
  artVideo({ id: "off1", title: "Song (Official Audio)", channelTitle: "Artist", description: "Official audio of Song", categoryId: "10", licensedContent: true, durationSec: 200, ...over });

describe("isArtTrack: licensedContent", () => {
  it("가수 채널 + licensedContent true + 설명란 정상이면 통과", () => {
    expect(isArtTrack(artVideo({ channelTitle: "Artist", licensedContent: true })).ok).toBe(true);
  });
  it("licensedContent가 false이거나 없으면 가수 채널은 탈락(not_topic)", () => {
    for (const licensedContent of [false, undefined]) {
      const r = isArtTrack(artVideo({ channelTitle: "Artist", ...(licensedContent === undefined ? {} : { licensedContent }) }));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.codes).toContain("not_topic");
    }
  });
  it("설명란만 흉내 낸 영상은 licensedContent가 true여도 탈락", () => {
    expect(isArtTrack(artVideo({ channelTitle: "Artist", licensedContent: true, description: "my upload" })).ok).toBe(false);
    expect(isArtTrack(artVideo({ channelTitle: "Artist", licensedContent: true, categoryId: "20" })).ok).toBe(false);
    expect(isArtTrack(artVideo({ channelTitle: "", licensedContent: true })).ok).toBe(false);
  });
  it("licensedContent만으로는 통과하지 못한다(설명란이 자동 생성 형식이 아님)", () => {
    expect(isArtTrack(official()).ok).toBe(false);
  });
});

describe("isOfficialAudio", () => {
  it("공식 음원 표시가 있고 licensedContent·카테고리 10이면 통과", () => {
    expect(isOfficialAudio(official())).toBe(true);
    for (const title of ["Song [Audio]", "Song 【audio】", "Song 공식 음원", "Song 公式音源", "Song (audio only)"]) expect(isOfficialAudio(official({ title }))).toBe(true);
  });
  it("licensed 없음·false, 카테고리 20, 음원 표시 없음은 탈락", () => {
    expect(isOfficialAudio(official({ licensedContent: undefined }))).toBe(false);
    expect(isOfficialAudio(official({ licensedContent: false }))).toBe(false);
    expect(isOfficialAudio(official({ categoryId: "20" }))).toBe(false);
    expect(isOfficialAudio(official({ title: "Song" }))).toBe(false);
    expect(isOfficialAudio(null)).toBe(false);
  });
  it("뮤직비디오·라이브·리듬게임 플레이·커버·가사·리믹스 표시가 있으면 탈락", () => {
    for (const t of ["Song (Official Audio) M/V", "Song Official Audio MV", "Song (Official Audio) Live", "Song 공식 음원 라이브", "Song (Audio) FC", "Song (Audio) AP", "Song Official Audio full combo", "Song 음원 리듬게임 플레이 영상", "Song (Audio) Cover", "Song (Audio) Lyrics", "Song (Audio) Remix", "Song 音源 ライブ", "Song (Audio) 1 hour", "Song (Audio) sped up"]) {
      expect(isOfficialAudio(official({ title: t })), t).toBe(false);
    }
  });
});

describe("decide: 공식 업로드는 절대 matched가 되지 않는다", () => {
  it("공식 업로드만 있으면 review(officialOnly)", () => {
    const v = decide(track, [official()]);
    expect(v.status).toBe("review");
    expect(v.officialOnly).toBe(true);
    expect(v.reviewIds).toEqual(["off1"]);
    expect(v.evaluations[0]).toMatchObject({ official: true, artTrack: false, codes: ["official_upload"] });
  });
  it("아트 트랙이 함께 있으면 matched(공식 업로드는 후보 뒤)", () => {
    const art = artVideo({ id: "art1" });
    const v = decide(track, [official(), art]);
    expect(v.status).toBe("matched");
    expect(v.videoId).toBe("art1");
    expect(v.officialOnly).toBe(false);
  });
  it("아트 트랙이 확인 필요면 공식 업로드는 그 뒤에 둔다", () => {
    const alt = artVideo({ id: "alt", description: artDesc("Song", "Artist", "Other Album"), durationSec: 203 });
    const v = decide(track, [official(), alt]);
    expect(v.status).toBe("review");
    expect(v.officialOnly).toBe(false);
    expect(v.reviewIds).toEqual(["alt", "off1"]);
  });
  it("제목·가수·길이·버전이 맞지 않으면 탈락", () => {
    expect(decide(track, [official({ title: "Other (Official Audio)" })]).status).toBe("not_found");
    expect(decide(track, [official({ channelTitle: "Someone Else" })]).status).toBe("not_found");
    expect(decide(track, [official({ durationSec: 204 })]).status).toBe("not_found");
    expect(decide({ ...track, title: "Song (Acoustic)" }, [official()]).status).toBe("not_found");
    // 가수 이름이 제목에 있으면 채널이 달라도 후보
    expect(decide(track, [official({ title: "Artist - Song (Official Audio)", channelTitle: "Label" })]).status).toBe("review");
  });
});

describe("addAudio: 공식 업로드는 사람이 고른 경우에만", () => {
  const setup = (video: ReturnType<typeof official>) => {
    const yt = fakeYouTube([video], {}, { playlists: [{ id: "p", description: "x" }] });
    const http = createYtHttp({ fetch: yt.fetch, getToken: () => "t" });
    return { yt, http, api: createYouTube(http) };
  };
  it("confirmed가 없으면 공식 업로드는 거부되고 insert가 없다", async () => {
    const { yt, http, api } = setup(official());
    await expect(addAudio(http, api, { playlistId: "p", videoId: "off1" })).rejects.toBeInstanceOf(NotAudioError);
    await expect(addAudio(http, api, { playlistId: "p", videoId: "off1", confirmed: false })).rejects.toBeInstanceOf(NotAudioError);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });
  it("confirmed여도 공식 업로드 조건(MV 등)이 아니면 거부", async () => {
    const { yt, http, api } = setup(official({ title: "Song (Official Audio) MV" }));
    await expect(addAudio(http, api, { playlistId: "p", videoId: "off1", confirmed: true })).rejects.toBeInstanceOf(NotAudioError);
    expect(yt.postsTo("playlistItems")).toHaveLength(0);
  });
  it("confirmed이고 공식 업로드면 넣고 official을 돌려준다. 아트 트랙은 art", async () => {
    const a = setup(official());
    await expect(addAudio(a.http, a.api, { playlistId: "p", videoId: "off1", confirmed: true })).resolves.toBe("official");
    const b = setup(artVideo({ id: "art1" }));
    await expect(addAudio(b.http, b.api, { playlistId: "p", videoId: "art1" })).resolves.toBe("art");
  });
});

describe("링크 해석과 저장 값", () => {
  it("music.youtube.com·youtu.be·m.youtube.com과 list·si가 붙은 링크를 받는다", () => {
    const id = "abcDEF12345";
    expect(parseVideoId(`https://music.youtube.com/watch?v=${id}&list=RDAMVM${id}`)).toBe(id);
    expect(parseVideoId(`https://music.youtube.com/watch?v=${id}&si=xyz`)).toBe(id);
    expect(parseVideoId(`https://m.youtube.com/watch?v=${id}&list=PLabc`)).toBe(id);
    expect(parseVideoId(`https://youtu.be/${id}?si=abc&t=1`)).toBe(id);
    expect(parseVideoId(`https://www.youtube.com/watch?list=PLabc&v=${id}`)).toBe(id);
    expect(parseVideoId("https://music.youtube.com/playlist?list=PLabc")).toBeUndefined();
  });
  it("tried는 아는 방법 이름만, confirmed는 true일 때만 저장한다", () => {
    const r = cleanTrack({ playlistId: "p", trackId: "t", status: "retry", tried: ["search_topic", "Moonlit", "artist_channel"], confirmed: "yes", updatedAt: 1 });
    expect(r?.tried).toEqual(["search_topic", "artist_channel"]);
    expect(r?.confirmed).toBeUndefined();
    expect(cleanTrack({ playlistId: "p", trackId: "t", status: "matched", confirmed: true, updatedAt: 1 })?.confirmed).toBe(true);
  });
});

describe("insert는 add-audio.ts에만 있다", () => {
  it("playlistItems를 쓰는 POST는 add-audio.ts 한 곳뿐이고, 자동 경로는 confirmed를 true로 직접 넘기지 않는다", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
    const src = files("src").filter((f) => /\.tsx?$/.test(f));
    const posts = src.filter((f) => /post\(\s*"playlistItems"/.test(readFileSync(f, "utf8")));
    expect(posts).toEqual(["src/transfer/add-audio.ts"]);
    const engine = readFileSync("src/transfer/engine.ts", "utf8");
    // 넣기에 confirmed를 true로 직접 넘기는 곳은 resolveReview(사람이 고른 경우) 한 곳이고, 나머지는 저장된 표시(row.confirmed)만 쓴다.
    expect(engine.match(/insertWithRetry\([^)]*, true\)/g)).toHaveLength(1);
  });
});
