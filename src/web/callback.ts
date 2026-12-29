import { runCallbackPage } from "./callback-page.ts";
import { SPOTIFY_CLIENT_ID } from "./config.ts";

await runCallbackPage({
  location,
  history,
  doc: document,
  body: document.body,
  storage: () => sessionStorage,
  fetch: (input, init) => fetch(input, init),
  now: Date.now,
  clientId: SPOTIFY_CLIENT_ID,
  go: (url) => location.replace(url),
});
