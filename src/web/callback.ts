import { SPOTIFY_CLIENT_ID, spotifyRedirectUri } from "./config.ts";
import { completeSpotifyLogin, type CallbackResult } from "./spotify-auth.ts";

const MESSAGES: Record<Exclude<CallbackResult, { ok: true }>["reason"], string> = {
  denied: "로그인이 취소됐어요.",
  state: "로그인 정보가 맞지 않아요. 처음부터 다시 해 주세요.",
  expired: "시간이 지났어요. 처음부터 다시 해 주세요.",
  exchange: "로그인을 마무리하지 못했어요. 잠시 뒤 다시 해 주세요.",
};

const base = import.meta.env.BASE_URL;
const status = document.getElementById("status");
const back = document.getElementById("back");
const home = document.getElementById("home") as HTMLAnchorElement | null;
if (home) home.href = base;

const result = await completeSpotifyLogin(
  {
    clientId: SPOTIFY_CLIENT_ID,
    redirectUri: spotifyRedirectUri(location.origin, base),
    storage: sessionStorage,
    fetch: (input, init) => fetch(input, init),
    now: Date.now,
  },
  { location, history },
);

if (result.ok) {
  location.replace(base);
} else {
  if (status) status.textContent = MESSAGES[result.reason];
  if (back) back.hidden = false;
}
