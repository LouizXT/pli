/**
 * 플레이리스트 커버를 받아도 되는 Spotify 이미지 서버. 공식 문서에는 목록이 없어서 공개 플레이리스트로 직접 확인한 값이다
 * (`i.scdn.co`, 커버를 안 정한 목록의 2×2 `mosaic.scdn.co`, `image-cdn-ak`·`image-cdn-fa.spotifycdn.com`).
 * 응답 해석(spotify-api.ts)과 CSP의 `img-src`(scripts/csp.ts)가 같은 값을 쓴다. 와일드카드는 쓰지 않는다.
 */
export const SPOTIFY_IMAGE_HOSTS: readonly string[] = ["i.scdn.co", "mosaic.scdn.co", "image-cdn-ak.spotifycdn.com", "image-cdn-fa.spotifycdn.com"];
