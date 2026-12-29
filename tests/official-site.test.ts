import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MESSAGES, runCallbackPage, type CallbackPageEnv } from "../src/web/callback-page.ts";
import { SITE_URL, isOfficialSite, spotifyRedirectUri } from "../src/web/config.ts";
import { bootMain, type DocLike, type NodeLike } from "../src/web/gate.ts";
import type { KV } from "../src/web/store.ts";
import { fakeFetch } from "./web-helpers.ts";

describe("isOfficialSite", () => {
  const ok = (origin: string, pathname: string) => isOfficialSite({ origin, pathname });
  it("공식 주소만 true", () => {
    expect(ok("https://louizxt.github.io", "/pli/")).toBe(true);
    expect(ok("https://louizxt.github.io", "/pli")).toBe(true);
    expect(ok("https://louizxt.github.io", "/pli/callback/spotify")).toBe(true);
  });
  it("그 밖에는 false", () => {
    expect(ok("http://louizxt.github.io", "/pli/")).toBe(false);
    expect(ok("https://louizxt.github.io:8443", "/pli/")).toBe(false);
    expect(ok("https://louizxt.github.io.example.com", "/pli/")).toBe(false);
    expect(ok("https://example.com/https://louizxt.github.io", "/pli/")).toBe(false);
    expect(ok("https://louizxt.github.io", "/plix/")).toBe(false);
    expect(ok("https://louizxt.github.io", "/")).toBe(false);
    expect(ok("http://127.0.0.1:8787", "/pli/")).toBe(false);
    expect(ok("http://localhost:5173", "/pli/")).toBe(false);
    expect(ok("null", "/pli/")).toBe(false);
  });
  it("리디렉션 주소는 고정값", () => {
    expect(spotifyRedirectUri()).toBe("https://louizxt.github.io/pli/callback/spotify");
  });
});

class FakeNode implements NodeLike {
  className = "";
  textContent: string | null = null;
  attrs: Record<string, string> = {};
  children: FakeNode[] = [];
  append(...nodes: never[]) {
    this.children.push(...(nodes as unknown as FakeNode[]));
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  replaceChildren(...nodes: never[]) {
    this.children = [...(nodes as unknown as FakeNode[])];
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}
const fakeDoc = (): DocLike => ({ createElement: () => new FakeNode() });

function expectNotice(root: FakeNode) {
  const nodes = root.all();
  expect(nodes.some((n) => n.textContent === "PLI는 공식 주소에서만 쓸 수 있어요.")).toBe(true);
  expect(nodes.some((n) => n.textContent === "아래 주소로 열어 주세요.")).toBe(true);
  const link = nodes.find((n) => n.attrs["href"]);
  expect(link?.attrs["href"]).toBe(SITE_URL);
  expect(link?.textContent).toBe(SITE_URL);
}

/** 어떤 접근이든 세면서 던지는 저장소 */
function spyKV() {
  const log: string[] = [];
  const kv: KV = {
    getItem: (k) => (log.push(`get ${k}`), null),
    setItem: (k) => void log.push(`set ${k}`),
    removeItem: (k) => void log.push(`remove ${k}`),
  };
  return { kv, log };
}

describe("main 입구", () => {
  it("비공식 주소: 안내만, start 안 부름", () => {
    for (const origin of ["http://127.0.0.1:8787", "http://localhost:5173", "https://copy.example.com", "null"]) {
      const root = new FakeNode();
      let started = 0;
      const r = bootMain({ location: { origin, pathname: "/pli/" }, root, doc: fakeDoc(), start: () => void started++ });
      expect(r).toBe(false);
      expect(started).toBe(0);
      expectNotice(root);
    }
  });
  it("공식 주소: start를 부르고 안내는 없다", () => {
    const root = new FakeNode();
    let started = 0;
    expect(bootMain({ location: { origin: "https://louizxt.github.io", pathname: "/pli/" }, root, doc: fakeDoc(), start: () => void started++ })).toBe(true);
    expect(started).toBe(1);
    expect(root.children).toHaveLength(0);
  });
});

function callbackEnv(origin: string, search: string, over: Partial<CallbackPageEnv> = {}) {
  const store = spyKV();
  const { fn, calls } = fakeFetch([new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600 }), { status: 200 })]);
  const body = new FakeNode();
  const els = { status: { textContent: "…" as string | null, hidden: false }, back: { textContent: null as string | null, hidden: true }, home: { textContent: null as string | null, hidden: false, href: "/" } };
  const replaced: string[] = [];
  const gone: string[] = [];
  let storageCalls = 0;
  const env: CallbackPageEnv = {
    location: { origin, pathname: "/pli/callback/spotify", search },
    history: { replaceState: (_d, _u, url) => void replaced.push(url ?? "") },
    doc: { createElement: () => new FakeNode(), getElementById: (id) => els[id as keyof typeof els] ?? null },
    body,
    storage: () => (storageCalls++, store.kv),
    fetch: fn,
    now: () => 1_000,
    clientId: "cid",
    go: (u) => void gone.push(u),
    ...over,
  };
  return { env, store, calls, body, els, replaced, gone, storageCalls: () => storageCalls };
}

describe("callback 입구", () => {
  it("비공식 주소: 저장소·fetch 0회, 주소창의 code 지움, 안내 표시", async () => {
    for (const origin of ["http://127.0.0.1:8787", "http://localhost:5173", "https://copy.example.com"]) {
      const t = callbackEnv(origin, "?code=SECRETCODE&state=S");
      await runCallbackPage(t.env);
      expect(t.storageCalls()).toBe(0);
      expect(t.store.log).toEqual([]);
      expect(t.calls).toHaveLength(0);
      expect(t.replaced).toEqual(["/pli/callback/spotify"]);
      expect(t.gone).toEqual([]);
      expectNotice(t.body);
    }
  });
  it("공식 주소: 지금처럼 동작(state 불일치면 메시지, 성공하면 이동)", async () => {
    const bad = callbackEnv("https://louizxt.github.io", "?code=c&state=S");
    await runCallbackPage(bad.env);
    expect(bad.replaced).toEqual(["/pli/callback/spotify"]);
    expect(bad.els.status.textContent).toBe(MESSAGES.state);
    expect(bad.els.back.hidden).toBe(false);
    expect(bad.els.home.href).toBe("/pli/");
    expect(bad.calls).toHaveLength(0);

    const data = new Map<string, string>();
    const kv: KV = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
    // 대기 중인 로그인 정보는 beginSpotifyLogin이 만든다.
    const { beginSpotifyLogin } = await import("../src/web/spotify-auth.ts");
    const url = new URL(await beginSpotifyLogin({ clientId: "cid", redirectUri: spotifyRedirectUri(), storage: kv, now: () => 1_000 }));
    const state = url.searchParams.get("state") ?? "";
    expect(url.searchParams.get("redirect_uri")).toBe("https://louizxt.github.io/pli/callback/spotify");
    const ok = callbackEnv("https://louizxt.github.io", `?code=c&state=${state}`, { storage: () => kv });
    await runCallbackPage(ok.env);
    expect(ok.calls).toHaveLength(1);
    expect(ok.gone).toEqual([SITE_URL]);
  });
});

describe("127.0.0.1·localhost 없음", () => {
  it("src와 html에 없다", () => {
    const files: string[] = ["index.html", "privacy.html", "callback/spotify.html"];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk("src");
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/127\.0\.0\.1|localhost/);
    }
  });
});
