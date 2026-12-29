# PROPOS 오류 처리와 관측성

> 목적: 현재 코드가 실패를 어떻게 표현·전파·응답·재시도·기록하는지 설명하고, 앞으로의 권장 규칙은 별도 구역에서 명확히 분리한다.  
> 대상 독자: 개발자, 운영 담당자, 보안·개인정보 검토자, 테스트 담당자  
> **운영자는 [0. 무엇을 어떤 순서로 보나](#operator-view)만 읽으면 된다.** 1절부터는 개발자용이다.  
> 읽는 순서: [1. 실패 분류](#failure-taxonomy) → [2. 현재 구현](#current-error-model) → [4. 재시도·개입](#retry-intervention) → [5. 현재 로그](#current-observability) → [7. 권장 목표](#target-model) · 할 일·정한 것·끝난 일은 [10절](#err-todo)  
> 마지막 동기화: 2026-12-06 (Asia/Seoul) — DP-11(기기 유지보수 1~4단계 `d46f420`~`5178805`, RF-59 반영), DP-12(8절 1~5번 구현: API 오류 경계·응답 code 목록·요청 번호·구조화 로그·가리기·공통 오류 타입 — 운영 반영, 관리자 화면의 남은 원문 3곳 RF-62, 예약 행에 복사된 캘린더 주소 RF-63), 검증 기준은 [doc_plan.md](doc_plan.md#validation)  
> 사실 범위: `현재 구현`과 `권장 목표·미구현`을 절대 섞지 않는다. 이 문서는 코드 변경을 수행하지 않는다.  
> 선행 문서: [runtime_interfaces_and_collaboration.md](runtime_interfaces_and_collaboration.md) · 상위 문서: [design_overview.md](design_overview.md)  
> 검색 키워드: `[ERR-]` `[CURRENT]` `[TARGET]` `[RETRY]` `[LOG]` `[PII]` `[SLACK]`

---

<a id="operator-view"></a>

## 0. 무엇을 어떤 순서로 보나 — 위층이 조용하면 거기서 끝

매번 전부 확인하지 않는다. 평소에는 **1층(Slack)만** 본다. 1층에 볼 일이 있을 때만 한 층씩 내려가고, 풀리면 거기서 멈춘다.

```mermaid
flowchart TD
  L1["<b>1층 · Slack</b><br/>오늘 볼 일이 있나?"]
  L2["<b>2층 · 대시보드</b><br/>어느 숙소, 어느 날인가?"]
  L3["<b>3층 · 그 일의 화면 하나</b><br/>무엇을 하면 되나?"]
  L4["<b>4층 · 기록</b> (개발 쪽)<br/>왜 그랬나?"]
  OK1(["끝. 아래층은 보지 않는다"])
  OK3(["끝"])

  L1 -->|"볼 일이 없다"| OK1
  L1 -->|"알림에 할 일이 적혀 있다"| L3
  L1 -->|"건수만 있다"| L2
  L1 -->|"브리핑·결산이 안 왔다"| L4
  L2 --> L3
  L3 -->|"처리됐다"| OK3
  L3 -->|"그래도 안 된다"| L4

  classDef layer fill:#eff6ff,stroke:#2563eb,color:#1e3a8a
  classDef deep fill:#f1f5f9,stroke:#64748b,color:#334155
  classDef done fill:#d1fae5,stroke:#059669,color:#065f46
  class L1,L2,L3 layer
  class L4 deep
  class OK1,OK3 done
```

### 0.1 층마다 보는 것

| 층 | 언제 보나 | 무엇을 보나 | 내려가지 않아도 되는 때 |
| --- | --- | --- | --- |
| **1층 Slack** | 매일 두 번(아침 8시대 브리핑, 밤 10시대 결산), 그리고 알림이 올 때 | 메시지가 왔는지, `⚠`·`🚨`·`🔌`·`🔧` 줄이 있는지 | 브리핑·결산이 왔고 새로 할 일이 없다 |
| **2층 대시보드** | 1층에 건수만 있고 어느 날 일인지 모를 때 | 이번달 캘린더의 지난 날짜 칸에 있는 **동그란 숫자**. 누르면 그날 문제 목록이 나온다 | 1층 알림에 숙소와 할 일이 이미 적혀 있다(대부분) |
| **3층 그 일의 화면** | 할 일을 알았을 때 | 아래 0.2 표의 화면 **하나만** | 처리됐다 |
| **4층 기록** | 화면에서 안 풀리거나, 요청 번호(`req_…`)가 보이거나, 브리핑·결산이 안 왔을 때 | 운영자가 직접 보지 않는다. 요청 번호나 "몇 시에 무엇이 안 됐다"를 개발 쪽(Claude)에 넘긴다 | — |

브리핑은 오전 9시, 결산은 밤 11시까지 안 오면 안 온 것이다. 서버의 정기 작업이나 Slack 연결이 멈췄다는 뜻이고, 이것을 따로 알려 주는 장치는 없다. 정기 작업이 멈췄으면 예약 가져오기와 청소 요청 발송도 같이 멈췄을 수 있으니, 대시보드 위쪽의 **↺**를 눌러 예약을 먼저 가져온다.

### 0.2 Slack 줄마다 바로 갈 곳

| Slack에 온 것 | 바로 갈 곳 |
| --- | --- |
| 끝에 `할 일:` 링크가 있는 알림 (청소 배정 실패, 담당자 앱, 구글 연결, `⚠ … 예약을 가져오지 못했어요`, `⚠ 서버 오류 N건` 등) | 그 링크 — [운영자 조치 안내](docs/operator-runbook.md)의 해당 절에 볼 화면과 누를 버튼이 있다 |
| `[파주201] 입실 미감지 — …`처럼 숙소 이름으로 시작하는 알림 (퇴실 지연·확인 불가·청소 미감지·사전 점검·입실 준비 실패 포함) | 문장에 적힌 할 일을 한다. 뒤의 링크는 아직 그 사건이 아니라 대시보드 첫 화면을 연다 |
| 밤 결산의 `⚠ 이상감지 N건` | 오늘 것은 숙소 상세의 **오늘 레포트**. 다음 날부터는 이번달 캘린더 그날 칸에 동그란 숫자로 남는다 |
| 아침 브리핑의 `⚠ 이상 N건`, 밤 결산의 `미해결 이상 N건` | 숙소 상세 — 지금 체류 중인 숙소에서 아직 풀리지 않은 일이다 |
| 아침 브리핑의 `🔌 구글 연결 실패 중` | 청소 › 숙소 설정 ([조치 안내](docs/operator-runbook.md#google-token)) |
| 아침 브리핑의 `🔧 …` | 대시보드 위쪽 **기기** 버튼. `기기 점검 정상`이면 볼 것이 없다 |

결산의 `이상 없음 ✓`은 그날 퇴실 지연·입실 미감지·확인 불가·청소 미감지·센서 끊김·민원·에너지 낭비가 없었다는 뜻이다. 사전 점검·입실 준비 실패·청소 미배정은 여기에 세지 않고 생긴 즉시 따로 온다.

### 0.3 1층이 조용해도 아직 모르는 것

"조용하면 끝"이 아직 맞지 않는 곳이다. 여기서 새로 만들 것은 없다 — 앞의 둘은 이미 만들어 두었고 Pi에 반영하면 없어진다. 마지막은 일부러 그렇게 두었다.

| 무슨 일이 생기면 | 지금 1층에 보이는 것 | 그동안 확인하는 법 | 언제 없어지나 |
| --- | --- | --- | --- |
| Pi나 집 인터넷이 멈춘다 | 서버가 워처에 물어 감시 멈춤 Slack 한 번(`🔧 감시 멈춤 — Pi 점검: 집 터널 연결이 끊겼어요 … · 사람이 챙길 다음 일정: …`, 조치 안내 링크)과 아침·밤 브리핑 맨 위 줄이 나온다 — Pi 반영 전에도. 묻는 때는 아침·밤 정기 작업과, 켜 두었다면 층별 확인(외부 감시 서비스가 5분마다, [기기 13절 12번](docs/device_maintenance.md#dm-q4) — 서버 쪽은 2026-12-29 켰고 UptimeRobot 등록이 남았다, [기기 12.4](docs/device_maintenance.md#todo-later))이다. 감시 서비스도 따로 메일·앱으로 알린다(PROPOS 서버가 죽었을 때도) | 층별 확인 주소를 열면 처음 끊긴 층(집 가는 길·워처·HA)이 보인다. 층별 확인을 켜기 전에는 손님이 들어오는 날 대시보드를 새로 열어 숙소 상세에 **기기상태** 칸이 있는지 본다. 없으면 집에 닿지 못한 것이다 | 층별 확인(사람이 설정, [기기 12.1](docs/device_maintenance.md#todo-now) 0-0d)을 켜면 웹·집 가는 길·워처·HA 어느 층이 멈춰도 5분 안에 안다. Cloudflare 터널 알림·외부 하트비트는 선택이다 |
| 기기 배터리가 닳거나 연결이 끊긴다 | 매일 아침 `🔧 기기 점검이 아직 시작되지 않았어요`. Pi에 점검을 반영하기 전이라 늘 나오는 줄이다 | 숙소 상세의 기기상태 | Pi 반영([기기 12.1](docs/device_maintenance.md#todo-now)) |
| 앞으로의 예약이 한꺼번에 사라져 보인다(3건 이상이면서 절반 넘게, 또는 전부) | 아무것도 오지 않는다. 취소로 처리하지 않고 넘어간다 | Airbnb 달력과 대시보드가 다른지 본다 | 일부러 이렇게 두었다 — 이유는 [청소 자동화 4절의 "한꺼번에 사라지면"](docs/cleaning-automation-design.md#mass-vanish) |

### 0.4 4층에서 찾는 순서 (개발 쪽)

| 순서 | 어디 | 얼마나 남나 | 무엇으로 찾나 |
| --- | --- | --- | --- |
| 1 | Vercel 로그 | 1시간 | 요청 번호 — 그 요청이 남긴 줄이 모두 나온다 |
| 2 | KV의 서버 오류 기록(`server_errors:recent`) | 14일, 최근 200건 | 요청 번호 → 가린 원인 한 줄 |
| 3 | DB | 계속 | 숙소·날짜·청소 일정 — 업무 상태가 실제로 어떻게 됐는지 |

각 층이 무엇을 맡는지의 자세한 기준은 [5.3](#slack-vs-log-current)에 있다.

---

<a id="failure-taxonomy"></a>

## 1. 실패를 먼저 네 종류로 구분한다

| ID | 종류 | 뜻 | 예시 | 예외와의 관계 |
| --- | --- | --- | --- | --- |
| ERR-T01 | 입력·계약 오류 | 호출자가 필수값·형식·지원 범위를 어김 | invalid period, 필수 `property_id` 누락 | 보통 400; throw 또는 검증 결과로 표현 |
| ERR-T02 | 인증·권한 오류 | 신원 없음 또는 허용 범위 밖 | 401 `AUTH_REQUIRED`, 403 `FORBIDDEN`, scope 밖 404 | 예상 가능한 HTTP 경계 실패 |
| ERR-T03 | 업무 결과·충돌 | 시스템은 정상 실행됐지만 업무 조건이 맞지 않음 | 이미 ASSIGNED, 예약 취소, 전원 거절, stale state | 반드시 프로그램 예외일 필요가 없음 |
| ERR-T04 | 기술·의존성 실패 | DB·Google·FCM·HA·Pi·네트워크·저장 실패 | 502 watcher, 503 HA, DB query error | throw·provider result·HTTP 오류로 혼재 |

`FAILED`, `CANCELLED`, `UNKNOWN`, `ESCALATED`는 이름에 실패 의미가 있어도 모두 같은 종류가 아니다.

- `cleaning_jobs.status = ESCALATED`: 사람이 처리해야 하는 **업무 상태**.
- `initial_delivery_state = FAILED`: 특정 최초 발송 시도의 **지속 상태**.
- delivery `outcome = UNKNOWN`: 외부 요청 결과를 확인할 수 없는 **불확실성 상태**.
- 예약 `CANCELLED`: 예약·청소 필요가 사라졌다는 **도메인 상태**.
- HTTP 500: 요청 처리 자체가 실패했다는 **전송 계층 결과**.

이들을 전부 `Error` 하나로 묶으면 자동 재시도와 중복 외부 효과를 안전하게 판단할 수 없다.

---

<a id="current-error-model"></a>

## 2. 현재 오류 모델 [CURRENT]

<a id="current-hierarchy"></a>

### 2.1 현재 예외 전파 하이어라키

```mermaid
flowchart BT
  Provider[외부·기술 계층\nPostgres·Google·FCM·SMS·HA·Pi]
  Infra[infrastructure·server adapter\n일반 Error 또는 결과 객체]
  Domain[domain\n입력 검증 일반 Error]
  App[application·cleaning orchestration\nthrow + 업무 result/status 혼재]
  API[api handler\ncatch·status·JSON/HTML 변환\n→ 오류 경계: code·requestId·5xx 고정 문장]
  Client[Web·Worker client\nres.ok·status·body 해석]
  UI[Toast·inline error·Alert·로그인 전환]
  Ops[console·Slack·DB 상태]

  Provider --> Infra
  Infra --> App
  Domain --> App
  App --> API
  API --> Client
  Client --> UI
  Infra -. 직접 기록 .-> Ops
  App -. 직접 기록 .-> Ops
  API -. 직접 기록 .-> Ops
```

API 진입 파일 12개는 모두 오류 경계 [`withErrorBoundary`](server/observability/httpBoundary.js)를 거친다(2026-12-06). 경계는 요청마다 요청 번호를 만들고, JSON 오류 응답에 `code`·`requestId`를 덧붙이고, 던져진 오류를 5xx 고정 문장 + 요청 번호로 바꾸고 원인은 가린 구조화 로그 한 줄에만 남긴다. 경계 안쪽은 그대로다 — API별 `sendJson`·`reply`, route별 `try/catch`, 업무별 result object가 각자 응답을 만든다. 공통 오류 타입 [`AppError`](src/domain/appError.js)는 있지만 쓰는 곳은 일부 경로뿐이고([2.3](#custom-errors)), domain은 대부분 일반 `Error`를 던진다.

<a id="current-error-patterns"></a>

### 2.2 계층별 표현 방식

| 계층 | 현재 표현 | 대표 근거 | 현재 한계 |
| --- | --- | --- | --- |
| UI | `Toast.show`, inline `error`, React state, React Native `Alert` | [RoomStateApp](src/components/v2/RoomStateApp.jsx), [CleaningManager](src/components/v2/CleaningManager.jsx), [JobScreen](worker-app/src/screens/JobScreen.tsx) | 서버 메시지를 그대로 노출하는 경로와 고정 문구가 혼재 |
| Web auth | API 401을 전역 fetch patch로 감지해 로그인 전환 | [AuthGate](src/components/AuthGate.jsx) | 401 외 오류는 각 호출자가 처리 |
| Domain | 대부분 `throw new Error('...')` | [roomStateDomain](src/domain/room-state/roomStateDomain.js), [reportingDomain](src/domain/reportingDomain.js) | 오류 종류·안전한 사용자 메시지·HTTP 상태가 타입에 없음 |
| Application | `try/catch` 후 `status:'failed'`, 부분 결과, alert 또는 재throw | [reportingService](src/application/reportingService.js), [checkinService](src/application/checkinService.js) | 동일한 `status` 이름이 업무 상태와 기술 실패에 모두 사용될 수 있음 |
| Infrastructure | 일반 Error, provider 응답, 특정 custom error(`PropertyRenameError`는 `AppError` 하위) | [propertyRenameRepository](src/infrastructure/propertyRenameRepository.js), [monitoringClient](src/infrastructure/monitoringClient.js) | 대부분 일반 Error — 공통 분류는 경계에 닿을 때 상태 코드로만 |
| Cleaning delivery | `{outcome,state,errorCode,retryAfterMs}` 지속 결과 | [_initialDelivery](server/cleaning/_initialDelivery.js), [_notify](server/cleaning/_notify.js) | 가장 구조화돼 있으나 API 전체 표준은 아님 |
| 기기 정비 | 화면 동작은 저장 함수가 `{status, body:{error,code}}`를 돌려주고 핸들러가 그대로 응답. 감시의 감시는 숙소마다 `{verdict, reason}`(실패한 숙소만 `error`). Pi 점검 전송은 응답 HTTP status로 버림·재시도를 정함 | [deviceHealthStore](server/deviceHealthStore.js) `applyOperatorAction`·`runDeviceWatchdog`, [deviceHealthRunner](server/deviceHealthRunner.js) `flush` | 동작 결과 code는 이 경로 안에서만 쓰인다 |
| API | JSON 오류는 `{error, code, requestId, ...경로별 칸}`(경로가 code를 안 주면 상태 기본값), 업무 결과는 `{ok:false,error,errorCode}`, 그 밖에 HTML(담당자 링크)·빈 body(정기 작업·구글 웹훅·CCTV 사진) | [api](api), [httpBoundary](server/observability/httpBoundary.js), [errorCatalog](server/observability/errorCatalog.js) | HTML·빈 body는 헤더 `X-Request-Id`만 붙고 본문은 route마다 다름 |
| Cron | 단계별 또는 상위 `try/catch`, `console.error`, Slack | [cron API](api/cron/%5B...slug%5D.js) | 실행 전체를 연결하는 공통 run ID 없음 |

<a id="custom-errors"></a>

### 2.3 확인된 명시적 오류 타입·속성

| ID | 구현 | 구조 | 변환 위치 |
| --- | --- | --- | --- |
| ERR-C01 | `PropertyRenameError` (`AppError` 하위) | `code = INVALID/TARGET_EXISTS/CONFLICT`, safe message, `status` 400/409 | cleaning API에서 400/409 + `{error,code}` (+ 경계가 `requestId`) |
| ERR-C02 | monitoring watcher 오류 | 일반 Error + `status` 속성 400/409/503 | watcher HTTP handler에서 status 사용 |
| ERR-C03 | `INITIAL_DELIVERY_STORAGE_FAILED` | 일반 Error에 DB `code`,`constraint`만 보존 | 상위 delivery/cron/API catch |
| ERR-C04 | `FCM_TOKEN_STORAGE_FAILED` | `PersistenceError`, `details`에 SQLSTATE·제약 이름만 | workers API 상위 catch → 500 `{error:"서버에서 처리하지 못했어요 (요청 번호 req_…)", code:"FCM_TOKEN_STORAGE_FAILED", requestId}`, 원인은 구조화 로그에만 |
| ERR-C05 | provider delivery result | `outcome`, `provider`, `errorCode`, `retryAfterMs` | initial delivery state와 API result로 투영 |
| ERR-C06 | 기기 정비 동작 결과 | `code = UNKNOWN_ACTION/INVALID_INPUT/NOT_FOUND/ITEM_CLOSED/NOT_ALLOWED` + 안전한 한국어 message (`ACTION_ERROR_STATUS`) | events API가 400/404/409 + `{error,code}` |
| ERR-C07 | 기기 점검 실행의 숙소 없음 | DB 외래키 위반 `23503` | events API가 422 `{error:"Unknown property"}`(+ 경계가 `code:"UNPROCESSABLE"`·`requestId`) — Pi는 400·422를 "다시 보내도 같은 거절"로 보고 그 실행을 버린다 |
| ERR-C09 | Pi 이상 기록의 기준 어긋남 | `AppError('ANOMALY_CRITERION_MISMATCH', status 422)` — 소음·빈방 에너지·기기 꺼짐 서버 파일의 기준 확인, 문장에 Pi 값과 서버 값 | events API가 422 `{error,code,requestId}`(원래 이벤트 줄은 그 전에 저장) — Pi는 400·422처럼 그 기록만 따로 두고 다음 기록을 보낸다. 경계가 서버 오류 기록에 남겨 밤 결산에 `events.write 422 이상 기준이 Pi와 달라요` 한 줄(DEC-41) |
| ERR-C08 | 공통 오류 타입 `AppError`와 하위 9종 | `code`·`status`·`retryable`·`publicMessage`(5xx 안내 문장)·`details`·`cause` — [appError.js](src/domain/appError.js) | 경계의 `sendInternalError`: 4xx는 그 문장 그대로, 5xx는 `publicMessage`(없으면 고정 문장) + 요청 번호. 쓰는 곳: HA 입력 검사(`ValidationError`), 담당자 토큰 저장(`PersistenceError`), 날씨 바깥 서비스(`DependencyError` 502), 숙소 이름 변경 |

`AppError` 계열은 위 경로에만 쓰인다. 나머지는 일반 `Error`, 속성 부착, 또는 result object다 — 경계에 닿으면 4xx는 route가 정한 문장·상태 기본 code로, 던져진 일반 `Error`는 500 `INTERNAL_ERROR`로 바뀐다.

<a id="business-failure-states"></a>

### 2.4 청소 발송의 업무 실패 상태

```mermaid
stateDiagram-v2
  [*] --> READY
  READY --> SENDING: 실행 선점
  RETRYABLE --> SENDING: nextAttemptAt 도달
  SENDING --> ACCEPTED: provider 접수 확인
  SENDING --> RETRYABLE: 재시도 가능 응답
  SENDING --> FAILED: 확정 실패·한도 도달
  SENDING --> UNKNOWN: 결과 기록 없음·응답 불명
  SENDING --> CANCELLED: job/recipient 변경·REAL 아님
  SENDING --> STALE: 일정·상태 변경
  SENDING --> SENDING: 다른 실행자가 이미 선점
  ACCEPTED --> [*]
  FAILED --> [*]
  UNKNOWN --> [*]
  CANCELLED --> [*]
  STALE --> [*]
```

보완 설명:

- 실제 `initial_delivery_state`에 저장되는 값과 함수가 반환하는 `state`를 함께 그린 상위 모델이다. `STALE`, `CANCELLED`, `LEGACY`, `CLAIMED` 등은 모든 경우에 동일하게 DB 열에 저장되는 enum이라는 뜻이 아니다.
- `SENDING`이 2분 넘게 남으면 `UNKNOWN`으로 바꿔 중복 외부 발송을 피한다.
- `RETRYABLE`은 최대 3회와 `nextAttemptAt`을 가진다.
- provider 접수가 확인되지 않은 `UNKNOWN`은 SMS fallback을 자동 실행하면 중복 전달 위험이 있어 별도로 보존한다.

근거: [_initialDelivery.js](server/cleaning/_initialDelivery.js), [_push.js](server/cleaning/_push.js), [_sms.js](server/cleaning/_sms.js).

---

<a id="http-errors"></a>

## 3. 현재 HTTP 오류와 UI 처리 [CURRENT]

<a id="http-status-map"></a>

### 3.1 관측된 status 의미

아래 응답 형태의 JSON 오류(`error`가 문자열)에는 모두 오류 경계가 `code`(경로가 안 줬으면 상태 기본값)와 `requestId`를 덧붙이고, 응답 헤더 `X-Request-Id`에 같은 값을 싣는다. 표에는 경로가 정하는 칸만 적는다.

| HTTP | 현재 의미 예시 | 응답 형태 예시 | UI·호출자 처리 |
| --- | --- | --- | --- |
| 400 | 필수값·형식·period·path·수동 배정 담당자 오류 | `{error}`, `{error,code}`, `{error,issues}`. 빈 body는 Gmail 웹훅·CCTV 사진만 | 입력 보완·Toast·Alert·hook error |
| 401 | 로그인 없음·Pi secret·Worker token 없음 | `{error,code?}`. 빈 body는 정기 작업만 | Web API 401은 AuthGate 로그인 전환; Worker는 호출별 처리 |
| 403 | role/scope·DEMO write 차단 | `{error,code}`. 빈 body는 CCTV 사진만 | UI 오류; 일부 scope 보호는 404 사용 |
| 404 | 리소스 없음 또는 존재 숨김 | `{error}`. HTML은 담당자 링크 페이지, 빈 body는 CCTV 사진(워처가 준 4xx를 그대로) | 조회 실패·처리 불가 |
| 405 | method 불일치 | `{error}`. 빈 body는 정기 작업·구글 웹훅 수신부·담당자 링크만(화면이 부르는 청소 API 6곳은 2026-12-07에 JSON으로) | 일반 오류 |
| 409 | 중복·상태 충돌·소유권 충돌·이미 닫힌 정비 항목 | `{error}`, `{error,code}`, `{ok:false,error,errorCode}` | 재조회·수동 판단이 필요한 업무 충돌 |
| 422 | Pi 기기 점검 실행의 숙소가 DB에 없음 · Pi와 서버의 이상 기준이 다름(`ANOMALY_CRITERION_MISMATCH`, ERR-C09) | `{error}`, `{error,code}` | Pi가 그 실행을 버리고 다음 실행을 보냄(이벤트 대기열도 400·422는 버림). 이상 기준 어긋남은 밤 결산에도 한 줄(DEC-41) |
| 429 | 로그인 과다 시도·provider rate limit | 로그인 `{error}`; provider는 `RETRYABLE` result | 로그인 대기; delivery는 `retryAfterMs` 고려 |
| 500 | 내부 오류·설정 오류·DB 오류 | `{error:"서버에서 처리하지 못했어요 (요청 번호 req_…)", code, requestId}` — 원인은 서버 로그에만. 구글 토큰 실패는 안내 문장 "구글 연결에 실패했어요 — 구글 연결 상태를 확인해 주세요" + 요청 번호. 빈 body는 구글 캘린더 웹훅 수신부만 | UI 오류(문장에 요청 번호가 보인다)·cron 실패 로그 |
| 502 | watcher/Google/iCal/날씨/HA upstream 실패 | `{error,code,requestId}`. 빈 body는 CCTV 사진만. 워처가 처리하지 못함·구글 Watch 거절·HA가 실패로 답함(집의 HA 터널이 끊긴 Cloudflare 530 포함)은 관리자·운영자 모두 고정 문장 + 요청 번호, 원인은 서버 로그에만(RF-62, [3.2](#response-shapes)) | 외부 의존성 장애로 표시 |
| 503 | auth 설정·DB·HA·watcher 미설정/불가 | `{error,code?}`. 빈 body는 CCTV 사진·Gmail 웹훅(앞 처리가 진행 중이면 구글이 다시 보내게 — 고장이 아니라서 서버 오류 기록에 넣지 않는다, DEC-35). 워처에 닿지 못함·워처가 준비 중(워처 503)·HA에 닿지 못함(연결 실패·시간 초과)은 `DEPENDENCY_UNAVAILABLE` + 고정 문장 + 요청 번호(RF-62) | 잠시 후 재시도 또는 운영 설정 확인 |

<a id="response-shapes"></a>

### 3.2 현재 응답 body 패턴

```text
{ "error": "...", "code": "NOT_FOUND", "requestId": "req_0123456789ab" }        ← code 는 상태 기본값
{ "error": "...", "code": "FORBIDDEN", "requestId": "req_…" }
{ "error": "...", "code": "CLEANER_REQUIRED | CLEANER_NOT_FOUND | CLEANER_INACTIVE", "requestId": "req_…" }
{ "error": "...", "code": "UNKNOWN_ACTION | INVALID_INPUT | NOT_FOUND | ITEM_CLOSED | NOT_ALLOWED", "requestId": "req_…" }
{ "error": "Invalid event", "issues": ["..."], "code": "VALIDATION_FAILED", "requestId": "req_…" }
{ "error": "서버에서 처리하지 못했어요 (요청 번호 req_…)", "code": "INTERNAL_ERROR", "requestId": "req_…" }   ← 5xx
{ "ok": false, "error": "...", "errorCode": "...", "deliveryState": "..." }       ← 업무 결과(2xx·409), errorCode 는 업무 code
{ "ok": true, ... }
HTML 오류/완료 페이지          /api/cleaning/c, /d의 브라우저 모드 (헤더 X-Request-Id 만)
빈 body                       정기 작업(401·405)·구글 웹훅 수신부·담당자 링크의 405, CCTV 사진 오류 (헤더 X-Request-Id 만)
binary body                   camera snapshot 성공
```

- 화면이 부르는 JSON API는 오류도 모두 JSON이다(2026-12-07 점검 — 청소 API 6곳의 405 빈 body를 JSON으로 바꿨다). JSON이 아닌 응답은 사람이 아닌 호출자(정기 작업·구글)나 사람용 페이지(담당자 링크)·이미지(CCTV 사진)가 받는 곳뿐이다. 우리 서버가 아니라 Vercel이 직접 답하는 오류(함수 시간 초과 등)는 JSON이 아니다 — 청소 관리·기기 관리·모니터링 버튼·스마트홈 호출은 원문 대신 `서버가 응답하지 못했어요 (HTTP 504)`를 띄운다([apiResponse.js](src/infrastructure/apiResponse.js), DEC-34). 운영자 관리(`요청 실패 (504)`)와 숙소 설정 저장(`청소 DB 동기화 실패: 504`)은 원래 원문을 띄우지 않아 자기 문장을 그대로 쓴다.
- `code`의 정본은 [errorCatalog.js](server/observability/errorCatalog.js)다. 경로가 새 code를 쓰고 목록에 올리지 않으면 [TC-RUNTIME-ERROR-CATALOG](tests/unit/s171.error-catalog.test.js)가 실패한다.
- `error`는 지금처럼 사람이 읽는 문자열이다 — 화면과 이미 설치된 담당자 앱이 `body.error`를 문자열로 읽기 때문에 객체로 바꾸지 않았다(2026-12-06 사용자 결정 "덧붙이기").
- 4xx 문장은 경로가 정한 안전한 문장 그대로다. 5xx는 고정 문장 + 요청 번호만 싣고, 원인은 가린 구조화 로그 한 줄에만 남긴다(사용자 결정). `api/`·`server/*ApiHandlers`·`server/auth`·`server/cleaning`에서 5xx 응답 본문에 `err.message`(조건식 뒤 포함)나 외부 응답 본문(`detail`)을 싣는 모양은 위 시험이 막는다.
- 관리자에게도 같다(RF-62, 2026-12-06 사용자 위임). 워처(monitoring·properties): 닿지 못함은 503 "워처에 연결할 수 없어요"(`sendWatcherUnreachable`), 워처가 준비 중(503)이면 503 "잠시 후 다시", 그 밖의 5xx는 502(`sendWatcherFailure`) — 모두 고정 문장 + 요청 번호이고 워처가 준 4xx 입력 오류 문장만 관리자에게 그대로 간다. 구글 Calendar·Gmail Watch 등록 거절은 502 "구글에서 등록하지 못했어요"이고 구글 응답은 `error.status`·`reason`만 로그에 남는다. 업무 결과 200 안의 실패 — iCal 동기화의 `importError`(예약을 가져오지 못함, 2026-12-15)·`assignmentRepair.error`, 관리자 일괄 칸 막기의 `firstError`(날짜는 남긴다) — 도 고정 문장 + 요청 번호이고 원인은 `logHandledError`로 로그에만 남긴다.

<a id="ui-error-map"></a>

### 3.3 UI 오류 처리

| UI | 현재 처리 | 장점 | 한계 |
| --- | --- | --- | --- |
| AuthGate | 비-auth API의 401이면 로그인 화면 | 세션 만료를 중앙 처리 | 403·409·5xx는 분산 처리 |
| RoomStateApp | sync·설정·monitor operation을 Toast로 표시 | 사용자가 즉시 확인 | `error.message` 직접 노출 경로 존재 |
| CleaningManager | `apiFetch`가 body의 `error` 문장을 Error로 만들고 Toast. `error` 문장이 없으면 고정 문장 + HTTP 번호(DEC-34) | 화면 코드가 단순 | 문장은 API마다 다르다 |
| reporting hooks | loading/data/error state | 비동기 화면에 적합 | status·code를 잃고 message만 남기는 경로 있음 |
| DeviceMaintenanceView | 읽기 실패는 오류 안내 상자·월간 줄 자리 문구, 예정·조치함·보류 실패는 Toast | 정비 항목 동작의 서버 message가 안전한 한국어 문장 | 다른 화면처럼 body `error`를 그대로 표시하고 `code`는 쓰지 않음 |
| Worker App | 입력·등록·거절 결과를 Alert | 모바일 맥락에 명확 | register·heartbeat·token recovery 일부 실패가 화면에 직접 드러나지 않음 |

화면은 아직 `code`·`requestId`를 쓰지 않는다. 5xx는 문장 안에 요청 번호가 들어 있어 Toast·Alert에 그대로 보이고(Toast는 요청 번호가 있으면 3초 대신 10초), 운영자는 그 번호로 서버 로그를 찾는다.

---

<a id="retry-intervention"></a>

## 4. 재시도·보류·운영자 개입 [CURRENT]

<a id="retry-decision"></a>

### 4.1 현재 판단 구조

```mermaid
flowchart TD
  Fail[실패·불확실 결과] --> Known{외부 효과가\n확정됐는가?}
  Known -->|접수 확인| Accepted[ACCEPTED\n재발송 금지]
  Known -->|확정 거절| Class{재시도 가능한가?}
  Known -->|응답 불명| Unknown[UNKNOWN\n자동 대체 발송 금지]
  Class -->|429·일시 조건| Retry[RETRYABLE\nnextAttemptAt·최대 횟수]
  Class -->|영구 오류| Failed[FAILED\n설정·대상 수정 필요]
  Fail --> Biz{업무 조건 변화?}
  Biz -->|예약 취소·상태 변경| Cancel[CANCELLED·STALE\n발송 중지]
  Biz -->|전원 거절·장기 미배정| Escalate[ESCALATED\n운영자 개입]
```

<a id="retry-matrix"></a>

### 4.2 영역별 기준

| 영역 | 자동 재시도 | 보류·중지 | 운영자 개입 |
| --- | --- | --- | --- |
| 최초 청소 요청 | `RETRYABLE`, 최대 3회, 최소 시도 수×1분 또는 provider `retryAfter` | `UNKNOWN`, recipient/job 변경, REAL 아님 | `FAILED`·retry limit은 운영자가 본다. 닿을 경로가 없으면(앱 연결 없음 + 문자 설정 없음, 번호 오류, 토큰 폐기 확정) 기다리지 않고 다음 담당자·단계로 넘기고 운영자에게 Slack 한 줄(RF-56; 단체 단계에서도 받을 사람이 없으면 바로 `ESCALATED`) |
| FCM | 우리 코드는 quota 계열만 retryable로 두고 나중에 다시 보낸다. 그와 별개로 `firebase-admin` 라이브러리가 호출 한 번 안에서 503·연결 끊김·시간 초과일 때 최대 4번 더 보낸다(라이브러리 기본값, 끄는 공개 설정 없음); `UNREGISTERED`·`INVALID_ARGUMENT`은 확정 실패 후 문자 설정이 있으면 SMS 전환, 없으면 다음 담당자로(RF-56; 운영에는 문자 설정이 없다 — ACT-11, [MD-R07](refactoring_mdfile.md#md-r07)) | 응답 불명이면 문자로 넘기지 않는다 — 옛 알림 경로도 확정 실패(`UNREGISTERED`·`INVALID_ARGUMENT`)일 때만 문자로(DEC-38, 운영에는 문자 설정이 없다). 라이브러리의 재시도는 응답 불명도 포함해 같은 앱 알림이 두 번 갈 수 있다 — 알림마다 청소·단계 이름표(`android.notification.tag`, `propos-job-<청소>-<단계>`)를 붙여 안드로이드 알림 목록에는 하나로 보인다(DEC-38 — 앱을 보고 있을 때는 앱 화면이 받은 만큼 처리한다) | token 재등록·앱 재설치 |
| SMS | detailed 초기 발송은 429만 retryable, 다른 5xx/네트워크는 UNKNOWN | 접수 여부 불명은 중복 방지 | 전달 확인·연락처 점검 |
| 옛 알림 경로의 문자(단체 요청·재안내·배정 완료·취소·하루 전 알림) | 문자 함수 안에서 429만 최대 3번(Retry-After 또는 2초, 길어도 10초) — 응답 불명(5xx·연결 끊김·10초 시간 초과)은 다시 보내지 않는다(DEC-38, 최초 요청과 같은 규칙). 부르는 쪽은 한 실행 안에서 다시 보내지 않는다. 재안내는 결과와 무관하게 `reminded_at`으로 한 번이고, 하루 전 알림은 보낸 것만 KV에 남겨 저녁 정기 작업을 다시 돌리면 실패한 것을 다시 보낸다. 운영에는 문자 설정이 없어 돌지 않는다(ACT-11) | 429 세 번이나 다른 실패 한 번 뒤 false — 하루 전 알림은 운영자 Slack | 채널·전화번호 확인 |
| VIP 청소 배정 | 접수 확인 시각부터 1시간 후 다음 tier | 예약 취소·job 상태 변경 | BULK 후 장기 미배정·전원 거절은 ESCALATED |
| iCal 예약 sync | morning/evening·Gmail trigger·화면(15분마다·수동)으로 재실행 | 한 숙소 실패가 다른 숙소를 막지 않는 경로. 화면이 부른 실패는 화면에 "동기화 실패"(`importError`), 정기 작업의 실패는 그날 브리핑·결산에 숙소 이름으로 한 줄(DEC-40). 200으로 온 오류 페이지·잘린 달력도 실패다(온 예약은 저장) | [조치 안내](docs/operator-runbook.md#reservation-import) |
| 예약 취소 판정 | 연속 동기화에서 부재 + 시간 조건 후 CANCELLED | 한 번 안 보인 것만으로 즉시 취소하지 않음 | 원천·기존 job 보정 확인 |
| Gmail/Calendar Watch | 경과 시간 기준 morning 자동 재등록 | token/API 실패 기록. Calendar Watch는 캘린더마다 따로 기록한다(DEC-37) — 거절된 캘린더만 갱신 시각이 그대로라 그 캘린더만 다음 날 다시 시도하고, 그 숙소 이름으로 알린다. 실패 알림은 끊긴 동안 한 번, 그 뒤는 아침 브리핑 한 줄, 되면 그 캘린더만 "복구됨"(DEC-33). 지연 경고는 갱신을 시도조차 못 한 경우(설정 빠짐 등)에만 따로 간다 | staleness Slack 후 OAuth·topic·webhook 점검 |
| morning cron | 하위 단계별 실패 격리(기기 감시의 감시 포함) | 실패한 단계만 `ran`에서 빠짐 | console/Slack 근거로 수동 재실행 판단 |
| evening cron | iCal sync·Pi 예약 전송·기기 감시의 감시·내일 청소 알림은 실패 격리; followup 실패는 결산까지 영향 가능 | 상위 500 | 운영자가 결산·followup 상태 확인 |
| HA·Pi polling | UI interval에서 다음 poll이 자연 재시도 | 이전 값 유지 또는 inactive 표시 | 장기 장애 시 watcher·HA 연결 확인 |
| 정기 작업·Cloudflare 터널 알림의 워처 상태 확인 | 정기 작업은 재시도하지 않음 — 다음 정기 작업(하루 두 번)이 다시 묻는다. 터널 알림은 502·504·HA 미연결(막 켜진 Pi)일 때만 8초 뒤 두 번 더 묻는다 — 530·거절·응답 없음은 기다려도 그대로다 | 5초 안에 응답이 없으면 멈춤으로 본다. 530·502·504·HA·공유키로 끊긴 곳을 가른다. HA 연결 값이 없으면 멈췄다고 단정하지 않는다. 알림 내용은 믿지 않는다(깨우는 신호). 확인이 실패해도 브리핑·결산·웹훅 응답은 나간다 | 워처 응답 항목(DM-23)에 남기고 감시 멈춤 Slack 한 번, 그 브리핑·결산 맨 위에 숙소마다 한 줄(기기 DM-Q1·DM-Q3) — [조치 안내](docs/operator-runbook.md#watcher-stopped) |
| 층별 확인(외부 감시 서비스가 5분마다 `GET /api/events/health`) | 거절(401·403)만 빼고 어떤 실패든 5초 뒤 한 번 더 묻는다(몇 초짜리 흔들림) | 위층부터 처음 끊긴 층에서 멈춘다(웹 → 집 가는 길 → 워처 → HA, 5층 기기 점검은 보여 주기만). 결과가 지난번(KV)과 같으면 DB를 열지 않는다. KV를 읽지 못하면 바뀐 것으로 본다. 기록·알림이 하나라도 실패하면 지난번 결과를 바꾸지 않아 다음 확인이 다시 한다. KV가 없으면 답만 한다 | 1~4층이 끊기면 503 `PROPOS_DOWN` → 감시 서비스가 메일·앱으로(서버가 죽어도 이것은 온다). 바뀐 때만 워처 응답(DM-23)·Slack 한 번. 집에 물어 끊긴 503은 서버 오류 기록에 넣지 않고, 묻지도 못한 503(워처 주소 없음·서버 안의 실패)은 남긴다 — [조치 안내](docs/operator-runbook.md#watcher-stopped) |
| Pi 일정 시각의 확인(퇴실·입실·청소) | 재시도하지 않음 — 퇴실은 유예 20분 안의 퇴장 신호만 기다림 | 확인 전엔 해당 기기 제어를 하지 않음. 센서 꺼짐·감시 멈춤이면 지연·미감지로 단정하지 않고 `확인 불가` | 운영자가 직접 판단·제어(Slack + HA 앱, DEC-11·16) |
| 감지 센서 상태 | 반복 알림 없음(30분 꺼짐 알림은 없앰) | 퇴실·입실 하루 전·2시간 전에 미리 점검 | 꺼져 있으면 운영자 사전 알림(DEC-12) |
| IR 냉방 토글(입실 준비) | 근거 있는 복구 1회만 — 거실 온도 추세로 작동 여부 판단(기본 20분·0.3°C, 설정 가능) | 정지 미확인·재시작·무반응에는 반복 토글하지 않음 | 실패 기록·운영자 알림(ACT-21). 겨울에는 입실 준비 자동화를 켜지 않음(DEC-19) |
| 입실 준비 실패 알림 | Pi가 직접 보내는 알림(HA 화면·휴대폰·Pi 웹훅)은 감시 주기마다 다시 시도하되 실행 하나에 3번까지(`maxAlertAttempts`) | 방이 연결되지 않은 숙소는 준비를 시작하지 않아 실패도 알림도 없다 | 서버가 `optimization_failed`를 처음 저장할 때 Slack 한 번(같은 실행은 DB 중복) — [PREP-07](docs/pre-stay-optimization.md#prep-todo) |
| 이상 기록(RF-25) | 재시도 개념 없음 — 같은 신호·요청·판정은 한 번만 기록 | 조건이 풀리면 안정화 대기, 재발하면 진행 중. 끝난 이상은 다시 열지 않고 새 이상으로 | 관리자·운영자의 해결 행동만 개입으로 기록(DEC-23) |
| 청소 취소 | — | 상태를 되돌리지 않고 `청소 미배정(취소)` 문제 1건 | 담당자 구글 일정을 못 지우면 운영자 Slack 한 줄(DEC-14·15). 요청을 받았던 담당자에게 취소 알림을 못 보냈으면 이름으로 한 줄(DEC-38) |
| 내일 청소 담당자 알림 | 하루 한 번(밤 10시 정기 작업) | — | 못 보내면 운영자 Slack "직접 연락해 주세요"(ACT-18) |
| Pi 기기 점검 전송 | Pi 파일 대기열에서 1분마다 순서대로 다시 보냄(앞 실행이 실패하면 거기서 멈춤). 한 실행은 기록 500줄까지, 못 실은 변화는 다음 실행으로 | 서버가 400·422로 거절한 실행은 버림(Pi 로그 error). 대장을 못 읽으면 남겨 둔 대장으로, HA를 못 읽으면 그 값 없이 점검 | 멈추면 감시의 감시(DM-18)가 잡는다 |
| 기기 지금 바로 1회 알림 | 항목당 한 번 — 항목 이력에 `notified`. Slack이 실패하면 그 표시를 되돌려 다음 점검(매시 Pi 실행·정기 작업)이 다시 보냄. 웹훅이 없어서 안 보낸 것은 실패로 보지 않음 | 저장 트랜잭션이 끝난 뒤에만 보냄(저장 실패면 안 보냄, D-014). DEMO·SIMULATED 숙소는 보내지 않음 | Slack + HA 앱(Pi가 서버 응답을 받아 전함 — 응답이 유실되면 HA 앱 알림은 다시 가지 않는다, [기기 유지보수 15절](docs/device_maintenance.md#limits)) |
| 감시의 감시(DM-18)·외부 하트비트 | DM-18은 아침·저녁 정기 작업에서 숙소별로 실패 격리. 하트비트는 Pi가 5분마다 내용 없는 GET | DM-18은 Pi 점검 기록을 한 번도 받지 않은 숙소에는 알리지 않음. 서버가 물은 워처 응답(DM-23)이 열려 있거나 돌아온 지 2시간 안이면 DM-18은 알리지 않음(한 멈춤에 알림 하나). 하트비트는 워처가 HA에 붙어 있지 않으면 일부러 보내지 않음. 실패·건너뜀은 끊긴 동안 한 번, 다시 될 때 한 번만 로그 | 감시 멈춤 Slack, 복구되면 "다시 정상" 한 줄. 하트비트가 끊기면 외부 서비스가 운영자에게 알림(Pi 반영·서비스 가입은 사람 몫) |
| 기기 브리핑 줄·사전 점검 기기 줄 | 재시도 없음 | 브리핑 줄을 못 만들면 줄을 빼지 않고 "기기 점검 기록을 읽지 못했어요"를 넣음. 사전 점검 직전 할 일 목록을 다시 읽지 못하면 매시 받아 둔 목록으로 | 운영자가 서버 기록 확인 |
| 기기 관리 화면 동작 | 자동 재시도 없음 | 이미 닫힌 항목·그 상태에서 안 되는 동작은 409 | 화면을 다시 읽고 운영자가 판단 |

재시도 판단에서 가장 중요한 원칙은 “실패”와 “응답을 못 받은 것”을 구분하는 것이다. 외부 서비스가 요청을 접수했는데 응답만 유실된 경우 자동 재발송은 중복 작업을 만들 수 있다.

---

<a id="current-observability"></a>

## 5. 현재 로그·알림·상태 기록 [CURRENT]

<a id="current-log-inventory"></a>

### 5.1 코드 관측 인벤토리

`console.*` 호출은 `server`·`api`·`scripts`에 주로 있고 `src`에는 적으며 `worker-app`에는 없다. 개수는 시점마다 달라 적지 않는다. 필요하면 `grep -rEo "console\.(log|warn|error|info|debug)" src server api scripts worker-app --exclude-dir=node_modules | cut -d/ -f1 | sort | uniq -c`로 다시 센다. 이 수는 호출 위치의 정적 개수이며 실제 로그 발생량이 아니다.

현재 확인 결과:

- 구조화 로그 한 줄([logger.js](server/observability/logger.js)): `{timestamp, level, service, operation, requestId, actorType, tag, message, details, …, error}` JSON 하나. 값은 [7.4](#target-masking) 규칙으로 가린다([redact.js](server/observability/redact.js)). 로그를 만들다 실패해도(JSON이 안 되는 값) 요청은 깨지지 않고 맥락 칸과 안내 한 줄만 남는다.
  - API 오류 경계: 던져진 오류·5xx는 ERROR, 핸들러가 직접 보낸 5xx는 WARN 한 줄. 4xx는 남기지 않는다(소음).
  - 서버 오류 기록(DEC-35, [serverErrorLedger.js](server/observability/serverErrorLedger.js)): 운영 로그는 1시간만 남으므로 오류 경계가 5xx마다 KV에 한 줄을 남긴다 — 요청 번호·곳(`operation`)·상태·`code`·가린 원인 한 줄, 최근 200건, 14일. 응답을 보낸 뒤에 난 실패(200을 보내고 나서 실패)도 `afterResponse`로 남는다. 고장이 아니라 "나중에 다시 보내 달라"고 일부러 답하는 503(Gmail 알림이 겹쳤을 때, `markRetryRequest`)은 로그에만 남고 이 기록에는 들어가지 않는다. 층별 확인의 "집 쪽이 끊겼다" 503(`PROPOS_DOWN`)과 집 터널이 끊겨(Cloudflare 530) 난 HA 중계 실패(`sendInternalError`의 `reportedElsewhere`)도 같다 — 서버 고장이 아니고, 같은 멈춤은 감시 멈춤(DM-23) 한 곳에서 한 번 알린다(기기 13절 12번). 거꾸로 4xx라도 보낸 쪽이 고칠 수 없고 사람이 고쳐야 하는 거절(code 목록의 `ledger` 칸 — 지금은 Pi와 서버의 이상 기준 어긋남 하나)은 로그 한 줄과 함께 남고, 밤 결산에 그 말이 붙는다(DEC-41). 응답은 쓰기를 마친 뒤에 끝난다(응답이 나간 뒤의 일은 Vercel이 멈출 수 있다, 길어도 1.5초). 같은 곳·상태·`code`는 서버 인스턴스마다 10분에 한 번만 쓰고 그 사이 반복은 횟수만 다음 기록에 싣는다 — 화면이 5초마다 묻는 워처 상태가 Pi가 꺼진 동안 KV를 채우지 않게(그래서 건수는 대략이다). 밤 10시 결산이 지난 결산 뒤 것을 곳별로 묶어 한 줄로 붙인다(10.2 DEC-35).
  - 서버 전용 파일의 `console.*`([console.js](server/observability/console.js)): Pi와 같이 쓰지 않는 `api/`·`server/` 파일은 `console`을 이 모듈에서 가져온다. 부르는 모양(`console.error('[태그] 무엇이 실패 (숙소):', e.message)`)은 그대로이고, 남는 것은 `tag`(맨 앞 영문 태그)·`message`(가린 문장)·`details`(가린 객체)·`error`(가린 요약) 칸의 한 줄이다. Vercel 로그에서는 옛 `[태그]` 대신 `"tag":"태그"`로 찾는다. 새 파일도 이 규칙을 지키는지 계약 시험이 본다([TC-RUNTIME-REQUEST-CONTEXT](tests/handler/s173.observability-request-context.test.js)).
- 요청 번호(`req_` + 16진수 12자리): API 요청마다 만들어 응답 헤더 `X-Request-Id`·JSON 오류 본문·5xx 문장에 싣는다. 오류 경계가 핸들러를 요청 맥락([requestContext.js](server/observability/requestContext.js)) 안에서 실행하므로, 그 요청이 부르는 모든 서버 함수의 로그 한 줄에 같은 번호·`service`·`operation`이 저절로 붙는다 — 크론 한 번(아침 브리핑)이 도는 예약 동기화·청소 요청·문자·구글 호출 로그가 한 번호로 이어진다. 여러 요청이 같이 기다리는 조회(워처 숙소 목록)와 공용 DB 연결의 오류는 처음 부른 요청의 것이 아니므로 번호 없이 남는다. DB에는 저장하지 않는다. 실행을 넘는 흐름(예약 → 청소 일정 → 다음 크론의 요청)을 잇는 번호는 없다 — 업무 ID(`jobId`·숙소)로 잇는다.
- 호출자(`actorType`): 자격을 확인한 곳이 요청에 적는다 — 로그인 문지기(`admin`·`operator`·`anonymous`), 크론 키(`cron`), Pi 키(`pi`), 담당자 앱(`worker`), 구글 알림(`google`), 담당자 문자 링크(`cleaner-link`), Cloudflare 터널 알림(`cloudflare`, 기기 13절 11번), 외부 감시 서비스의 층별 확인(`monitor`, 기기 13절 12번). 정해진 이름만 남고 계정 ID·사람 이름은 남지 않는다. 인증이 꺼져 있으면(`off`) 비어 있다.
- `operation`은 경로 첫 칸만(`cleaning.d`, `cron.morning`) — 거절 토큰·숙소 이름·UUID·긴 숫자 ID가 든 칸은 `:param`으로 바꿔 남기지 않는다.
- 문자열 로그로 남는 곳: Pi와 같이 쓰는 파일(Pi 워처 진입 파일에서 닿는 파일 — 워처·`server/slackNotifier.js`·`server/haProxy.js` 등), `src/` 코드(예: 서버에서 도는 `src/application/reportingService.js`), `scripts/`. Pi 로그 형식을 바꾸지 않으려는 것이고, `src/`는 브라우저 번들에 들어가 Node 전용 모듈을 가져올 수 없다.
- 업무에 중요한 청소 최초 발송은 DB의 `initial_delivery_state`, `initial_delivery_data`, `initial_accepted_at`에 내구성 있는 상태를 저장한다.
- watch 갱신 시각·중복 알림 억제 등 일부 운영 메타데이터는 Vercel KV에 저장한다.
- Slack은 일일 브리핑·결산·배정 실패·watch 상태·앱 설치 등 운영 알림에 사용된다. Pi가 운영자에게 넘기는 문제(퇴실 지연·입실 미감지·확인 불가·청소 미감지·센서 점검)는 서버가 처음 저장할 때 한 번 Slack으로 알리고, Pi는 같은 내용을 HA 앱 알림으로도 보낸다(DEC-16).
- 기기 유지보수([docs/device_maintenance.md](docs/device_maintenance.md#handoff))는 Pi의 매시·매일 점검 실행을 DB(점검 실행 기록·건강 기록·정비 항목)에 남긴다. 정비 항목의 이력(JSONB)에는 상태 변화와 함께 지금 바로 1회 알림을 보냈다는 표시(`notified`)·복구 알림 표시(`recovery_notified`)·바꾼 사람의 역할이 남는다 — 알림 중복 억제와 복구 알림 연결이 업무 항목 단위로 DB에 있다.
- 기기 유지보수가 Slack에 더한 것: 아침 브리핑의 기기 한 줄(정상이어도 한 줄, 못 읽으면 "읽지 못했어요"), 지금 바로 1회 두 경우(감시 멈춤·안전 기기 이상), 하루 전·2시간 전 사전 점검의 기기 줄(제목 "기기 사전 점검").
- Pi가 멈춘 것은 서버 밖의 외부 감시 서비스가 서버의 층별 확인 주소를 5분마다 물어 본다(`PROPOS_HEALTH_KEY`, 기기 13절 12번 — 서버 쪽은 2026-12-29 켰고 UptimeRobot 등록이 남았다, 기기 12.4. 등록 전에는 아침·밤 정기 작업만 묻는다) — 서버 자체가 죽은 것도 같은 감시가 안다. 외부 하트비트(Pi가 5분마다 내용 없는 접속, `PROPOS_HEARTBEAT_URL`)는 선택으로 남는다. 둘 다 서비스 가입·설정은 사람 몫이다.
- Pi 워처 로그는 줄마다 한국 시각을 남긴다(RF-30).

<a id="observability-flow"></a>

### 5.2 현재 관측 흐름

```mermaid
flowchart LR
  Browser[브라우저] --> Toast[Toast·inline error]
  Worker[Worker App] --> Alert[Alert·화면 상태]
  API[API·server] --> StructLog[구조화 로그 한 줄\n요청 번호·호출자·가린 문장]
  Shared[Pi·src 공유 코드] --> Console[console.* 문자열]
  Pi[Pi watcher] --> PiLog[프로세스 로그·상태 API]
  Pi --> HAApp[HA 앱 운영자 알림]
  Pi --> Heartbeat[외부 하트비트 서비스\n끊기면 운영자에게]
  Pi --> API
  API --> DB[(Postgres 업무 상태)]
  API --> KV[(KV watch·중복 억제)]
  API --> Slack[Slack 운영 알림]
  Cron[Cron] --> StructLog
  Cron --> Slack
  External[Google·FCM·SMS·HA] --> API
```

한 HTTP 요청(크론 한 번 포함)은 요청 번호로 응답(헤더·5xx 문장)과 그 요청이 남긴 서버 로그 전부를 잇는다. 그러나 실행을 넘는 흐름 전체를 하나의 번호로 묶어 검색하는 수단은 없다 — 만들지 않기로 했다(DEC-35: 운영 로그가 1시간만 남아 쓸 곳이 없다). 대신 `job.id`, `property_id`, `cleaner.id`, event UUID, watcher ID, token health key, 기기 점검 실행의 `source_ref`, 정비 항목 id와 알림 id(`notificationId`) 같은 업무 식별자를 영역별로 사용한다.

<a id="slack-vs-log-current"></a>

### 5.3 Slack과 로그의 현재 책임

| 채널 | 현재 사용 | 정본 여부 |
| --- | --- | --- |
| Postgres | 예약·이벤트·청소 job·notif·운영자·scope·delivery receipt, 내부 숙박·청소 의무, 배정 이력(추가 전용), 이상 기록(열림·안정화·해결과 그때 적용한 안정화 기준), 기기 대장·건강 기록·점검 실행 기록·정비 항목(알림 표시 이력) | 업무 상태의 주 근거 |
| KV | watch 갱신·만료·중복 알림 억제 등 단기 운영 메타데이터, 서버 오류(5xx) 기록 — 최근 200건·14일(DEC-35) | 제한된 운영 상태 근거 |
| console | 함수·route·외부 호출 실패 진단. 서버 전용 파일은 요청 번호·호출자가 든 가린 JSON 한 줄(구조화 로그) | 보존·검색·형식은 실행 환경에 의존 — 요청 번호로 찾는다 |
| Slack | 사람이 알아야 할 브리핑·배정 실패·복구·staleness·기기 감시 멈춤·안전 기기 이상. 서버 Slack(청소·정기 작업과 Pi 이벤트·기기 점검 알림)은 출구 하나([postSlack](server/cleaning/_slack.js))가 보내기 전에 경로 있는 URL·이메일·전화·`Bearer` 값을 가린다(이벤트·기기는 2026-12-23). 사람이 움직여야 하는 알림은 가린 뒤 끝에 `할 일:` 한 줄 — [운영자 조치 안내](docs/operator-runbook.md)의 그 알림 절로 가는 링크(DEC-36, 이름 목록 [_runbook.js](server/cleaning/_runbook.js)) | 알림 채널; 업무 원장·상세 로그 아님 |
| 외부 하트비트 서비스 | Pi 생존 신호(5분, 내용 없음) — 끊기면 서비스가 운영자에게 알림 | 관측 채널; 서버 정기 작업이 하루 두 번뿐인 틈을 메움 |
| UI Toast/Alert | 현재 사용자에게 즉시 피드백 | 세션성 표시; 운영 감사 근거 아님 |

서버 Slack 알림이 같은 일로 다시 오지 않게 막는 방법(2026-12-07 기준):

| 알림 | 다시 오지 않게 막는 것 |
| --- | --- |
| 청소 배정 실패(수동 처리 필요)·전원 거절 | 청소 일정 상태가 `ESCALATED`로 바뀌는 그 한 번(상태 조건이 든 `UPDATE`) |
| 미등록 담당자 예약 | KV — 예약 일정마다 하루 한 번, 보내는 중 표시는 1분 |
| 퇴실이 없어진 청소(RF-16) | KV — 숙소마다 알린 기록 |
| 기기 지금 바로 1회(감시 멈춤·안전 기기) | DB — 정비 항목 이력의 `notified`, 복구는 `recovery_notified`. 서버가 물은 워처 응답(DM-23, 층별 확인·정기 작업·Cloudflare 터널 알림)도 같다 — 확인·알림이 반복돼도 같은 멈춤은 한 번. 층별 확인은 그 앞에서 KV에 Pi마다 지난번 결과 하나를 두어 결과가 같으면 기록하러 가지도 않는다 |
| 하루 전 알림 실패 | 일정마다 전날 저녁 정기 작업 한 번, 보낸 일정은 KV 기록으로 건너뜀 |
| 앱 삭제 감지·FCM 토큰 오류 | 담당자 앱 상태를 바꾸면 다음부터 앱으로 보내지 않아 다시 나지 않는다 |
| 브리핑·결산·월간 배치·Watch 갱신 완료 | 정기 작업 한 번에 한 번 |
| 밤 결산의 서버 오류 한 줄(DEC-35) | KV — 지난 결산 뒤에 난 것만 싣고, Slack이 결산을 받았을 때만 보고 시각을 적는다(못 보냈으면 다음 밤에 다시). 0건이면 줄이 없다 |
| 브리핑·결산의 예약 가져오기 실패 한 줄(DEC-40) | 그 정기 작업이 실패했을 때만 그 브리핑·결산에 한 번. 계속 안 되면 하루 두 번 남고, 가져오면 사라진다 |
| 브리핑·결산의 감시 멈춤 한 줄(기기 DM-Q1) | 그 정기 작업이 워처에 물어 응답이 없거나 HA 연결이 끊겼을 때만 그 브리핑·결산에 숙소마다 한 번. 계속 멈춰 있으면 하루 두 번 남고, 돌아오면 사라진다([기기 유지보수 13절 10번](docs/device_maintenance.md#decisions)) |
| 시간대 변경 결과·취소 시 구글 일정 삭제 실패·취소 알림 못 받은 담당자·급한 새 예약·단체 요청 못 받은 담당자·앱 연결됨 | 사람의 저장·취소, 일정이 처음 생길 때, 요청 단계마다, 등록 한 번 |
| 토큰·Watch 실패, Watch 갱신 지연 | KV — 끊긴 뒤 한 번, 되면 "복구됨" 한 번(DEC-33). Calendar Watch는 캘린더마다(DEC-37, 이름 `calendar_watch:<캘린더>`, 알림은 숙소 이름). 캘린더 목록을 못 읽은 날은 `calendar_watch_list` 하나로 한 번, 그날 브리핑은 "확인하지 못했어요" 한 줄. 끊긴 동안은 아침 브리핑의 `🔌 구글 연결 실패 중 — …` 한 줄이 대신한다. 브리핑은 적기 전에 토큰을 새로 발급해 봐서 이미 고쳐진 것은 적지 않는다. Watch 재시도는 브리핑 바로 뒤에 돌아서, 그날 아침에 되살아난 Watch는 브리핑 한 줄 다음에 "복구됨"이 온다. KV를 못 쓰는 동안에는 알렸는지 모르므로 알린다(서버 인스턴스마다 한 번) |
| 담당자 앱 장기 미접속 | KV — 담당자마다 마지막 접속 시각을 남겨 7일을 넘은 날 한 번(DEC-32). 다시 접속했다가 또 7일을 넘으면 새로 한 번. 30일이면 비활성 전환 한 번 |

마지막 두 줄은 Slack이 받았을 때만 알린 기록을 남긴다 — 못 보냈으면 다음 실패나 다음 날 아침에 다시 보낸다. "복구됨"은 다시 보내지 않는다 — 못 받았어도 다음 날 브리핑에서 실패 줄이 사라진다. 시간 간격으로 되풀이되는 알림은 없다(DEC-12). 서버(`api/events`)가 보내는 Pi 이벤트 알림(숙소 + 정해진 이름 + 이벤트 링크 — 지금은 대시보드 첫 화면이 열린다, [10.1](#err-todo-now))·기기 알림도 같은 출구로 가린다 — 이벤트 링크는 경로가 있어 가린 뒤에 붙인다(2026-12-23). Pi가 보내는 입실 준비 안전 알림(Pi가 만든 문장)만 Pi와 같이 쓰는 `server/slackNotifier.js`로 따로 간다 — 서버에 닿지 못할 때의 길이고, Pi로 보내는 파일 목록을 늘리지 않으려고 가리기를 가져오지 않는다.

<a id="sensitive-data-current"></a>

### 5.4 민감정보 관측 [PII-CURRENT]

현재 코드에서 다음 위험 지점이 확인된다.

| 지점 | 현재 관측 | 위험 |
| --- | --- | --- |
| SMS 오류 로그 | 전화번호는 끝 4자리만(`***-5678`), 게이트웨이 응답 본문은 싣지 않고 상태만, 오류 문장은 가린 뒤(2026-12-06) | 해소 — 전에는 전화번호와 응답 본문을 그대로 남겼다 |
| 담당자를 가리키는 Slack | 이름만 싣는다 — 첫 연결은 2026-11-26(RF-57), 앱 삭제 감지·FCM 토큰 오류·장기 미접속은 2026-12-04(RF-60). 이름이 비면 `이름 없음`. 배정 완료·취소 안내를 보낼 때도 담당자 이름을 읽어 넘긴다 | 해소 — 전에는 이름이 없으면 전화번호를 대신 썼다 |
| FCM token | Worker API body/query/Bearer에 사용 | URL·body dump·오류 detail에 남으면 자격정보 노출 |
| iCal URL | 숙소 설정(`property_cleaning_config.ical_url`)과 브라우저 저장소에만 저장, `/api/config`·proxy에서 사용. 서버 예약 동기화가 예약 행 출처(`property_reservations.source_ref`)에 주소를 복사하던 것은 이름표 `ical:<숙소>`로 고쳤고, 운영 DB에 남아 있던 행도 정리했다(RF-63, 2026-12-06) | 해소 — 주소 자체가 비밀 토큰을 포함한다. 예약 행 출처는 어느 API 응답에도 실리지 않아 밖으로 나가지는 않았다 |
| Google OAuth 오류 | 토큰 실패 사유는 구글 응답의 `error`·`error_description` 두 칸만(각 200자, `googleOAuthReason`). OAuth 실패 응답은 안내 문장 + 요청 번호(`GOOGLE_AUTH_FAILED`), 사유는 구조화 로그에만(2026-12-06) | 해소 — 전에는 응답 원문 전체를 오류 문장에 넣었다. Watch 등록 거절·청소 칸(블로커) 생성 실패도 구글 응답의 `error.status`·`reason`만(`googleApiReason`, RF-62) |
| DB 상세 오류 | 초기 delivery는 PostgreSQL DETAIL을 safe error로 치환. API 5xx 구조화 로그는 오류 요약에 SQLSTATE·제약 이름만 싣고 DETAIL·WHERE는 버린다. 청소 API 상위 catch는 전에 거절 토큰이 든 경로를 로그에 남겼다 — 지금은 `operation`만 | 보호 있음 |
| API 5xx 응답·서버 로그 | 응답에는 고정 문장 + 요청 번호. 서버 전용 파일의 로그(5xx 경계·`console.*` 전부)는 URL 출처만·전화 끝 4자리·이메일 첫 글자·`Bearer` 값 제거, 비밀 이름 칸(`token`·`cookie`·`password`·`webhook` 등)은 `[REDACTED]` | 보호 있음 — Pi 공유 파일·`src/` 공유 코드·`scripts/`의 로그는 아직 문자열 그대로([5.1](#current-log-inventory)) |
| 서버 Slack(청소·정기 작업·이벤트·기기) | 보내기 전에 경로 있는 URL은 출처만, 이메일은 첫 글자 + 도메인, 전화는 끝 4자리, `Bearer` 값은 지운다(`postSlack` → `slackSafeText`, 이메일은 2026-12-07 DEC-31) — 토큰·Watch 실패의 `사유:`에 끼어드는 오류 문장(네트워크·KV 오류 등) 대비. 이름·숙소·날짜·건수는 그대로 | 보호 있음 — 미등록 담당자 예약 알림도 가린 이메일에 숙소·날짜를 붙인다. 누구인지는 구글 캘린더의 그 날짜 일정에서 본다. Pi의 입실 준비 안전 알림(`slackNotifier.js`)만 따로([5.3](#slack-vs-log-current)) |
| 하트비트 주소 | 주소 안에 비밀 토큰이 있어 로그에 찍지 않는다. https가 아니면 주소 없이 경고 한 줄 | 보호 있음 |
| 기기 정비 이력 | 바꾼 사람은 역할(관리자·운영자)만 남는다 | 개인 식별은 없지만, 운영자가 여럿이면 누가 바꿨는지 추적할 수 없다 |

마스킹 규칙은 [7.4](#target-masking)(2026-12-06 승인)이고, 공통 함수는 [redact.js](server/observability/redact.js)다. 적용: 서버 전용 파일의 모든 로그, 서버 Slack의 경로 있는 URL·전화·`Bearer`(청소·정기 작업 2026-12-06, 이벤트·기기 2026-12-23). Pi 공유 파일·`src/` 공유 코드·`scripts/`의 로그는 고칠 때마다 이 함수를 쓴다.

---

<a id="current-gaps"></a>

## 6. 현재 구조의 문서화된 한계 [CURRENT]

| ID | 한계 | 영향 | 현재 완화 |
| --- | --- | --- | --- |
| ERR-L01 | ~~공통 오류 class·code catalog 없음~~ | 같은 실패가 route마다 다른 status/body | 해소(운영 반영 2026-12-06): [errorCatalog.js](server/observability/errorCatalog.js)·[appError.js](src/domain/appError.js) + 목록 시험. 문장은 여전히 route마다 다르다 |
| ERR-L02 | ~~중앙 error middleware 없음~~ | `err.message` 노출과 고정 메시지가 공존 | 해소(운영 반영 2026-12-06): 오류 경계가 12개 진입 파일 전부. 관리자 502 원문도 RF-62로 고정 문장([3.2](#response-shapes)) |
| ERR-L03 | JSON·HTML·빈 body 혼재 | client 공통 처리 어려움 | 화면이 부르는 API는 오류도 모두 JSON(청소 API 405 정리, 2026-12-07 — [3.2](#response-shapes)). 남은 JSON 아닌 응답은 정기 작업·구글 웹훅·담당자 링크·CCTV 사진처럼 화면이 글을 읽지 않는 곳. Vercel이 직접 답하는 오류도 원문을 띄우지 않는다(DEC-34, 네 곳이 공용 함수) |
| ERR-L04 | 실행을 넘는 correlation ID 없음 | 예약→청소 일정→다음 크론의 요청→webhook 한 흐름 검색 어려움 | 요청 번호가 한 실행(HTTP 요청·크론 한 번) 안의 응답과 모든 서버 로그를 잇는다(운영 반영 2026-12-06, [10.3](#err-todo-done)). 실행을 넘는 흐름은 업무 ID로 — DB 칸은 만들지 않는다(DEC-30), 실행을 넘는 번호도 만들지 않는다(DEC-35). 지나간 5xx는 KV 서버 오류 기록의 요청 번호·가린 원인으로 찾는다 |
| ERR-L05 | ~~구조화 로그가 API 5xx에만~~ | 검색·집계·alert 기준 불일치 | 서버 전용 파일의 `console.*` 전부가 한 줄 JSON(운영 반영 2026-12-06, [console.js](server/observability/console.js)). 남은 문자열 로그: Pi 공유 파일·`src/` 공유 코드·`scripts/`([5.1](#current-log-inventory)) |
| ERR-L06 | 마스킹 공통 함수를 일부 로그만 거침 | phone/email/iCal URL/token 노출 위험 | [redact.js](server/observability/redact.js) — 서버 전용 파일의 모든 `console.*`가 거친다(운영 반영 2026-12-06). 남은 곳: L05와 같은 문자열 로그 |
| ERR-L07 | Slack 책임 범위가 중앙 정의되지 않음 | 상세 로그와 사람 알림이 섞일 수 있음 | 서버 Slack 출구 하나가 URL·이메일·전화·`Bearer` 값을 가린다(청소·정기 작업 `9a4f16a`, 이메일은 DEC-31, Pi 이벤트·기기 점검 2026-12-23). Pi의 입실 준비 안전 알림만 Pi 출구. 시간 간격으로 되풀이되는 알림 없음 — 알림별 점검표([5.3](#slack-vs-log-current), DEC-32·33). 조치 안내 링크는 DEC-36, 문장은 그대로 두기로 했다 |
| ERR-L08 | 일부 UI가 서버 `error.message`를 직접 표시 | 내부 문구·provider detail 노출 가능 | 5xx는 고정 문장 + 요청 번호(운영 반영 2026-12-06), 4xx는 route가 정한 안전한 문장. 관리자 502 원문·iCal `assignmentRepair.error`도 고정 문장 + 요청 번호(RF-62). Vercel이 직접 답한 오류(JSON 아님)는 `서버가 응답하지 못했어요 (HTTP 504)` — 청소 관리·기기 관리·모니터링 버튼·스마트홈 호출이 공용 함수 하나([apiResponse.js](src/infrastructure/apiResponse.js))를 쓴다(DEC-34) |
| ERR-L09 | retry가 delivery·SMS·cron·polling·Pi 대기열에 분산 | 중첩 retry·중복 외부 효과 검토 필요 | 점검(2026-12-07): 최초 요청 발송은 내구 상태로 최대 3회(quota·429만)이고 그 안의 문자 함수는 재시도하지 않는다. 앱 알림은 `firebase-admin`이 안에서 503·연결 끊김·시간 초과에 최대 4번 더 보낸다 — 바깥 재시도와 조건이 달라 횟수가 곱해지지는 않지만, 응답만 잃었으면 같은 알림이 두 번 갈 수 있다 — 청소·단계마다 같은 이름표를 붙여 안드로이드 알림 목록에는 하나로 보인다(DEC-38, 앱을 보고 있을 때는 앱 화면이 받은 만큼). 옛 알림 경로의 문자도 429만 최대 3번이고, 앱 알림이 확정 실패일 때만 문자로 넘긴다(DEC-38, 2026-12-14) — 운영에는 문자 설정이 없다([4.2](#retry-matrix)). 그 밖의 반복(이상 기록 열기 3회·알림 토큰 충돌 5회, KV 라이브러리의 네트워크 오류 5회)은 DB·KV 안의 일이라 사람에게 나가지 않는다. 기기 알림은 항목 이력 표시 |
| ERR-L10 | 서버가 Pi 멈춤을 하루 두 번(아침·저녁 정기 작업)만 확인 | 밤에 Pi가 멈추면 최대 약 14시간 늦게 안다 | 외부 하트비트(코드 있음, Pi 반영·서비스 가입 전 — 2026-12-06 기준) |

"운영 반영 2026-12-06"은 `c5f6b7b`(L01·L02·L08)와 `8e054c6`(L04~L06의 요청 맥락·서버 `console.*` 구조화), `9a4f16a`(L07의 Slack 출구 가리기)가 운영에 배포된 상태다. 운영 401 응답에 `code`·`requestId`·`X-Request-Id`가 붙는 것을 확인했다. 2026-12-07 아침 정기 작업의 운영 로그에서 우리 서버가 남긴 줄이 모두 JSON이고 같은 `requestId`와 `"actorType":"cron"`을 다는 것도 확인했다(JSON이 아닌 줄은 `pg` 라이브러리의 경고 하나 — DEC-38로 없앴다). 5xx 고정 문장과 그 로그 한 줄은 2026-12-15에 운영에서 일부러 한 번 내서 확인했다([10.3](#err-todo-done)). Pi와 같이 쓰는 파일(`server/haProxy.js`·워처 등)은 이번에 바꾸지 않았다 — Pi 쪽 로그는 그대로다.

---

<a id="target-model"></a>

## 7. 권장 목표 구조 [TARGET · 일부 구현]

이 절은 목표 규칙이다. 2026-12-06에 7.1(공통 오류 타입)·7.2(응답 모양 — 사용자 결정으로 "덧붙이기"로 바꿈)·7.3(5xx 경계 로그만)·7.4(승인, 공통 함수)를 구현했다(운영 반영 2026-12-06). 같은 날 7.3의 `actorType`과 서버 전용 파일 전체의 구조화를 더했다(운영 반영). 7.5·7.6, 7.3의 `correlationId`(DEC-35로 만들지 않기로), `BusinessResult` 공통 타입은 구현하지 않았다. 각 절에 무엇이 구현됐는지 적는다.

<a id="target-exception-hierarchy"></a>

### 7.1 권장 예외 하이어라키

```mermaid
classDiagram
  class AppError {
    +code
    +httpStatus
    +safeMessage
    +retryable
    +cause
    +details
  }
  AppError <|-- ValidationError
  AppError <|-- AuthenticationError
  AppError <|-- AuthorizationError
  AppError <|-- NotFoundError
  AppError <|-- ConflictError
  AppError <|-- RateLimitError
  AppError <|-- DependencyError
  AppError <|-- PersistenceError
  AppError <|-- InternalError

  class BusinessResult {
    +status
    +reasonCode
    +nextAction
  }
```

권장 분리:

- `AppError`: 요청 처리·기술 실패를 API 경계로 전달.
- `BusinessResult`: `CANCELLED`, `ESCALATED`, `UNKNOWN`, `PARTIAL`처럼 업무적으로 보존해야 하는 결과.
- provider 원문은 `cause` 또는 제한된 내부 `details`에 두고 `safeMessage`와 분리.
- 기존 delivery result는 없애기보다 공통 오류 경계와 연결.

구현(2026-12-06): [appError.js](src/domain/appError.js) — `httpStatus`는 `status`, `safeMessage`는 4xx면 `message`, 5xx면 `publicMessage`(없으면 고정 문장)로 했다. `BusinessResult`는 공통 타입으로 만들지 않았다 — 업무 결과는 지금처럼 각 경로의 결과 객체다.

<a id="target-error-envelope"></a>

### 7.2 HTTP 오류 envelope — "덧붙이기" (2026-12-06 사용자 결정, 구현)

```json
{
  "error": "날씨 정보를 가져오지 못했어요 (요청 번호 req_0123456789ab)",
  "code": "UPSTREAM_BAD_RESPONSE",
  "requestId": "req_0123456789ab"
}
```

- 처음 제안(`{ ok:false, error:{ code, message, retryable, requestId } }`)은 버렸다. `error`를 객체로 바꾸면 화면 7곳과 이미 설치된 담당자 앱(`body.error`를 문자열로 읽음)이 깨진다. 그래서 `error` 문자열은 그대로 두고 `code`·`requestId`만 더한다. 경로별 칸(`issues`·`dataProfile`·`data_origin` 등)도 그대로 둔다.
- `code`: 경로가 정한 것(`NAME_TAKEN` 등), 없으면 상태 기본값. 목록 정본은 [errorCatalog.js](server/observability/errorCatalog.js).
- 5xx: `error`는 고정 문장(또는 운영자가 할 일을 알려야 하는 곳만 안내 문장) + 요청 번호. 원인은 응답에 싣지 않는다.
- `retryable`은 응답에 싣지 않는다 — `AppError.retryable`로만 둔다(자동 재시도는 하지 않는다).

status 매핑(구현 — 상태 기본 code):

| 목표 code 범주 | HTTP | 자동 재시도 기본값 | 사용자 행동 |
| --- | ---: | --- | --- |
| `VALIDATION_FAILED` (+ 경로별 `INVALID_INPUT` 등) | 400 | 아니오 | 입력 수정 |
| `AUTH_REQUIRED` | 401 | 로그인 후 원 요청 재평가 | 로그인 |
| `FORBIDDEN` | 403 | 아니오 | 관리자 요청 |
| `NOT_FOUND` | 404 | 아니오 | 대상·scope 확인 |
| `METHOD_NOT_ALLOWED` | 405 | 아니오 | 호출 방식 수정 |
| `CONFLICT` (+ `NAME_TAKEN`·`ITEM_CLOSED` 등) | 409 | 재조회 후 조건부 | 최신 상태 확인 |
| `UNPROCESSABLE` | 422 | 아니오(Pi는 그 실행을 버림) | 대장·설정 확인 |
| `RATE_LIMITED` | 429 | `Retry-After` 뒤 | 대기 |
| `UPSTREAM_BAD_RESPONSE` | 502 | 조건부 | 상태 확인 후 재시도 |
| `DEPENDENCY_UNAVAILABLE` | 503 | backoff | 잠시 후 재시도·장기면 운영자 |
| `INTERNAL_ERROR` | 500 | 기본 자동 재시도 금지 | requestId로 문의 |
| `UPSTREAM_TIMEOUT` | 504 | 조건부 | 잠시 후 재시도 |

<a id="target-log-rules"></a>

### 7.3 권장 로그 레벨·필수 필드 [LOG-TARGET]

| level | 사용 기준 | Slack 여부 |
| --- | --- | --- |
| `DEBUG` | 개발·진단용 세부 분기, 운영 기본 비활성 | 없음 |
| `INFO` | 정상 업무 전이·외부 접수 확인·cron 단계 완료 | 보통 없음 |
| `WARN` | 재시도 예정·부분 실패·staleness·업무 보류 | 사람이 조치해야 할 때만 |
| `ERROR` | 요청 실패·재시도 한도·데이터 저장 실패·의존성 장기 장애 | 중복 억제 후 운영 알림 가능 |
| `FATAL` | 프로세스 지속 불가·원장 무결성 위험 | 즉시 운영 알림 |

모든 서버 로그에 권장하는 필드:

| 필드 | 의미 | 비고 |
| --- | --- | --- |
| `timestamp` | UTC ISO 시각 | 표시 시 KST 변환 가능 |
| `level` | DEBUG/INFO/WARN/ERROR/FATAL | 문자열 고정 |
| `service` | `api`, `cron`, `watcher`, `cleaning` 등 | 실행 주체 |
| `operation` | `ical.sync`, `cleaning.dispatch` 등 | 검색 가능한 고정 이름 |
| `requestId` | 한 HTTP 요청 | 응답 header와 body 안전 필드에 연결 |
| `correlationId` | 예약→job→delivery→webhook 전체 | 외부 호출 header·DB receipt와 연결 검토 |
| `actorType` | admin/operator/pi/cron/worker/system | 개인 식별자는 별도 |
| `propertyId` | 업무 범위 | 민감도 검토 후 canonical ID |
| `jobId`, `eventId`, `watcherId` | 해당할 때의 업무 ID | token을 대신해 사용 |
| `outcome` | accepted/retryable/failed/unknown | 예외와 업무 결과 분리 |
| `errorCode` | 고정 catalog code | provider message와 분리 |
| `durationMs` | 외부·DB·전체 처리 시간 | 성능·timeout 분석 |

구현(2026-12-06): [logger.js](server/observability/logger.js)가 이 모양의 JSON 한 줄을 만든다. API 오류 경계(5xx)는 `timestamp`·`level`·`service`·`operation`·`requestId`·`actorType`·`method`·`status`·`durationMs`·`errorCode`·`error`(가린 요약)를 싣는다. 서버 전용 파일의 `console.*`는 같은 맥락 칸(요청 안일 때 `service`·`operation`·`requestId`·`actorType`)에 `tag`·`message`·`details`·`error`를 싣는다. 업무 ID는 지금 문장 안에 있다(예: `취소 알림 실패 (담당자 ID)`) — 칸으로 꺼내는 것은 그 로그를 고칠 때 한다. `correlationId`는 채우지 않는다.

<a id="target-masking"></a>

### 7.4 개인정보·자격정보 마스킹 [PII-TARGET · 2026-12-06 승인]

사용자가 아래 표를 그대로 승인했다. 공통 함수는 [redact.js](server/observability/redact.js) — 비밀 이름 칸은 `[REDACTED]`(있는지 여부 boolean·개수 number는 남긴다), URL은 출처만(`postgres://user:pw@…`의 사용자·비밀번호도 빠진다, 호출 위치의 `file://`는 남긴다), 전화 끝 4자리, 이메일 첫 글자 + 도메인, `Bearer`·`Basic` 값 제거, 오류 요약은 SQLSTATE·제약 이름만. Slack의 담당자 이름 규칙(RF-57·60)은 그대로다.

| 데이터 | 로그·Slack 규칙 |
| --- | --- |
| 비밀번호·session cookie·OAuth token·FCM token·webhook secret·Pi secret | 절대 기록 금지 |
| Authorization·Cookie header | 전체 제거; 존재 여부만 boolean |
| iCal URL·booking URL | origin과 안전한 path label만; query·fragment 제거 |
| 전화번호 | 마지막 4자리만 또는 안정적 내부 worker ID 사용 |
| 이메일 | 필요 시 local 일부+domain 마스킹; 기본은 worker ID |
| guest name·메시지·숙소 상세 주소 | 운영 로그에 기본 기록 금지; 업무 UI·원장 접근 권한으로 제한 |
| provider response body | allowlist 필드만 구조화; 원문 전체 dump 금지 |
| DB error detail·query params | SQLSTATE·constraint만; row/detail·비밀 snapshot 제거 |

<a id="target-slack-boundary"></a>

### 7.5 권장 Slack·로그 책임 분리 [SLACK-TARGET]

```mermaid
flowchart TD
  Event[오류·업무 결과] --> Store[DB/KV 상태 저장]
  Event --> Log[구조화 로그\n진단 근거]
  Event --> Decide{사람의 행동이\n지금 필요한가?}
  Decide -->|아니오·자동 재시도| LogOnly[로그만·metric 집계]
  Decide -->|예·즉시| Alert[Slack 요약 알림]
  Alert --> Link[requestId·jobId·dashboard 링크]
  Alert -. 상세 원문 금지 .-> Log
```

권장 책임:

- DB/KV: 현재 업무 상태와 재시도 판단의 정본.
- 로그: 개발자·운영자가 원인을 추적할 상세 진단 근거.
- Slack: 사람이 지금 판단·조치할 사건의 짧은 요약.
- UI: 현재 사용자에게 필요한 다음 행동.
- Slack 메시지에는 token·전화번호·이메일·provider 원문을 넣지 않고 업무 ID와 안전한 dashboard 링크만 둔다.
- 같은 `correlationId + errorCode + 대상`은 시간창 내 중복 억제하고, 복구 알림은 실패 알림과 연결한다.

구현(2026-12-06): 청소·정기 작업 Slack 출구 하나(`postSlack`)가 보내기 전에 경로 있는 URL·이메일·전화·`Bearer` 값을 가린다 — 문장을 만드는 곳이 오류 원문을 끼워 넣어도 출구에서 막는다(이메일은 2026-12-07, DEC-31). 2026-12-23부터 Pi 이벤트·기기 점검 알림도 이 출구로 간다(이벤트 링크는 가린 뒤 붙인다). 중복 억제는 공통 장치를 새로 만들지 않고 알림마다 이미 있는 장치(상태 전환·KV·정비 항목 이력)를 점검표로 정리했다([5.3](#slack-vs-log-current)). 조치 안내 링크(2026-12-15, DEC-36): 사람이 움직여야 하는 알림 — 배정 실패·체크인 전 청소 미배정·미등록 담당자·앱 연결 없는 담당자 건너뜀·퇴실이 없어진 청소·취소 알림 실패·시간대 옮기기 실패·하루 전 알림 실패·담당자 앱·구글 토큰·Watch·손님 불만·월간 작업 일부 실패·밤 결산의 서버 오류 줄·예약을 가져오지 못한 날의 줄(DEC-40) — 끝에만 `할 일:` 링크 한 줄을 붙인다. 문장은 그대로다. 링크는 출구가 가린 뒤에 붙인다(경로 있는 URL이라 앞에 붙이면 지워진다). 붙이지 않는 것: 알려 주기만 하는 알림(브리핑·배정 완료·갱신 완료·복구됨 등), 문장 끝에 이미 `할 일:`이 있는 기기 알림, 이벤트 알림(할 일이 문장에 있다). 안내 문서는 공개 저장소에 있어 비밀값·연락처를 넣지 않는다 — [TC-RUNTIME-RUNBOOK-LINKS](tests/unit/s179.operator-runbook-links.test.js)가 이름마다 절이 있는지, 문서에 비밀값 모양이 없는지 본다. Slack에 요청 번호를 붙이는 것은 밤 결산의 서버 오류 줄뿐이다(DEC-35).

<a id="target-retry-policy"></a>

### 7.6 권장 공통 재시도 정책

1. 외부 효과가 시작됐는지 기록하기 전에 네트워크 호출하지 않는다.
2. `FAILED`와 `UNKNOWN`을 분리한다.
3. 멱등 키·조건부 update·provider receipt 없이 자동 재시도하지 않는다.
4. `retryable`, `nextAttemptAt`, `attempt`, `maxAttempts`를 한 소유 계층에서 결정한다.
5. 하위 transport retry와 상위 job retry가 중첩되지 않게 전체 최대 횟수를 계산한다.
6. 429는 `Retry-After`, 5xx·timeout은 provider 접수 가능성을 먼저 판정한다.
7. 재시도 한도·필수 설정 누락·영구 자격 오류는 운영자 개입으로 전환한다.
8. 재시도 성공 후 동일 incident의 복구 상태를 기록하고 필요할 때만 Slack으로 알린다.

---

<a id="implementation-path"></a>

## 8. 적용 순서 [1~7 운영 반영]

2026-12-06 사용자 결정: 1~5번만 하고 6·7번은 필요해질 때까지 보류한다(DEC-30 — 정한 것은 [10.2](#err-todo-rules)). 요청 번호는 로그·응답에만 두고 DB 칸은 만들지 않는다. 2026-12-14 사용자가 6번(DEC-35)과 7번(DEC-36)을 정했다.

| 우선순위 | 문서·설계 작업 | 코드 적용 시 전제 | 상태 |
| ---: | --- | --- | --- |
| 1 | 현재 error code·status·응답 shape catalog 고정 | 동작 변경 없이 contract test부터 | 운영 반영 — [errorCatalog.js](server/observability/errorCatalog.js), [TC-RUNTIME-ERROR-CATALOG](tests/unit/s171.error-catalog.test.js) |
| 2 | 민감정보 inventory와 마스킹 규칙 승인 | 운영 로그·Slack 수신자·보존 정책 확인 | 승인(7.4 그대로)·운영 반영 — [redact.js](server/observability/redact.js), [TC-RUNTIME-REDACT](tests/unit/s171.observability-redact.test.js) |
| 3 | requestId·operation·업무 ID 최소 구조화 | 기존 console와 병행 기간 필요 | 운영 반영 — requestId·operation(5xx 로그, `c5f6b7b`), 요청 맥락(한 실행의 모든 서버 로그에 요청 번호·호출자), 서버 전용 파일 `console.*` 구조화(`8e054c6`) — 업무 ID는 문장 안 |
| 4 | API error envelope adapter | 기존 client 호환 전략 필요 | 운영 반영 — 덧붙이기(7.2), [TC-RUNTIME-ERROR-BOUNDARY](tests/handler/s171.observability-error-boundary.test.js) |
| 5 | 공통 error type 도입 | domain business result와 분리 | 운영 반영 — 타입 도입, 쓰는 곳은 일부([2.3](#custom-errors) ERR-C08) |
| 6 | correlationId·metric·alert dedupe | DB/KV 저장 위치와 비용 결정 | 운영 반영 — 한 실행 안은 요청 번호로 잇는다(`8e054c6`), 알림 중복 억제는 알림별 점검표([5.3](#slack-vs-log-current)), 오류 건수는 KV 서버 오류 기록과 밤 결산 한 줄(DEC-35). 실행을 넘는 번호는 만들지 않는다(DEC-35) |
| 7 | Slack 메시지 최소화·runbook 링크 | 운영자 행동 기준 승인 | 운영 반영 — 출구에서 URL·이메일·전화·`Bearer` 가리기(7.4, DEC-31), 시간 간격 재알림 없애기(DEC-32·33), 사람이 움직일 알림 끝의 `할 일:` 링크와 [운영자 조치 안내](docs/operator-runbook.md)(DEC-36, [7.5](#target-slack-boundary)). 문장은 줄이지 않는다(DEC-36) |

6번의 알림 중복 억제·복구 알림 연결은 기기 넘기기가 정비 항목 이력(`notified`·`recovery_notified`)으로 업무 단위에서 이미 하고 있다([5.1](#current-log-inventory)). 공통 구조를 만들 때 이 방식을 기준 사례로 본다.

6·7번 가운데 한 것은 한 실행 안의 요청 번호(3번의 연장), Slack 출구 가리기(7.4), 알림별 반복 막기 점검, 사용자가 2026-12-07에 정한 것(DEC-31~33), 서버 오류 기록(DEC-35), 조치 안내 링크(DEC-36)다. 지금 문장은 줄이지 않는다(DEC-36).

---

<a id="error-evidence"></a>

## 9. 근거와 검증

운영자 알림 출구와 코드·테스트 매핑은 [봇 지도의 `ALR`](documentation_traceability.md#alr)과 [`*>ALR` 인터페이스](documentation_traceability.md#i-alr)가 소유한다. 현재 구현의 문서 충돌·모호성은 [refactoring_mdfile.md](refactoring_mdfile.md)에만 기록하고, 실제 소스 리팩터링 작업 상태는 복제하지 않는다.

### 격리 시험 근거

아래 연결은 현재 구현의 실패·재시도·기록을 확인하는 대표 시험이다. 현재 한계와 목표 구조는 각각 6절과 7절에서 다룬다. 실행 수준과 검증 단계는 [시험 목록](tests/tc-registry.yaml)에서 확인한다.

| 실패·관측 계약 | 대표 시험 |
| --- | --- |
| ERR-T01 · 필수값·형식 오류 | [TC-REC-EVENT-INGESTION-CONTRACT](tests/handler/s105.event-ingestion-contract.test.js) · [TC-DEV-HA-API-HANDLERS](tests/handler/s10.ha-api-handlers.test.js) |
| ERR-T02 · 인증·숙소 권한 거절 | [TC-AUTH-OPERATOR-AUTH](tests/handler/s76.operator-auth.test.js) · [TC-AUTH-OPERATOR-SCOPE-HANDLERS](tests/handler/s78.operator-scope-handlers.test.js) · [TC-AUTH-WATCHER-AUTH](tests/handler/s122.watcher-auth.test.js) |
| ERR-T03 · 상태 충돌·거절·취소 | [TC-WRK-JOB-CANCELLATION](tests/handler/s30.job-cancellation.test.js) · [TC-WRK-CLEANING-DECLINE](tests/handler/s13.cleaning-decline.test.js) · [TC-SCH-RESERVATION-CHANGES-SQL](tests/integration/s115.reservation-changes-sql.test.js) |
| ERR-T04 · HA 연결·구글 토큰 장애 | [TC-AUTH-OPERATOR-DEVICE-SCOPE](tests/handler/s79.operator-device-scope.test.js) · [TC-AUTH-TOKEN-HEALTH](tests/handler/s80.token-health.test.js) |
| ERR-C01 · 숙소 이름 오류·충돌 | [TC-REC-PROPERTY-IDENTITY-INTEGRITY](tests/handler/s69.property-identity-integrity.test.js) · [TC-REC-PROPERTY-NAME-UNIQUE-SQL](tests/integration/s69.property-name-unique-sql.test.js) |
| ERR-C02 · Pi 이벤트·상태 전환 오류 | [TC-DEV-MANUAL-WATCHER-EVENTS](tests/handler/s101.manual-watcher-events.test.js) · [TC-STA-WATCHER-SHUTDOWN](tests/handler/s104.watcher-shutdown.test.js) |
| ERR-C03 · 최초 발송 저장 실패와 요청 복구 | [TC-WRK-CLEANING-INITIAL-DELIVERY](tests/integration/s109.cleaning-initial-delivery.test.js) |
| ERR-C04 · 토큰 저장 오류·롤백·비공개 정보 보호 | [TC-WRK-WORKER-TOKEN-SQL](tests/integration/s111.worker-token-sql.test.js) |
| ERR-C05 · 접수·거절·응답 유실 | [TC-WRK-CLEANING-DELIVERY-RESULTS](tests/handler/s108.cleaning-delivery-results.test.js) · [TC-WRK-CLEANING-INITIAL-DELIVERY](tests/integration/s109.cleaning-initial-delivery.test.js) |
| ERR-C06 · 기기 정비 동작 거절(400·404·409) | [TC-DEV-MAINTENANCE-API](tests/handler/s170.device-maintenance-api.test.js) · [TC-DEV-MAINTENANCE-SCREEN-SQL](tests/integration/s170.device-maintenance-screen-sql.test.js) |
| ERR-C07 · Pi 기기 점검 전송의 버림(400·422)·대기열 재전송 | [TC-DEV-HEALTH-API](tests/handler/s168.device-health-api.test.js) · [TC-DEV-HEALTH-RUNNER](tests/handler/s168.device-health-runner.test.js) |
| ERR-C09 · Pi 이상 기록의 기준 어긋남 — 422·서버 오류 기록·밤 결산 한 줄(DEC-41) | [TC-STA-NOISE-DETECTOR](tests/handler/s153.rf25-noise-detector.test.js) · [TC-STA-VACANT-ENERGY-DETECTOR](tests/handler/s154.rf25-vacant-energy-detector.test.js) · [TC-STA-DEVICE-OFFLINE-DETECTOR](tests/handler/s155.rf25-device-offline-detector.test.js) · [TC-RUNTIME-SERVER-ERROR-LEDGER](tests/handler/s177.server-error-ledger.test.js) |
| 기기 지금 바로 1회 알림·Slack 실패 시 다시 보내기·감시의 감시·하트비트 | [TC-DEV-HANDOFF-WIRING](tests/handler/s169.device-handoff-wiring.test.js) · [TC-DEV-HANDOFF-SQL](tests/integration/s169.device-handoff-sql.test.js) · [TC-DEV-HEALTH-WATCHDOG](tests/integration/s168.device-health-watchdog-sql.test.js) |
| 서버가 물은 워처 응답(DM-23)·Cloudflare 터널 알림 — 끊긴 곳 가르기, 지금 바로 1회·다시 정상, 한 멈춤에 알림 하나, 웹훅 비밀값(503·401) | [TC-DEV-WATCHER-STOP-LINE](tests/handler/s198.watcher-stop-line.test.js) · [TC-DEV-TUNNEL-ALERT](tests/handler/s199.tunnel-alert.test.js) · [TC-DEV-WATCHER-RESPONSE-SQL](tests/integration/s199.watcher-response-sql.test.js) |
| 층별 확인 — 층 다섯·처음 끊긴 층에서 멈춤, 끊기면 503, 흔들림 한 번 더, 바뀔 때만 기록(같으면 DB 안 열기), KV 없음·KV 실패·기록 실패·Slack 실패, 끊김 503과 집 터널 530 HA 중계 실패는 서버 오류 기록에서 빼기, 비밀값(503·401) | [TC-DEV-LIVENESS-LADDER](tests/handler/s200.liveness-ladder.test.js) · [TC-RUNTIME-SERVER-ERROR-LEDGER](tests/handler/s177.server-error-ledger.test.js) · [TC-AUTH-OPERATOR-DEVICE-SCOPE](tests/handler/s79.operator-device-scope.test.js) |
| [자동 재시도와 보류](#retry-intervention) | [TC-WRK-CLEANING-INITIAL-DELIVERY](tests/integration/s109.cleaning-initial-delivery.test.js) · [TC-REC-EVENT-DELIVERY](tests/handler/s106.event-delivery.test.js) |
| ERR-L01·L02·L03·L04 · API 오류 경계(code·요청 번호 덧붙이기, 5xx 고정 문장, 화면이 부르는 청소 API의 405 JSON)·응답 code 목록 | [TC-RUNTIME-ERROR-BOUNDARY](tests/handler/s171.observability-error-boundary.test.js) · [TC-RUNTIME-ERROR-CATALOG](tests/unit/s171.error-catalog.test.js) |
| ERR-L05·L06 · 구조화 로그 한 줄·가리기·공통 오류 타입 | [TC-RUNTIME-REDACT](tests/unit/s171.observability-redact.test.js) |
| ERR-L04·L05·L06·L07 · 요청 맥락(한 실행의 로그에 같은 요청 번호·호출자)·서버 `console.*` 구조화·Pi 공유 파일 제외 계약·Slack 출구 가리기(이메일 포함) | [TC-RUNTIME-REQUEST-CONTEXT](tests/handler/s173.observability-request-context.test.js) |
| ERR-L08 · 화면의 서버 오류 문장 — 우리 서버의 문장은 그대로, Vercel이 직접 답한 오류는 한국어 고정 문장(DEC-34) | [TC-RUNTIME-SCREEN-ERROR-MESSAGE](tests/unit/s174.api-error-message.test.js) |
| 되풀이하지 않는 운영자 알림 — 구글 연결 실패 한 번·브리핑 한 줄·복구됨(DEC-33), 담당자 앱 미접속 7일째 한 번(DEC-32), 미등록 담당자 알림(DEC-31) | [TC-AUTH-TOKEN-HEALTH](tests/handler/s80.token-health.test.js) · [TC-WRK-WORKER-HEALTH](tests/handler/s27.worker-health.test.js) · [TC-WRK-CALENDAR-CLEANING-TIMES](tests/handler/s88.calendar-cleaning-times.test.js) |
| 사람이 움직일 알림 끝의 `할 일:` 링크 — 이름마다 [안내 문서](docs/operator-runbook.md)에 절이 있고, 코드가 쓰는 이름은 모두 있으며, 링크는 가린 뒤 붙어 그대로 남는다. 공개 문서에 비밀값·연락처 없음(DEC-36) | [TC-RUNTIME-RUNBOOK-LINKS](tests/unit/s179.operator-runbook-links.test.js) |
| [운영자 알림과 로그](#current-observability) | [TC-AUTH-TOKEN-HEALTH](tests/handler/s80.token-health.test.js) · [TC-DEV-SENSOR-PRECHECK](tests/handler/s142.sensor-precheck.test.js) · [TC-RUNTIME-WATCHER-LOG-TIMESTAMPS](tests/handler/s131.watcher-log-timestamps.test.js) |

---

<a id="err-todo"></a>

## 10. 할 일 — 오류·관측 관련 일은 여기에만 둔다

오류 응답·로그·개인정보 가리기의 할 일, 정한 것, 끝난 일은 이 절에만 적는다. `docs/refactoring.md`에는 올리지 않는다(끝난 리팩토링 목록이다).

- 할 일 하나는 표 한 줄이다. 끝나면 [10.3 끝난 일](#err-todo-done)로 옮기고 날짜와 커밋을 적는다. 경위는 커밋 메시지에 쓴다.
- "완료"는 세 단계로 적는다: **로컬 완료**(코드·시험) / **운영 반영**(배포·DB) / **실물 검증**(실제로 일어난 건으로 확인).

<a id="err-todo-now"></a>

### 10.1 할 일 — 특정 상황이 생길 때 시작

시작 조건·그때 할 일·지금 하지 않는 이유를 표 한 줄로 적는다. Pi가 멈춘 것을 아는 일은 기기 일이라 [기기 12.1](docs/device_maintenance.md#todo-now)에만 둔다.

| 시작 조건 | 그때 할 일 | 지금 하지 않는 이유 |
| --- | --- | --- |
| 이상 기준(소음 65dB·3분, 빈방 기기 가동 30분, 기기 꺼짐 30분)을 바꿀 일이 생길 때 | 바꾸기 전에 사용자와 정한다 — ① 닫는 기록(정상·해결)은 기준이 달라도 받을지(Pi가 자기 기준으로 연 것을 닫는다), ② Pi 감지기가 발생 기록을 거절당하면 다시 잴 수 있게 그 상태를 비울지. 정하지 않고 바꾸면 Pi 파일을 옮기기 전 사이에 [DEC-41](#err-todo-rules)의 한계가 생긴다 | 기준을 바꿀 계획이 없다(2026-12-23). ②는 Pi 파일이라 사람이 옮겨야 한다 |

<a id="err-todo-rules"></a>

### 10.2 정한 것

바꾸려면 사용자에게 다시 묻는다.

| ID | 정한 것 |
| --- | --- |
| DEC-30 | **오류 응답은 덧붙이기** — `error` 문장은 그대로 두고 `code`(정해진 목록)와 `requestId`만 더한다. 화면과 담당자 앱이 `error`만 읽기 때문이다. **5xx는 고정 문장 + 요청 번호**로 답하고 원인은 가린 서버 로그에만 남긴다. 구글 인증 실패는 고정 안내 문장으로 답한다. **로그·Slack 가리기는 [7.4](#target-masking) 그대로** — 공통 함수 하나를 위험이 확인된 곳부터 쓴다. Slack의 담당자 이름 규칙(RF-57·60)은 그대로다. **요청 번호는 로그·응답에만** 두고 DB 칸은 만들지 않는다. 8절 6·7번은 필요해질 때까지 보류한다. 버린 안: 응답을 `{ error: { code, message } }` 모양으로 바꾸기(화면·앱을 함께 고쳐야 함), 5xx 원문 유지 (2026-12-06) |
| RF-62 | **관리자에게도 같다** — 워처 연결 실패·워처의 5xx, 구글 Calendar·Gmail Watch 등록 거절, 업무 결과 200 안의 실패(iCal 동기화의 담당자 복구, 일괄 칸 막기의 첫 실패)도 고정 문장 + 요청 번호로 답한다. 워처에 닿지 못했거나 워처가 준비 중이면 503, 그 밖은 502. 워처가 준 4xx 입력 오류 문장만 관리자에게 그대로 보낸다. 구글 응답은 `error.status`·`reason`만 로그에 남긴다. 이유: 화면은 원래 구글 응답 본문을 보여 주지 않았고, 워처 연결 오류 문장은 쓸모가 없었으며, 원문에는 워처·캘린더 주소가 섞일 수 있다. 버린 안: D-035대로 관리자에게만 원문 (2026-12-06, 사용자 위임) |
| DEC-31 | **미등록 담당자 알림은 이메일을 가리고 숙소·날짜를 붙인다** — `[PROPOS] ⚠️ 파주201 12월 7일 청소 — 미등록 담당자 s***@gmail.com — 수동 확인 필요`. 누구인지는 구글 캘린더의 그 날짜 일정에서 확인한다. 청소·정기 작업 Slack의 다른 문장에 이메일이 끼어도 똑같이 가린다. 버린 안: 이메일 전체 유지 (2026-12-07) |
| DEC-32 | **담당자 앱 장기 미접속은 7일을 넘은 날 한 번만** — 담당자마다 한 번이고, 다시 접속했다가 또 7일을 넘으면 새로 알린다. 30일 비활성 전환 알림은 그대로다. 버린 안: 아침마다 목록 (2026-12-07) |
| DEC-33 | **구글 연결이 끊기면 처음 한 번 알리고, 끊긴 동안은 아침 브리핑 한 줄** — 되면 "복구됨" 한 번. 캘린더 구독 갱신이 모두 거절된 날의 알림(RF-59)과 갱신 지연 경고도 같은 규칙이다. 버린 안: 3시간마다 다시 알림 (2026-12-07) |
| DEC-34 | **우리 서버가 답하지 못한 오류는 화면에 한국어 문장으로** — `서버가 응답하지 못했어요 (HTTP 504)`. 청소 관리·기기 관리·모니터링 버튼·스마트홈 호출에 적용하고, 우리 서버가 준 오류 문장은 그대로 띄운다. 버린 안: 영어 원문 유지 (2026-12-07) |
| DEC-35 | **서버 오류(5xx)는 KV에 14일 남기고, 있었던 날은 밤 결산에 한 줄** — 오류 경계가 5xx마다 요청 번호·곳·상태·가린 원인 한 줄을 KV에 남긴다(최근 200건). 같은 곳·상태·`code`는 서버 인스턴스마다 10분에 한 번만 쓰고 그 사이 반복은 횟수만 센다 — 화면이 5초마다 묻는 워처 상태가 Pi가 꺼진 동안 KV(다른 기능과 같이 쓰는 사용량)를 채우지 않게(그래서 건수는 대략이다). 지난 결산 뒤 1건 이상이면 밤 10시 결산에 `⚠ 서버 오류 N건 — cleaning.jobs 500 (req_…) · monitoring.state 503 ×40 (req_…)` 한 줄(곳별로 묶어 예상 못 한 500을 먼저, 세 곳까지), 0건이면 붙이지 않는다. 실행을 넘는 새 번호(correlationId)는 만들지 않는다 — 운영 로그가 1시간만 남아 쓸 곳이 없고, 청소 일정 번호가 DB에서 이미 잇는다. 버린 안: KV 기록만(Slack 없음), 지금처럼 로그만 (2026-12-14) |
| DEC-36 | **운영자 조치 안내 문서 + 사람이 움직여야 하는 알림 끝에 링크 한 줄** — 알림 종류마다 무슨 뜻·먼저 볼 곳·할 일을 적은 안내 문서를 두고, 배정 실패·구글 연결 실패·미등록 담당자처럼 사람이 움직여야 하는 Slack 알림 끝에만 `할 일:` 링크를 붙인다. 지금 문장은 바꾸지 않는다. 링크는 공개 저장소의 문서라 로그인 없이 열린다 — 비밀값은 넣지 않는다. 버린 안: 문서만, 문장까지 다시 쓰기, 보류 (2026-12-14) |
| DEC-37 | **구글 캘린더 알림 구독은 캘린더마다 따로** — 실패·복구·갱신 날짜를 캘린더마다 적는다. 한 캘린더만 끊겨도 그 숙소 이름으로 처음 한 번 알리고, 끊긴 동안 아침 브리핑 한 줄, 되면 그 캘린더만 "복구됨"(DEC-33 규칙을 캘린더마다). RF-59의 "일부 실패는 갱신으로 본다"를 바꾼다 — 그 이유였던 매일 헛경고는 DEC-33 뒤로 생기지 않는다. 버린 안: 두 번째 캘린더를 연결할 때 정하기 (2026-12-14) |
| DEC-38 | **"그 일이 생기면" 하던 준비 셋을 지금 + 취소 알림 실패는 운영자에게** — ① 앱 알림에 청소·단계마다 같은 이름표(`propos-job-<청소>-<단계>`): 같은 알림이 두 번 가도 안드로이드 알림 목록에는 하나(앱을 보고 있을 때는 앱 화면이 받은 만큼). 단계가 다르면 덮지 않는다 — 취소 알림이 와도 앞선 요청 알림은 남는다. ② 옛 알림 경로의 문자는 429만 최대 3번 다시, 앱 알림이 확정 실패일 때만 문자로(최초 요청과 같은 규칙) — 운영에는 문자 설정이 없어 지금은 돌지 않는다. ③ 서버·스크립트가 DB에 붙을 때 `sslmode=require`(prefer·verify-ca 포함)를 `verify-full`로 바꿔 넘긴다 — 환경변수는 그대로, 지금 `pg` 8과 같은 확인이고 9로 올려도 약해지지 않는다. 스크립트 두 곳에 있던 인증서 확인 끄기(`NODE_TLS_REJECT_UNAUTHORIZED=0`)도 뺐다. ④ ②로 옛 경로의 앱 알림 실패가 문자로 넘어가지 않으므로(운영은 원래도 문자가 없다), 청소 요청을 받았던(또는 받았을 수 있는) 담당자에게 취소 알림을 못 보냈으면 운영자 Slack 한 줄 `[PROPOS] ⚠️ <숙소> <날짜> 청소 취소 — 담당자 <이름>에게 취소 알림을 보내지 못했어요. 직접 연락해 주세요.`(이름만, 취소 한 번에 한 번). 배정 완료·재안내·단체 요청의 실패는 로그만 — 받지 못해도 다음 단계(배정 실패 알림 등)가 운영자에게 간다(9는 아직 없다, 2026-12-14 최신 8.23.1) (2026-12-14) |
| DEC-40 | **정기 작업이 예약을 가져오지 못한 날은 그 브리핑·결산에 한 줄** — `⚠ 파주201 예약을 가져오지 못했어요 — 새 예약·취소가 아직 반영되지 않았을 수 있어요`와 `할 일:` 링크. 잘 가져온 날은 붙이지 않고, 따로 보내는 알림도 없다. 원인은 로그에만. 이유: 예전엔 1시간 남는 로그에만 있어, 예약이 빠진 채로 브리핑이 평소와 같아 보였다(화면 쪽 같은 고장을 3주 동안 몰랐다, `1954723`). 버린 안: 로그만, 실패할 때마다 따로 알림 (2026-12-15) |
| DEC-41 | **Pi와 서버의 이상 기준이 다르면 그 기록만 따로 두고(422) 밤 결산에 한 줄** — 기준(소음 65dB·3분, 빈방 기기 가동 30분, 기기 꺼짐 30분)은 Pi 감지기 한 곳에 있고 서버가 불러 쓴다(봇 지도 `STA.4.1`). 기준을 바꾸면 서버는 바로 배포되고 Pi는 사람이 파일을 옮길 때까지 옛 값으로 잰다. 그 사이 온 이상 기록에 서버가 422(`ANOMALY_CRITERION_MISMATCH`)로 답하면 Pi는 그 기록만 따로 두고 다음 기록을 보낸다(ERR-C07과 같은 규칙). 오류 경계가 4xx인데도 서버 오류 기록(DEC-35)에 남겨 밤 10시 결산에 `events.write 422 이상 기준이 Pi와 달라요` 한 줄. 그동안 그 종류의 이상은 열리지 않는다(원래 이벤트 줄은 DB에 남는다) — Pi 파일을 옮긴다. 한계(코드로 읽은 것): 그 사이 이미 열려 있던 이상은 정상 신호도 거절돼 체류·공실이 끝날 때 미해결 종료로 닫히고, 거절된 발생 기록 뒤 Pi 감지기는 서버 답을 기다리는 채로 남아 소음은 다음 초과 때, 기기 꺼짐은 그 기기가 다시 꺼졌다 켜질 때에야 다시 열리고, 빈방 에너지는 Pi 상태를 비울 때까지 열리지 않는다(400·422로 따로 둔 어느 발생 기록에도 생기는 원래 동작). 기준을 바꿀 일이 생기면 먼저 정한다([10.1](#err-todo-now)). 이유: 500이면 Pi가 그 기록을 대기열 맨 앞에서 계속 다시 보내 뒤의 퇴실·청소·입실 준비·다른 이상 기록이 모두 멈췄고, 대기열의 기록에는 옛 기준이 적혀 있어 Pi 파일을 옮긴 뒤에도 풀리지 않았다. 버린 안: Pi가 보낸 기준으로 받아 기록(기준 문장·감지 시각 계산·지난 기록 표시를 함께 고쳐야 한다), 그대로 500 (2026-12-23) |

<a id="err-todo-done"></a>

### 10.3 끝난 일

| 날짜 | 한 일 | 커밋 |
| --- | --- | --- |
| 2026-12-06 | **DEC-30 8절 1~5번 — 운영 반영.** 12개 API 진입점이 같은 오류 경계를 거친다: 오류 응답에 `code`·요청 번호, 5xx는 고정 문장 + 요청 번호, 원인은 가린 구조화 로그 한 줄. code 목록·공통 오류 타입·가리기 함수(문자 게이트웨이·구글 인증 응답 원문은 로그에서 뺌). 운영 응답의 `code`·요청 번호 확인 | `c5f6b7b` |
| 2026-12-06 | **RF-62 관리자 원문 정리 — 운영 반영.** 워처 연결 실패(503)·준비 중(503)·5xx(502), 구글 Watch 등록 거절(502), iCal 담당자 복구 실패·일괄 칸 막기의 첫 실패(200 안)를 고정 문장 + 요청 번호로 | `520a91b` |
| 2026-12-07 | **DEC-31~34 — 운영 반영.** Slack의 이메일 가리기 + 미등록 담당자 알림에 숙소·날짜, 담당자 앱 미접속 7일째 한 번, 구글 연결 실패 한 번 + 아침 브리핑 한 줄, Vercel이 답한 오류의 한국어 문장 | `3dd7eec` |
| 2026-12-07 | **`8e054c6` 실물 검증.** 배포 뒤 첫 아침 정기 작업의 운영 로그에서 한 실행의 줄들이 같은 요청 번호·`cron` 호출자를 다는 JSON인 것을 확인 | — |
| 2026-12-07 | **ERR-L03·L08·L09 점검 — 운영 반영.** 화면이 부르는 청소 API 6곳의 405 빈 body를 JSON(`METHOD_NOT_ALLOWED`·요청 번호)으로. JSON 아닌 응답이 남은 곳(정기 작업·구글 웹훅·담당자 링크·CCTV 사진)과 재시도하는 곳(라이브러리 안쪽 포함)을 3·4·6절에 적었다. 앱 알림이 두 번 갈 때, 문자를 다시 켤 때는 DEC-38로 정했다([10.2](#err-todo-rules)) | `5e1f0ec` |
| 2026-12-06 | **Slack 출구 가리기·반복 막기 점검 — 운영 반영.** 청소·정기 작업 Slack의 `postSlack`이 보내기 전에 경로 있는 URL·전화·`Bearer` 값을 가린다(토큰·Watch 실패 `사유:`에 끼는 오류 문장 대비 — 일부러 싣는 내용은 바뀌지 않는다). 알림별 반복 막기 점검표 | `9a4f16a` |
| 2026-12-06 | **8절 3번 나머지 — 운영 반영.** 요청 맥락: 한 실행(HTTP 요청·크론 한 번) 안의 모든 서버 로그에 같은 요청 번호·`service`·`operation`·호출자(`actorType`, 정해진 이름만). Pi와 같이 쓰지 않는 `api/`·`server/` 파일 25개의 `console.*`가 가린 JSON 한 줄(태그·문장·객체·오류 요약 칸). 로그를 만들다 실패해도 요청은 깨지지 않는다. 운영 응답의 요청 번호 확인 | `8e054c6` |
| 2026-12-06 | **RF-63 예약 행의 캘린더 비밀 주소 — 운영 반영.** 서버 예약 동기화가 예약 행 출처 칸에 숙소의 캘린더 주소를 복사하던 것을 이름표 `ical:<숙소>`로. 운영 DB에 남아 있던 실제 숙소 예약 26행도 같은 이름표로 정리했다(정리 SQL [migrate-reservation-source-ref-label.sql](data/migrate-reservation-source-ref-label.sql), 주소가 든 행 0) | `5bbf5fa` |
| 2026-12-14 | **DEC-38 — 운영 반영.** 앱 알림에 청소·단계마다 같은 이름표(`propos-job-<청소>-<단계>`), 옛 알림 경로의 문자는 429만 최대 3번·앱 알림 확정 실패일 때만 문자로, 서버·스크립트의 DB 접속을 `sslmode=verify-full`로(스크립트 두 곳의 인증서 확인 끄기 제거), 취소 알림을 못 받은 담당자는 운영자 Slack 한 줄. 배포 뒤 운영 응답·로그 확인(오류·SSL 경고 없음) | `9419cbb` |
| 2026-12-15 | **DEC-35 서버 오류 기록 — 운영 반영.** 오류 경계가 5xx마다 KV에 한 줄(요청 번호·곳·상태·`code`·가린 원인, 최근 200건, 14일, 같은 곳 반복은 10분에 한 번), 응답은 기록을 마친 뒤에 끝난다. 밤 10시 결산에 지난 결산 뒤의 것을 곳별 한 줄로. 배포 뒤 운영 응답·로그 확인(오류 없음, 기록 0건). **실물 검증** 2026-12-15: 사용자 지시로 운영에서 5xx를 일부러 한 번 냈다(20:03, 담당자 앱 프로필 **조회**에 DB가 받지 않는 글자 — 쓰기·발송·기기 제어 없음). 응답은 고정 문장 + 요청 번호(`req_39589ba1a4ca`), 같은 번호의 가린 ERROR 로그와 KV 기록 한 줄씩, 22:44 결산을 Slack이 받은 뒤 보고 시각이 적혀 다음 결산에는 다시 싣지 않는다. 요청 번호가 든 화면 안내가 3초 만에 사라지던 것은 10초로 늘렸다(`3a39fa4`, TC-UI-APP-SMOKE-009) | `4ce20cc` |
| 2026-12-15 | **DEC-37 Calendar Watch 캘린더마다 — 운영 반영.** 아침 정기 작업이 구글 캘린더가 있는 숙소를 캘린더마다 묶어(`calendar_watch:<캘린더>`) 따로 갱신·복구·지연 점검하고, 실패는 그 숙소 이름으로 처음 한 번(`⚠️ 파주201 Calendar Watch 갱신 실패 — …`). 캘린더 목록을 못 읽은 날은 `calendar_watch_list` 한 번 + 브리핑 "확인하지 못했어요". 관리자의 수동 재등록도 그 캘린더 이름으로 적는다. 배포 전 운영 KV에 옛 이름의 끊긴 기록이 없는 것을 확인했다. **실물 검증** 2026-12-16 08:26: 캘린더마다 따로 갱신하는 첫 아침에 파주201 Calendar Watch와 Gmail Watch가 둘 다 새로 갱신됐다(만료 12-23 08:26). 갱신 날짜가 캘린더 이름으로 적혔다. 옛 구독이 끝나기 겨우 1초 전이었다 — "5일 반 지나면 갱신"(`6075891`)이 12-15 낮에 나가, 그날 아침은 옛 규칙(6일)으로 몇 초 모자라 건너뛰었다. 다음 갱신은 12-22 아침으로 만료 하루 전이다 | `e12dff3` |
| 2026-12-15 | **DEC-36 조치 안내 링크 — 운영 반영.** 사람이 움직여야 하는 청소·정기 작업 Slack 알림 끝에 `할 일:` 링크 한 줄(가린 뒤 붙임, 문장은 그대로), 알림 종류마다 무슨 뜻·먼저 볼 곳·할 일을 적은 [운영자 조치 안내](docs/operator-runbook.md) 12절. 배포 뒤 운영 응답·로그 확인(오류 없음), 문서와 앵커 12개가 GitHub에서 열리는 것 확인. **실물 검증** 2026-12-15 22:44: 서버 오류 줄이 있는 밤 결산이 `할 일:` 링크를 달고 나가 Slack이 받았다 | `868e9cc` |
| 2026-12-15 | **화면이 부르는 예약 가져오기 — 운영 반영 · 실물 검증.** 2026-11-24부터 대시보드(15분마다)와 동기화 버튼의 예약 가져오기가 매번 저장에 실패하면서 "완료 — 신규 0건"이라고 했다(아침·밤 정기 작업과 예약 메일은 정상). 저장을 고치고, 실패하면 화면에 실패라고 띄운다. 배포 뒤 20:28 대시보드 동기화가 파주201 예약 11건을 저장한 것을 확인 | `1954723` |
| 2026-12-15 | **DEC-40 정기 작업의 예약 가져오기 실패 한 줄 — 운영 반영.** 실패한 날의 브리핑·결산에만 숙소 이름과 `할 일:` 링크. 200으로 온 오류 페이지·잘린 달력도 실패로 센다(온 예약은 저장) | `429767d` |
| 2026-12-16 | **일부러 답한 503은 서버 오류로 세지 않는다(DEC-35 보완) — 운영 반영.** 아침 8시 8분에 Gmail 알림 3건이 겹쳐, 앞의 것을 처리하는 동안 둘에 "나중에 다시"(503)라고 답했고 2초 뒤 둘 다 처리됐다. 고장이 아닌데 서버 오류 기록에 2건이 남아 밤 결산의 헛경고가 될 뻔했다. 이제 로그에만 남는다. 고치기 전에 남은 2건은 12-16 밤 결산에 한 번 실린다 | `cf1ca80` |
| 2026-12-23 | **DEC-41 이상 기준 어긋남은 그 기록만 따로 — 운영 반영.** 소음·빈방 에너지·기기 꺼짐 서버 파일이 Pi와 기준이 다른 기록에 422(`ANOMALY_CRITERION_MISMATCH`, 문장에 Pi 값·서버 값)로 답하고, 오류 경계가 4xx인데도 서버 오류 기록에 남겨 밤 결산에 `events.write 422 이상 기준이 Pi와 달라요` 한 줄(다른 4xx는 그대로 빠진다). 배포 뒤 운영 사이트·이벤트 API가 뜨는 것만 확인했다 — 실제 어긋난 기록은 기준을 바꿀 때만 생겨 아직 없다 | `ef99dd4` |
| 2026-12-29 | **집이 끊긴 일은 서버 오류로 세지 않는다(DEC-35 보완, 기기 DM-Q4) — 운영 반영(푸시).** 층별 확인의 "집 쪽이 끊겼다" 503(`PROPOS_DOWN`)과, 집 터널이 끊겨(Cloudflare 530) 난 HA 중계 실패(화면의 HA 호출 일곱 곳 · 운영자 영역 조회)는 로그에만 남고 서버 오류 기록에 들어가지 않는다 — 집이 끊기면 밤 결산의 서버 오류 줄(`ha.template` 등)이 감시 멈춤 줄과 같은 일을 두 번 말할 수 있었다. 같은 멈춤은 감시 멈춤(DM-23) 한 곳에서 한 번. 호출자 종류에 `monitor` | `b181342` |
