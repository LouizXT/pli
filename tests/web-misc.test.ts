import { describe, expect, it } from "vitest";
import { isInAppBrowser } from "../src/web/browser.ts";
import { GOOGLE_SCOPE } from "../src/web/config.ts";
import { CSP, CSP_DIRECTIVES } from "../scripts/csp.ts";
import { SPOTIFY_IMAGE_HOSTS } from "../src/web/cover-hosts.ts";
import { createGoogleSession, loadGoogleScript, type GisLike, type GisTokenResponse } from "../src/web/google.ts";
import { estimateDays, sanitizeSelection, toView, toViews, totalSongs } from "../src/web/playlists.ts";
import { nextPacificMidnight } from "../src/web/quota.ts";
import { FORBIDDEN_NAMES, findLeaks, parseEnvSecrets, parseTokenSecrets } from "../scripts/check-dist.ts";

describe("남의 플리", () => {
  const list = [
    { id: "a", name: "내 목록", ownerId: "me", total: 10 },
    { id: "b", name: "남의 목록", ownerId: "other", total: 5 },
    { id: "c", name: "공식 목록", ownerId: "spotify", total: 50 },
    { id: "d", name: "빈 목록", ownerId: "me", total: 0 },
    { id: "e", name: "곡 수 모름", ownerId: "me" },
  ];
  const views = toViews(list, "me");
  it("내 것만 선택할 수 있고 이유를 보여 준다", () => {
    expect(views.map((v) => v.selectable)).toEqual([true, false, false, false, true]);
    expect(views[1]?.reason).toContain("내가 만든");
    expect(views[2]?.reason).toContain("Spotify가 만든");
    expect(toView({ id: "x", name: "n", ownerId: "" }, "me").selectable).toBe(false);
  });
  it("선택 집합에서 선택할 수 없는 것은 빠진다", () => {
    expect([...sanitizeSelection(new Set(["a", "b", "c", "zzz"]), views)]).toEqual(["a"]);
  });
  it("곡 수와 예상 일수", () => {
    expect(totalSongs(views, new Set(["a", "e", "b"]))).toEqual({ songs: 10, unknown: 1 });
    expect([0, 1, 100, 101, 250].map(estimateDays)).toEqual([0, 1, 1, 2, 3]);
  });
});

describe("태평양 자정", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  it("겨울(PST, UTC-8)", () => {
    expect(iso(nextPacificMidnight(Date.parse("2027-01-15T12:00:00Z")))).toBe("2027-01-16T08:00:00.000Z");
  });
  it("여름(PDT, UTC-7)", () => {
    expect(iso(nextPacificMidnight(Date.parse("2027-07-15T12:00:00Z")))).toBe("2027-07-16T07:00:00.000Z");
  });
  it("서머타임 시작일(2027-03-14) 밤 → 다음 자정은 PDT", () => {
    expect(iso(nextPacificMidnight(Date.parse("2027-03-14T12:00:00Z")))).toBe("2027-03-15T07:00:00.000Z");
    // 시작 전날 오후: 자정(3/14 00:00)은 아직 PST
    expect(iso(nextPacificMidnight(Date.parse("2027-03-13T20:00:00Z")))).toBe("2027-03-14T08:00:00.000Z");
  });
  it("서머타임 종료일(2027-11-07) 전후", () => {
    expect(iso(nextPacificMidnight(Date.parse("2027-11-06T20:00:00Z")))).toBe("2027-11-07T07:00:00.000Z");
    expect(iso(nextPacificMidnight(Date.parse("2027-11-07T12:00:00Z")))).toBe("2027-11-08T08:00:00.000Z");
  });
  it("자정 정각이면 24시간 뒤", () => {
    expect(iso(nextPacificMidnight(Date.parse("2027-01-16T08:00:00Z")))).toBe("2027-01-17T08:00:00.000Z");
  });
});

describe("Google 세션", () => {
  function fakeGis(respond: (cfg: Parameters<GisLike["initTokenClient"]>[0]) => void, granted = true) {
    const revoked: string[] = [];
    let opened = 0;
    const gis: GisLike = {
      initTokenClient: (cfg) => ({ requestAccessToken: () => (opened++, respond(cfg)) }),
      hasGrantedAllScopes: (_r: GisTokenResponse, ...s: string[]) => granted && s.includes(GOOGLE_SCOPE),
      revoke: (t, done) => (revoked.push(t), done()),
    };
    return { gis, revoked, opened: () => opened };
  }

  it("Client ID가 없으면 팝업을 열지 않고 '준비 중' 사유를 준다", async () => {
    const f = fakeGis(() => {});
    const s = createGoogleSession({ clientId: "", gis: f.gis });
    expect(await s.request()).toEqual({ ok: false, reason: "no-client-id" });
    expect(f.opened()).toBe(0);
  });

  it("스크립트가 없으면 not-ready", async () => {
    expect(await createGoogleSession({ clientId: "id", gis: undefined }).request()).toEqual({ ok: false, reason: "not-ready" });
  });

  it("허용되면 연결되고, 해제하면 토큰을 철회한다", async () => {
    let t = 0;
    const f = fakeGis((c) => c.callback({ access_token: "g-tok", expires_in: 3599, scope: GOOGLE_SCOPE }));
    const s = createGoogleSession({ clientId: "id", gis: f.gis, now: () => t });
    expect(await s.request()).toEqual({ ok: true });
    expect(s.connected()).toBe(true);
    t += 3600 * 1000;
    expect(s.connected()).toBe(false);
    t = 0;
    expect(await s.disconnect()).toBe(true);
    expect(f.revoked).toEqual(["g-tok"]);
    expect(s.connected()).toBe(false);
  });

  it("scope가 빠지면 거부하고 받은 토큰을 철회한다", async () => {
    const f = fakeGis((c) => c.callback({ access_token: "g-tok", scope: "openid" }), false);
    const s = createGoogleSession({ clientId: "id", gis: f.gis });
    expect(await s.request()).toEqual({ ok: false, reason: "scope" });
    expect(s.connected()).toBe(false);
    expect(f.revoked).toEqual(["g-tok"]);
  });

  it("거부·팝업 닫힘·팝업 차단을 구분한다", async () => {
    const mk = (fn: (c: Parameters<GisLike["initTokenClient"]>[0]) => void) => createGoogleSession({ clientId: "id", gis: fakeGis(fn).gis });
    expect(await mk((c) => c.callback({ error: "access_denied" })).request()).toEqual({ ok: false, reason: "denied" });
    expect(await mk((c) => c.error_callback?.({ type: "popup_closed" })).request()).toEqual({ ok: false, reason: "closed" });
    expect(await mk((c) => c.error_callback?.({ type: "popup_failed_to_open" })).request()).toEqual({ ok: false, reason: "blocked" });
  });

  it("request는 동기로 팝업을 연다(await 이전에 requestAccessToken 호출)", () => {
    const f = fakeGis(() => {});
    const s = createGoogleSession({ clientId: "id", gis: f.gis });
    void s.request();
    expect(f.opened()).toBe(1);
  });
});

describe("앱 안 브라우저 감지", () => {
  it("카카오톡·인스타그램은 감지하고 일반 브라우저는 아니다", () => {
    expect(isInAppBrowser("Mozilla/5.0 (iPhone) AppleWebKit/605 Mobile/15E148 KAKAOTALK 10.1.0")).toBe(true);
    expect(isInAppBrowser("Mozilla/5.0 (iPhone) Mobile/15E148 Instagram 300.0")).toBe(true);
    expect(isInAppBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605 Version/18.0 Mobile/15E148 Safari/604.1")).toBe(false);
  });
});

describe("check:dist 검사기", () => {
  it("비밀 값은 찾고 공개 Client ID는 무시하며 값은 결과에 없다", () => {
    const secrets = parseEnvSecrets("SPOTIFY_CLIENT_ID=public-id-123\nSPOTIFY_CLIENT_SECRET=s3cr3t-value-xyz\nGOOGLE_CLIENT_SECRET=\n");
    expect(secrets.map((s) => s.label)).toEqual([".env SPOTIFY_CLIENT_SECRET"]);
    const bad = findLeaks([{ name: "a.js", content: Buffer.from("x s3cr3t-value-xyz y") }], secrets);
    expect(bad).toEqual([{ file: "a.js", label: ".env SPOTIFY_CLIENT_SECRET" }]);
    expect(JSON.stringify(bad)).not.toContain("s3cr3t-value-xyz");
    expect(findLeaks([{ name: "a.js", content: Buffer.from("public-id-123") }], secrets)).toEqual([]);
  });
  it("토큰 파일의 문자열 값을 모은다", () => {
    const s = parseTokenSecrets(JSON.stringify({ spotify: { access: "tok-aaaaaaaa", n: 1 }, short: "x" }));
    expect(s.map((x) => x.label)).toEqual(["tokens.json spotify.access"]);
  });
  it("금지 이름이 있으면 잡는다", () => {
    expect(FORBIDDEN_NAMES.length).toBeGreaterThan(0);
    expect(findLeaks([{ name: "b.js", content: Buffer.from("GOOGLE_CLIENT_SECRET") }], [])).toHaveLength(1);
  });
});

describe("토큰 보관 위치", () => {
  it("소스 어디서도 localStorage·IndexedDB에 쓰지 않는다(지우기 외)", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL("../src/web/", import.meta.url);
    for (const name of readdirSync(dir).filter((n) => /\.tsx?$/.test(n))) {
      const text = readFileSync(new URL(name, dir), "utf8");
      // IndexedDB는 옮기기 기록(곡 id·영상 id·상태)에만 쓴다. 토큰은 절대 넣지 않는다.
      if (name === "transfer-env.ts") {
        expect(text, name).not.toMatch(/sessionStorage|localStorage/);
        continue;
      }
      expect(text, name).not.toMatch(/indexedDB/);
      if (name === "App.tsx" || name === "store.ts") continue; // wipeAll에 localStorage를 넘기는 곳
      expect(text, name).not.toMatch(/localStorage/);
    }
  });
});

describe("GIS 스크립트 로드", () => {
  // 필요한 만큼만 흉내 낸 document
  function fakeDoc() {
    const nodes: FakeScript[] = [];
    class FakeScript extends EventTarget {
      src = "";
      async = false;
      remove() {
        const i = nodes.indexOf(this);
        if (i >= 0) nodes.splice(i, 1);
      }
    }
    const doc = {
      head: { appendChild: (n: FakeScript) => void nodes.push(n) },
      createElement: () => new FakeScript(),
      querySelectorAll: () => [...nodes],
    };
    return { doc: doc as unknown as Document, nodes };
  }

  it("실패하면 실패한 요소를 지우고, 다시 부르면 새 요소로 다시 시도한다", async () => {
    Reflect.deleteProperty(globalThis, "google");
    const { doc, nodes } = fakeDoc();
    const first = loadGoogleScript(doc);
    const el1 = nodes[0]!;
    el1.dispatchEvent(new Event("error"));
    expect(await first).toBeUndefined();
    expect(nodes).toHaveLength(0);

    const second = loadGoogleScript(doc);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).not.toBe(el1);
    const gis = {} as GisLike;
    Object.defineProperty(globalThis, "google", { value: { accounts: { oauth2: gis } }, configurable: true });
    nodes[0]!.dispatchEvent(new Event("load"));
    expect(await second).toBe(gis);
    Reflect.deleteProperty(globalThis, "google");
  });

  it("load가 왔는데 google 객체가 없으면 실패로 본다", async () => {
    Reflect.deleteProperty(globalThis, "google");
    const { doc, nodes } = fakeDoc();
    const p = loadGoogleScript(doc);
    nodes[0]!.dispatchEvent(new Event("load"));
    expect(await p).toBeUndefined();
    expect(nodes).toHaveLength(0);
  });
});

describe("CSP", () => {
  it("공식 문서의 GIS 항목을 그대로 담고 더 넓은 값은 없다", () => {
    expect(CSP_DIRECTIVES["script-src"]).toEqual(["'self'", "https://accounts.google.com/gsi/client"]);
    expect(CSP_DIRECTIVES["style-src"]).toEqual(["'self'", "https://accounts.google.com/gsi/style"]);
    expect(CSP_DIRECTIVES["frame-src"]).toEqual(["https://accounts.google.com/gsi/"]);
    expect(CSP_DIRECTIVES["connect-src"]).toContain("https://accounts.google.com/gsi/");
    expect(CSP).not.toMatch(/unsafe-|\*|https:(?!\/)|data:.*script/);
    expect(CSP_DIRECTIVES["script-src"]?.join(" ")).not.toContain("unsafe");
  });
});

describe("CSP img-src", () => {
  it("자기 자신·data: 말고는 Spotify 이미지 서버 상수와 정확히 같고 와일드카드가 없다", () => {
    const img = CSP_DIRECTIVES["img-src"] ?? [];
    expect(img.slice(0, 2)).toEqual(["'self'", "data:"]);
    expect(img.slice(2)).toEqual(SPOTIFY_IMAGE_HOSTS.map((h) => `https://${h}`));
    expect(img.join(" ")).not.toContain("*");
    expect(SPOTIFY_IMAGE_HOSTS).toHaveLength(4);
    for (const h of SPOTIFY_IMAGE_HOSTS) expect(h).toMatch(/^[a-z0-9.-]+$/);
  });
});
