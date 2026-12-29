# PLI

Spotify 플레이리스트를 YouTube Music으로 옮기는 개인 프로젝트입니다. 서버 없이 브라우저에서만 동작하는 정적 사이트(GitHub Pages)입니다.
Spotify·YouTube와 관계가 없고, 비영리 무료입니다.

- 본인이 만든 플레이리스트만 옮깁니다(Spotify 개발자 약관). 앨범 표지는 쓰지 않습니다.
- YouTube에서는 음원만 넣습니다. 자동으로 넣는 것은 YouTube가 자동 생성한 음원("Topic" 채널 또는 `licensedContent`인 채널의 아트 트랙)뿐입니다. 뮤직비디오·공연·커버·가사 영상은 넣지 않습니다. 소속사·가수가 직접 올린 공식 음원(`isOfficialAudio`)은 자동으로 넣지 않고 「확인 필요」에 「공식 업로드」로 보여 주며, 사람이 직접 고른 경우에만 들어갑니다.
- 토큰은 브라우저의 `sessionStorage`(Spotify)와 메모리(Google)에만 둡니다.
- 현재 단계: 4단계(음원 기준과 검색 방법 개선, 못 찾은 곡에 링크로 넣기). 「먼저 10곡만 찾아보기」는 YouTube에 아무것도 쓰지 않습니다. 「옮기기」는 확인을 받은 뒤 내 계정에 **비공개** 플레이리스트를 만듭니다.
- 음원 찾기(3단계): 같은 곡도 Spotify 언어에 따라 이름이 달라서, 플레이리스트를 `Accept-Language` en·ko·ja로도 읽어 이름을 별칭으로 합칩니다(메모리에서만 쓰고 저장하지 않습니다. 한 언어가 실패해도 나머지로 계속합니다). 제목·가수·앨범은 별칭 중 하나라도 같으면 같은 것으로 봅니다. 제목·가수·한정어가 같고 길이 차가 2초 이하면 앨범이 달라도 확정합니다(라이브·리믹스 앨범은 버전 표기로 탈락). 첫 검색은 곡의 언어(ISRC 앞 두 글자, 없으면 제목 글자)로 하고, 못 찾은 곡은 모든 곡을 한 번씩 찾은 뒤 다른 언어 이름(없으면 ISRC)으로 한 번 더 찾습니다. 찾은 가수 "- Topic" 채널의 업로드 목록(검색 한도를 쓰지 않음)도 씁니다. **어떤 방법으로 찾아도 후보는 같은 음원 검사(`isArtTrack`)와 넣기 직전 검사(`addAudio`)를 거칩니다.**
- 음원 찾기(4단계): 진단에서 검색 후보 대부분이 음원이 아니어서, 첫 검색어를 `제목 가수 topic`으로 바꿨습니다. 곡마다 검색(채널 찾기 포함)은 최대 3번이고 순서는 ① `search_topic` ② 가수 "- Topic" 채널 안 검색(`search_channel`) ③ 채널을 모르면 가수 채널 찾기(`artist_channel`, 가수마다 한 번, 이름이 `가수 - Topic`과 똑같은 채널만 기억하고 바로 업로드 목록에서 고름) ④ 다른 언어 이름 + topic(`search_alias`) ⑤ topic 없는 예전 검색어(`search`) ⑥ ISRC(`search_isrc`)입니다. 모든 곡을 한 번씩 찾은 뒤 못 찾은 곡만 다음 차례를 돌고, 앞 차례를 한도로 못 끝냈으면 다음 차례로 넘어가지 않습니다. 진단 정보에는 방법별 시도·찾은 수·후보 수·음원 후보 수와 규칙 버전이 들어갑니다(곡 정보는 없음).
- 못 찾은 곡은 「음원 못 찾음」으로 보여 줍니다(앱이 찾지 못했을 뿐 유튜브 뮤직에는 있을 수 있습니다. 뮤직비디오나 다른 영상으로 대신하지 않습니다). 곡마다 「유튜브 뮤직에서 찾기」 링크와 링크 붙여넣기 칸이 있고, 붙여넣은 링크도 넣기 직전에 `addAudio`가 다시 확인합니다(아트 트랙이거나, 직접 고른 공식 업로드일 때만 넣음). 직접 확인해 넣은 공식 업로드는 다른 플레이리스트에서 자동으로 넣지 않도록 「확인 필요」 후보로만 저장합니다.
- 앱을 닫으면 멈춥니다. 다시 열어 「이어서 옮기기」를 누르면 이어서 합니다. 하루 한도(검색 100회, 그 밖의 호출 10,000단위)는 이 사이트를 쓰는 모두가 나눠 씁니다.
- 이 기기(IndexedDB)에는 Spotify 플레이리스트·곡 id, YouTube 영상·플레이리스트·채널 id, 곡별 상태, 시각만 저장합니다. 제목·가수·앨범·이메일·토큰은 저장하지 않습니다. 작업이 끝나거나 「이 기기의 데이터 모두 삭제」를 누르면 지웁니다(곡 id→판정 결과만 30일, 음원 못 찾음은 7일 보관. 판정 규칙이 바뀌면 `RULES_VERSION`을 올려 옛 결과를 쓰지 않고, 옛 규칙으로 끝난 "음원 못 찾음"·"확인 필요" 곡은 이어서 할 때 다시 찾습니다). 곡 상태 `retry`(더 찾을 방법이 남음)와 곡 기록의 `tried`(이미 쓴 검색 방법의 이름)·`confirmed`(사람이 직접 골랐는지), 작업의 `rules`(규칙 버전)는 이름·값뿐이라 저장소 구조는 그대로(DB 버전 2)입니다. 곡 기록에는 제목·가수가 들어가지 않습니다. ISRC와 별칭은 저장하지 않습니다.
- YouTube API 서비스를 씁니다: [YouTube 서비스 약관](https://www.youtube.com/t/terms)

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
- `src/transfer/` 옮기기 엔진(React와 분리, fetch·시계·저장소를 주입받음). 곡을 넣는 함수는 `add-audio.ts`의 `addAudio` 하나뿐이고, 넣기 직전에 `videos.list`를 새로 읽어 음원(아트 트랙) 검사를 통과해야만 넣습니다(사람이 직접 고른 공식 업로드만 예외).
- `src/core/` 음원 판정과 곡 매칭(순수 함수). `scripts/probe/`는 로컬 실측 도구입니다.
- `scripts/check-dist.ts` 빌드 결과 검사.
