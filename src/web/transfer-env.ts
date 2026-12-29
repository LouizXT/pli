import type { EngineDeps, Progress } from "../transfer/engine.ts";
import { createIdbStore, type TransferStore } from "../transfer/store.ts";
import { YouTubeError, createYouTube, createYtHttp } from "../transfer/youtube.ts";
import type { GoogleSession } from "./google.ts";
import type { SpotifyClient } from "./spotify-api.ts";
import { createSpotifySource } from "./spotify-tracks.ts";

let storePromise: Promise<TransferStore | undefined> | undefined;

/** IndexedDB를 쓸 수 없으면(예: 일부 사생활 보호 모드) undefined. */
export function getStore(): Promise<TransferStore | undefined> {
  storePromise ??=
    typeof indexedDB === "undefined"
      ? Promise.resolve(undefined)
      : createIdbStore(indexedDB)
          .then((store) => {
            void store.purgeExpired(Date.now()).catch(() => undefined); // 만료된 판정 정리(실패해도 괜찮다)
            return store;
          })
          .catch(() => undefined);
  return storePromise;
}

/** 이 기기의 옮기기 기록을 모두 지운다. */
export async function clearTransferData(): Promise<void> {
  await (await getStore())?.clearAll();
}

export function makeEngineDeps(opts: {
  client: SpotifyClient;
  google: GoogleSession;
  store: TransferStore;
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
}): EngineDeps {
  const http = createYtHttp({
    fetch: (input, init) => fetch(input, init),
    getToken: () => {
      const t = opts.google.accessToken();
      if (!t) throw new YouTubeError("auth", 401);
      return t;
    },
  });
  return {
    spotify: createSpotifySource(opts.client),
    yt: createYouTube(http),
    http,
    store: opts.store,
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  };
}
