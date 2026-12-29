import { describe, expect, it } from "vitest";
import { codeChallenge, randomString } from "../src/web/pkce.ts";
import { memKV } from "./web-helpers.ts";
import { KEYS, PENDING_TTL_MS, loadTokens, saveTokens, savePending, takePending, wipeAll } from "../src/web/store.ts";

describe("PKCE", () => {
  it("RFC 7636 부록 B의 값과 같다", async () => {
    expect(await codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("verifier는 길이와 문자 조건을 지키고 매번 다르다", () => {
    const a = randomString(96);
    expect(a).toMatch(/^[A-Za-z0-9._~-]{96}$/);
    expect(randomString(96)).not.toBe(a);
  });
});

describe("저장소", () => {
  it("토큰 왕복과 잘못된 JSON 무시", () => {
    const kv = memKV();
    saveTokens(kv, { accessToken: "a", refreshToken: "r", expiresAt: 5 });
    expect(loadTokens(kv)).toEqual({ accessToken: "a", refreshToken: "r", expiresAt: 5 });
    kv.setItem(KEYS.tokens, "{깨짐");
    expect(loadTokens(kv)).toBeUndefined();
  });
  it("pending은 한 번만 꺼낼 수 있다", () => {
    const kv = memKV();
    savePending(kv, { state: "s", verifier: "v", createdAt: 1 });
    expect(takePending(kv)?.state).toBe("s");
    expect(takePending(kv)).toBeUndefined();
    expect(PENDING_TTL_MS).toBe(600_000);
  });
  it("wipeAll은 sessionStorage와 localStorage의 우리 키를 지우되 남의 키는 둔다", () => {
    const s = memKV();
    const l = memKV();
    saveTokens(s, { accessToken: "a", expiresAt: 1 });
    l.setItem(KEYS.tokens, "x");
    l.setItem("other", "keep");
    wipeAll(s, l);
    expect(s.data.size).toBe(0);
    expect([...l.data.keys()]).toEqual(["other"]);
  });
});
