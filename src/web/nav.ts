// 화면 이동의 순수 부분. 주소는 바꾸지 않고, history.state에는 화면 이름(과 쌓은 횟수)만 둔다. id·이름은 넣지 않는다.

export const SCREENS = ["connect", "playlists", "method", "preview", "import", "run", "stopped", "result", "settings", "detail"] as const;
export type Screen = (typeof SCREENS)[number];

/** 결과 화면의 메뉴 */
export const RESULT_DETAILS = ["review", "not_found", "all", "extras"] as const;
/** 가져온 목록 검사 결과의 메뉴 */
export const IMPORT_DETAILS = ["import-extras", "import-missing"] as const;
export type ResultDetail = (typeof RESULT_DETAILS)[number];
export type ImportDetail = (typeof IMPORT_DETAILS)[number];
export type Detail = ResultDetail | ImportDetail;

export interface NavState {
  screen: Screen;
  detail?: Detail;
}

/** 지금 어떤 화면이 보일 수 있는지 정하는 사실들 */
export interface NavFacts {
  running: boolean;
  loggedIn: boolean;
  /** 옮길 수 있는 목록 중 고른 수 */
  selectedCount: number;
  /** 미리 찾아본 결과가 있거나 찾는 중 */
  hasPreview: boolean;
  hasResults: boolean;
  /** 멈춘 결과(끝나지 않고 멈춘 마지막 목록)가 있음 */
  hasStopped: boolean;
  /** Google 세션 객체가 있음(가져온 목록 검사에 필요) */
  canImport: boolean;
}

export const isResultDetail = (d: unknown): d is ResultDetail => (RESULT_DETAILS as readonly unknown[]).includes(d);
export const isImportDetail = (d: unknown): d is ImportDetail => (IMPORT_DETAILS as readonly unknown[]).includes(d);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** history.state에서 화면 이름을 읽는다. 모르는 값이면 undefined. */
export function readNav(state: unknown): NavState | undefined {
  if (!isObj(state) || !isObj(state.pli)) return undefined;
  const { screen, detail } = state.pli;
  if (typeof screen !== "string" || !(SCREENS as readonly string[]).includes(screen)) return undefined;
  if (detail === undefined) return screen === "detail" ? undefined : { screen: screen as Screen };
  if (screen === "result" && isResultDetail(detail)) return { screen, detail };
  if (screen === "import" && isImportDetail(detail)) return { screen, detail };
  if (screen === "detail" && (isResultDetail(detail) || isImportDetail(detail))) return { screen, detail };
  return undefined;
}

/** 이 문서에서 쌓은 기록 수. 0이면 「뒤로」를 history.back()으로 할 수 없다. */
export function readDepth(state: unknown): number {
  if (!isObj(state) || !isObj(state.pli)) return 0;
  const n = state.pli.n;
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n < 1000 ? n : 0;
}

export const sameNav = (a: NavState, b: NavState): boolean => a.screen === b.screen && a.detail === b.detail;

/** 가져온 목록 검사 쪽 자세히인가 */
export const isImportDetailNav = (n: NavState): boolean => n.detail !== undefined && isImportDetail(n.detail);

/** 지금 보일 수 없는 화면을 바로잡는다. 새로고침하면 history.state만 남고 상태는 사라지므로 이 규칙으로 돌아온다. */
export function resolveNav(wanted: NavState, f: NavFacts): NavState {
  if (f.running) return { screen: "run" };
  if (!f.loggedIn) return wanted.screen === "settings" ? { screen: "settings" } : { screen: "connect" };
  const back: NavState = { screen: "playlists" };
  switch (wanted.screen) {
    case "connect":
    case "playlists":
    case "settings":
      return { screen: wanted.screen };
    case "method":
      return f.selectedCount >= 1 ? { screen: "method" } : back;
    case "preview":
      return f.hasPreview ? { screen: "preview" } : back;
    case "import":
      if (!(f.selectedCount === 1 && f.canImport)) return back;
      return wanted.detail && isImportDetail(wanted.detail) ? { screen: "import", detail: wanted.detail } : { screen: "import" };
    case "result":
      if (!f.hasResults) return back;
      return wanted.detail && isResultDetail(wanted.detail) ? { screen: "result", detail: wanted.detail } : { screen: "result" };
    case "stopped":
      return f.hasStopped ? { screen: "stopped" } : back;
    case "detail":
      if (!wanted.detail) return back;
      if (isImportDetail(wanted.detail)) return f.selectedCount === 1 && f.canImport ? { screen: "detail", detail: wanted.detail } : back;
      return f.hasResults ? { screen: "detail", detail: wanted.detail } : back;
    case "run":
      return back; // 옮기는 중이 아니면 run 화면은 없다
  }
}

/** 위쪽 바의 제목과 버튼. 톱니는 연결·플레이리스트 화면에서만, 옮기는 중에는 뒤로 가기도 없다. */
export function screenBar(screen: Screen, detail: Detail | undefined, n: { review: number; notFound: number; tracks: number }): { title: string; back: boolean; gear: boolean } {
  switch (screen) {
    case "connect":
      return { title: "PLI", back: false, gear: true };
    case "playlists":
      return { title: "옮길 플레이리스트", back: false, gear: true };
    case "method":
      return { title: "옮기는 방법", back: true, gear: false };
    case "preview":
      return { title: "찾아본 결과", back: true, gear: false };
    case "import":
      return { title: "가져온 목록 검사", back: true, gear: false };
    case "run":
      return { title: "옮기는 중", back: false, gear: false };
    case "stopped":
      return { title: "PLI", back: false, gear: false };
    case "result":
      return { title: "결과", back: false, gear: false };
    case "settings":
      return { title: "설정", back: true, gear: false };
    case "detail": {
      const titles: Record<Detail, string> = {
        review: `확인 필요 ${n.review}곡`,
        not_found: `음원 못 찾음 ${n.notFound}곡`,
        all: `전체 목록 ${n.tracks}곡`,
        extras: "남는 영상",
        "import-missing": "빠지거나 음원이 아닌 곡",
        "import-extras": "남는 영상",
      };
      return { title: detail ? titles[detail] : "자세히", back: true, gear: false };
    }
  }
}
