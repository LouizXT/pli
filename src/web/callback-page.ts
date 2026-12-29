import { SITE_BASE, SITE_URL, isOfficialSite, spotifyRedirectUri } from "./config.ts";
import { showOfficialNotice, type DocLike, type NodeLike } from "./gate.ts";
import { completeSpotifyLogin, type AuthDeps, type CallbackEnv, type CallbackResult } from "./spotify-auth.ts";
import type { KV } from "./store.ts";

export const MESSAGES: Record<Exclude<CallbackResult, { ok: true }>["reason"], string> = {
  denied: "로그인이 취소됐어요.",
  state: "로그인 정보가 맞지 않아요. 처음부터 다시 해 주세요.",
  expired: "시간이 지났어요. 처음부터 다시 해 주세요.",
  exchange: "로그인을 마무리하지 못했어요. 잠시 뒤 다시 해 주세요.",
};

interface ElementLike {
  textContent: string | null;
  hidden: boolean | string;
  href?: string;
}

export interface CallbackPageEnv extends CallbackEnv {
  location: CallbackEnv["location"] & { origin: string };
  doc: DocLike & { getElementById(id: string): ElementLike | null };
  body: NodeLike;
  /** 공식 주소로 확인된 뒤에만 부른다(저장소를 읽지 않으려고 함수로 받는다). */
  storage: () => KV;
  fetch: AuthDeps["fetch"];
  now: () => number;
  clientId: string;
  go: (url: string) => void;
}

/** 콜백 페이지의 입구. 공식 주소가 아니면 저장소·네트워크를 건드리지 않고 주소창의 code·state만 지운다. */
export async function runCallbackPage(env: CallbackPageEnv): Promise<void> {
  if (!isOfficialSite(env.location)) {
    env.history.replaceState(null, "", env.location.pathname);
    showOfficialNotice(env.body, env.doc);
    return;
  }
  const status = env.doc.getElementById("status");
  const back = env.doc.getElementById("back");
  const home = env.doc.getElementById("home");
  if (home) home.href = SITE_BASE;
  const result = await completeSpotifyLogin(
    { clientId: env.clientId, redirectUri: spotifyRedirectUri(), storage: env.storage(), fetch: env.fetch, now: env.now },
    { location: env.location, history: env.history },
  );
  if (result.ok) {
    env.go(SITE_URL);
  } else {
    if (status) status.textContent = MESSAGES[result.reason];
    if (back) back.hidden = false;
  }
}
