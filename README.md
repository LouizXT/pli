# PLI

Spotify 플레이리스트를 YouTube Music으로 옮기는 개인 프로젝트입니다. 서버 없이 브라우저에서만 동작하는 정적 사이트(GitHub Pages)입니다.
Spotify·YouTube와 관계가 없고, 비영리 무료입니다.

- 본인이 만든 플레이리스트만 옮깁니다(Spotify 개발자 약관). 앨범 표지는 쓰지 않습니다.
- YouTube에서는 음원(자동 생성 "Topic" 영상)만 넣습니다. 뮤직비디오·공연·커버 영상은 넣지 않습니다.
- 토큰은 브라우저의 `sessionStorage`(Spotify)와 메모리(Google)에만 둡니다.
- 현재 단계: 1단계(뼈대, 로그인, 내 플레이리스트 목록). 찾기와 옮기기는 아직 없습니다.

## 로컬 실행

```sh
pnpm install
cp .env.example .env   # SPOTIFY_CLIENT_ID, GOOGLE_CLIENT_ID를 채운다
pnpm dev               # http://127.0.0.1:8787
```

- 반드시 `127.0.0.1`로 여세요(`localhost`는 Spotify가 받지 않습니다).
- 빌드에 들어가는 값은 `SPOTIFY_CLIENT_ID`, `GOOGLE_CLIENT_ID` 두 개뿐입니다. Client Secret은 이 사이트에 필요 없고, 빌드 결과에 들어가면 안 됩니다.
- Google Client ID가 비어 있으면 Google 부분은 "준비 중"으로 보이고 나머지는 동작합니다.

## 검사와 빌드

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm check:dist
pnpm preview           # 배포 빌드 미리보기: http://127.0.0.1:8788/pli/
```

`pnpm check:dist`는 `dist`에 `.env`의 비밀 값, `.probe/tokens.json`의 토큰, `client_secret` 같은 이름이 있는지 검사합니다(값은 출력하지 않음).

## 등록할 주소

| 서비스 | 항목 | 값 |
|---|---|---|
| Spotify 대시보드 | Redirect URI | `http://127.0.0.1:8787/callback/spotify` |
| Spotify 대시보드 | Redirect URI (배포) | `https://louizxt.github.io/pli/callback/spotify` |
| Google Cloud OAuth 클라이언트(웹) | 승인된 JavaScript 원본 | `http://127.0.0.1:8787`, `https://louizxt.github.io` |

Google은 토큰 팝업 방식이라 리디렉션 URI가 필요 없습니다. Google OAuth 동의 화면의 앱 상태는 "In production"으로 두세요(Testing이면 7일마다 로그인이 만료됩니다).

## 배포

`main`에 푸시하면 `.github/workflows/pages.yml`이 검사 → 빌드 → Pages 배포를 합니다.
저장소 설정에서 Pages의 소스를 "GitHub Actions"로 두고, Variables에 `SPOTIFY_CLIENT_ID`, `GOOGLE_CLIENT_ID`를 넣습니다(Secrets가 아니라 Variables).

## 구조

- `src/web/` 사이트(React). `index.html`, `privacy.html`, `callback/spotify.html`이 입구입니다.
- `src/core/` 음원 판정과 곡 매칭(순수 함수). `scripts/probe/`는 로컬 실측 도구입니다.
- `scripts/check-dist.ts` 빌드 결과 검사.
