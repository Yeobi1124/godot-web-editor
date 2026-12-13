# 클라우드 버전 설정 (Cloudflare Worker + GitHub App)

웹 에디터를 Cloudflare Worker 한 곳에서 제공한다. 사용자는 **"GitHub로 로그인"만** 하면 된다.
- 토큰 붙여 넣기, 서버 주소 입력이 없다.
- GitHub 토큰은 Worker에만 보관되고 브라우저에는 저장되지 않는다.

> 포함된 것: 웹 에디터, GitHub 로그인, GitHub 동기화, **MCP(Claude 연결)**와 열린 에디터 실시간 조종.
> **테스트 실행기**(테스트 실행, 스크립트 오류 검사)도 포함. 게임 화면 캡처는 아직 없음.
> 예전 구조(GitHub Pages 에디터 + 토큰 입력, Paperspace의 MCP 중계 서버와 헤드리스 에디터)는 모두 이 구조로 대체되어 삭제했다.

## 구조
```
브라우저 ──(같은 주소, 세션 쿠키)──> Cloudflare Worker (worker/)
  /                  웹 에디터 정적 파일 (dist-worker/, COOP/COEP 헤더 포함)
  /engine/*.wasm     엔진 조각 4개 (정적 파일 25MiB 제한 때문에 나눔). 서비스 워커가 동시에 받아 이어 붙인다.
                     미러(GitHub Pages)가 있으면 그쪽에서 먼저 받는다. /godot.editor.wasm(Worker가 이어 붙임)은 예비 경로
  /auth/*            GitHub App 사용자 로그인 (OAuth)
  /api/me, /api/repos 로그인 사용자, 앱이 설치된 저장소 목록
  /gh/*              GitHub API 대리 호출 (에디터가 쓰는 경로만 허용, 사용자 토큰을 붙임)
  /mcp               MCP 엔드포인트 (Claude가 호출)
  /oauth/*, /.well-known/oauth-*  Claude 연결용 로그인 (OAuth 2.1, 동적 등록, PKCE) → GitHub 로그인
  /live              웹 에디터 탭의 WebSocket (로그인 쿠키)
Session Durable Object  사용자 토큰 보관, 만료 전 자동 갱신 (브라우저 로그인 1개, Claude 연결 1개마다)
Hub Durable Object      사용자별. 열린 에디터 탭을 들고 Claude의 도구 호출을 전달
```

Claude의 도구 호출은 이렇게 처리된다.
1. 그 사용자의 웹 에디터 탭이 열려 있으면 탭으로 보낸다. 변경이 에디터에 바로 보이고, 에디터 자동 저장이 커밋한다.
2. 탭이 없으면(휴대폰 등) 파일 도구는 GitHub에 바로 커밋한다.
3. 스크린샷, 게임 실행처럼 에디터가 꼭 필요한 도구는 "에디터를 여세요"라고 안내한다.

어느 경우든 커밋 작성자는 로그인한 사용자 본인이다.

- 커밋 작성자는 로그인한 사용자 본인이다.
- 저장소 접근 범위는 "사용자의 권한 ∩ 앱이 설치된 저장소"이고, GitHub가 직접 검사한다.
- 비용: Cloudflare 무료 플랜으로 충분하다 (하루 10만 요청). 한도를 넘으면 요청이 거절될 뿐 요금이 청구되지 않는다.

## 처음 한 번 설정

### 1. Cloudflare
1. https://dash.cloudflare.com 에서 가입한다.
2. **Workers & Pages**를 한 번 열어 `workers.dev` 하위 도메인을 정한다. 예: `yeobi`
3. 오른쪽에 보이는 **Account ID**를 복사한다.
4. My Profile → API Tokens → **Create Token** → 템플릿 **Edit Cloudflare Workers**로 토큰을 만든다.

### 2. godot-web-editor 저장소에 Cloudflare 값 넣기
Settings → Secrets and variables → Actions → **Secrets**
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

이 상태로 Actions → **클라우드 Worker** → Run workflow(main)를 실행하면 첫 배포가 된다.
- 주소: `https://godotweb.<하위도메인>.workers.dev` (Worker 이름은 `worker/wrangler.toml`의 `name`)
- 아직 로그인은 되지 않는다. 다음 단계에서 GitHub App을 만들면 된다.

### 3. GitHub App 만들기
GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**

| 항목 | 값 |
|---|---|
| GitHub App name | 원하는 이름 (예: `yeobi-godot-editor`). 주소에 쓰이는 이름이 **slug** |
| Homepage URL | Worker 주소 |
| Callback URL | `Worker주소/auth/callback` |
| Expire user authorization tokens | **켬** (8시간 토큰 + 자동 갱신) |
| Request user authorization (OAuth) during installation | **켬** (설치하면서 바로 로그인) |
| Webhook → Active | **끔** (이번 단계에서는 쓰지 않음) |
| Repository permissions → Contents | **Read and write** |
| Repository permissions → Metadata | Read-only (자동) |
| Where can this GitHub App be installed? | Only on this account (나만 쓸 때) |

만든 뒤 앱 화면에서 아래를 확인한다.
- 위쪽에 "You must generate a private key in order to install your GitHub App" 띠가 보이면 **Generate a private key**로 비공개 키(.pem)를 먼저 만든다.
  이 키가 있어야 앱을 설치할 수 있다. 내려받은 파일은 안전하게 보관한다(이번 단계에서는 쓰지 않음, MCP 단계에서 사용).
- **Client ID**를 복사한다.
- **Generate a new client secret**을 눌러 비밀값을 만든다. 한 번만 보이므로 바로 복사한다.

### 4. 앱 값 넣고 다시 배포
godot-web-editor → Settings → Secrets and variables → Actions
- **Secrets:** `GH_APP_CLIENT_SECRET` = client secret
- **Variables:** `GH_APP_CLIENT_ID` = Client ID, `GH_APP_SLUG` = 앱 slug

(GitHub는 `GITHUB_`로 시작하는 이름을 허용하지 않아서 `GH_APP_` 접두사를 쓴다.)

그다음 Actions → **클라우드 Worker** → Run workflow를 실행한다. 이후에는 main에 push할 때마다 자동으로 배포된다.

### 5. 앱 설치
- 앱 화면 → **Install App** → 내 계정 → 쓸 저장소를 고른다 ("All repositories"도 가능).
- 나중에 저장소를 추가하려면 에디터의 프로젝트 선택 화면에 있는 "GitHub에서 앱에 저장소 추가/변경" 링크를 쓴다.

### 6. (권장) 엔진 파일 미러: GitHub Pages
Godot 엔진 파일(약 100MB)은 한국에서 Cloudflare 무료 플랜으로 받으면 느릴 수 있다. 그래서 엔진 조각만 이 저장소의 GitHub Pages에도 올려 두고, 브라우저가 그곳에서 먼저 받게 한다.
- 이 저장소 Settings → **Pages** → Source: **GitHub Actions**
- main에 push하면 "클라우드 Worker" 워크플로의 `engine-mirror` 작업이 `https://<사용자>.github.io/<저장소>/engine/<엔진해시>/`에 조각을 올린다.
- Worker 배포 때 그 주소가 엔진 목록(`wasm-manifest.json`)에 들어간다.
- 미러가 꺼져 있거나 실패하면 브라우저는 자동으로 Worker의 조각을 받는다.
- Pages가 꺼져 있으면 `engine-mirror` 작업만 실패하고, Worker 배포는 그대로 진행된다.

## 사용
1. Worker 주소를 연다. 데스크톱 Chrome이나 Edge를 쓴다.
2. **GitHub로 로그인**을 누른다.
3. 프로젝트를 고른다. 마지막에 연 프로젝트는 다음부터 바로 열린다.
4. 다른 프로젝트로 바꾸려면 설정 → **다른 저장소 연결**을 누른다.

## Claude 연결 (MCP)
서버 쪽 추가 설정은 없다. GitHub App의 Callback URL(`/auth/callback`)을 그대로 쓴다.

**claude.ai (웹, 데스크톱, 휴대폰 앱)**
1. claude.ai → 설정 → **커넥터** → **커스텀 커넥터 추가**
2. 주소: `https://godotweb.<하위도메인>.workers.dev/mcp`
3. **연결**을 누르면 승인 화면이 나온다. **허용** → GitHub 로그인(이미 로그인했으면 바로 넘어감) → 연결 완료.
4. 대화에서 "godot-test에 ... 만들어 줘"처럼 요청한다. 대상 프로젝트는 열린 에디터, 없으면 마지막으로 연 프로젝트다. `project` 인자나 `list_projects`로 바꿀 수 있다.

**Claude Code**
```bash
claude mcp add --transport http godot https://godotweb.<하위도메인>.workers.dev/mcp
```
그다음 Claude Code에서 `/mcp` → godot → 인증을 고르면 브라우저에서 같은 승인 화면이 열린다.

연결은 30일 동안 쓰지 않으면 만료된다(쓰는 동안은 자동 갱신). 만료되거나 GitHub 로그인이 끝나면 커넥터를 다시 연결한다.

## 테스트 실행기 (run_tests, check_scripts, export_web)
Claude가 MCP 도구로 테스트를 돌리고 스크립트 오류를 검사하고, 웹 빌드를 만든다.
- **`run_tests`**: `tests/test_*.gd`의 `test_` 함수를 실행한다. 함수는 assert 도우미 `t`를 받는다.
- **`check_scripts`**: 모든 `.gd`를 다시 읽어 파싱 오류를 파일·줄로 알려 준다.
- **`export_web`**: Web(HTML5)으로 내보내 zip 다운로드 링크를 준다. 항상 Actions에서 돈다(에디터 설정의 "웹 빌드 받기" 버튼도 같음).
  - 내보내기 템플릿은 공식 릴리스의 SHA512로 확인한 뒤 웹용만 꺼내 캐시한다.
  - `export_presets.cfg`에 Web 프리셋이 없으면 싱글스레드 기본 프리셋을 쓴다 (`scripts/runner/web_export.py`).
  - 결과는 실행기 저장소의 아티팩트(`web-build`, 2일 보관)로 남는다. 다운로드 링크(`/download/<request_id>`)는 서명과 만료(24시간)가 있고, Worker가 아티팩트 zip 주소로 넘겨 준다.
- `request_id`에는 시작한 사용자의 서명이 들어 있다. 다른 사용자는 그 id로 결과를 받을 수 없다.

```gdscript
# tests/test_player.gd
extends RefCounted

func test_jump(t):
	t.eq(1 + 1, 2, "덧셈")
	t.ok(true, "조건")
```

어디서 실행되는지:
| 상황 | 실행 위치 | 걸리는 시간 |
|---|---|---|
| 그 프로젝트의 웹 에디터가 열려 있음 | 그 브라우저 안의 Godot | 몇 초 |
| 열려 있지 않음 (휴대폰 등) | **비공개 실행기 저장소**의 GitHub Actions | 1~2분 |

- 실행 로직은 `web/addon/web_editor_bridge/runner/`에 있고, 양쪽이 같은 코드를 쓴다.
- 브리지 애드온과 함께 게임 저장소에 자동으로 설치된다.
- Actions가 100초 안에 끝나지 않으면 `request_id`를 돌려주고, Claude가 그 id로 다시 호출해 결과를 받는다.

**Actions 경로 설정 (처음 한 번)**

실행 기록에는 사용자의 저장소 이름, 테스트 이름, 출력, 오류 내용이 남는다. 그래서 공개 저장소가 아닌 **비공개 실행기 저장소**에서 실행한다.
실제 로직은 이 저장소의 재사용 워크플로(`.github/workflows/godot-runner.yml`)에 있고, 비공개 저장소에는 그것을 부르는 파일 하나만 둔다.

1. GitHub에서 **비공개** 저장소를 만든다. 예: `godot-web-editor-runner`
2. 그 저장소에 [`runner-template/godot-runner.yml`](../runner-template/godot-runner.yml)을 `.github/workflows/godot-runner.yml`로 넣는다. 파일 이름은 바꾸지 않는다. 이 템플릿이 바뀌면(예: 실행 종류 추가) 실행기 저장소의 파일도 같이 바꾼다.
3. GitHub App 설정 → Permissions → Repository permissions → **Actions: Read and write** → Save. 설치 화면에 뜨는 권한 변경 요청을 **승인**한다.
4. 앱 설치 대상에 **비공개 실행기 저장소**를 추가한다.
5. **비공개 실행기 저장소**의 Settings → Secrets and variables → Actions
   - Variables: `GH_APP_ID` = 앱 화면의 App ID
   - Secrets: `GH_APP_PRIVATE_KEY` = 앱의 비공개 키(.pem) 파일 내용 전체
6. **이 저장소(godot-web-editor)**의 Settings → Secrets and variables → Actions → Variables: `RUNNER_REPO` = `소유자/godot-web-editor-runner`
7. 다시 배포한다 (main에 push하거나 "클라우드 Worker" 워크플로를 실행).

`RUNNER_REPO`가 비어 있으면 Actions 경로는 꺼지고, 에디터를 열어 둔 브라우저에서만 실행된다.

보안 메모
- Worker가 Actions를 실행할 때 쓰는 토큰은 **실행기 저장소만, actions 권한만** 가진 1시간짜리 앱 토큰이다.
- 실행 기록·로그·캐시는 비공개 실행기 저장소에만 남는다. 저장소 주인은 볼 수 있으므로, 다른 사용자에게 이 점을 알린다.
- 여러 사용자의 실행이 같은 캐시를 쓴다. Godot 바이너리는 사용자 코드가 돌기 전에만 캐시에 저장하고 매번 체크섬을 확인한다. import 캐시는 저장소마다 이름(해시)이 달라 섞이지 않는다.
- 워크플로가 게임 저장소를 받을 때 쓰는 토큰은 **그 게임 저장소만, contents:read**다.
- 사용자 GitHub 토큰은 Actions로 넘어가지 않는다.
- 입력값(저장소, SHA, 필터)은 워크플로에서 형식을 검사한다.

## 실시간 플레이 (play_link)
에디터 없이 게임만 띄우고, 저장소의 텍스트 파일 변경을 게임 안에서 바로 덮어쓰는 기능이다. 사용법은 [사용자 매뉴얼 9장](USER-GUIDE.md#9-실시간-플레이-사양-낮은-pc휴대폰).

```
실행기(live 모드): GweLive autoload를 넣고 스크립트·씬을 텍스트 그대로 Web 내보내기
   └ 엔진(Godot 버전마다 하나)과 게임 .pck, 파일 목록(blob SHA)을 Worker 업로드 주소로 → R2(godotweb-live)
플레이 페이지(별도 Worker godotplay, 다른 주소): R2에서 엔진·게임을 받아 실행
   └ godotweb의 /api/live/patch 로 "기본 빌드 이후 바뀐 텍스트 파일"을 받아 게임 안에서 패치 팩으로 덮어쓰고 씬 다시 시작
```

- 코드: `scripts/runner/live/`(GweLive, 빌드 스크립트), `worker/src/live.js`(업로드·변경분), `worker/src/play.js`(플레이 페이지)
- 플레이 화면은 `wss://에디터주소/live/player?t=<플레이 토큰>`으로 그 사용자의 Hub에 "player"로 붙는다 (Origin은 플레이 주소만)
  - `play_reload`, `play_logs`, `play_screenshot`은 Hub가 플레이 화면으로 보낸다
  - 웹 에디터 저장(`/gh` 브랜치 이동)과 MCP의 GitHub 쓰기(`write_files`, `delete_files`) 뒤에 Hub가 그 프로젝트의 플레이 화면에 `changed`를 보내고, 화면은 자동 적용한다
- 변경 단계: 바로 적용(.gd·.tscn·.tres 등) / 새로고침(class_name 변경, 전역 클래스 목록을 다시 만들어 넣음) / 새 빌드(이미지·사운드, project.godot 등)
- 업로드 주소는 빌드 id 서명(`X-Upload-Token`)이 있어야 쓸 수 있다. 실행기에 Cloudflare 토큰을 주지 않는다
- 플레이 링크 토큰(7일)에는 저장소·브랜치·빌드 id가 들어 있고, 변경분은 앱 설치 토큰(그 저장소만, contents:read)으로 읽는다
- 보관: 새 빌드를 시작할 때 저장소마다 최근 3개만 남기고 예전 빌드를 지운다. 또 R2 수명 규칙(`expire-old-builds`, 배포 때 자동으로 추가)이 `builds/`를 8일 뒤 지운다. 엔진(`runtime/`)은 버전마다 하나라 지우지 않는다

**설정 (처음 한 번)**
1. 배포 워크플로가 R2 버킷 `godotweb-live`를 만들고 플레이 Worker(`godotplay`)도 배포한다. Cloudflare API 토큰에 **Workers R2 Storage: Edit** 권한이 있어야 한다 ("Edit Cloudflare Workers" 템플릿에 포함).
2. 앱 권한에 **Contents: Read**가 있어야 한다 (이미 Read and write).
3. 비공개 실행기 저장소의 `.github/workflows/godot-runner.yml`을 [`runner-template/godot-runner.yml`](../runner-template/godot-runner.yml) 최신 내용으로 바꾼다 (live 선택지와 upload_url, upload_token 입력). **이 저장소의 재사용 워크플로가 main에 들어간 뒤에** 바꿔야 한다.
4. 플레이 주소는 에디터 주소의 `godotweb.`을 `godotplay.`로 바꾼 것이다. 다르면 Worker 변수 `PLAY_ORIGIN`을 넣는다.

## 로컬 개발과 테스트
```bash
scripts/build-worker.sh           # dist-worker/ 빌드 (Godot 웹 에디터 zip은 .cache/에 보관)
cd worker && npm ci
npm test                          # Worker 통합 테스트: wrangler dev + 가짜 GitHub(OAuth 포함), MCP 인가·도구·탭 중계
cd .. && node tests/e2e-cloud.mjs # 브라우저 e2e: 로그인 → 에디터 → 자동 커밋 → 토큰 갱신 → MCP로 에디터 조종 → 로그아웃
# 실시간 플레이 e2e (진짜 Godot과 웹 템플릿 필요)
GODOT_BIN=... GODOT_TEMPLATES=... node tests/e2e-live.mjs
```

`wrangler dev`를 직접 띄울 때는 아래처럼 실행한다.
```bash
wrangler dev --var GITHUB_CLIENT_ID:... --var GITHUB_CLIENT_SECRET:...
```
GitHub App의 Callback URL에 `http://localhost:8787/auth/callback`도 추가해 두어야 한다.

## 문제 해결
| 증상 | 확인할 것 |
|---|---|
| 로그인하면 "GitHub App 설정이 없습니다" | `GH_APP_CLIENT_ID`(Variables), `GH_APP_CLIENT_SECRET`(Secrets)을 넣은 뒤 다시 배포했는지 |
| GitHub에서 "redirect_uri is not associated" | 앱의 Callback URL이 `Worker주소/auth/callback`과 정확히 같은지 |
| 프로젝트 목록이 비어 있음 | 앱을 설치했는지, 그 저장소를 선택했는지. 링크로 추가한 뒤 "목록 새로고침" |
| 저장 중 "로그인이 만료되었습니다" | 다시 로그인한다. 올라가지 않은 변경은 브라우저에 남아 있다가 로그인 후 올라간다 |
| 에디터가 "내려받는 중"에서 멈춤 | 강력 새로고침(Ctrl+Shift+R). 엔진 캐시(service worker)를 다시 받는다 |
| Claude가 "웹 에디터가 열려 있어야" 라고 함 | 그 도구(스크린샷, 실행 등)는 브라우저에 에디터가 열려 있어야 한다. 상단의 MCP 배지가 초록(연결됨)인지 확인 |
| Claude 연결이 갑자기 안 됨 | claude.ai 커넥터 설정에서 연결 해제 후 다시 연결 |
| run_tests가 "GitHub Actions 실행기가 설정되지 않았습니다" | `GH_APP_ID`, `GH_APP_PRIVATE_KEY`를 넣고 다시 배포. 에디터를 열어 두면 설정 없이 브라우저에서 실행됨 |
| run_tests가 "GitHub App이 ...에 설치되어 있지 않습니다" | 앱 설치 대상에 이 저장소(실행기)와 게임 저장소가 둘 다 있는지 확인 |
| Actions 실행이 "Resource not accessible by integration" | 앱에 Actions: Read and write 권한을 주고, 설치 화면에서 권한 변경을 승인했는지 확인 |

## 보안 메모
- 세션 쿠키: `__Host-` 접두사, `HttpOnly; Secure; SameSite=Lax`. 페이지 자바스크립트에서 읽을 수 없다.
- `/gh/*`는 Git Data API 일부와 빈 저장소의 첫 파일 쓰기만 허용한다. 저장소 설정 변경, 브랜치 삭제, 다른 API는 403이다.
- 상태를 바꾸는 요청에는 `X-GWE: 1` 헤더와 같은 Origin이 필요하다 (CSRF 방지).
- Claude에게 주는 토큰은 이 서버가 발급한 것(1시간 접근 토큰 + 30일 리프레시 토큰, 회전)이고, GitHub 토큰은 넘기지 않는다. 서버에는 해시만 저장한다.
- 동적 클라이언트 등록은 Claude 콜백(`claude.ai`, `claude.com`)과 로컬 루프백 주소만 허용한다. client_id는 서버 비밀값으로 서명해서 따로 저장하지 않는다.
- Claude의 도구 호출은 **같은 GitHub 사용자**의 에디터 탭에만 전달된다.
- refresh 토큰은 한 번만 쓸 수 있다. 갱신은 세션 Durable Object 안에서 한 번에 하나만 일어나서, 동시 요청이 와도 토큰을 잃지 않는다.
