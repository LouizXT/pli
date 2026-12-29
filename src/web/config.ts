// vite.config.ts가 빌드 때 채우는 공개 값(Client ID). 비밀 값은 없다.
declare const __SPOTIFY_CLIENT_ID__: string | undefined;
declare const __GOOGLE_CLIENT_ID__: string | undefined;

export const SPOTIFY_CLIENT_ID: string = typeof __SPOTIFY_CLIENT_ID__ === "string" ? __SPOTIFY_CLIENT_ID__ : "";
export const GOOGLE_CLIENT_ID: string = typeof __GOOGLE_CLIENT_ID__ === "string" ? __GOOGLE_CLIENT_ID__ : "";

export const SPOTIFY_SCOPES = "playlist-read-private playlist-read-collaborative";
export const GOOGLE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

/** 로컬 `http://127.0.0.1:8787/callback/spotify`, 배포 `https://<사용자>.github.io/pli/callback/spotify` */
export function spotifyRedirectUri(origin: string, baseUrl: string): string {
  return `${origin}${baseUrl}callback/spotify`;
}
