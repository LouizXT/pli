import { describe, expect, it } from "vitest";
import { readDepth, readNav, resolveNav, sameNav, screenBar, type NavFacts, type NavState } from "../src/web/nav.ts";

const ready: NavFacts = { running: false, loggedIn: true, selectedCount: 1, hasPreview: false, hasResults: false, hasStopped: false, canImport: true };
const at = (screen: NavState["screen"], f: Partial<NavFacts> = {}, detail?: NavState["detail"]) => resolveNav({ screen, ...(detail ? { detail } : {}) }, { ...ready, ...f });

describe("readNav: history.state에서 화면 이름만 읽는다", () => {
  it("올바른 값", () => {
    expect(readNav({ pli: { screen: "result" } })).toEqual({ screen: "result" });
    expect(readNav({ pli: { screen: "result", detail: "review", n: 3 } })).toEqual({ screen: "result", detail: "review" });
    expect(readNav({ pli: { screen: "detail", detail: "import-missing" } })).toEqual({ screen: "detail", detail: "import-missing" });
    expect(readNav({ pli: { screen: "import", detail: "import-extras" } })).toEqual({ screen: "import", detail: "import-extras" });
  });
  it("모르는 값은 undefined", () => {
    for (const bad of [undefined, null, 3, "result", {}, { pli: null }, { pli: {} }, { pli: { screen: "nope" } }, { pli: { screen: 1 } }, { pli: { screen: "detail" } }, { pli: { screen: "detail", detail: "zzz" } }, { pli: { screen: "result", detail: "import-extras" } }, { pli: { screen: "import", detail: "review" } }, { pli: { screen: "playlists", detail: "review" } }]) {
      expect(readNav(bad)).toBeUndefined();
    }
  });
  it("history.state에는 화면 이름과 횟수만 있고 곡·이름이 없다", () => {
    const s = { pli: { screen: "result", detail: "all", n: 2 } };
    expect(Object.keys(s.pli).sort()).toEqual(["detail", "n", "screen"]);
  });
  it("쌓은 횟수는 양의 정수만 믿는다", () => {
    expect(readDepth({ pli: { screen: "result", n: 2 } })).toBe(2);
    for (const bad of [undefined, {}, { pli: { n: -1 } }, { pli: { n: 1.5 } }, { pli: { n: "2" } }, { pli: { n: 10_000 } }]) expect(readDepth(bad)).toBe(0);
  });
  it("sameNav", () => {
    expect(sameNav({ screen: "result" }, { screen: "result" })).toBe(true);
    expect(sameNav({ screen: "result", detail: "all" }, { screen: "result" })).toBe(false);
  });
});

describe("resolveNav: 지금 보일 수 없는 화면을 바로잡는다", () => {
  it("옮기는 중이면 언제나 run", () => {
    for (const s of ["connect", "playlists", "method", "result", "settings", "stopped"] as const) expect(at(s, { running: true })).toEqual({ screen: "run" });
    expect(at("playlists", { running: true, loggedIn: false })).toEqual({ screen: "run" });
  });
  it("로그인하지 않았으면 connect(설정은 허용)", () => {
    for (const s of ["playlists", "method", "preview", "import", "result", "stopped", "run"] as const) expect(at(s, { loggedIn: false })).toEqual({ screen: "connect" });
    expect(at("settings", { loggedIn: false })).toEqual({ screen: "settings" });
    expect(at("connect", { loggedIn: false })).toEqual({ screen: "connect" });
  });
  it("method는 1개 이상 고른 뒤에만", () => {
    expect(at("method", { selectedCount: 0 })).toEqual({ screen: "playlists" });
    expect(at("method", { selectedCount: 2 })).toEqual({ screen: "method" });
  });
  it("preview는 미리보기가 있거나 찾는 중일 때만", () => {
    expect(at("preview")).toEqual({ screen: "playlists" });
    expect(at("preview", { hasPreview: true })).toEqual({ screen: "preview" });
  });
  it("import는 정확히 1개 고르고 Google 세션이 있을 때만", () => {
    expect(at("import", { selectedCount: 2 })).toEqual({ screen: "playlists" });
    expect(at("import", { selectedCount: 0 })).toEqual({ screen: "playlists" });
    expect(at("import", { canImport: false })).toEqual({ screen: "playlists" });
    expect(at("import")).toEqual({ screen: "import" });
    expect(at("import", {}, "import-missing")).toEqual({ screen: "import", detail: "import-missing" });
  });
  it("새로고침한 뒤(상태가 사라진 뒤) result·stopped는 playlists로 돌아온다", () => {
    expect(at("result", { hasResults: false })).toEqual({ screen: "playlists" });
    expect(at("stopped", { hasStopped: false, hasResults: false })).toEqual({ screen: "playlists" });
    expect(at("result", { hasResults: true })).toEqual({ screen: "result" });
    expect(at("stopped", { hasStopped: true })).toEqual({ screen: "stopped" });
  });
  it("옮기는 중이 아닌데 run이면 playlists", () => {
    expect(at("run")).toEqual({ screen: "playlists" });
  });
  it("자세히는 그 메뉴를 보여 줄 수 있을 때만", () => {
    expect(at("detail", { hasResults: true }, "review")).toEqual({ screen: "detail", detail: "review" });
    expect(at("detail", {}, "review")).toEqual({ screen: "playlists" });
    expect(at("detail", { selectedCount: 1 }, "import-extras")).toEqual({ screen: "detail", detail: "import-extras" });
    expect(at("detail", { selectedCount: 2 }, "import-extras")).toEqual({ screen: "playlists" });
    expect(at("detail", { hasResults: true })).toEqual({ screen: "playlists" });
  });
  it("결과 메뉴가 결과 없이 남아 있으면 버린다", () => {
    expect(at("result", { hasResults: true }, "review")).toEqual({ screen: "result", detail: "review" });
    expect(at("result", { hasResults: true }, "import-extras")).toEqual({ screen: "result" });
  });
});

describe("screenBar: 위쪽 바", () => {
  const n = { review: 3, notFound: 2, tracks: 62 };
  it("톱니는 연결·플레이리스트에서만 보인다", () => {
    const gear = (["connect", "playlists", "method", "preview", "import", "run", "stopped", "result", "settings", "detail"] as const).filter((s) => screenBar(s, undefined, n).gear);
    expect(gear).toEqual(["connect", "playlists"]);
  });
  it("옮기는 중에는 톱니도 뒤로 가기도 없다", () => {
    expect(screenBar("run", undefined, n)).toEqual({ title: "옮기는 중", back: false, gear: false });
  });
  it("자세히 제목에 개수가 들어간다", () => {
    expect(screenBar("detail", "review", n).title).toBe("확인 필요 3곡");
    expect(screenBar("detail", "all", n).title).toBe("전체 목록 62곡");
    expect(screenBar("detail", "review", n).back).toBe(true);
  });
});
