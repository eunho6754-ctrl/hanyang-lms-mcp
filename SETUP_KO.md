# 한양대학교 LMS 개인 연결 프로그램

v1.4.0은 LearningX 자료실 자동 인증과 다운로드·본문/이미지 읽기를 제공합니다. 2026-09-29 실제 Cloudflare 연결 도구로 자료 6개 조회 및 DOCX 본문 추출을 확인했습니다. 기존 `CANVAS_TOKEN`을 사용하며 쿠키를 수동으로 복사하지 않습니다. 현재 사용법과 검증 결과는 [AUTOMATIC_AUTH_KO.md](AUTOMATIC_AUTH_KO.md)를 참고하세요. 기존 Canvas 파일 API의 학교 접근 제한과 LearningX 자료실은 별개입니다.

## 이번 버전의 범위

- 본인 활성 수강 과목 목록과 학기 정보
- 과목 공지: 기본 최근 30일, 기간 지정 가능
- 과제 내용, 마감, 제출 가능 기한과 한국 시간 표시
- 본인 과제 제출 상태 조회
- 다음 페이지 존재 여부 표시
- OAuth 로그인, PKCE, 학교 조회 도구 13개와 개인 Worker 변경 기준 저장 도구 1개
- 퀴즈·시험 등록 정보, 모듈·학습 항목 목록, 자료 목록과 수업 페이지 본문
- 본인에게 게시된 점수·피드백, LMS 등록 일정 및 과제·공지 변경 비교

온라인 강의 시청 진도·미수강·출결은 아직 지원하지 않습니다. LearningX의 실제 학생용 응답을 별도로 확인해야 합니다. 과제 데이터만으로 출결을 추정하지 않습니다. 이 버전에는 정기 실행이나 알림 전송 기능이 없습니다. '상시'는 PC를 꺼도 서버에 요청할 수 있다는 뜻이며, 실시간 지속 감시를 뜻하지 않습니다.

## 구성

학교 LMS → 네 Cloudflare Worker → 인증된 ChatGPT 연결

학교 데이터는 `https://learning.hanyang.ac.kr`에서 GET 방식으로만 조회합니다. 서버가 보유한 학교 토큰으로 접근하므로 개인용 서버이며, 다른 사람에게 연결 비밀번호를 공유하면 안 됩니다. 학교 토큰 자체는 학교에서 허용한 더 넓은 권한을 가질 수 있지만 이 프로그램에는 제출·수정 도구가 없습니다.

Cloudflare의 무료 Workers/KV 범위에서 먼저 시험할 수 있습니다. 무료 한도는 요청량 외에 CPU 시간도 포함합니다. 실제 배포 후 무료 한도 내 동작 여부를 확인해야 하며, 유료 요금제로 자동 변경하는 절차는 포함하지 않았습니다.

## 1. Cloudflare 계정과 Worker 준비

1. https://dash.cloudflare.com/ 에서 본인 계정으로 로그인합니다. 계정이 없으면 가입합니다.
2. **Workers & Pages**로 이동합니다.
3. **Create application**을 누릅니다. 빈 Worker나 Hello World 선택지가 있으면 선택하고 이름을 `hanyang-lms-reader`로 정합니다.
4. 해당 선택지가 없고 Git 연결 화면만 보이면, 그 화면에서 멈추고 안내자에게 캡처를 보여주세요. 실제 UI에 맞춰 Git 배포 또는 아래 CLI 경로로 진행합니다.
5. 생성된 Worker의 `https://….workers.dev` 주소를 확인합니다. 이 주소 자체는 비밀이 아닙니다.

별도 도메인 구매는 필요하지 않습니다. 이 설정에서는 웹페이지 꾸미기나 유료 플랜 가입도 필요하지 않습니다.

## 2. 로그인 상태를 보관할 KV 만들기

Cloudflare의 **Storage & databases → Workers KV**에서 namespace를 하나 만듭니다. 이름은 `hanyang-lms-oauth`로 정합니다. 메뉴 이름은 UI 버전에 따라 다를 수 있습니다.

Worker 화면의 **Bindings → Add binding → KV namespace**에서 다음과 같이 연결합니다.

| 항목 | 값 |
|---|---|
| Variable name | `OAUTH_KV` |
| KV namespace | 방금 만든 `hanyang-lms-oauth` |

KV에는 OAuth 연결과 인증 상태가 저장됩니다. 과제 내용과 학교 API 토큰을 직접 넣지 않습니다.

## 3. 코드와 실행 설정 넣기

1. Worker의 **Settings → Runtime**에서 compatibility date를 `2026-08-04`로, compatibility flag를 `nodejs_compat` 하나로 설정합니다. v1.0.1부터 `global_fetch_strictly_public`은 필요하지 않습니다. 반드시 이 수정본의 `dist/worker.js`를 사용하세요.
2. Worker의 **Edit code**에서 기본 코드 전체를 지웁니다.
3. 압축 파일의 `dist/worker.js`를 메모장 등으로 열고 전체 내용을 복사하여 붙여 넣습니다. 이 파일은 필요한 라이브러리를 포함한 배포용 코드입니다. `src/worker.js`를 대신 붙여 넣지 마세요.
4. **Deploy**로 반영합니다. 비밀값 설정 전에는 '설정이 필요합니다' 화면이 정상입니다.
5. 요청 로그(Observability)는 끈 상태로 시작합니다. 학교 응답과 인증값을 로그에 기록하는 코드는 없습니다.

편집기가 큰 파일을 받아들이지 않으면 아래 CLI 경로를 사용합니다.

## 4. 비밀값 입력

Worker의 **Settings → Variables and Secrets → Add**에서 다음 세 항목을 설정합니다.

| 이름 | 종류 | 입력할 값 |
|---|---|---|
| `PUBLIC_URL` | Text | 이 Worker의 전체 HTTPS 주소. 맨 끝 `/`와 `/mcp`는 제외 |
| `CANVAS_TOKEN` | Secret | 한양 LMS에서 발급한 새 액세스 토큰 |
| `OWNER_PASSWORD` | Secret | 비밀번호 관리자로 만든 32자 이상 256자 이하 무작위 연결 비밀번호 |

학교 토큰 생성: LMS 계정 → 설정 → 승인된 통합 → 새 액세스 토큰. 목적은 `개인 LMS 공지·과제 조회`로 입력하고, 우선 한 달 정도 후를 만료일로 정하세요. 학교 화면이 허용하는 날짜를 선택합니다. 토큰은 **CANVAS_TOKEN Secret 입력란에 직접** 붙여 넣습니다. 소스 코드, 채팅, 캡처, Git 저장소에 넣지 않습니다.

OWNER_PASSWORD는 학교 비밀번호와 다른 값입니다. 비밀번호 관리자에 보관하고 나중에 연결 로그인 화면에서 사용합니다. 화면에 표시된 토큰·비밀번호는 캡처하지 마세요.

변경 내용을 저장하고 Deploy합니다. Worker 기본 주소를 열어 **'한양 LMS 연결 서버'**가 보이면 기본 설정은 준비된 것입니다. 이것만으로 학교 토큰의 유효성이 검증된 것은 아닙니다.

## 5. ChatGPT에 연결

현재 사용자 화면에서 확인한 진입점은 플러그인 디렉터리의 **추가** 버튼입니다. 이미 등록된 연결이 있으면 코드 교체 후 그 연결에서 인증을 다시 시작합니다.

1. https://chatgpt.com/plugins 에서 추가 버튼을 선택합니다.
2. 이름은 `한양 LMS`, 설명은 `개인 공지·과제·제출 상태 조회`로 입력합니다.
3. MCP 주소는 `https://본인-Worker-주소/mcp`입니다.
4. 인증 방법은 **OAuth**입니다. 동적 등록(DCR)을 사용하므로 고정 Client ID/Secret을 만들어 입력하지 않습니다. UI에서 등록 방식을 묻는 경우 DCR을 선택합니다. UI에서 인증 방식 선택지가 다르면 그 화면을 확인한 뒤 진행하세요.
5. 연결 화면에서 **접근 권한을 받을 주소가 chatgpt.com 또는 chat.openai.com인지 확인**하고 OWNER_PASSWORD를 입력한 뒤 연결 허용을 누릅니다.
6. 기존 도구 4개를 포함한 도구 16개가 발견되는지 확인합니다. 자세한 목록은 UPGRADE_KO.md에 있습니다.
7. 새 대화에서 연결을 선택하고 `한양 LMS에서 이번 학기 수강 과목 목록을 확인해줘`라고 요청합니다.

이 개인 서버는 ChatGPT의 HTTPS 콜백만 허용합니다. 추후 OpenAI가 다른 콜백 호스트를 도입한다면 공식 문서로 확인한 후 허용 목록을 수정해야 합니다. 인증을 끄거나 임의 호스트를 모두 허용하는 방식으로 해결하지 않습니다.

## 6. 실제 학교 데이터 검증

먼저 `<course_id> 과목의 과제와 내 제출 상태를 조회해줘`로 확인합니다. 과제 1의 마감이 **2026-09-21 23:59:59 한국 시간**으로 표시되는지 비교합니다.

- 학교 API 401: 학교 토큰 만료·오입력 여부 확인
- 403: 학교 API 권한 확인
- 학교 서버 리다이렉트: 토큰을 다른 주소로 전달하지 않고 중단하도록 구현됨
- 과제 없음: 정상 빈 결과일 수도 있음
- `my_submission`이 null: 미제출 확정 아님. `get_my_submission`으로 확인
- `has_more: true`: 다음 페이지를 추가 조회해야 전체 목록임
- 활성 수강 목록도 학기가 섞일 수 있으므로 term 정보 확인
- 시청 진도·출결은 별도 검증 전까지 이 연결의 결과로 답하지 않음

Cloudflare 배포 환경에서 학교가 서버 접속을 제한하는 경우도 실제 호출로 확인해야 합니다. 사용자 브라우저 조회 성공은 서버의 토큰 인증 성공을 보장하지 않습니다.

## 연결 해제와 갱신

학교 토큰이 만료되면 새 토큰을 CANVAS_TOKEN Secret에 교체하고 Deploy합니다. OWNER_PASSWORD를 변경하고 Deploy하면 기존 연결 토큰이 거부되므로 ChatGPT에서 다시 연결해야 합니다. 사용을 중단하려면 학교에서 해당 액세스 토큰을 취소하고 Worker를 삭제하거나 비활성화하세요. 다른 모바일 앱 토큰은 건드릴 필요가 없습니다.

## 선택: CLI 배포

Node.js와 npm이 있는 PC에서 압축을 풀고 해당 폴더에서 실행합니다. 라이브러리를 재설치하지 않고 동봉된 번들을 직접 배포할 수 있습니다.

```text
npx wrangler login
npx wrangler kv namespace create OAUTH_KV
```

`wrangler.example.jsonc`를 `wrangler.jsonc`로 복사합니다. 반환된 KV namespace ID와 본인의 Worker 주소를 채웁니다. 비밀값은 파일에 넣지 않습니다.

```text
npx wrangler deploy
npx wrangler secret put CANVAS_TOKEN
npx wrangler secret put OWNER_PASSWORD
```

각 secret 명령이 요청할 때 값을 입력합니다. 값 자체를 명령어 인수에 넣지 않습니다. 이름이나 주소를 수정했다면 PUBLIC_URL도 일치시킵니다.

개발 수정과 로컬 검증에는 `npm ci`, `npm run build`, `npm test`를 사용합니다. 로컬 테스트는 실제 학교 토큰을 사용하지 않습니다.

## 참고한 공식 문서

- Canvas 과제: https://developerdocs.instructure.com/services/canvas/resources/assignments
- Canvas 제출: https://developerdocs.instructure.com/services/canvas/resources/submissions
- Canvas 공지: https://developerdocs.instructure.com/services/canvas/resources/announcements
- Cloudflare OAuth: https://github.com/cloudflare/workers-oauth-provider
- Workers 시작: https://developers.cloudflare.com/workers/get-started/dashboard/
- Workers 비밀값: https://developers.cloudflare.com/workers/configuration/secrets/
- 요금과 한도: https://developers.cloudflare.com/workers/platform/pricing/
- ChatGPT 연결: https://developers.openai.com/plugins/deploy/connect-chatgpt

업데이트: 2026-09-28. 기본 과목·과제 조회는 실제 연결로 확인됐고, v1.2.0의 파일 읽기는 배포 후 실제 학교 자료로 확인해야 합니다.


## v1.0.2 로그인 오류 수정
비밀번호 제출 후 `Invalid origin`이 나오면 v1.0.2의 `dist/worker.js`로 교체하고 Deploy하세요.
빠른 수정은 배포된 코드의 `safe.headers.set("Referrer-Policy", "no-referrer");`를 `safe.headers.set("Referrer-Policy", "same-origin");`으로 바꾸는 것입니다.
이후 이전 인증 창을 닫고 ChatGPT에서 연결을 새로 시작하세요. 기존 KV·환경 변수·학교 토큰은 그대로 사용합니다.


## v1.0.3 인증 진단
비밀번호 입력 전 연결 오류의 원인을 고정 진단 코드로 구분합니다. 실제 요청 URL, 토큰, 쿠키, 비밀번호는 표시하지 않습니다. 기존 인증 검사는 유지합니다.
새 dist/worker.js로 전체 교체하고 Deploy한 뒤 서버 기본 주소에서 버전 1.0.3을 확인하세요. ChatGPT에서 연결을 새로 시작해 실패하면 AUTH_로 시작하는 코드만 전달하세요.


## v1.0.4 ChatGPT 복귀 차단 수정
로그인 페이지의 `form-action 'self'`가 Chromium에서 승인 후 ChatGPT로 돌아가는 302 이동까지 막는 문제를 수정합니다. 허용 대상을 기존 서버 검증과 같은 `https://chatgpt.com`, `https://chat.openai.com`으로 제한해 추가했습니다. 비밀번호·Origin·동의 쿠키·PKCE 검증은 유지합니다.

1. 이 압축 파일의 `dist/worker.js`를 열어 전체 복사합니다.
2. 기존 Worker의 Edit code에서 코드 전체를 교체하고 Deploy합니다.
3. Worker 기본 주소에서 현재 배포한 버전이 표시되는지 확인합니다. (최신 배포본 1.2.0)
4. 이전 비밀번호/오류 창을 닫고 ChatGPT에서 기존 연결의 인증을 새로 시작합니다.
5. 연결 허용 버튼을 한 번 누른 후 ChatGPT로 돌아오는지 확인합니다. 오래된 인증 요청은 재사용하지 않습니다.

기존 KV 바인딩, 환경 변수, 비밀값을 그대로 사용합니다. 실제 사용자 계정의 연결 성공과 학교 조회는 배포 후 확인해야 합니다.
