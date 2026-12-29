// vite.config.ts가 빌드 때 채우는 공개 값(Client ID). 비밀 값은 없다.
declare const __SPOTIFY_CLIENT_ID__: string | undefined;
declare const __GOOGLE_CLIENT_ID__: string | undefined;

export const SPOTIFY_CLIENT_ID: string = typeof __SPOTIFY_CLIENT_ID__ === "string" ? __SPOTIFY_CLIENT_ID__ : "";
export const GOOGLE_CLIENT_ID: string = typeof __GOOGLE_CLIENT_ID__ === "string" ? __GOOGLE_CLIENT_ID__ : "";

export const SPOTIFY_SCOPES = "playlist-read-private playlist-read-collaborative";
export const GOOGLE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

export const SITE_ORIGIN = "https://louizxt.github.io";
export const SITE_BASE = "/pli/";
export const SITE_URL = SITE_ORIGIN + SITE_BASE;

/** 공식 주소(`https://louizxt.github.io/pli/`)일 때만 true. 포함 비교가 아니라 정확히 맞는지 본다. */
export function isOfficialSite(loc: { origin: string; pathname: string }): boolean {
  if (loc.origin !== SITE_ORIGIN) return false;
  return loc.pathname === SITE_BASE.slice(0, -1) || loc.pathname.startsWith(SITE_BASE);
}

/** Spotify 로그인 뒤 돌아올 주소. 언제나 공식 주소다. */
export function spotifyRedirectUri(): string {
  return `${SITE_URL}callback/spotify`;
}
