import { SPOTIFY_IMAGE_HOSTS } from "../src/web/cover-hosts.ts";

// 배포 페이지의 Content-Security-Policy. GIS 항목은 공식 문서(Google Identity Services, 클라이언트 라이브러리
// 로드 안내의 CSP 절)의 값 그대로다: script-src .../gsi/client, frame-src .../gsi/, connect-src .../gsi/, style-src .../gsi/style.
export const CSP_DIRECTIVES: Record<string, string[]> = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "https://accounts.google.com/gsi/client"],
  "style-src": ["'self'", "https://accounts.google.com/gsi/style"],
  "frame-src": ["https://accounts.google.com/gsi/"],
  "connect-src": [
    "'self'",
    "https://accounts.google.com/gsi/",
    // Spotify 토큰 교환·갱신, Web API
    "https://accounts.spotify.com",
    "https://api.spotify.com",
    // Google 토큰 철회(revoke). 공식 철회 엔드포인트.
    "https://oauth2.googleapis.com",
    // YouTube Data API v3
    "https://www.googleapis.com",
  ],
  // 플레이리스트 커버는 Spotify 이미지 서버에서 브라우저가 직접 불러온다(호스트는 src/web/cover-hosts.ts, 와일드카드 없음).
  "img-src": ["'self'", "data:", ...SPOTIFY_IMAGE_HOSTS.map((h) => `https://${h}`)],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
};

export const CSP = Object.entries(CSP_DIRECTIVES)
  .map(([k, v]) => `${k} ${v.join(" ")}`)
  .join("; ");
