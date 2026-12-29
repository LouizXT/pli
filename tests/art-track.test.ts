import { describe, expect, it } from "vitest";
import { isArtTrack, parseArtTrackDescription, parseIsoDuration } from "../src/core/art-track.ts";
import { artDesc, artVideo } from "./helpers.ts";

describe("isArtTrack (음원 문)", () => {
  it("진짜 아트 트랙은 통과", () => {
    expect(isArtTrack(artVideo())).toEqual({ ok: true });
  });

  it("리듬게임 플레이 영상은 제목·길이가 같아도 탈락", () => {
    const r = isArtTrack(artVideo({ channelTitle: "GameChannel", description: "Rhythm game play footage", categoryId: "20" }));
    expect(r.ok).toBe(false);
  });

  it("뮤직비디오 탈락 (아티스트 공식 채널, 설명란이 다름)", () => {
    const r = isArtTrack(artVideo({ channelTitle: "ArtistVEVO", description: "Official Music Video", categoryId: "10" }));
    expect(r.ok).toBe(false);
  });

  it("가사 영상 탈락", () => {
    const r = isArtTrack(artVideo({ title: "Song (Lyrics)", channelTitle: "Lyrics Channel", description: "lyrics here", categoryId: "10" }));
    expect(r.ok).toBe(false);
  });

  it("제목·길이가 같은 개인 업로드 탈락", () => {
    const r = isArtTrack(artVideo({ channelTitle: "some user", description: "my upload", categoryId: "10" }));
    expect(r.ok).toBe(false);
  });

  it("'Provided to YouTube by' 설명란을 베낀 개인 업로드도 채널 때문에 탈락", () => {
    const r = isArtTrack(artVideo({ channelTitle: "some user", description: artDesc("Song", "Artist", "Album") }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons.join()).toContain("Topic");
  });

  it("Topic 채널이어도 설명란이 다르면 탈락", () => {
    expect(isArtTrack(artVideo({ description: "Official audio" })).ok).toBe(false);
  });

  it("설명란·카테고리·채널이 없으면 탈락", () => {
    expect(isArtTrack(artVideo({ description: undefined })).ok).toBe(false);
    expect(isArtTrack(artVideo({ categoryId: undefined })).ok).toBe(false);
    expect(isArtTrack(artVideo({ channelTitle: undefined })).ok).toBe(false);
    expect(isArtTrack(artVideo({ categoryId: "" })).ok).toBe(false);
    expect(isArtTrack(undefined).ok).toBe(false);
    expect(isArtTrack(null).ok).toBe(false);
  });

  it("카테고리가 10이 아니면 탈락", () => {
    expect(isArtTrack(artVideo({ categoryId: "24" })).ok).toBe(false);
  });
});

describe("설명란 해석", () => {
  it("제목·가수·앨범을 읽는다", () => {
    expect(parseArtTrackDescription(artDesc("Song", "A", "Alb"))).toEqual({ title: "Song", artists: ["A"], album: "Alb" });
  });
  it("여러 가수", () => {
    const d = "Provided to YouTube by X\n\nSong · A · B\n\nAlb\n\n℗ 2020";
    expect(parseArtTrackDescription(d)?.artists).toEqual(["A", "B"]);
  });
  it("읽을 수 없으면 null", () => {
    expect(parseArtTrackDescription("hello")).toBeNull();
    expect(parseArtTrackDescription(undefined)).toBeNull();
    expect(parseArtTrackDescription("Provided to YouTube by X\n\nno separator")).toBeNull();
  });
});

describe("parseIsoDuration", () => {
  it("분·초", () => expect(parseIsoDuration("PT3M25S")).toBe(205));
  it("시간", () => expect(parseIsoDuration("PT1H2M3S")).toBe(3723));
  it("읽을 수 없음", () => {
    expect(parseIsoDuration(undefined)).toBeUndefined();
    expect(parseIsoDuration("abc")).toBeUndefined();
    expect(parseIsoDuration("PT")).toBeUndefined();
  });
});
