import type { KV } from "../src/web/store.ts";
import type { AuthDeps } from "../src/web/spotify-auth.ts";

export function memKV(): KV & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}


export interface Call {
  url: string;
  init?: RequestInit;
}

/** 가짜 fetch. 응답은 순서대로 꺼내 쓴다. 진짜 네트워크는 쓰지 않는다. */
export function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, ...(init ? { init } : {}) });
    const r = responses.shift();
    if (!r) throw new Error(`예상하지 못한 호출: ${url}`);
    if (r instanceof Error) throw r;
    return r;
  };
  return { fn, calls };
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function makeDeps(fetchFn: AuthDeps["fetch"], now = () => 1_000_000, storage = memKV()): AuthDeps & { storage: ReturnType<typeof memKV> } {
  return { clientId: "test-client-id", redirectUri: "https://louizxt.github.io/pli/callback/spotify", storage, fetch: fetchFn, now };
}
