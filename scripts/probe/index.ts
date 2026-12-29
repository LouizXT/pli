import { getAccessToken, login, type Provider } from "./auth.ts";
import { runMatch } from "./match.ts";
import { runSpotify } from "./spotify.ts";
import { runTopic } from "./topic.ts";
import { runTransfer } from "./transfer.ts";
import { type Cmd, envFor, envSecrets, loadEnv, missingEnv, parseArgs, parsePlaylistId, readTokens, safeMessage, tokenSecrets } from "./util.ts";

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || !["login", "spotify", "match", "topic", "transfer"].includes(cmd)) {
    console.log("사용법: pnpm probe <login [spotify|google]|spotify|match|topic|transfer> [--playlist id] [--limit n] [--artist 이름] [--yes]");
    return;
  }
  loadEnv();
  let provider: Provider | undefined;
  if (cmd === "login") {
    const arg = positional[1];
    if (arg !== undefined && arg !== "spotify" && arg !== "google") throw new Error("login 대상은 spotify 또는 google (생략하면 둘 다)");
    provider = arg;
  }
  const missing = missingEnv(envFor(cmd as Cmd, provider));
  if (missing.length > 0) {
    console.log(`.env에 비어 있는 값: ${missing.join(", ")}`);
    return;
  }
  const f = fetch;
  if (cmd === "login") return login(f, provider ? [provider] : ["spotify", "google"]);

  const need = async (p: "spotify" | "google") => {
    const t = await getAccessToken(f, p);
    if (!t) throw new Error(`${p} 토큰이 없습니다. 먼저 'pnpm probe login'을 실행하세요`);
    return t;
  };

  if (cmd === "spotify") {
    await runSpotify({ fetch: f, token: await need("spotify"), playlist: flags.playlist, limit: flags.limit });
  } else if (cmd === "match") {
    const playlistId = flags.playlist;
    if (typeof playlistId !== "string") throw new Error("--playlist <id>가 필요합니다");
    await runMatch({ fetch: f, spotifyToken: await need("spotify"), googleToken: await need("google"), playlistId: parsePlaylistId(playlistId), limit: flags.limit });
  } else if (cmd === "topic") {
    const artist = flags.artist;
    if (typeof artist !== "string") throw new Error("--artist <이름>이 필요합니다");
    await runTopic({ fetch: f, token: await need("google"), artist });
  } else {
    await runTransfer({ fetch: f, googleToken: await need("google"), yes: flags.yes === true });
  }
}

main().catch((e: unknown) => {
  let secrets = envSecrets();
  try {
    secrets = secrets.concat(tokenSecrets(readTokens()));
  } catch {
    // 토큰 파일을 못 읽어도 오류 출력은 계속한다
  }
  console.error(`오류: ${safeMessage(e, secrets)}`);
  process.exitCode = 1;
});
