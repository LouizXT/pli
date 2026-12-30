import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectScreen } from "../src/web/ConnectScreen.tsx";
import { PickScreen } from "../src/web/PickScreen.tsx";
import { ResultScreen } from "../src/web/ResultScreen.tsx";
import { RunScreen, StoppedScreen } from "../src/web/RunScreen.tsx";
import { SITE_URL } from "../src/web/config.ts";
import { effectiveMethod } from "../src/web/playlists.ts";
import { STOP_TEXT, STOP_TITLE, stopBody } from "../src/web/transfer-ui.tsx";
import type { TransferApi } from "../src/web/use-transfer.ts";
import { COVER_COUNT, Cover, SpotifyLink, coverIndex, progressParts } from "../src/web/ui.tsx";
import type { RunResult } from "../src/transfer/engine.ts";
import type { JobRecord } from "../src/transfer/store.ts";
import { emptyCounts, emptyStats, type StopReason } from "../src/transfer/types.ts";

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noLookup = { coverOf: () => undefined, linkOf: () => undefined };

describe("progressParts", () => {
  it("조각의 합이 total과 맞는다", () => {
    const c = { ...emptyCounts(), added: 33, review: 3, not_found: 2, duplicate: 1, skipped: 2, pending: 10, matched: 5, retry: 3, adding: 3 };
    const p = progressParts(c, 62);
    expect(p).toMatchObject({ added: 33, review: 3, notFound: 2, other: 3 });
    expect(p.added + p.review + p.notFound + p.other + p.left).toBe(62);
    expect(p.done).toBe(41);
  });
  it("아무것도 없으면 모두 남은 곡", () => {
    const p = progressParts(emptyCounts(), 10);
    expect(p.left).toBe(10);
    expect(p.done).toBe(0);
  });
  it("중복·건너뜀(other)은 0이면 범례에 나오지 않는다", () => {
    expect(html(createElement(Legend, { other: 0 }))).not.toContain("중복·건너뜀");
    expect(html(createElement(Legend, { other: 2 }))).toContain("중복·건너뜀");
  });
});

import { ProgressBar } from "../src/web/ui.tsx";
function Legend({ other }: { other: number }) {
  return createElement(ProgressBar, { parts: progressParts({ ...emptyCounts(), added: 1, duplicate: other }, 5), total: 5, label: "x" });
}

describe("effectiveMethod", () => {
  it("뒤 두 방법은 정확히 1개일 때만", () => {
    expect(effectiveMethod("import", 1)).toBe("import");
    expect(effectiveMethod("preview", 1)).toBe("preview");
    expect(effectiveMethod("import", 2)).toBe("run");
    expect(effectiveMethod("preview", 0)).toBe("run");
    expect(effectiveMethod("run", 3)).toBe("run");
  });
});

describe("멈춤 제목", () => {
  it("모든 멈춤 이유에 제목이 있다(finished 제외)", () => {
    for (const r of Object.keys(STOP_TEXT) as StopReason[]) {
      expect(r in STOP_TITLE).toBe(true);
      if (r !== "finished") expect(STOP_TITLE[r].length).toBeGreaterThan(0);
    }
  });
});

describe("Cover", () => {
  it("같은 id는 늘 같은 그림", () => {
    expect(coverIndex("37i9dQZF1DX")).toBe(coverIndex("37i9dQZF1DX"));
    expect(html(createElement(Cover, { id: "abc" }))).toBe(html(createElement(Cover, { id: "abc" })));
    for (const id of ["", "a", "zzzzzz", "한글"]) expect(coverIndex(id)).toBeLessThan(COVER_COUNT);
    expect(html(createElement(Cover, { id: "abc" }))).toContain('aria-hidden="true"');
  });
});

describe("진짜 커버와 Spotify 로고", () => {
  const images = [{ url: "https://i.scdn.co/image/big", width: 640 }, { url: "https://i.scdn.co/image/mid", width: 300 }, { url: "https://i.scdn.co/image/small", width: 60 }];
  it("커버가 있으면 원본 그대로 img로, 빈 alt·no-referrer·lazy로 그린다", () => {
    const h = html(createElement(Cover, { id: "abc", images, size: "md" }));
    expect(h).toContain("<img");
    expect(h).toContain('src="https://i.scdn.co/image/mid"');
    expect(h).toContain('alt=""');
    expect(h).toContain('referrerPolicy="no-referrer"'); // React가 속성 이름을 이 철자로 그린다(브라우저에서는 referrerpolicy 속성이 된다)
    expect(h).toContain('loading="lazy"');
    expect(h).toContain('draggable="false"');
    expect(h).not.toContain("<svg");
    expect(h).not.toContain("style=");
  });
  it("크기마다 요청하는 너비가 다르다(lg 288, run은 가장 큰 것)", () => {
    expect(html(createElement(Cover, { id: "a", images, size: "lg" }))).toContain("image/mid");
    expect(html(createElement(Cover, { id: "a", images, size: "run" }))).toContain("image/big");
  });
  it("커버가 없으면(없음·빈 목록) 지어낸 그림", () => {
    for (const imgs of [undefined, []]) {
      const h = html(createElement(Cover, { id: "abc", images: imgs }));
      expect(h).toContain("<svg");
      expect(h).not.toContain("<img");
    }
  });
  it("SpotifyLink: 새 탭·rel·이름이 든 aria-label·로고 이미지", () => {
    const h = html(createElement(SpotifyLink, { name: "내 목록", href: "https://open.spotify.com/playlist/x" }));
    expect(h).toContain('rel="noreferrer noopener"');
    expect(h).toContain('target="_blank"');
    expect(h).toContain('aria-label="내 목록 — Spotify에서 열기"');
    expect(h).toContain('alt="Spotify"');
    expect(h).toContain("prefers-color-scheme: dark");
  });
  it("SpotifyLink: 주소가 없으면 링크 없이 로고만", () => {
    const h = html(createElement(SpotifyLink, { name: "내 목록" }));
    expect(h).not.toContain("<a ");
    expect(h).toContain('alt="Spotify"');
  });
});

describe("화면 렌더", () => {
  const connectProps = { inApp: true, loggedIn: false, myName: undefined, spotifyBusy: false, onSpotifyLogin: () => {}, googleOn: false, googleLoad: "loading" as const, googleReady: false, googleMsg: undefined, onGoogleConnect: () => {}, onGoogleRetryLoad: () => {}, onContinue: () => {}, privacyHref: "/privacy" };
  it("앱 안 브라우저 화면에 새 문구와 「주소 복사」", () => {
    const h = html(createElement(ConnectScreen, connectProps));
    expect(h).toContain("주소 복사");
    expect(h).toContain("다른 브라우저로");
    expect(h).toContain("삼성 인터넷");
    expect(h).not.toContain("오른쪽 위 메뉴에서 Safari");
    expect(SITE_URL).toContain("louizxt.github.io");
  });
  it("연결 화면은 두 칸을 함께 그린다", () => {
    const h = html(createElement(ConnectScreen, { ...connectProps, inApp: false }));
    expect(h).toContain("col-a");
    expect(h).toContain("col-b");
    expect(h).toContain("개인정보처리방침");
  });
  it("옮기는 중 화면에 설정·뒤로 버튼이 없고 시작 문구가 있다", () => {
    const h = html(createElement(RunScreen, { progress: undefined, wakeOk: true, stopping: false, onStop: () => {}, lookup: noLookup }));
    expect(h).not.toContain("설정");
    expect(h).not.toContain("뒤로");
    expect(h).toContain("시작하는 중…");
    expect(h).toContain("멈추기");
    expect(html(createElement(RunScreen, { progress: undefined, wakeOk: false, stopping: true, onStop: () => {}, lookup: noLookup }))).toContain("멈추는 중…");
  });

  const result = (over: Partial<RunResult> = {}): RunResult => ({
    playlistId: "p1",
    name: "예시 목록",
    stop: "finished",
    counts: { ...emptyCounts(), added: 2, review: 1, not_found: 1 },
    tracks: [
      { id: "t1", title: "곡 하나", artists: ["가상 밴드"], durationMs: 200000, album: "앨범" },
      { id: "t2", title: "곡 둘", artists: ["가상 밴드"], durationMs: 200000, album: "앨범" },
    ] as RunResult["tracks"],
    rows: [],
    skippedLocal: 0,
    repeats: 0,
    stats: emptyStats(),
    ...over,
  });
  const resultProps = (r: RunResult) => ({ results: [r], reviews: {}, resolve: async () => undefined, retry: () => {}, canRetry: true, client: {} as never, google: undefined, reconnect: () => {}, detail: undefined, phoneDetail: false, onSelect: () => {}, onOther: () => {}, jobs: [] as JobRecord[], googleOn: true, onResume: () => {}, onExtrasRemoved: () => {}, lookup: noLookup });
  it("가져온 목록 결과는 「들어 있는 음원」", () => {
    const adopted = result({ job: { playlistId: "p1", channelId: "c", ytPlaylistId: "y", adopted: true, order: [], createdAt: 0, updatedAt: 0 } });
    expect(html(createElement(ResultScreen, resultProps(adopted)))).toContain("들어 있는 음원");
    const plain = html(createElement(ResultScreen, resultProps(result())));
    expect(plain).not.toContain("들어 있는 음원");
    expect(plain).toContain("중에 넣었어요");
    expect(plain).toContain("YouTube 서비스 약관");
    expect(plain).toContain("진단 정보 복사");
  });
  it("멈춤 화면은 제목·설명·버튼을 보여 준다", () => {
    const h = html(createElement(StoppedScreen, { result: result({ stop: "auth" }), resetText: "내일", googleOn: true, canResume: true, googleConnect: () => {}, spotifyLogin: () => {}, onResume: () => {}, onOther: () => {}, onShowResults: () => {}, lookup: noLookup }));
    expect(h).toContain(STOP_TITLE.auth);
    expect(h).toContain("Google 다시 연결");
    expect(h).toContain("이어서 옮기기");
    expect(h).toContain("지금까지 결과 보기");
  });
  it("플레이리스트·방법 두 칸이 어느 쪽이 활성이어도 모두 그려진다", () => {
    const transfer = { jobs: [], storeOk: true, results: [], selectedIds: ["a"], nameOf: () => "x", run: async () => {}, startPreview: async () => {} } as unknown as TransferApi;
    const views = [{ id: "a", name: "내 목록", ownerId: "me", total: 5, selectable: true }];
    const props = { load: { kind: "ready" as const, views }, views, selected: new Set(["a"]), onToggle: () => {}, songs: 5, unknown: 0, days: 1, transfer, googleOn: true, googleConnect: () => {}, reload: () => {}, goMethod: () => {}, goImport: () => {}, goResult: () => {} };
    for (const active of ["a", "b"] as const) {
      const h = html(createElement(PickScreen, { ...props, active }));
      expect(h).toContain(`data-active="${active}"`);
      expect(h).toContain("내 목록");
      expect(h).toContain("옮기는 방법");
      expect(h).toContain("바로 옮기기");
    }
  });

  const job = { playlistId: "p1", channelId: "c", ytPlaylistId: "y", adopted: true as const, order: [], createdAt: 0, updatedAt: 0 };
  const stoppedProps = (r: RunResult, googleOn: boolean) => ({ result: r, resetText: "내일", googleOn, canResume: true, googleConnect: () => {}, spotifyLogin: () => {}, onResume: () => {}, onOther: () => {}, onShowResults: () => {}, lookup: noLookup });
  it("멈춤: 연결이 풀렸으면 이유와 상관없이 「Google 다시 연결」, 연결돼 있으면 이어서 옮기기만", () => {
    const off = html(createElement(StoppedScreen, stoppedProps(result({ stop: "quota" }), false)));
    expect(off).toContain("Google 다시 연결");
    expect(off).not.toContain(">이어서 옮기기<");
    const on = html(createElement(StoppedScreen, stoppedProps(result({ stop: "quota" }), true)));
    expect(on).not.toContain("Google 다시 연결");
    expect(on).toContain(">이어서 옮기기<");
    const both = html(createElement(StoppedScreen, stoppedProps(result({ stop: "auth" }), true)));
    expect(both).toContain("Google 다시 연결");
    expect(both).toContain(">이어서 옮기기<");
  });
  it("멈춤: 곡을 읽기 전이면(곡 0개) 숫자·막대 없이 이름만", () => {
    const h = html(createElement(StoppedScreen, stoppedProps(result({ stop: "network", tracks: [], counts: emptyCounts() }), true)));
    expect(h).toContain("예시 목록");
    expect(h).not.toContain("0 / 0곡");
    expect(h).not.toContain("progressbar");
  });
  it("진행 막대는 total이 0이면 그리지 않는다", () => {
    expect(html(createElement(ProgressBar, { parts: progressParts(emptyCounts(), 0), total: 0, label: "x" }))).toBe("");
  });
  it("결과: 저장된 작업이 있으면 「이어서 옮기기」(연결이 풀렸으면 「Google 다시 연결」), 없으면 없다", () => {
    const base = resultProps(result());
    expect(html(createElement(ResultScreen, { ...base, jobs: [{ ...job }] }))).toContain(">이어서 옮기기<");
    const off = html(createElement(ResultScreen, { ...base, jobs: [{ ...job }], googleOn: false }));
    expect(off).toContain("Google 다시 연결");
    expect(off).not.toContain(">이어서 옮기기<");
    expect(html(createElement(ResultScreen, base))).not.toContain(">이어서 옮기기<");
    expect(html(createElement(ResultScreen, { ...base, jobs: [{ ...job, playlistId: "other" }] }))).not.toContain(">이어서 옮기기<");
  });
  it("결과: 뺀 영상은 남는 영상에서 사라지고 메뉴 개수도 준다", () => {
    const ex = (id: string) => ({ videoId: id, title: `영상${id}`, kind: "not_audio" as const });
    const make = (extras: ReturnType<typeof ex>[]) => result({ job, extras });
    const two = html(createElement(ResultScreen, resultProps(make([ex("v1"), ex("v2")]))));
    expect(two).toContain("2개");
    expect(two).toContain("영상v1");
    const one = html(createElement(ResultScreen, resultProps(make([ex("v2")]))));
    expect(one).not.toContain("영상v1");
    expect(one).toContain("영상v2");
    expect(one).toContain("1개");
  });
  it("결과 요약: 건너뜀·중복·못 한 곡은 0보다 클 때만", () => {
    const none = html(createElement(ResultScreen, resultProps(result())));
    expect(none).not.toContain("건너뜀");
    expect(none).not.toContain("아직 못 한 곡");
    const some = html(createElement(ResultScreen, resultProps(result({ counts: { ...emptyCounts(), skipped: 1, pending: 2 }, repeats: 1 }))));
    expect(some).toContain("건너뜀");
    expect(some).toContain("중복");
    expect(some).toContain("아직 못 한 곡");
  });
});

describe("Spotify 커버·로고가 화면에 나온다", () => {
  const imgs = [{ url: "https://i.scdn.co/image/mid", width: 300 }];
  const lookup = { coverOf: (id: string) => (id === "p1" ? imgs : undefined), linkOf: (id: string) => (id === "p1" ? "https://open.spotify.com/playlist/p1" : undefined) };
  const mk = (over: Partial<RunResult> = {}): RunResult => ({ playlistId: "p1", name: "예시 목록", stop: "finished", counts: { ...emptyCounts(), added: 1 }, tracks: [{ id: "t1", title: "곡", artists: ["밴드"], durationMs: 1000, album: "앨범" }] as RunResult["tracks"], rows: [], skippedLocal: 0, repeats: 0, stats: emptyStats(), ...over });
  const resProps = (results: RunResult[]) => ({ results, reviews: {}, resolve: async () => undefined, retry: () => {}, canRetry: true, client: {} as never, google: undefined, reconnect: () => {}, detail: undefined, phoneDetail: false, onSelect: () => {}, onOther: () => {}, jobs: [] as JobRecord[], googleOn: true, onResume: () => {}, onExtrasRemoved: () => {}, lookup });
  it("결과: 목록이 하나면 진짜 커버와 열기 링크가 있는 로고", () => {
    const h = html(createElement(ResultScreen, resProps([mk()])));
    expect(h).toContain("image/mid");
    expect(h).toContain('alt="Spotify"');
    expect(h).toContain('aria-label="예시 목록 — Spotify에서 열기"');
  });
  it("결과: 목록이 여럿이면 요약은 그림+로고(링크 없음)이고 목록별 제목 줄에 「열기」", () => {
    const h = html(createElement(ResultScreen, resProps([mk({ counts: { ...emptyCounts(), review: 1 } }), mk({ playlistId: "p2", name: "둘째", counts: { ...emptyCounts(), review: 1 } })])));
    expect(h).not.toContain("image/mid");
    expect(h).toContain("<svg");
    expect(h).toContain('alt="Spotify"');
    expect(h).toContain(">열기<");
    expect(h).toContain('aria-label="예시 목록 — Spotify에서 열기"');
    expect(h).not.toContain('aria-label="둘째 — Spotify에서 열기"'); // 주소를 모르는 목록은 링크가 없다
  });
  it("옮기는 중: 진짜 커버와 이름 아래 로고 링크", () => {
    const progress = { playlistId: "p1", name: "예시 목록", total: 3, counts: emptyCounts(), searches: 0 } as unknown as Parameters<typeof RunScreen>[0]["progress"];
    const h = html(createElement(RunScreen, { progress, wakeOk: true, stopping: false, onStop: () => {}, lookup }));
    expect(h).toContain("image/mid");
    expect(h).toContain('alt="Spotify"');
    expect(h).toContain('aria-label="예시 목록 — Spotify에서 열기"');
    // 시작하는 중(진행 정보 없음)에는 Spotify 내용이 없으니 로고도 없다
    expect(html(createElement(RunScreen, { progress: undefined, wakeOk: true, stopping: false, onStop: () => {}, lookup }))).not.toContain('alt="Spotify"');
  });
  it("멈춤: 커버와 로고 링크", () => {
    const h = html(createElement(StoppedScreen, { result: mk({ stop: "quota" }), resetText: "내일", googleOn: true, canResume: true, googleConnect: () => {}, spotifyLogin: () => {}, onResume: () => {}, onOther: () => {}, onShowResults: () => {}, lookup }));
    expect(h).toContain("image/mid");
    expect(h).toContain('alt="Spotify"');
  });
  it("플레이리스트 화면: 위에 로고 한 줄, 줄마다 커버와 「열기」, 끝내지 못한 옮기기 줄에도 「열기」", () => {
    const transfer = { jobs: [{ playlistId: "a" }], storeOk: true, results: [], selectedIds: ["a"], nameOf: () => "내 목록", run: async () => {}, startPreview: async () => {} } as unknown as TransferApi;
    const views = [{ id: "a", name: "내 목록", ownerId: "me", total: 5, selectable: true, url: "https://open.spotify.com/playlist/a", images: [{ url: "https://i.scdn.co/image/a1", width: 300 }] }];
    const props = { active: "a" as const, load: { kind: "ready" as const, views }, views, selected: new Set(["a"]), onToggle: () => {}, songs: 5, unknown: 0, days: 1, transfer, googleOn: true, googleConnect: () => {}, reload: () => {}, goMethod: () => {}, goImport: () => {}, goResult: () => {} };
    const h = html(createElement(PickScreen, props));
    expect(h).toContain('alt="Spotify"');
    expect(h).toContain("image/a1");
    expect(h.split(">열기<").length - 1).toBe(2); // 끝내지 못한 옮기기 줄 + 목록 줄
  });
});

describe("stopBody", () => {
  it("모든 멈춤 이유에 설명이 비지 않고 제목을 되풀이하지 않는다", () => {
    for (const r of Object.keys(STOP_TEXT) as StopReason[]) {
      if (r === "finished") continue;
      const body = stopBody(r, "내일 오후 5:00");
      expect(body.trim().length).toBeGreaterThan(0);
      expect(STOP_TEXT[r]("내일 오후 5:00")).toContain(body);
    }
    expect(stopBody("search-limit", "내일")).not.toContain("오늘 찾기 한도를 다 썼어요");
    expect(stopBody("search-limit", "내일")).toContain("내일");
    expect(stopBody("not-owner", "")).toBe(STOP_TEXT["not-owner"](""));
  });
  it("STOP_TEXT는 그대로다", () => {
    expect(STOP_TEXT.auth("")).toContain("Google 연결이 풀렸어요.");
  });
});
