# PROPOS Test Case Refactoring Plan

> 상태: 2026-12-02 테스트 구조 정리 완료. 전체 격리 검증과 후속 검증은 TCR-08에 있다. [TC 판정 충실도 검토](#tc-verdict-review)와 [현재 중복·폐기 후보](#tc-cleanup-review)를 관리한다.
>
> 작성일: 2026-11-17 (Asia/Seoul)  
> 목적: 현재 TC와 자동화 테스트를 사용자 시나리오·인터페이스·데이터·오류 구조에 맞춰 찾기 쉽고 안전한 체계로 재구성한다.  
> 대상 독자: 개발자, QA, 기획자, 운영 담당자  
> 분석 기준: 2026-11-17 작업 트리 관측, 2026-11-26 상태 동기화(DP-08, [doc_plan.md](doc_plan.md#phases)). 파일 수 같은 시점 숫자는 적지 않고, 실행 시작 시 TCR-00에서 다시 측정한다.  
> 문서 시작점: [design_overview.md](design_overview.md)  
> 시나리오: [actor_ui_scenarios.md](actor_ui_scenarios.md) · 인터페이스: [runtime_interfaces_and_collaboration.md](runtime_interfaces_and_collaboration.md) · 오류: [error_observability.md](error_observability.md) · 추적성: [documentation_traceability.md](documentation_traceability.md)  
> 범위: 테스트 구조·fixture·검증 명령·CI와 추적 문서. 제품 소스·스키마·배포 산출물은 10절에서 기준 커밋과 대조한다.
>
> 검색 키워드: `[TC-PLAN]` `[INVENTORY]` `[SAFETY]` `[ID]` `[LAYER]` `[GATE]` `[TRACE]` `[TCR-]`

---

<a id="tc-goal"></a>

## 1. 목표 [TC-PLAN]

TC를 다음 순서로 추적할 수 있게 만든다.

```text
사람의 시나리오 또는 시스템 계약
  → 안정적인 TC ID
    → 테스트 수준과 실행 환경
      → 자동화 파일·fixture
        → 실행 명령·CI gate
          → 통과·실패·skip 근거
```

핵심 목표는 테스트 수를 늘리는 것이 아니다.

1. 같은 요구사항을 여러 테스트가 검증한다면 각 테스트의 수준과 책임을 구분한다.
2. 파일명 `sNN`을 요구사항 ID로 오해하지 않게 한다.
3. 기본 테스트가 운영 DB·HA·Google·Slack·프로덕션 API를 건드리지 않게 한다.
4. `통과`와 `환경이 없어 skip`을 구분한다.
5. 빠른 PR 검증, 전체 격리 검증, 실연동 검증을 서로 다른 gate로 운영한다.
6. TC 설명을 여러 Markdown에 복사하지 않고 향후 TC registry 한 곳에서 관리한다.

---

<a id="terms"></a>

## 2. 용어

| 용어 | 이 계획에서의 의미 |
| --- | --- |
| 요구사항 | SCN·TR·IF·ERR·정책처럼 검증해야 하는 약속 |
| TC | 하나의 조건·행동·기대 결과를 가진 검증 단위 |
| 테스트 파일 | TC 하나 이상을 실행하는 코드 파일 |
| suite | 같은 계약·fixture·환경을 공유하는 TC 묶음 |
| level | static/contract, unit, handler, integration, browser, live 중 검증 깊이 |
| gate | PR·main·nightly·manual 중 테스트를 반드시 실행하는 시점 |
| fixture | 운영 데이터 대신 사용하는 격리 입력·DB·시간·외부 응답 |
| live probe | 실제 DB·HA·Google·Slack·배포 API를 확인하는 명시적 선택 실행 |

`S01~S05`는 제품 단계 시나리오 ID다. `s78.operator-scope-handlers.test.js` 같은 소문자 `sNN` 파일 번호와 같은 체계가 아니다.

---

<a id="current-inventory"></a>

## 3. 현재 TC 구조 [INVENTORY]

### 3.1 파일 인벤토리

2026-11-30 TCR-03에서 수준별 폴더로 옮겼다. 파일은 그 파일이 하는 가장 무거운 일(I/O)의 폴더에 있고, 글자 검사(T0)가 섞여 있으면 [시험 목록](tests/tc-registry.yaml)의 `levels`에 T0이 함께 적혀 있다.

| 영역 | 현재 역할 |
| --- | --- |
| `tests/contract/` | T0 — 소스·설정 글자만 검사(CSP·기기 ID 하드코딩·화면 문구 등) |
| `tests/unit/` | T1 — 실제 함수를 불러 순수 로직 검증 |
| `tests/handler/` | T2 — 실제 핸들러·모듈을 가짜 fetch·DB·파일·화면으로 실행 |
| `tests/functional/` | [S01~S05](docs/scenarios.yaml) 서비스 시나리오(v1 데모) |
| `tests/integration/` | T3 — 연습용 DB(PGlite)·가짜 HA로 실행. 운영에 닿는 시험은 없다 |
| `tests/browser/smoke/` | T4 — 가짜 API를 쓰는 미리보기 화면 smoke |
| `tests/browser/e2e/` | T5 — 데모 전용 개발 서버의 화면 흐름. E2E-003만 명시적 허락 시 실제 HA(T6) |
| `tests/live/` | T6 — 운영 연결 시험(s37 읽기·쓰기, s30 실제 HA, s85·s95 운영 DB·구글). 일반 명령·CI가 수집하지 않음 |
| `tests/helpers/`·`tests/integration/helpers/` | API 호출, fixture, 시간, 저장 경로, 네트워크·HA 격리 |
| [tests/tc-registry.yaml](tests/tc-registry.yaml) | 시험 목록 — 파일마다 바뀌지 않는 id·주인 매니저·수준(T0~T6)·실행기·검증 단계·실연동 여부·옛 번호. `npm run verify:tc` 가 실제 파일과 대조 |

파일 수는 시점마다 달라 적지 않는다. 필요하면 `find tests -name '*.test.js' -o -name '*.spec.js' | wc -l`로 다시 센다(TCR-00).

파일 수는 테스트 케이스 수가 아니다. 반복문으로 TC를 생성하거나 한 `test()`에서 여러 계약을 검증하는 파일이 있어 정적 호출 수를 TC 수로 사용하면 안 된다.

### 3.2 현재 실행 경로

| 명령·gate | 실제 포함 범위 | 현재 제외·주의 |
| --- | --- | --- |
| `npm test` | contract + unit + handler + functional (폴더별 `test:contract`·`test:unit`·`test:handler`·`test:functional`), production fetch trap | integration·browser·live 제외 |
| `npm run test:integration` | `tests/integration/*.test.js` + 운영 주소 차단 장치(예외 없음). 연습용 DB는 프로젝트에 설치된 PGlite | 건너뛰는 시험 없음. `verify:full`·CI에 포함 |
| `npm run test:smoke` | Playwright + preview server + fixture API | CI와 `verify:pr`·`verify:full`에 포함 |
| `npm run test:e2e` | Playwright + 데모 전용 dev server(5174, 기존 서버 재사용 안 함) + `tests/browser/e2e/*.spec.js` | `verify:full`·CI에 포함. [실제 HA 시험(E2E-003)](docs/ha-integration-test-setup.md#3-테스트-실행)은 `RUN_LIVE_HA=1`, `LIVE_WRITE_CONFIRM=yes`, real 프로필과 관리자 인증이 필요하다 |
| `npm run test:live:read` | s37 읽기 — 운영 DB(읽기 전용 거래)·Google·SMS·FCM·운영 API GET | `RUN_LIVE_CONNECTIVITY=1` 없으면 요청 없이 이유를 단 skip. CI·`verify:*` 미포함 |
| `npm run test:live:write` | s37 쓰기 — 운영 캐시 시험 키(2분 만료, 지운 뒤 확인)·Slack 시험 메시지·운영 웹훅 2곳 | 위에 더해 `LIVE_WRITE_CONFIRM=yes`가 있어야만 실행. 남긴 것과 정리 결과를 끝에 출력 |
| `npm run test:connectivity` | s37 읽기·쓰기만(호환용 이름) | 각 파일의 허락 조건이 그대로 적용됨. npm 명령은 `.env.local`을 읽지 않으므로 서비스 환경변수가 셸에 없으면 그 묶음은 이유를 단 skip — 보통은 `node --env-file=.env.local --test tests/live/…`로 직접 실행([ha-integration-test-setup.md](docs/ha-integration-test-setup.md)) |
| `npm run test:live` | `tests/live` 전체 — s37, s30 실제 HA, s85·s95 운영 DB·구글 | 파일마다 허락 값: s30은 `RUN_LIVE_HA=1`(스위치를 바꾸는 IT-002는 `+ LIVE_WRITE_CONFIRM=yes`, HA 주소가 집 HA가 아닌 운영 쪽 주소면 건너뜀), s85·s95는 `RUN_LIVE_DB=1`(s85 구글은 `+ RUN_LIVE_GOOGLE=1`). s85는 구글 토큰 발급·캘린더 읽기만, s95는 요청 없이 — 파일이 보낼 수 있는 요청을 스스로 좁힌다 |
| `npm run verify:scenarios` | S01~S05 registry→컴포넌트·서비스·UML·functional·smoke 연결 | 현재 SCN-01~07 전체를 포괄하지 않음 |
| `npm run verify:pr` | unit+functional, scenario, deploy, dist, smoke | 결과 요약에 실행·통과·실패·skip 이유. 0개 실행·예상 밖 skip은 실패 |
| `npm run verify:full` (= `verify:all`) | `verify:pr` + integration(PGlite) + browser E2E | live(`tests/live`)는 포함하지 않음. 셸에 남은 `RUN_LIVE_*`·`LIVE_WRITE_CONFIRM`·`PROPOS_DATA_PROFILE`은 빼고 실행 |
| GitHub CI | push·PR마다 `npm run verify:full` | 결과 요약을 작업 요약 화면에 표시, `artifacts/verification`을 14일 보관. live 실행 없음 |

### 3.3 현재 안전장치

- `npm test`는 [productionFetchTrap.js](tests/helpers/productionFetchTrap.js)를 먼저 불러 운영 호스트 fetch를 차단한다.
- 저장 파일을 쓰는 watcher 시험은 [isolateDataDir.js](tests/helpers/isolateDataDir.js)로 임시 경로를 사용하고, 끝나면 지운다(TCR-04).
- `npm test`·`npm run test:integration`은 [isolationGuard.js](tests/helpers/isolationGuard.js)도 불러, 시험끼리 새는 상태·남은 임시 파일·끝나지 않는 프로세스를 실패로 만든다(TCR-04). 시험 안에서 fetch·환경변수를 바꿀 때는 [sandbox.js](tests/helpers/sandbox.js)를 쓴다.
- integration HA helper는 기본적으로 fixture 호스트만 허용하고 `RUN_LIVE_HA=1`일 때만 실제 연결을 선택한다.
- smoke는 모든 `/api/*` 요청을 fixture 응답 또는 read-only 403으로 가로챈다.
- e2e 화면 시험은 데모 전용 dev 서버에서 돌고, 브라우저에서도 운영 주소·쓰기 요청을 막는다(RF-43 `86afce1`).
- 운영 연결 시험(`tests/live`)과 실제 HA 화면 시험은 명시적 허락 변수 없이는 켜지지 않고, 운영에 흔적을 남기는 시험(s37 쓰기, s30 스위치)은 `LIVE_WRITE_CONFIRM=yes`가 더 필요하다. [s128](tests/handler/s128.test-runner-classification.test.js)이 실행기가 섞이지 않는지, 읽기 파일이 쓰는 요청을 보내지 않는지, 쓰기 파일이 정리 결과를 남기는지 실제로 실행해 확인한다(RF-42 `c58fbdd`, TCR-01).
- `npm run test:integration`도 같은 운영 주소 차단 장치를 건다. 운영에 닿는 시험을 TCR-03에서 `tests/live`로 옮겨 예외가 없다 — `RUN_LIVE_*`가 있어도 아무 운영 주소도 열리지 않는다. [s161](tests/handler/s161.integration-network-guard.test.js)이 실제로 요청을 보내 확인한다(TC-R06).

---

<a id="review-findings"></a>

## 4. 리뷰 결과

### 4.1 P0 · 먼저 해결할 안전·gate 문제 [SAFETY]

| ID | 발견 | 위험 | 목표 | 상태(2026-11-26) |
| --- | --- | --- | --- | --- |
| TC-R01 | s37(현재 [tests/live/](tests/live/))은 Node `node:test` 기반 live probe인데 Playwright `testDir` 안에 있음 | Playwright discovery가 파일을 import하면서 외부 검사를 실행할 수 있음 | live probe를 일반 discovery에서 완전히 분리 | 해결 · RF-42 `c58fbdd` — Playwright는 `*.spec.js`만 수집. TCR-01에서 `tests/live`로 이동 |
| TC-R02 | `npx playwright test --list --config playwright.e2e.config.mjs` 실행만으로 s37 suite가 로드되어 프로덕션 GET/POST를 시도함 | 목록 조회가 side effect를 일으키며 안전한 dry-run이 아님 | `--list`·test discovery는 외부 I/O 0 보장 | 해결 · RF-42 — s128이 실제 실행으로 확인 |
| TC-R03 | s37은 “읽기 전용”이라고 설명하지만 KV SET/DEL, Slack POST, webhook POST가 포함됨 | 문서와 실제 외부 효과가 다름 | read-only probe와 write probe를 분리하고 write는 별도 승인·cleanup 필요 | 해결 · TCR-01 — 읽기·쓰기 파일 분리, 쓰기는 `LIVE_WRITE_CONFIRM=yes` 추가 필요, 남긴 것·정리 결과 출력 |
| TC-R04 | `verify:all`과 CI가 integration·E2E를 실행하지 않음 | 전체 검증 통과가 전체 테스트 통과로 오해됨 | gate 이름과 실제 범위를 일치시키거나 `verify:full` 신설 | 해결 · `verify:pr`/`verify:full` 분리, `verify:all` = full (`9a7667f`). CI도 push마다 full (`ea2f47e`) |
| TC-R05 | integration은 환경이 없으면 여러 suite가 skip됨 | exit 0만 보고 실제 SQL·실연동 검증이 실행됐다고 오해 | 실행·통과·skip 수와 이유를 gate 결과에 표시 | 해결 · PGlite 기본 설치, 검증 요약에 실행·skip 이유, 0개 실행·예상 밖 skip은 실패 (`9a7667f`) |
| TC-R06 | production fetch trap은 `npm test`에만 적용됨 | runner별 외부 호출 정책이 다르고 신규 테스트가 잘못된 gate에 들어갈 수 있음 | isolated gate 공통 network deny, live만 allowlist | 해결 · e2e는 브라우저 차단(RF-43), integration은 차단 장치(`ef0fa6e`, TCR-03에서 예외 제거) |

#### 2026-11-17 관측 (과거 — RF-42에서 해결)

`npx playwright test --list --config playwright.e2e.config.mjs`는 Playwright TC 4개만 목록에 표시했지만, 목록 작성 과정에서 s37의 Node suite를 실행하고 프로덕션 API 요청을 시도했다. 이 관측은 TC-R01~03의 재현 근거였다. RF-42 이후에는 목록 조회가 s37을 불러오지 않는다.

### 4.2 P1 · 식별·분류·유지보수 문제 [ID] [LAYER]

| ID | 발견 | 영향 | 목표 |
| --- | --- | --- | --- |
| TC-R07 | 숫자 `sNN`이 시나리오·작성 순번·관련 unit/integration 묶음으로 동시에 사용됨 | 파일 번호만으로 요구사항·수준을 알 수 없음 | 안정적 TC ID와 파일명을 분리 — 해결(TCR-02, 파일 단위 id) |
| TC-R08 | 서로 다른 파일이 같은 숫자를 쓰는 묶음이 여럿 있음(unit과 integration이 같은 번호를 나눠 쓰는 경우 포함) | 링크·대화에서 `s30`, `s40`만 말하면 모호함. 매니저 지도의 "닿는 시험"도 번호로만 적어 같은 번호의 두 파일을 한데 묶는다(예: `s13`의 거절 링크 시험이 예약 가져오기 SCH.1에 닿는 것으로 나옴) | 전체 경로 또는 TC ID로 식별 — 시험 목록은 해결(TCR-02). 지도 칸은 TCR-07에서 경로 기준으로 다시 계산 |
| TC-R09 | unit 안에 순수 계산, source text 검사, handler+fake DB, component 구조 검사가 혼재 | 실행 비용·신뢰 수준·실패 원인을 구분하기 어려움 | contract/unit/handler 분류를 메타데이터로 먼저 부여 |
| TC-R10 | `tests/e2e`에 browser E2E와 live connectivity가 혼재 | runner와 안전 정책 충돌 | browser와 live 디렉터리·명령 분리 — 해결(s37은 TCR-01, s85·s95·s30 IT-001/002는 TCR-03에서 `tests/live`로). 남은 것: E2E-003은 화면 시험 파일 안에 허락 검사로 남음 |
| TC-R11 | 큰 테스트 파일이 여러 업무 계약을 함께 소유 | 한 변경이 넓은 fixture와 긴 파일 탐색을 요구 | 계약 경계에 따라 점진 분리 |
| TC-R12 | source 문자열·정규식 검사와 실행 동작 검사가 같은 “unit”으로 보임 | 구현 모양 검사가 실제 동작 보장처럼 읽힘 | `static contract`와 `behavior`를 명시 |

**2026-11-26:** TC-R09·R12는 ACT-08(2026-11-17~19)로 일부 해소됐다 — 로직을 복사한 시험과 소스 글자 검사 일부를 실제 코드를 실행하는 시험으로 바꿨다. 남은 소스 글자 검사는 TCR-03에서 T0로 분류한다.

대표 대형 파일:

| 파일 | 우선 검토 이유 |
| --- | --- |
| [s54.violation-detail.test.js](tests/handler/s54.violation-detail.test.js) | 상세 계산·표현 계약 다수 |
| [s79.operator-device-scope.test.js](tests/handler/s79.operator-device-scope.test.js) | auth·HA·watcher·camera scope 혼재 |
| [s30.job-cancellation.test.js](tests/handler/s30.job-cancellation.test.js) | 수동 취소. 관리자 청소 API와 정기 후속 처리는 TCR-05에서 분리 |
| [s36.cleaning-integration.test.js](tests/handler/s36.cleaning-integration.test.js) | Gmail 웹훅·Watch. 정기 후속 처리와 SMS 게이트웨이는 TCR-05에서 분리 |
| [s44.future-week-report.test.js](tests/unit/s44.future-week-report.test.js) | 미래 기간·레포트 계약 다수 |
| [s29.future-checkouts.test.js](tests/unit/s29.future-checkouts.test.js) | TCR-05에서 iCal 날짜 추출을 단위 시험으로 분리. Gmail·iCal 재조회는 실제 코드 시험으로 검증 |

줄 수는 적지 않는다. 대상을 고를 때 `wc -l`로 다시 잰다.

파일 크기만으로 나누지 않는다. 공통 fixture가 같고 하나의 계약을 설명하면 유지할 수 있으며, 서로 다른 실패 원인과 소유 문서가 섞일 때만 분리한다.

### 4.3 P1 · 추적성 문제 [TRACE]

| ID | 발견 | 목표 |
| --- | --- | --- |
| TC-R13 | [scenarios.yaml](docs/scenarios.yaml)은 S01~S05만 registry로 관리 | 현재 SCN-01~07, auth, Room State, Worker, system flow까지 연결 범위 확장 |
| TC-R14 | [documentation_traceability.md](documentation_traceability.md)는 대표 테스트만 연결 | 대표 근거와 전체 TC catalog의 역할 분리 |
| TC-R15 | [ui-test-guide.md](docs/ui-test-guide.md)는 2026-04 수동 TC와 당시 UI gap을 누적 | 현재 UI 구조와 대조해 active/manual/history 상태 구분 |
| TC-R16 | 테스트 파일에 RF·DEC·IT·E2E·UC·S 번호가 혼재 | requirement ID와 TC ID를 별도 필드로 관리 — 시험 목록은 id 에 이력 번호를 쓰지 않고 `legacy_ids`로 (TCR-02) |
| TC-R17 | 공통 TC registry가 없음 | 파일·제목·level·환경·gate·근거를 한곳에서 검색 — 해결(TCR-02, [tests/tc-registry.yaml](tests/tc-registry.yaml)) |

### 4.4 P2 · 결과 품질·운영 문제

| ID | 발견 | 목표 |
| --- | --- | --- |
| TC-R18 | 공통 coverage·structured test report 설정이 확인되지 않음 | 숫자 목표보다 핵심 계약 미검증과 skip을 보이는 보고서 우선 |
| TC-R19 | 여러 테스트가 `process.env`, global fetch, DB singleton을 직접 바꿈 | 공통 sandbox와 restore helper로 누수 방지 — 해결(TCR-04: sandbox.js + isolationGuard.js) |
| TC-R20 | live test의 연락·저장·알림 부수효과가 한 파일에 섞임 | 대상별 probe, dry-run, cleanup, 감사 로그 분리 |
| TC-R21 | 전체 테스트 수가 변경 이력 문서에 반복 기록됨 | 현재 수치는 자동 생성된 단일 결과에서만 관리 |

---

<a id="target-architecture"></a>

## 5. 목표 TC 아키텍처 [LAYER]

### 5.1 문서 구조와 테스트 책임

| 문서의 정보 | 주 테스트 수준 | TC가 검증할 것 |
| --- | --- | --- |
| [actor_ui_scenarios.md](actor_ui_scenarios.md) | functional, browser | 액터의 진입 조건·행동·성공·예외 흐름 |
| [runtime_interfaces_and_collaboration.md](runtime_interfaces_and_collaboration.md) | handler, integration | method/path/auth/request/response/idempotency와 Sequence 경계 |
| [error_observability.md](error_observability.md) | unit, handler, integration | 오류 코드·업무 실패·retry·masking·운영 알림 경계 |
| 데이터 설계·ERD | integration | 실제 schema·FK·transaction·REAL/SIMULATED 격리 |
| 운영·외부 인터페이스 | isolated integration, live probe | 격리 계약과 실제 연결 상태를 별도 증명 |
| [documentation_traceability.md](documentation_traceability.md) | registry 검증 | 정책·코드·데이터·TC 연결 누락 탐지 |

### 5.2 테스트 수준

```text
T0 Static Contract   파일·export·schema·금지 패턴·문서 연결
T1 Unit              순수 domain/application 계산과 상태 전이
T2 Handler Contract  HTTP handler + fake I/O/DB의 auth·body·status·side effect
T3 Integration       실제 schema/PGlite/test DB와 격리된 외부 adapter
T4 Browser Smoke     fixture API로 핵심 화면 부팅·탐색
T5 Browser E2E       로컬 dev server와 격리 backend의 사용자 흐름
T6 Live Probe        명시적 선택으로 실제 DB·HA·Google·배포 상태 확인
```

T0 검사는 T1~T6의 대체물이 아니다. 예를 들어 SQL 문자열 존재는 실제 transaction 동작을 증명하지 않고, 버튼 문구 존재는 사용 시나리오 성공을 증명하지 않는다.

**기존 L 표기와의 관계.** 테스트 파일 주석과 `.claude/rules/decisions.md`는 이미 L0~L3을 다른 뜻으로 쓴다. 이 계획의 수준은 그것과 섞이지 않도록 `T`로 부른다. 테스트 파일의 `L` 표기는 바꾸지 않는다.

| 기존 표기 | 뜻 | 이 계획의 수준 |
| --- | --- | --- |
| L0 | 자기 자신만 검증하는 금지 패턴(상수 단언, 테스트 파일 안의 SQL 문자열 검사, 로직 재구현) | 해당 없음 — 만들지 않는다 |
| L1 | 실제 함수를 불러 순수 로직 검증 | T1 |
| L2 | 실제 모듈·핸들러를 가짜 fetch·DB로 실행해 경계 검증. 예전의 소스 글자 검사도 이 이름을 썼다 | T2 (소스 글자 검사는 T0 — ACT-08부터 실제 실행 시험으로 교체 중) |
| L3 | 실제 DB·브라우저·외부 연결 | T3~T6 |

### 5.3 권장 디렉터리

2026-11-30 TCR-03에서 이 구조로 옮겼다(사용자 결정 "계획서대로 전부 재배치"). `fixtures/`는 아직 없고 fixture는 `helpers/`에 있다.

```text
tests/
├─ contract/             T0 · source/schema/document 계약
├─ unit/                 T1 · 순수 업무 규칙
├─ handler/              T2 · API handler + fake I/O
├─ functional/           액터·업무 시나리오
├─ integration/          T3 · 격리 DB·adapter
├─ browser/
│  ├─ smoke/             T4
│  └─ e2e/               T5
├─ live/                 T6 · 기본 discovery 제외
├─ fixtures/             불변 입력과 response fixture
└─ helpers/              env/network/time/DB/browser sandbox
```

### 5.4 안정적인 TC ID

파일 순번 대신 다음 형식을 사용한다.

```text
TC-<영역>-<계약>-<3자리 순번>
```

예시:

| TC ID | 의미 | 관련 요구사항 |
| --- | --- | --- |
| `TC-AUTH-SCOPE-001` | OPERATOR가 자기 숙소만 조회 | SCN-02, TR-06, IF-AUTH |
| `TC-CLEAN-ASSIGN-001` | 실제 숙소 수동 배정에 active cleaner 필수 | TR-03, IF-CLEAN |
| `TC-WORKER-TOKEN-001` | token lost-ACK 재시도 | SCN-04, IF-WORKER, ERR retry |
| `TC-REPORT-PERIOD-001` | 기간 경계 집계 | TR-05 |
| `TC-OPS-CRON-001` | morning 하위 작업 실패 격리 | SCN-07, TR-07 |
| `TC-LIVE-HA-001` | 실제 HA 연결·복원 확인 | IF-EXT04 |

규칙:

- TC ID는 파일 이동·이름 변경 후에도 유지한다.
- 기존 `sNN`, `UC-`, `IT-`, `E2E-`, `RF-`는 `legacy_ids` 또는 `trace_ids`로 보존한다.
- 한 TC는 하나의 핵심 기대 결과를 가진다.
- 정상·권한 거부·업무 충돌·외부 실패는 별도 TC로 나눈다.
- 동일 계약을 다른 level에서 검증하면 같은 ID를 재사용하지 않고 `related_tc`로 연결한다.

### 5.5 향후 TC registry

TCR-02에서 별도 승인을 받아 machine-readable registry를 만든다. 이 계획서는 registry 내용을 복제하지 않는다.

권장 필드:

| 필드 | 내용 |
| --- | --- |
| `id`, `title` | 안정적 TC ID와 사람이 읽는 제목 |
| `owner_doc`, `trace_ids` | 소유 문서와 SCN/TR/IF/ERR/DEC/RF |
| `level`, `domain`, `risk` | 테스트 수준·영역·위험도 |
| `file`, `runner`, `gate` | 자동화 위치·실행기·필수 gate |
| `mode` | isolated / live-read / live-write |
| `preconditions` | env·DB·fixture·기기 조건 |
| `action`, `expected` | 행동과 핵심 기대 결과 |
| `side_effects`, `cleanup` | 외부 변경과 복구 방식 |
| `status` | active / quarantine / manual / deprecated |
| `legacy_ids`, `related_tc` | 기존 번호와 다른 수준의 관련 TC |

---

<a id="target-gates"></a>

## 6. 목표 실행 gate [GATE]

| Gate | 포함 | 외부 네트워크 | 실패 의미 |
| --- | --- | --- | --- |
| `verify:pr` | T0~T2 + functional + browser smoke | deny | PR 차단 |
| `verify:full` | PR 범위 + 모든 격리 integration + local browser E2E | deny | main/nightly 차단 |
| `verify:live:read` | 승인된 read-only live probe | allowlist | 운영 연결 점검 실패 |
| `verify:live:write` | KV·Slack·webhook·실기 제어 | 명시 승인·대상 제한 | 별도 운영 점검 실패 |

목표 명령 이름은 예시다. `package.json`, Playwright config, CI 변경은 구현 단계에서 별도 승인 후 진행한다.

필수 결과 필드:

- 실행한 TC 수
- 통과·실패·skip·quarantine 수
- skip 이유와 요구 환경
- 실행 시간
- 사용한 data profile과 DB 종류
- 외부 네트워크 허용 여부
- live write 대상과 cleanup 결과
- artifact 경로와 기준 커밋

`0개 실행 + exit 0`은 통과로 보고하지 않는다.

---

<a id="phases"></a>

## 7. 실행 계획 [TCR-]

### TCR-00 · 기준점과 안전 동결

목표: 리팩터링 전 행동과 위험을 고정한다.

**상태: 완료.** TCR-06에서 전체 격리 검증을 도입한 `9a7667f`를 제품 비교 기준으로 삼는다. 초기 전체 실행 `2026-11-30_22-32-37_full`에는 통합 폴더의 실연동 미실행이 기록되어 있고, TCR-03 직후 `2026-11-30_23-57-43_full`부터 그 시험은 `tests/live`에서 따로 실행한다. 단계별 원본 결과는 `artifacts/verification/history`에 있다.

작업:

1. 최신 HEAD에서 테스트 파일·helper 인벤토리를 다시 생성한다.
2. 각 현재 명령의 실행 대상, pass/fail/skip, 시간, 외부 I/O를 기록한다.
3. `--list`·discovery·dry-run 중 외부 I/O가 발생하지 않아야 한다는 계약을 정한다.
4. 현재 실패·skip·flaky를 리팩터링 실패와 분리한다.
5. 기본 runner에서 운영 주소·DB·파일 쓰기를 차단한다.

완료 조건:

- 현재 결과를 재현할 수 있다.
- 실행하지 않은 테스트를 통과로 세지 않는다.
- 리팩터링 중 제품 동작을 바꾸지 않는다.

### TCR-01 · live probe 격리 [P0]

목표: 일반 test discovery와 실제 외부 연결을 분리한다.

**상태(2026-11-30): 끝남.** 1·5번은 RF-42 `c58fbdd`, 화면 시험의 데모 전용 서버는 RF-43 `86afce1`. 2·3·4·6번은 `8511ea2` — `tests/live`로 옮기고 읽기·쓰기 파일로 나눴다. 쓰기는 `LIVE_WRITE_CONFIRM=yes`가 더 필요하고, 남긴 것과 정리 결과를 출력한다. 허락이 없으면 "0개 실행 · 통과" 대신 이유를 단 skip으로 보인다.

작업:

1. s37을 Playwright `testDir`과 일반 test glob에서 제외한다.
2. Node live runner 전용 위치·명령으로 분리한다.
3. DB/Google profile 조회 같은 read probe와 KV/Slack/webhook 같은 write probe를 분리한다.
4. write probe는 `LIVE_WRITE_CONFIRM` 같은 명시적 승인, 대상 표시, cleanup 확인 없이는 실행하지 않는다.
5. Playwright `--list`와 Node test discovery가 외부 I/O 0인지 회귀 테스트를 추가한다.
6. 실연동 결과에는 실제 실행·skip·cleanup 상태를 남긴다.

완료 조건:

- `test:e2e --list`가 파일 import 부수효과 없이 브라우저 TC만 나열한다.
- PR·CI·`verify:full`이 실제 외부 시스템을 호출하지 않는다.
- live write는 일반 개발 명령으로 실행되지 않는다.

### TCR-02 · TC registry와 ID 도입

목표: 파일명과 무관한 TC 식별자를 만든다.

**상태(2026-12-02): 파일 단위 등록 완료, 개별 시험은 필요한 영역부터 적용.** [tests/tc-registry.yaml](tests/tc-registry.yaml)에 시험 파일마다 한 줄 — id(`TC-<주인>-<계약>`), 제목, 주인(매니저 지도의 SCH·DEV·STA·WRK·RPT·REC·AUTH·ALR·CLK, 지도 밖 UI·DEMO·UNUSED·RUNTIME·TEST, 실연동 EXT), 수준, 실행기, 검증 단계, 실연동 여부, 옛 번호. `npm run verify:tc`(verify:pr·full에 포함)와 [s163](tests/unit/s163.tc-registry.test.js)이 빠진 파일·없는 파일·겹치는 id·위치와 맞지 않는 값·허락 검사 없는 실연동을 잡는다. 새 시험 파일은 목록에 한 줄을 넣어야 `npm test`가 통과한다. 하위 기능(SCH.1 등) 연결은 목록에 적지 않는다 — 지도의 "닿는 시험"이 같은 번호의 파일을 섞어 두어 그대로 옮기면 틀린 연결이 생긴다(TC-R08). 경로 기준 계산은 TCR-07. 개별 시험 ID 적용 범위는 TCR-08에 기록한다.

작업:

1. 모든 테스트 파일을 domain·level·mode·gate로 분류한다.
2. 현재 test/describe를 업무 계약 단위로 묶고 TC ID를 부여한다.
3. 같은 번호를 쓰는 `sNN` 묶음을 `legacy_ids`로 보존한다.
4. SCN/TR/IF/ERR와 TC를 연결한다.
5. registry schema와 누락·중복 ID 검증기를 만든다.

완료 조건:

- 모든 active 테스트 파일이 최소 하나의 TC 또는 suite ID에 연결된다.
- TC ID 중복과 끊어진 파일 링크가 없다.
- 파일명 변경 없이도 TC 검색이 가능하다.

### TCR-03 · 테스트 수준 분류

목표: 실패 원인과 신뢰 수준을 디렉터리·명령에서 알 수 있게 한다.

**상태(2026-11-30): 끝남.** 파일을 그 파일이 하는 가장 무거운 일의 폴더로 옮겼다(3.1절). s30은 가짜 HA 부분(integration)과 실제 HA 부분(live)으로 나눴다. 글자 검사가 섞인 파일은 쪼개지 않고 목록의 `levels`에 T0을 함께 적었다 — 1번 "T0 contract 후보로 표시". 떼어 내거나 동작 시험으로 바꾸는 일은 TCR-05. 옛 경로를 가리키던 문서·결정 기록의 링크는 일괄 갱신했다(6번). 통합 폴더에 운영 연결 시험이 없어져 통합용 예외 장치를 없앴다. 폴더별 명령 `test:contract`·`test:unit`·`test:handler`·`test:functional`을 더했다(TCR-06 1번).

작업:

1. unit의 source text 검사를 T0 contract 후보로 표시한다.
2. handler+fake DB 검사를 T2로 표시한다.
3. 실제 schema/PGlite/test DB 검사를 T3로 묶는다.
4. browser smoke와 browser E2E를 분리한다.
5. live probe를 T6로 격리한다.
6. 이동 전·후 파일 매핑과 호환 명령을 유지한다.

완료 조건:

- level 이름만 보고 I/O·속도·신뢰 범위를 알 수 있다.
- 기존 링크는 alias 또는 일괄 갱신으로 보존된다.
- 분류 변경만으로 테스트 의미나 제품 동작이 바뀌지 않는다.

### TCR-04 · fixture·환경·네트워크 표준화

목표: 테스트 간 누수와 운영 접근을 막는다.

**상태(2026-12-01): 끝남.** 측정 먼저 — 다음 시험에 흔적을 남기는 곳이 단위·핸들러 8개 파일, 통합 5개 파일 있었다(가짜 fetch 를 깔고 되돌리지 않음, 한 시험에서 두 번 깐 것을 깐 순서대로 되돌려 중간 값이 남음, 정리 순서가 뒤바뀜, fetch 를 원래 것이 아니라 "없음"으로 되돌림). 시험 저장 폴더 도우미는 폴더를 지우지 않아 임시 폴더에 5천 개 넘게 쌓여 있었다. 닫지 않은 타이머가 남으면 `node --test`가 영원히 기다린다는 것도 확인했다(지금 그런 파일은 없음).
- 1번: [sandbox.js](tests/helpers/sandbox.js) — `useFetch`·`useEnv`·`keepEnv`·`useGlobal`·`onCleanup`. 한 시험에서 여러 번 써도 나중 것부터 되돌린다. 청소 API 가짜 환경 도우미도 어떤 순서로 되돌려도 원래 상태로 돌아간다.
- 2번: 청소 API에 끼운 가짜 DB는 쓰고 나면 뺀다(s78은 이미, s157 맞춤).
- 3번: 실제/가상 표기는 `REAL`·`SIMULATED` 두 가지로 일관됨을 확인(데모는 실행 모드라 따로) — 바꿀 것 없음.
- 4번: TC-R06·TCR-03에서 끝남.
- 5번: [시험 목록](tests/tc-registry.yaml)의 `db` 칸 — 통합 시험은 `pglite`·`pglite-or-temp-schema`·`none`, 운영 연결 시험은 `production-read-only`·`none`. `verify:tc`가 파일 내용과 대조하고, 운영 DB를 쓰면 읽기 전용 거래(`BEGIN READ ONLY`)가 있는지 본다(s85를 읽기 전용 거래로 바꿈).
- 6번: [isolationGuard.js](tests/helpers/isolationGuard.js)를 `npm test`·`test:integration`이 불러온다 — 앞 시험이 남긴 환경변수·fetch·시계·console, 남은 임시 파일, 시험이 끝났는데 60초 안에 끝나지 않는 프로세스(닫지 않은 서버·타이머)를 실패로 만든다. [s165](tests/handler/s165.isolation-guard.test.js)가 장치와 도우미를 실제로 돌려 확인.
- 완료 조건: 모든 시험 파일을 하나씩 따로 돌린 결과와 전체 실행 결과가 같다(TCR-04 커밋 메시지). 파일은 프로세스가 따로라 서로 영향을 줄 수 없고, 파일 안의 순서 의존은 감시 장치가 잡는다.

작업:

1. env save/restore, fake clock, fetch/WebSocket 복원 helper를 통합한다.
2. DB singleton 주입·복원을 공통 lifecycle로 묶는다.
3. REAL/SIMULATED/DEMO fixture 이름과 data_origin을 일관되게 한다.
4. isolated gate는 network deny-by-default를 사용한다.
5. DB 시험은 transaction/temporary schema/PGlite 중 하나를 명시한다.
6. 생성 파일·timer·server·connection cleanup을 검증한다.

완료 조건:

- 단독 실행과 전체 실행 결과가 같다.
- 실행 순서를 바꿔도 결과가 같다.
- 운영 주소 호출·실데이터 쓰기·열린 handle이 없다.

### TCR-05 · 중복 제거와 대형 suite 분리

목표: 같은 계약의 반복을 줄이고 실패 위치를 선명하게 한다.

참고: ACT-08(2026-11-17~19)이 이 단계의 일부를 먼저 했다 — 로직을 복사한 시험을 실제 코드 시험으로 바꾸고, 바꾼 시험이 결함을 잡는지 변형 검사로 확인했다.

**상태(2026-12-02): 계획에 기록한 중복·대형 파일 정리와 우선 동작 시험 전환 완료.** 최초 후보 조사에서 시험 파일 199개, 시험 3,337개(반복문으로 만드는 시험은 1개로 셈)를 구문 트리로 읽어 비교했다.
후속 조사에서 찾은 현재 후보는 [13절](#tc-cleanup-review)에 기록한다.
- 진짜 중복(같은 입력·같은 기대 결과)은 아래 네 묶음뿐이었다. 같은 파일 안에서 입력만 바꾼 비슷한 시험 45쌍은 경계값을 하나씩 확인하는 것이라 그대로 둔다. 다른 파일의 같은 제목 18개는 묶음 이름(함수 이름)이 달라 전체 이름이 모두 다르다.
- 조사 당시 소스 글자 검사(T0) 350개: 서버 코드 124 · 화면 189 · SQL 12 · 계산 코드 10 · 설정 파일 15. 설정 파일(vercel.json 경로, package.json 명령, CI)은 실행할 동작이 없어 글자 검사가 맞다. 동작 시험 전환 내역은 아래 표에 기록한다.
- 조사 당시 가장 큰 파일은 682줄이었다. 계약이 섞인 후보 s30·s36·s56·s29를 분리했다.
- `verify:tc`가 T0 포함 파일을 집계한다. 공용 구현·훅 순서·설정 계약과 추가 동작 검증 후보는 TCR-08에 기록했다.

지운 시험과 대체 근거 — 대체 시험이 같은 결함을 잡는지 변형 검사로 확인했다:

| 지운 것 | 남은 대체 시험 | 변형 검사 |
| --- | --- | --- |
| s41 "로딩 상태 계약" 4개 | s40 `computeMetricRowDisplay` noData·ratio 모드(같은 입력, 더 많은 단언) | 로딩 문구를 '해당 없음'으로 바꾸면 s40 실패 |
| s62 "사용자 예시 숫자 → 양호해요 (실패 10건)" | s124 "요약 등급은 비율 대상 점수로…"(같은 숫자·같은 기대) | 양호 기준을 90→93으로 바꾸면 s124 실패 |
| s53 "선택 콜백에 ID와 발생 시각" | s64 "행 클릭 시 property_id와 occurred_at"(같은 검사) | 발생 시각을 빼면 s64 실패 |
| 다크 색 검사 7곳(s54·s55·s56·s57·s58·s59·s61), innerHTML·alert 검사(s54, s76 일부) | [s166](tests/contract/s166.code-rules.test.js) — 앱 코드 전체(src·api·server·worker-app·public·index.html)의 다크 색·innerHTML 류(outerHTML·insertAdjacentHTML·dangerouslySetInnerHTML 포함)·브라우저 alert/confirm. 예전엔 검사가 없는 새 화면 파일은 규칙을 어겨도 통과했다 | 화면·CSS·그림·서버·휴대폰 앱에 위반을 넣으면 실패, 주석·직접 만든 confirm 은 통과 |

소스 글자 검사를 실제 실행 시험으로 바꾸기(서버 코드부터, 파일 하나씩) — 바꾼 시험이 결함을 잡는지 제품 코드를 일부러 망가뜨려 확인한 뒤 옛 검사를 지운다. 모든 호출 자리를 실행으로 돌 수 없는 약속(예: 모든 호출이 kv 를 넘긴다)은 글자 검사로 남긴다. SQL 동작은 연습용 DB 통합 시험으로 옮기므로 `npm test` 가 아니라 `verify:full`(push 마다 CI)에서 잡힌다:

| 파일 | 바꾼 것 | 남긴 글자 검사 | 변형 검사 |
| --- | --- | --- | --- |
| s80 토큰 상태 | 30개 중 21개 → 실행 시험 14개: 토큰 발급 실패·복구 알림(가짜 구글), 관리자 Calendar/Gmail Watch 재등록(api 에서 함수를 꺼내 실행), 아침 정기 작업의 Calendar Watch 갱신·여섯 단계 격리(15일 월간 작업 포함)·지연 점검(실제 크론 핸들러). Gmail Watch 자동 갱신은 s36 이 이미 실행해 본다 | 9개 — kv 를 모든 호출 자리에서 넘김, `_calendar.js` 의 kv 직접 import 금지, `_notify.js` Slack 구현 중복 금지, 청소 관리 화면 버튼 4개(화면 단계) | 제품 코드 22가지(아침 작업 단계 격리 다섯 곳 포함, 15일 월간 작업까지) + s36 3가지 모두 실패 |
| s76 로그인·운영자 범위 | 서버 범위 글자 검사 20개를 지움. 그중 11개는 이미 있던 실행 시험(s78 청소 API·s79 스마트홈·s36/s14 웹훅)이 같은 결함을 잡는 것을 확인했고, 나머지는 새 실행 시험 14개로: 통계·이벤트의 숙소 범위와 로그인 없음 401(pg 연결을 시험 동안 가짜로), 이벤트 한 건 404, Pi 쓰기는 로그인 대신 워처 비밀값, iCal 중계·설정은 관리자 전용, 로그인 경로는 설정 문지기보다 먼저, 운영자 계정 만들기(거래·해시·409·400 — 실제 함수), 문자 링크 c 공개(s78), DB 주소가 없어도 관리자는 들어옴(s79 — 연결은 운영자일 때만) | vercel.json 경로 2개, 계정 목록 SQL 1개(연습용 DB 단계), 화면 7개(화면 단계) | 제품 코드 32가지 모두 실패(숙소 조건 없는 이벤트 조회, 모두 거절하는 관리자 문지기, DB 연결을 먼저 만드는 것 포함) |
| s47 숙소 이름 = 식별자 | 숙소 등록 핸들러 글자 검사 5개 → 실행 시험 6개(api 에서 함수를 꺼내 가짜 DB·기록용 이전 함수로): 이름 변경 시 이력 이전·옛 이름 캐시 정리·새 이름 저장, 이미 옮겨졌으면 캐시를 다시 지우지 않음, 쉼표 이름 400, 다른 숙소 이름이면 이전 전에 409, 이전 거절 400/409, 캐시 정리 키 | 화면(RoomStateApp) 7개는 화면 단계, 사람이 직접 돌리는 이전 SQL 파일 3개는 글자 검사가 맞음 | 제품 코드 8가지 모두 실패 |
| s113 사라진 예약 | 글자 검사 11개 중 7개를 지움. 확인을 하고 건너뛰는지는 이미 있던 실행 시험이 잡음(정기 작업 단체 재안내·후속 처리, 거절 핸들러, 캘린더 웹훅 배정 알림). 나머지는 실행 시험 7개로: 통합 시험(s115, 연습용 DB로 실제 동기화) — 번호 없는 예약의 저장·청소 일정 번호, 잘린 피드로는 정리하지 않음, 취소된 예약이 돌아오면 "예약됨", 정리·알림 단계가 각각 실패해도 새 청소 일정; s113 — 화면 후속 처리의 "배정 실패" 넘김(가짜 DB 가 쿼리가 고른 칸만 돌려준다), 운영자 직접 발송의 문장(api 에서 함수를 꺼내). 통합 시험은 `npm test` 가 아니라 `test:integration`·`verify:full`(CI)에서 돈다 | 동기화 시작 시각을 피드보다 먼저 잡음(겹친 동기화 재현이 어려움), "배정 실패" 넘김 쿼리가 확인에 쓰는 칸을 고름(그 시험들의 가짜 DB 가 행 전체를 돌려줌), 넘김 자리마다 퇴실 확인(새 자리를 만들 때의 약속), 관리자 수동 캘린더 스캔이 웹훅과 같은 함수를 부름 | 제품 코드 12가지 실패. "정리에 넘기는 본 예약 번호" 변형 1가지는 동작이 같다(저장 단계가 매번 본 시각을 갱신해 정리 대상이 되지 않음) |
| s117 청소 절차 점검 | 서버 글자 검사 2개: 구글 캘린더 수동 스캔 → 실행 시험 1개(api 에서 함수를 꺼내 — 읽기는 이 숙소 블로커만 세고 DB 를 건드리지 않음, 배정은 캘린더 알림과 같은 함수·의존 묶음. 이로써 s113 에 남겼던 "수동 스캔이 웹훅과 같은 함수" 글자 검사도 지움), 캘린더 구독 만료 기록의 배선 글자 3줄은 s80 실행 시험이 대신해 지움(실제 함수 부분은 남김) | 화면(CleaningProcessCheck) 10개는 화면 단계 | 제품 코드 3가지 모두 실패 |
| s115 매일 예약 가져오기 | 글자 검사 8개를 지움. 9가지 변형을 이미 있던 실행 시험이 잡음 — 아침·밤 작업 순서와 가져오기 실패 격리(s34 실제 크론 핸들러), 15일 월간 작업이 요청 작업보다 먼저(s34), 예약 확정 메일의 다시 가져오기(s36), 매일 요청 작업의 칸 열기·한국 날짜(s36), 15일 월간 작업·수동 일괄 생성이 청소 있는 날을 건너뜀(통합 s158·s30), 월간 작업이 칸을 지우지 않음(통합 s158). 나머지는 실행 시험 2개로: 운영자 직접 발송이 그날 칸을 한국 날짜로 엶, 수동 가져오기의 숙소 지정(api 에서 함수를 꺼내) | 없음 | 제품 코드 13가지 모두 실패 |
| s125 워처에 예약 보내기 | 서버 글자 검사 5개 + 동기화 서비스 글자 2줄을 지움. 아침 작업의 순서·실패 격리·"보낸 워처가 있을 때만 했음"(s34·s80), 설정 경로에 POST 만(같은 파일 L2 실행 시험), 고르는 예약 규칙(L1·L2)은 이미 실행 시험이 잡음. 새 실행 시험 2개: 밤 작업 순서(예약 가져오기 → 워처 보내기 → 후속 처리)와 보내기 실패 격리(실제 크론 핸들러), 기록에 워처 주소를 남기지 않음(정기 작업에서 함수를 꺼내) | 대시보드(RoomStateApp) 1개는 화면 단계 | 제품 코드 10가지 모두 실패 |
| s49 기간 이동 | 서버 글자 검사 4개를 지움. 미래 기간 판정(기간 시제)은 s45 실행 시험이 잡음(몇 주·며칠 뒤 기간을 더해, 기간 이름 목록으로 판정하면 실패하게). 청소 통계 SQL 3개 → 통합 시험 1개(s158, 연습용 DB 로 실제 집계): 취소는 "배정 요청 필요"로만 세고 요청 중·전체에 넣지 않으며 상세 목록에 나온다 | 화면(PropertyListView·PropertyDetailView·ReportPanel) 3개는 화면 단계 | 제품 코드 5가지 모두 실패 |
| s79 운영자 기기 범위 | 코드 계약 글자 검사 4개 → 실행 시험: 공용 DB 풀(주소 없으면 바로 실패·유휴 오류 리스너), HA 영역 조회가 멈춘 HA 에 503 으로 끝나고 나간 요청을 실제로 끊음(시험 제한 시간으로 멈춤도 실패), 워처 id 형식이 틀리면(없음·배열) 워처 목록을 묻기 전에 거절·CCTV 경로 배열 400(같은 파일 "입력 방어" 시험), 저장된 옛 이름은 새 이름 규칙에 막히지 않음(s47) | 화면(RoomStateApp) 1개는 화면 단계 | 제품 코드 7가지 모두 실패(멈춤 포함) |
| s86 캘린더 담당자 매칭 | 글자 검사 3개를 지움. 공용 담당자 매칭·미등록 담당자 저장 안 함은 이미 s14·s89 가 잡음. 담당자 없이 "배정 완료"로 남은 작업의 복구 → 통합 시험(s89, 자동 알림·수동 스캔 모두) | 없음 | 제품 코드 4가지 모두 실패 |
| s114 요청 시각 | 동기화·관리자 일괄 등록의 요청 시각 저장은 실제 핸들러(s114)·통합 s115로 확인한다. 이미 시작한 요청 전 일정이 발송 대상에서 빠지는 것은 실제 크론과 SQL을 실행하는 통합 s71로 옮겼다 | 동기화·관리자 일괄 등록이 공통 `planJobDispatch`를 쓰는 구조, 일정을 만드는 모든 자리가 요청 시각을 정한다는 약속, 수동 백필 스크립트 2개 | 동기화·관리자 일괄 등록에서 각각 공통 계산을 복제하거나 먼 일정의 발송 시각을 지금으로 저장하면 실패. 지난 시작을 제외하는 SQL 조건을 빼면 s71 실패 |
| s11 청소 담당자 충돌·발송 채널 | 소스 검사 2개를 지움. 통합 s140은 같은 한국 날짜의 취소·배정·완료·배정 실패 일정에 묶인 담당자가 VIP·단체·최초 요청에서 제외되지 않는지 실제 SQL로 확인한다. 통합 s109는 단체 요청 후 해당 알림에 `FCM` 채널이 저장되는지 확인한다 | 없음 | 세 경로에서 각각 취소 제외 조건을 빼면 s140 실패. 단체 발송에 알림 ID를 넘기지 않으면 s109 실패 |
| s29 Gmail·Calendar 토큰 | 토큰 분리 묶음의 소스 검사 3개·복제 로직 검사 5개를 지움. Gmail 웹훅·Watch 자동 갱신의 인증 헤더는 실제 핸들러(s36)가 이미 확인한다. Watch 수동 재등록도 실제 함수(s80)의 헤더를 검사한다. OAuth 발급(s80)은 두 토큰이 설정되면 각 토큰을 사용하고 하나만 설정되면 그 값으로 발급하는지 실제 요청 본문으로 확인한다 | 없음 | 세 Gmail 호출부에서 각각 Calendar 토큰을 쓰거나, OAuth에서 우선순위·대체값·캐시를 바꾸는 변형 8가지 모두 실패 |
| s87 수동 iCal 동기화의 Calendar 담당자 복구 | 소스 검사 3개를 지움. 실제 핸들러(s87)에서 지정 숙소의 동기화 후 담당자 복구를 호출하고 복구 오류를 HTTP 200 응답에 담는지 확인한다. 통합 s89에서 실제 SQL로 REAL의 배정 완료 일정만 읽고 담당자·이벤트 누락을 복구하는지, 조회 후 바뀐 기존 배정을 덮어쓰지 않는지 확인한다 | 없음 | 복구 호출·오류 응답을 빼거나 SQL의 조회 대상·누락 복구·동시 변경 보호 조건을 바꾸는 변형 7가지 모두 실패 |
| s76 운영자 계정 목록 SQL | 앞서 남긴 목록 소스 검사 1개를 통합 s76으로 옮김. 실제 목록 SQL이 비밀번호 해시를 읽지 않고 공개 필드와 배정 숙소만 조회하는지 확인한다. 배정이 없는 계정은 빈 배열을 받는다 | Vercel 경로와 화면 계약은 위 s76 행 참조 | `password_hash`를 명시적으로 고르거나 `o.*`로 모든 운영자 열을 고르면 SQL 결과 검사에서 실패 |
| s77 운영자 계정 스키마 | 소스 검사 3개를 통합 s77의 실제 SQL 시험 4개로 옮김. 신규 설치와 기존 DB 마이그레이션 각각에서 이메일·활성 상태 제약, 해시만 담는 비밀번호 칼럼, 계정·숙소 쌍의 중복 방지와 이름 변경·삭제 연동을 확인한다 | 없음 | 두 설치 경로에서 이메일·활성 상태 제약, 평문 칼럼, 복합 키, 이름 변경·삭제 연동의 변형 9가지씩 실패 |
| s56 달력의 청소 담당자 이름 | 서버·스키마 소스 검사 2개를 [통합 s158](tests/integration/s158.cleaning-day-slots-sql.test.js)로 옮겼다. 상세 목록에서 담당자 이름을 돌려주고, 이름을 등록하지 않았거나 아직 배정되지 않은 일정도 포함하는지 확인한다. DB가 존재하지 않는 담당자의 배정을 거절하는지도 확인한다 | 화면 연결 검사는 별도 contract 파일로 분리 | 이름 조회 누락, 내부 조인, 잘못된 조인 키, 이름 필수, 배정 외래 키 제거의 변형 5가지 모두 실패 |
| s29 Gmail 알림·iCal 재조회 | 복제 시험 33개를 지웠다. s36이 실제 웹훅의 Pub/Sub 입력, 한·영 예약 확정 제목, 빈 기록과 다른 메일, 한 번만 동기화를 확인한다. s14가 실제 Calendar 조회의 30분 범위와 블로커 제외를, s114가 요청의 14일 경계를 확인한다. [통합 s115](tests/integration/s115.reservation-changes-sql.test.js)는 빈 피드, 가까운·먼 퇴실의 발송 시점, 기존 일정의 중복 방지를 검증한다. OAuth·Watch 설정은 s30·s80, 웹훅 비밀값은 s14·s36·s129가 확인한다 | 없음 | Gmail 입력·제목·빈 기록, Calendar 조회 범위·블로커, 발송 경계·예약 중복·먼 일정 분류의 변형 13가지 모두 실패 |
| s74 숙소 이름 변경·월별 요약 폐기 | 가짜 DB와 소스 검사 4개를 [통합 s74](tests/integration/s74.property-rename-migrations.test.js)로 옮겼다. 신규 설치와 기존 DB에서 실제 이름 변경으로 예약·청소·블로커·이벤트·운영자 권한이 함께 옮겨지는지 확인한다. 기존 출처와 고아 예약 번호를 보존하고 재실행해도 중복되지 않는지, 출처 마이그레이션이 기존 고아 이벤트는 보존하고 새 입력은 거절하는지, 월별 요약에 데이터나 의존 객체가 있으면 폐기를 중단하는지도 확인한다 | 폐기 테이블이 이름 변경 목록에 빠져 있는 검사 | 숙소 변경 순서·이전 건수, 외래 키·지연 검사, 기존 출처 보존, 폐기 보호의 변형 12가지 모두 실패 |
| s70 테스트용 청소 일정 초기화 | 소스 검사 1개를 실제 라우터 시험 4개로 옮겼다. 관리자 세션이어도 환경변수가 미설정이거나 `false`·`TRUE`이면 DB 호출 없이 403을 반환한다. 값이 정확히 `true`일 때 해당 일정의 발송 기록 삭제와 대기 상태 갱신을 요청한다 | 화면·Vite 연결 | 허용 여부와 발송 기록 삭제의 변형 5가지 모두 실패 |
| s45 청소 통계의 숙소 필터 | 소스 검사 1개를 [통합 s158](tests/integration/s158.cleaning-day-slots-sql.test.js)로 옮겼다. 실제 SQL에서 요청 숙소와 조회 권한의 교집합이 합계·전체 상세·배정 실패·취소 목록에 모두 적용되는지 확인한다 | 기간 계산 도메인 함수 재사용, 화면 연결 | 요청 숙소·조회 권한·합계와 세 상세 목록의 필터 변형 6가지 모두 실패 |
| s84 iCal 시간대 | 소스 검사 1개를 [s84](tests/unit/s84.ical-kst-timezone.test.js)의 별도 UTC·미국 서부 시간대 실행으로 옮겼다. 각 프로세스에서 입·퇴실 시각과 연말 경계의 UTC 값 3개를 확인한다 | 없음 | 서버 현지 시간으로 계산하는 구현으로 되돌리면 두 시간대에서 모두 실패 |
| s113 퇴실 시각·예약 번호의 SQL 조회 | 소스 검사 1개를 [통합 s113](tests/integration/s113.vanished-reservations-sql.test.js)의 실제 후속 처리와 거절 핸들러 시험 2개로 옮겼다. 날짜가 변경된 예약의 재안내·배정 실패는 건너뛰고 유효한 일정은 평소대로 처리하는지 확인한다 | 새 배정 실패 경로의 퇴실 확인과 동기화 시작 시각 검사 | 재안내·배정 실패·거절 조회에서 퇴실 시각이나 예약 번호를 각각 빼는 변형 6가지 모두 실패 |
| s115 칸 조회의 날짜·숙소 조건 | 가짜 DB로 쿼리 글자를 보던 시험 1개를 [통합 s158](tests/integration/s158.cleaning-day-slots-sql.test.js)로 옮겼다. 한국 시간 00:30 일정은 해당 날짜에 포함하고, 요청하지 않은 날짜와 다른 숙소는 제외한다 | 없음 | 한국 날짜 변환, 지정 날짜, 숙소 조건을 각각 바꾸면 실패 |
| s88 Calendar 조회 건수 | 조회 URL에 10건 제한이 없다는 소스 단언을 지웠다. 실제 웹훅이 요청하는 페이지 크기·다음 페이지의 배정을 [s14](tests/handler/s14.cleaning-calendar-webhook.test.js)에서 확인한다 | 두 핸들러가 공용 배정 함수를 사용하는 구조 | 페이지 크기를 250에서 10으로 바꾸면 s14 실패 |
| s52 달력의 현재 시각 표시 | 소스 검사 16개를 [실제 렌더·시간 테스트 7개](tests/handler/s52.now-marker.test.js)로 옮겼다. 한국 날짜의 오늘 칸, 현재 시각·범례, 데스크톱·모바일 배치, 클릭을 받지 않는 선과 좁은 칸의 칩, 달력과 목록의 시각 형식·스타일을 확인한다 | 조건부 반환 전에 훅을 호출하는 구조 | 현재 시각·날짜·범례·스타일을 바꾸는 변형 12가지 모두 실패 |
| s58·s59 타임라인 기간 하이라이트 | 소스 검사 8개를 [s92의 실제 렌더 시험 4개](tests/handler/s92.report-contract.test.js)로 옮겼다. 목록의 기간 폭·시제 색, 상세의 세로 픽셀 범위·현재 시각 선과의 렌더 순서를 확인한다. 두 화면에서 박스가 클릭을 받지 않고 표시 범위 밖 기간은 숨기는지도 검증한다 | 기간 계산과 시제 색을 공용 코드에서 사용하는 구조 | 시제 색, 좌표·상하 범위, 클릭, 창 밖 표시, 렌더 순서의 변형 8가지 모두 실패 |
| s53·s64 레포트의 숙소 목록·상세 날짜 | 진행 중 레포트가 완료 지표에 고른 숙소 목록을 전달하는지는 [s92 렌더 시험](tests/handler/s92.report-contract.test.js)으로 옮겼다. 숙소 상세의 초기 날짜는 기존 s92가 실제 렌더링으로 확인하므로 중복 소스 검사를 지웠다 | 없음 | 숙소 목록을 비우거나 상세 날짜를 오늘로 고정하면 각각 s92 실패 |
| s53·s64 레포트 팝업과 숙소 이동 | [데모 브라우저 E2E-005~008](tests/browser/e2e/s40.dashboard.spec.js)이 지난달 지표와 다음 달 청소 상세의 숙소 이름, 발견된 패턴의 세 팝업과 안내, 지표 조회의 기간·숙소 조건, 대시보드·리스트에서 문제 발생일의 상세로 이동하는 흐름을 확인한다 | 없음. 이름 선택과 패턴 계산은 기존 단위 시험 유지 | 숙소 이름·목록 전달과 팝업 클릭·기간 키·안내·비교 항목·발생일 전달 변형 10가지 모두 실패 |
| s56 달력의 입퇴실·청소·체류·공실 | [데모 브라우저 E2E-009·010](tests/browser/e2e/s40.dashboard.spec.js)이 날짜별 입퇴실 목록과 청소 담당자, 미배정의 세 상태, 청소 작업 없는 숙소의 상세 이동, 날짜별 체류·공실 목록과 일반 진입 초기화를 확인한다 | [s56 계약 파일](tests/contract/s56.calendar-day-navigation.test.js)의 공용 집계·목록 초기화와 미검증 분기 | 팝업 종류, 청소 담당자·계획 없음·0건 클릭, 목록의 날짜·숙소 범위·일반 진입 초기화 변형 7가지 모두 실패 |

대형 파일 분리:

- [s30 수동 취소](tests/handler/s30.job-cancellation.test.js)에서는 [관리자 청소 API](tests/handler/s30.cleaning-admin-routes.test.js)와 [정기 후속 처리](tests/handler/s30.cleaning-followup.test.js)를 분리했다.
- [s36 Gmail 웹훅·Watch](tests/handler/s36.cleaning-integration.test.js)의 요청 대기·VIP 시간 초과 검사는 정기 후속 처리로 옮겼고, [SMS 게이트웨이 요청 검사](tests/handler/s36.sms-gateway-headers.test.js)는 별도 파일로 분리했다. 분리 전후 시험 113개와 묶음 16개의 이름·통과 결과가 일치했다.
- s56은 [달력 계산](tests/unit/s56.calendar-day-actions.test.js), [달력 화면 연결](tests/contract/s56.calendar-day-navigation.test.js), [데모 청소 통계](tests/unit/s56.demo-cleaning-stats.test.js)로 분리했다. SQL로 대체한 2개를 제외한 기존 시험 51개는 그대로 옮겼다.
- s29에서 실제 `parseAllFutureCheckouts`를 호출하는 시험 6개를 [iCal 퇴실 날짜 추출](tests/unit/s29.future-checkouts.test.js)로 옮겼다. 운영 동기화는 s115 시험이 맡는다.

작업:

1. 같은 입력·기대 결과·fixture를 가진 TC 후보를 찾는다.
2. static 계약과 behavior 계약이 같은 내용을 검증하면 각각의 역할을 명시하거나 낮은 가치의 중복을 제거한다.
3. 대형 파일은 auth, validation, state transition, side effect처럼 실패 원인이 다른 경계로만 분리한다.
4. fixture·assertion helper는 공유하되 업무 기대 결과를 helper 안에 숨기지 않는다.
5. 삭제 전 대체 TC가 같은 결함을 잡는지 mutation 또는 의도적 실패로 확인한다.

완료 조건:

- 제거된 TC마다 대체 근거 또는 불필요 판정이 있다.
- 테스트 수 감소를 coverage 감소나 향상으로 단정하지 않는다.
- 한 실패가 어느 계약을 깨뜨렸는지 제목만으로 알 수 있다.

### TCR-06 · 실행 명령·CI gate 정리

목표: 명령 이름과 실제 검증 범위를 일치시킨다.

**상태(2026-12-02): 완료.** 수준별 명령은 3.2절에 정리했다. `verify:all`은 `verify:full`과 같고, 사용자 결정(2026-11-30)에 따라 push·PR마다 CI가 전체 격리 검증을 실행한다. 실연동은 TCR-01의 수동 실행으로 분리했다. Markdown·JSON 결과는 실행·통과·실패·건너뜀·격리(TODO·fixme)를 집계한다. 실행 0개, 예상 밖 건너뜀, 격리된 필수 화면 시험은 실패한다.

작업:

1. unit/contract/handler/functional/integration/browser/live 명령을 분리한다.
2. `verify:all`을 실제 full isolated gate로 바꾸거나 오해 없는 이름으로 변경한다.
3. PR에는 빠르고 결정적인 격리 TC를 둔다.
4. 느린 전체 격리 TC는 main/nightly에 둔다.
5. live probe는 수동 승인 workflow로 분리한다.
6. pass/fail/skip과 artifact를 machine-readable하게 저장한다.

완료 조건:

- CI 표만 보고 어떤 수준이 실행됐는지 알 수 있다.
- 필수 gate에서 0개 실행·예상 밖 skip은 실패한다.
- live credential이 일반 CI에 필요하지 않다.

### TCR-07 · 문서 추적성 연결

목표: TC catalog를 현재 문서 뼈대에 연결한다.

**상태(2026-12-02): 문서 연결 완료.** [매니저 지도](documentation_traceability.md)의 "닿는 시험"은 코드 직접 참조를 기준으로 계산한다(`npm run trace:tests`, [s164](tests/unit/s164.trace-tests.test.js)). [SCN](actor_ui_scenarios.md#actor-scenarios), [IF·SEQ](runtime_interfaces_and_collaboration.md#interface-test-evidence), [ERR](error_observability.md#error-evidence)에 대표 시험을 연결했고, [UI 검증 문서](docs/ui-test-guide.md#ui-guide-status)는 active/manual/history/gap으로 분류했다. `npm run verify:trace`가 매니저 지도와 문서의 대표 시험 링크를 [시험 목록](tests/tc-registry.yaml)에 대조한다. 공용 도우미를 거쳐 실행하는 대표 시험도 검증한 시나리오에 직접 연결한다.

작업:

1. `documentation_traceability.md`에는 기능별 대표 TC와 registry 링크만 둔다.
2. TC 상세는 registry가 소유하고 문서에 복제하지 않는다.
3. `actor_ui_scenarios.md`의 SCN-01~07과 시나리오 TC를 연결한다.
4. runtime IF/SEQ와 contract/integration TC를 연결한다.
5. error ERR와 negative/retry/observability TC를 연결한다.
6. `docs/ui-test-guide.md`의 항목을 active/manual/history/gap으로 분류한다.

완료 조건:

- 요구사항에서 TC로, TC에서 코드·결과로 이동할 수 있다.
- 같은 기대 결과가 여러 Markdown에 복사되지 않는다.
- 오래된 TC에는 기준일과 상태가 표시된다.

### TCR-08 · 최종 검증과 이전 번호 정리

목표: 새 구조가 기존 보호 범위를 잃지 않았는지 확인한다.

**상태(2026-12-02): 최종 검증 완료.** `verify:tc`로 시험 파일의 ID·소유 영역·수준·게이트를, `verify:trace`로 매니저 지도와 문서의 대표 시험 링크를 대조했다. [s128](tests/handler/s128.test-runner-classification.test.js)이 Playwright 목록 조회에서 실연동을 분리하는지 확인한다. 별도 확인에서는 실연동 허용 플래그를 설정한 `--list`에서 서버 시작·소켓·DNS·HTTP·fetch 시도가 모두 0건이었다.

초기 실행 `2026-11-30_22-32-37_full`, 실연동 분리 직후 `2026-11-30_23-57-43_full`, 최종 `2026-12-02_08-49-13_full`은 모두 통과했다. 최종 실행에서는 통합 시험이 전부 PGlite에서 돌았고, 데모 E2E에 팝업·발생일 이동·체류·공실 흐름이 추가됐다. 실연동 HA E2E는 미실행으로 기록됐고 예상 밖 건너뜀과 격리는 0이다. 단계별 실행 수와 로그는 `artifacts/verification/history/<실행 ID>/summary.md`에서 비교한다. 교체한 시험의 결함 탐지 근거는 TCR-05에 있다.

`git diff --exit-code 9a7667f -- api src server data public worker-app dist index.html vercel.json`과 전체 검증의 빌드 일치 검사가 통과했다.

| 이전·삭제 단위 | 현재 위치·복구 근거 |
| --- | --- |
| TCR-03 수준별 이동 | `git diff --name-status -M 510649d^ 510649d -- tests`에서 이전·현재 경로를 확인한다. 안정 ID와 대조할 때는 [시험 목록](tests/tc-registry.yaml)의 `file`·`legacy_ids`를 사용한다. |
| TCR-05 중복 검사 | 위 TCR-05 표에 각 검사의 대체 시험이 있다. 제거 전 파일은 해당 커밋의 부모에서 `git show <commit>^:<기존 경로>`로 조회할 수 있다. |
| s29·s74 파일 교체 | s29는 [퇴실 날짜 단위 시험](tests/unit/s29.future-checkouts.test.js), s74는 [숙소 이름 변경 통합 시험](tests/integration/s74.property-rename-migrations.test.js)으로 옮겼다. 이전 파일은 각각 `69efe22^`, `6ae5746^`에 있다. |
| s30·s36·s56 분리 | TCR-05의 분리 목록에 현재 경로를 기록했다. 이전 파일은 `0373a99^`(s30·s36), `718c468^`(s56)에 있다. |
| s52 단위에서 핸들러로 이동 | 실제 렌더 시험을 포함한 [현재 시각 표시 묶음](tests/handler/s52.now-marker.test.js)의 ID는 `TC-RPT-NOW-MARKER`다. 이전 파일은 `336cc33:tests/unit/s52.now-marker.test.js`에 있다. |
| s53·s56·s64 화면 동작 시험 | [s40 브라우저 시험](tests/browser/e2e/s40.dashboard.spec.js)의 ID는 `TC-UI-DASHBOARD`이며 `legacy_ids`에 s53·s56·s64를 추가했다. 교체 전 파일은 `e9a9204`에서 같은 경로로 조회한다. |

후속 검증 목록:

- 청소 관리 화면은 [TC-UI-APP-SMOKE](tests/browser/smoke/app.smoke.spec.js)에서 가짜 API로 검증한다. Watch의 상태 조회·재등록·빈 Calendar ID 처리(s80), 절차 점검의 숙소·날짜 조회 범위와 확인 후 발송·캘린더 재확인(s117), 청소 일정에 테스트 초기화 버튼이 없는지(s70)를 확인한다. Watch와 절차 점검에 넣은 결함 7가지를 모두 잡았다. s117은 발송 핸들러 자체의 방어 조건과 구조 계약도 유지한다.
- [TC-UI-APP-SMOKE](tests/browser/smoke/app.smoke.spec.js)는 관리자·운영자 로그인, 세션 만료 때 관리 창 닫기, 운영자에게 배정 숙소만 표시하기, 주소 없이도 iCal 동기화하기, 워처 장애 시 제어 요청 없음(s76·s79)을 검증한다. 숙소 이름 변경은 쉼표 이름을 거절하고, 서버가 이전을 승인한 뒤에만 브라우저 설정과 워처 이름을 바꾸는지 확인한다(s47).
- [E2E-010·011](tests/browser/e2e/s40.dashboard.spec.js)은 날짜를 옮겨도 달력에서 가져온 체류·공실 목록 범위가 유지되고, 이름 없는 배정은 담당자 미정으로 표시된 뒤 숙소 상세로 이동하는지 확인한다(s56). 추가 화면 검증에서 인증·숙소 이름·달력에 넣은 결함 8가지를 잡았다.
- CSP·라우팅 설정, 공용 함수 사용, 화면 문구, 훅 호출 순서는 T0 계약으로 유지한다. 정확한 목록은 `verify:tc`와 [시험 목록](tests/tc-registry.yaml)의 `levels`에서 확인한다.
- TCR-02의 케이스별 ID는 브라우저 smoke·E2E부터 적용했다. 시험 제목의 `<묶음 ID>-<3자리 순번>`과 [시험 목록](tests/tc-registry.yaml)의 `case_ids`를 `verify:tc`가 대조한다. 기존 E2E 번호는 제목에 함께 남겼고, 케이스 ID로 [UI 검증 문서](docs/ui-test-guide.md#ui-guide-status)와 실행 로그를 연결한다.
- 개별 ID를 [당일 판정 SQL(s140)](tests/integration/s140.same-day-korean-date-sql.test.js)과 [실제 숙소·일정 처리 SQL(s71)](tests/integration/s71.real-only-sql.test.js)에도 적용했다. s140은 한국 날짜 경계 2건과 종료 상태 4건을 각각 찾을 수 있다.
- TCR-07의 자동 집계는 코드 직접 참조를 기준으로 유지한다. 청소 후속 작업을 검증하는 s71의 `TC-REC-REAL-ONLY-SQL-001`은 [아침·저녁 작업의 대표 시험 목록](runtime_interfaces_and_collaboration.md#interface-test-evidence)에 연결했다.
- **실제 HA 검증 완료.** [IT-001·002](tests/live/s30.watcher-ha-live.test.js)는 실제 HA WebSocket 연결과 시험용 도어 토글 후 PROPOS 워처의 이벤트 처리를 확인했다. [E2E-003](tests/browser/e2e/s40.dashboard.spec.js)은 2026-12-03 운영 재실행에서 동일 도어 ID·상태·시각의 실제 처리와 원래 설정 복원을 확인했다. [현재 E2E-003 판정과 실행 기록](#tc-live-door-verdict)
- 일반 게이트는 격리 환경에서 실행한다. 검증 요약에는 최근 E2E-003 실연동 결과와 실행 시각도 함께 표시한다. `tests/live`의 운영 DB·Google·Slack·배포 API는 각 시험의 명시적 실행 조건을 충족할 때 확인한다.

작업:

1. 이전/이후 gate 결과와 결함 탐지 범위를 비교한다.
2. 모든 TC ID·파일·문서 링크를 검사한다.
3. skip·quarantine·live 미실행 범위를 보고한다.
4. 기존 `sNN` 링크는 호환 기간 뒤에만 제거한다.
5. 삭제·이동된 파일과 복구 방법을 기록한다.

완료 조건:

- isolated full gate가 통과한다.
- test discovery 외부 I/O가 0이다.
- 모든 active TC가 owner·level·gate·trace를 가진다.
- 남은 미검증은 명시적 backlog로 남는다.

---

<a id="priority-backlog"></a>

## 8. 우선 실행 목록

| 순서 | 항목 | 이유 | 선행 조건 |
| ---: | --- | --- | --- |
| 1 | ~~TC-R01~03 · s37 discovery 격리~~ — 해결(RF-42, TCR-01) | 목록 조회만으로 외부 호출 가능했음 | — |
| 2 | ~~TC-R04~06 · gate·skip·network 정책 확정~~ — 해결 | “전체 통과” 의미부터 고정해야 함 | 현재 명령 baseline |
| 3 | ~~TC-R07~10 · ID와 level 부여~~ — 파일 단위로 해결(TCR-02). R10의 integration 안 live 시험 분리는 TCR-03 | 이후 이동·분리의 기준 | — |
| 4 | ~~env/network/DB helper 통합~~ — 해결(TCR-04) | 순서 의존·운영 접근 예방 | level 분류 |
| 5 | ~~대형 suite·중복 TC 정리 및 우선 소스 검사 전환~~ — 완료(TCR-05) | 안전한 분류 뒤에 해야 회귀 손실을 막음 | TC ID와 대체 근거 |
| 6 | ~~CI·artifact·문서 연결·최종 검증~~ — 완료(TCR-06~08) | 구조가 안정된 뒤 최종 gate 적용 | 명령과 registry 완성 |

---

<a id="change-rules"></a>

## 9. 리팩터링 규칙

1. TC 리팩터링과 제품 동작 변경을 같은 커밋에 섞지 않는다.
2. 현재 실패를 기대값 수정으로 숨기지 않는다.
3. 테스트를 삭제하기 전에 어떤 결함을 막는지 확인한다.
4. source text 검사를 behavior test라고 부르지 않는다.
5. 실제 외부 쓰기는 명시 승인·대상·복구 절차가 없으면 실행하지 않는다.
6. 환경 미설정 skip을 통과로 요약하지 않는다.
7. 파일 이동 전 전체 링크와 `docs/refactoring.md`의 근거 링크 영향을 조사한다.
8. 테스트 수·통과 수 같은 시점 값은 자동 artifact 한 곳에서만 관리한다.
9. TC 설명은 registry가, 대표 추적은 `documentation_traceability.md`가 소유한다.
10. 이 계획(구조 정리)의 진행 상태는 이 파일에서 관리한다. 테스트가 운영에 닿는 것 같은 안전 결함은 발견 즉시 `docs/refactoring.md`의 RF로 고친다(RF-23·42·43처럼).
11. 테스트는 실제 코드를 실행한다. 테스트 안에 업무 로직을 복사하지 않는다(`docs/refactoring.md` 7절).

---

<a id="definition-of-done"></a>

## 10. 최종 완료 기준

- [x] 모든 테스트 파일이 owner domain과 test level을 가진다. (TCR-02)
- [x] 모든 active suite가 안정적인 TC/suite ID를 가진다. (TCR-02, 파일 단위)
- [x] 같은 TC ID가 둘 이상 존재하지 않는다. (`verify:tc`)
- [x] `S01~S05`와 일반 `sNN` 파일 번호를 혼동하지 않는다. (제품 시나리오와 시험 작성 순번을 2절·시험 목록에서 구분)
- [x] PR·full·live gate의 포함 범위가 명확하다. (TCR-06)
- [x] `verify:full` 또는 동등 명령이 모든 격리 test level을 실행한다. (TCR-06)
- [x] 일반 discovery·list·PR·CI의 외부 네트워크와 운영 쓰기가 0이다. (RF-42·43, TC-R06, TCR-06)
- [x] live read/write가 분리되고 write에는 승인·cleanup 근거가 있다. (TCR-01)
- [x] pass·fail·skip·quarantine이 별도로 보고된다. (TCR-06)
- [x] 단독 실행과 전체 실행의 결과가 같다. (TCR-04)
- [x] SCN/TR/IF/ERR에서 관련 TC와 결과 근거로 이동할 수 있다. (TCR-07)
- [x] 기존 링크와 legacy ID의 이전표가 있다. (TCR-08)
- [x] 제품 소스·스키마·배포 산출물이 기준 커밋과 같은지 확인한다. (TCR-08)

---

<a id="next-action"></a>

## 11. 다음 작업

실행 전 결정(2026-11-30 사용자 확정):

| # | 질문 | 결정 |
| --- | --- | --- |
| 1 | live probe 파일 위치 | `tests/live`로 옮긴다 (TCR-01에서 처리) |
| 2 | live write 유지 여부 | 유지하되 읽기·쓰기를 나누고, 쓰기는 `LIVE_WRITE_CONFIRM=yes`로 따로 허락한다 (TCR-01에서 처리) |
| 3 | TC registry 형식 | YAML |
| 4 | `verify:all` 정리 | `verify:pr`(빠른 격리 검사)와 `verify:full`(+ 통합·화면 E2E)로 나누고 `verify:all`은 `verify:full`을 가리킨다. 통합 시험용 PGlite는 개발용 의존성으로 추가한다 |

구조 정리는 TCR-08 최종 검증으로 마쳤다. 추가 화면 검증과 추적 범위는 TCR-08의 후속 검증 목록에 있다. 현재 판정 검토와 폐기 결과는 [12절](#tc-verdict-review)과 [13절](#tc-cleanup-review)에서 확인한다.

추가 결정(2026-11-30): CI는 push·PR마다 `verify:full`을 돌린다. TCR-03은 계획서대로 수준별 폴더로 전부 재배치한다. TCR-07의 매니저 지도 "닿는 시험" 칸은 시험 목록 id로 표시한다.

---

<a id="tc-verdict-review"></a>

## 12. TC 판정 충실도 검토

테스트의 실행 결과(PASS·FAIL)와 판정 충실도는 따로 기록한다. 충실도는 TC가 약속한 동작이 깨졌을 때 그 사실을 얼마나 분명하게 드러내는지를 뜻한다. 개별 TC ID를 쓰고, ID가 아직 없으면 묶음 ID와 시험 제목으로 해당 시험을 식별한다.

### 12.1 확인 기준과 등급

| 확인 기준 | 질문 |
| --- | --- |
| 업무 계약 | 누가 어떤 조건에서 무엇을 하면 어느 값·상태·외부 요청이 생기거나 생기지 않아야 하는가? 한 문장으로 통과 조건을 적을 수 있는가? |
| 입력의 출처 | 실제 입력, 테스트용 데이터, 고정 시각, 대체 응답 중 무엇을 썼는가? 날짜 경계·권한 차이·상태 전환처럼 결과를 바꾸는 입력이 있는가? |
| 실행과 관측 | 어느 제품 코드를 실행했고 어디까지 대체했는가? 상태 코드와 응답 본문, DB에서 다시 읽은 값, 요청의 대상·내용·건수 중 계약에 필요한 값을 관측했는가? |
| 기대값의 독립성 | 기대값을 업무 규칙에서 정했는가? 실제 결과나 그 결과를 만든 제품 함수에서 기대값을 다시 가져오면 같은 오류를 놓칠 수 있다. |
| 결함 탐지 | 원본이 통과하고 대표 결함을 넣었을 때 의도한 단언이 실패하는가? 해당 동작 없이도 다른 원인으로 값이 바뀌어 통과할 수 있는가? |

테스트용 데이터는 중요한 조건을 재현하고 결과가 실제 실행에서 관측되면 근거가 된다. T0은 선언·설정의 계약을, T3은 SQL과 저장 결과를, 브라우저 시험은 화면이나 요청 흐름을 검증하는 수준에 맞춰 평가한다.

| 등급 | 판정 기준 |
| --- | --- |
| **매우 좋음** | 계약과 기대값이 명확하다. 중요한 정상·경계·거절 조건에서 구체적인 결과를 관측했고, 대표 결함이 관련 단언을 실패시키는 것도 확인했다. |
| **좋음** | 핵심 결과를 구체적으로 확인하고 대표 결함을 잡는다. 일부 부가 조건이나 외부 효과는 관측 범위 밖에 있다. |
| **보통** | 유효한 단언이 있지만 일부 결과나 조건에 의존한다. 핵심 결함 탐지 근거가 부족하거나 보완할 관측값이 있다. |
| **나쁨** | 계약의 핵심 결과가 깨진 경우에도 시험이 통과하거나, 그 결과를 대체 응답이나 간접 신호만으로 판단한다. |
| **매우 나쁨** | 실질적인 결과 판정이 없다. 입력을 그대로 되읽거나 동일 계산을 양쪽에 사용해 핵심 동작의 성공과 실패를 구분할 수 없다. |

**미검토**는 진행 상태로 기록한다. 등급에는 관측한 근거와 남은 확인 범위를 함께 적는다.

### 12.2 진행 순서

1. **대표 시험 검토.** 당일 판정 SQL(s140), 청소 후속 처리(s71), 운영자 기기 범위(s79), 실제 HA E2E-003에서 대표 케이스를 고른다. 원본과 결함을 넣은 로컬 격리 실행을 비교해 등급 기준을 맞춘다.
2. **검토 대상 찾기.** 전체 TC에서 상태 코드만 확인하는 단언, 대체 응답을 그대로 검사하는 단언, 기대값과 실제값이 같은 계산을 쓰는 단언, 시각·호출 횟수만 보는 단언을 우선 찾는다. 해당 단언이 지키는 계약을 읽고 검토 대상을 확정한다.
3. **업무 위험도 순으로 확장.** 권한과 외부 쓰기, 청소 배정과 날짜·상태 경계, 운영 상태와 화면·보고 순으로 검토한다. TC마다 계약, 입력의 출처, 실제 실행과 대체 경계, 기대값·관측값, 결함 실행 결과, 등급을 남긴다.
4. **보완과 재판정.** 발견마다 빠진 관측값이나 사례를 적고 보완 범위를 확정한 뒤 수정한다. 같은 결함을 다시 넣어 단언이 실패하는지 보고 원본 실행과 함께 등급을 갱신한다.

제품 코드에 결함을 넣는 실험은 임시 복제본에서 수행한다. 운영 HA의 이벤트 판정은 격리 응답으로 재현하고, 운영 실연동 통과 기록은 별도 근거로 참조한다.

### 12.3 1단계 결과 — 대표 케이스 10건

2026-12-02 기준 `0c7026c`의 원본과 임시 복제본의 결함 실행을 비교했다. 아래 등급은 표에 적은 케이스에 적용한다.

| 케이스 | 계약과 데이터 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- | --- |
| [s140](tests/integration/s140.same-day-korean-date-sql.test.js) · `TC-WRK-SAME-DAY-KOREAN-DATE-SQL-001`·`002` | 한국 날짜가 같으면 담당자를 제외하고, 다음 한국 날짜이면 제외하지 않는다. 고정된 테스트 일정과 담당자를 넣고 PGlite에서 제품 SQL을 실행한다. | VIP·단체·최초 요청 쿼리의 기대 결과를 각각 확인한다. 원본 2건 통과. 세 쿼리의 날짜 비교를 각각 UTC로 바꿀 때마다 두 케이스 모두 해당 단언에서 실패했다. 쿼리 결과가 판정 범위다. | **매우 좋음** |
| [s140](tests/integration/s140.same-day-korean-date-sql.test.js) · `TC-WRK-SAME-DAY-KOREAN-DATE-SQL-003`~`006` | 같은 한국 날짜의 취소·배정·완료·배정 실패 일정이 담당자를 바쁘게 만들지 않는다. 테스트 DB의 일정 상태만 바꿔 제품 SQL을 실행한다. | 원본 4건 통과. 상태별 제외 조건을 VIP·단체·최초 요청에서 각각 빼는 12가지 결함을 해당 케이스가 모두 잡았다. 쿼리 결과가 판정 범위다. | **매우 좋음** |
| [s71](tests/integration/s71.real-only-sql.test.js) · `TC-REC-REAL-ONLY-SQL-001` | 크론이 실제 숙소의 유효한 일정만 선택하고 가상 일정과 시작이 지난 일정을 제외한다. 테스트 일정과 제품 크론·SQL을 사용하고 발송과 외부 서비스는 기록으로 대체한다. | 원본 통과. 발송 대상 ID와 재안내·배정 실패 후 DB 상태를 확인한다. 시작 시각 조건을 빼면 지난 일정 차단 단언이 실패하고, 출처 조건을 빼면 가상 일정이 선택돼 기대 건수 1이 실제 2가 된다. 전달 성공 여부는 별도 계약이다. | **좋음** |
| [s79](tests/handler/s79.operator-device-scope.test.js) · `TC-AUTH-OPERATOR-DEVICE-SCOPE`의 “남의 기기·all-states…” | 권한 밖 요청에 `403`을 돌려주고 HA 요청을 보내지 않는다. 테스트 세션·숙소·기기를 사용하고 실제 핸들러의 외부 요청 시도를 기록한다. | 원본 통과. 항목마다 `403`을 검사하고 HA 요청 0건을 확인한다. 거절 응답만 `401`로 바꾸자 상태 코드 단언에서 실패했다. 같은 파일의 자기 숙소 요청은 허용 흐름을 별도로 실행한다. | **매우 좋음** |
| [s79](tests/handler/s79.operator-device-scope.test.js) · `TC-AUTH-OPERATOR-DEVICE-SCOPE`의 “자기 숙소 요청은 통과…” | 허용된 기기 요청을 HA로 중계하고, HA가 성공했으면 사용자에게 성공 응답을 돌려준다. 실제 핸들러를 실행하고 가짜 HA는 성공 응답을 돌려준다. | 원본 통과. 기기 상태를 조회한 뒤 제품 핸들러가 `502`를 반환하는 결함을 넣어도 통과했다. 단언은 `401`·`403` 여부와 HA 요청 발생만 확인한다. 성공 상태·응답 본문과 중계 대상이 보완 후 판정할 값이다. | **나쁨** |
| [E2E-003](tests/browser/e2e/s40.dashboard.spec.js) · `TC-UI-DASHBOARD-003` | 시험 도어 이벤트가 워처에서 처리되고, 시험 후 설정을 복원한다. 실연동에서는 운영 API의 값을 읽고, 판정 실험에서는 같은 Playwright 케이스에 로컬 대체 응답을 준다. | 도어 처리로 시각을 갱신한 실행은 통과했다. 도어 처리 0건 대신 주기 갱신 1건을 보내도 통과했다. 갱신 0건일 때는 실패했다. 제품 워처의 주기 점검도 `lastEventAt`을 갱신한다. 설정과 스위치 복원은 다시 읽어 확인했다. 도어 이벤트에 연결된 관측값으로 핵심 판정을 보완할 필요가 있다. | **나쁨** |

집계는 **매우 좋음 7건 · 좋음 1건 · 나쁨 2건**이다. 원본·결함 실행 로그는 `artifacts/verification/tc-verdict/2026-12-02_pilot/`에 있다. 발견한 두 항목은 4단계 재판정 대상에 넣는다.

### 12.4 2단계 진행 — 검토 후보

시험 파일 207개에서 상태 코드 비교 337줄, 그중 특정 오류 코드만 제외하는 비교 6줄, 갱신 시각 비교 6줄, 외부 호출 횟수 비교 100줄을 찾았다. 줄 수는 검토할 위치를 가리키며 한 시험에 여러 줄이 포함될 수 있다. 위치 목록은 같은 폴더의 `candidate-lines.log`에 있다.

먼저 [s79](tests/handler/s79.operator-device-scope.test.js)의 관리자·인증 해제 모드 성공 판정과, [s20](tests/handler/s20.occupancy-watcher.test.js)·[s30 통합](tests/integration/s30.watcher-ha.test.js)·[s30 실제 HA](tests/live/s30.watcher-ha-live.test.js)의 이벤트 시각 판정을 살펴본다. 후보별로 동반 단언과 업무 계약을 확인한 뒤 등급을 부여한다. 기대값의 데이터 출처와 대체 응답의 독립성은 해당 시험의 준비 코드와 함께 검토한다.

### 12.5 3단계 1차 결과 — 운영자 응답과 워처 처리 13건

2026-12-02 기준 `99fd299`의 시험을 사용했다. 권한 관련 시험은 제품 핸들러에 테스트 세션·숙소를 넣고 외부 통신을 기록으로 대체했다. 워처 시험은 제품 워처에 테스트 예약 또는 격리 HA 메시지를 전달했다. `IT-002`도 아래 판정 비교에서는 집 HA 대신 로컬 대체 응답을 사용했다.

| 케이스 | 계약 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- | --- |
| [s79](tests/handler/s79.operator-device-scope.test.js) · `TC-AUTH-OPERATOR-DEVICE-SCOPE`의 “관리자는 제한 없음” | 관리자가 모든 등록 기기의 상태를 조회해 성공 응답을 받는다. | 정상 HA 응답을 읽은 다음 제품 핸들러가 `502`를 반환해도 통과했다. HA 요청 발생과 `401`·`403` 제외만 검사한다. | **나쁨** |
| s79 · “off 모드” · “관리자 세션은 DB를 건드리지 않는다” | 두 경로 모두 운영자 DB 연결 없이 정상 응답한다. | 두 시험 모두 `502`를 통과시켰다. 핸들러가 DB를 먼저 얻도록 바꿔도 주입된 객체가 반환돼 통과했다. 연결 생성과 정상 응답을 각각 관측할 필요가 있다. | **나쁨** |
| s79 · “HA 영역 조회가 실패하면… 다음 요청은 정상” | 영역 조회 오류는 `503`으로 알리고 복구된 다음 요청은 성공한다. | 첫 응답의 `503`과 오류 코드는 확인한다. 다음 요청을 `502`로 바꿔도 통과했다. | **나쁨** |
| s79 · “스마트홈·숙소 메타데이터·모니터링·CCTV 모두 관리자 요청이 통과” | 운영자 DB 주소가 없어도 관리자 요청이 네 경로에서 성공한다. | DB 연결을 미리 만들면 실제로 `503`이 나와 실패했고, HA 응답을 `502`로 바꿔도 실패했다. 응답 본문은 이 시험의 판정 범위 밖이다. | **좋음** |
| s79 · “이력 조회 … 검사가 본 값과 실제 조회 값이 같다” | 권한 확인 뒤 실제 이력 조회가 지정한 기기를 사용한다. | 정상 요청의 조회 대상을 같은 숙소의 다른 기기로 바꿔도 통과했다. 현 단언은 예상 기기의 식별자와 실제 이력 요청의 필터 값을 직접 비교하지 않는다. | **나쁨** |
| s79 · “핸들러 단독 검증 … 인코딩 + 고정 키” | 이력 조회 핸들러가 지정한 기기를 그대로 전달한다. | 위와 같은 변경이 이 시험에서는 실패했다. 외부 요청의 `filter_entity_id`를 지정한 기기와 직접 비교한다. 검증 범위는 핸들러의 요청 변환이다. | **좋음** |
| [s20](tests/handler/s20.occupancy-watcher.test.js) · `TC-STA-OCCUPANCY-WATCHER`의 “auth_ok 후 wsConnected” | 연결 후 인증을 처리하고 상태 이벤트를 구독한다. | 가짜 WebSocket에서 구독 요청을 없애도 통과했다. `wsConnected`는 소켓이 열렸는지만 읽는다. | **나쁨** |
| s20 · “state_changed 이벤트 수신 후 … lastEventAt 업데이트” | 구독 영역의 센서 이벤트로 워처가 처리 회차를 실행한다. | 이벤트에 따른 처리 예약을 빼면 실패했다. 새 센서 값을 버리고 처리만 예약하면 통과했다. 시각 판정은 회차 실행을 확인하고 센서 값 반영은 관측하지 않는다. | **보통** |
| s20 · “이 숙소 엔티티가 아닌 state_changed는 무시” | 다른 영역의 이벤트가 워처 처리를 시작시키지 않는다. | 다른 영역 이벤트에도 처리만 예약하도록 바꾸자, 시각이 유지돼야 한다는 단언에서 실패했다. 같은 묶음의 영역 내 이벤트는 시각이 갱신되는 대조 사례다. | **매우 좋음** |
| s20 · “5개 이벤트 … 완료 후 정확히 1회” | 이벤트 묶음을 대기 후 한 번 처리한다. | 대기 시간을 줄인 변경은 잡았다. 두 번 연달아 처리해 각 완료 시각이 갱신돼도 시험의 관측 구간 사이에 일어나면 통과했다. 실제 완료 횟수 판정이 필요하다. | **나쁨** |
| [s30 통합](tests/integration/s30.watcher-ha.test.js) · `TC-STA-WATCHER-HA`의 “퇴실까지 지난 예약은 준비를 시작하지 않는다” | 만료 예약을 처리해도 공실을 유지하고 준비가 시작되지 않는다. | 제품의 퇴실 시각 조건을 빼도 기존 단언이 통과했다. 격리 복제본에서 처리 이후를 추가 관측하니 원본은 `VACANT`와 준비 없음, 결함은 `PRE_STAY_READY`와 `PREPARING`이었다. 확인한 회차를 대상 예약 처리와 연결할 필요가 있다. | **나쁨** |
| [s30 실제 HA](tests/live/s30.watcher-ha-live.test.js) · `TC-STA-WATCHER-HA-LIVE`의 `IT-002` | 시험 스위치의 도어 이벤트를 워처가 처리한다. | 로컬에서 도어 이벤트를 0건으로 두고 같은 영역 모션 이벤트 1건만 주어도 통과했다. 두 이벤트 모두 없으면 실패했다. 시험 스위치의 복원은 각 실행에서 확인했다. | **나쁨** |

이번 집계는 **매우 좋음 1건 · 좋음 2건 · 보통 1건 · 나쁨 9건**이다. 1단계와 합쳐 **23건**을 평가했다. 실행 기록은 `artifacts/verification/tc-verdict/2026-12-02_priority-01/runs.json`과 같은 폴더의 로그에 있다.

재판정에는 성공 HTTP 상태와 응답 본문, 지정 기기의 실제 요청 값, WebSocket 구독 메시지, 해당 이벤트·예약 처리 완료와 완료 횟수를 사용한다. 권한 영역에 이어 외부 발송·저장의 대상, 본문, 기록을 보는 시험을 검토한다.

### 12.6 3단계 2차 결과 — 청소 발송과 저장 18건

2026-12-02 기준 `3e343ec`의 시험을 사용했다. `s109`는 제품 SQL을 PGlite에서 실행한 뒤 일정·알림 행을 다시 읽는다. `s25`·`s36`·`s108`은 제품의 발송 코드나 핸들러를 실행하며 Firebase SDK, 문자 게이트웨이, 필요한 DB 응답을 테스트용으로 대체한다. 모든 수신자·메시지와 접수 ID는 테스트 값이다.

| 케이스 | 계약과 판정 근거 | 충실도 |
| --- | --- | --- |
| [s108](tests/handler/s108.cleaning-delivery-results.test.js) · `TC-WRK-CLEANING-DELIVERY-RESULTS`의 “SMS 응답 유실” | 게이트웨이 호출은 1회이며 결과는 `UNKNOWN`이다. 응답 유실을 `FAILED`로 분류하면 정확한 결과 단언에서 실패했다. | **매우 좋음** |
| s108 · “SMS 접수 ID와 이전 호출 형식” | 게이트웨이의 접수 ID와 `ACCEPTED`를 돌려주고 이전 호출에는 boolean을 반환한다. 접수 ID를 바꾸자 실패했다. 요청의 번호·본문은 s36에서 별도로 확인한다. | **좋음** |
| s108 · “FCM 결과 불명 시 문자로 대체하지 않는다” | FCM에 먼저 보내고 접수 결과를 모르면 `UNKNOWN`이며 SMS 호출은 0건이다. FCM 호출을 아예 없애고 `UNKNOWN`만 반환해도 통과했다. 시도 횟수와 요청 대상도 확인할 필요가 있다. | **나쁨** |
| s108 · “일정·담당자 충돌 후 기존 알림 조회” | 충돌하면 같은 일정·담당자의 기존 행을 조회해 토큰을 유지한다. DB 대체 함수가 조회 조건과 무관하게 기존 행을 돌려주므로, 다른 담당자의 ID로 조회해도 통과했다. | **나쁨** |
| s108 · “미접수 시 배정 API 성공 금지” | 핸들러 안의 제품 함수로 비성공 상태와 `ok: false`를 확인한다. 실제 `409`를 `500`으로 바꾸고 발송 상태와 오류 원인을 빼도 통과했다. 호출자에게 필요한 구체 응답까지는 판정하지 않는다. | **보통** |
| s108 · “SMS 제한 시 Retry-After 보존” | `429`를 재시도 가능으로 분류하며 즉시 재전송하지 않는다. 안내된 600초를 1,200초로 늘려도 하한만 비교해 통과했다. 오차를 허용한 범위나 고정 시각에서 정확한 지연을 확인할 필요가 있다. | **나쁨** |
| [s109](tests/integration/s109.cleaning-initial-delivery.test.js) · `TC-WRK-CLEANING-INITIAL-DELIVERY`의 “정상 첫 문자 접수 기록” | 실제 DB에서 접수 상태·채널·제공자 ID·일정 상태를 확인한다. 접수 ID가 바뀌면 실패했다. 다른 테스트 번호와 다른 본문을 보내도 접수 기록이 맞으면 통과하므로 발송 내용은 별도 관측 대상이다. | **좋음** |
| s109 · “문자 설정 없이 FCM 첫 요청” | SMS 호출 0건, FCM 호출 1건, FCM 채널과 접수 ID의 실제 저장을 확인한다. 다른 테스트 토큰을 보내도 통과했다. SDK에 전달된 정확한 토큰은 s25가 확인한다. | **좋음** |
| s109 · “발송 중 취소 뒤 늦은 접수” | 발송 도중 취소되면 접수 기록은 남기고 일정은 취소 상태로 유지한다. 늦은 접수가 취소를 덮도록 바꾸자 DB의 `CANCELLED` 단언에서 실패했다. | **매우 좋음** |
| s109 · “응답 유실 뒤 재발송 금지” | 첫 요청 결과는 DB에 `UNKNOWN`으로 남고 일정은 `PENDING`이며, 다시 호출해도 전송은 1건이다. 유실을 `FAILED`로 바꾸자 DB 판정에서 실패했다. | **매우 좋음** |
| s109 · “재시도 시각과 원래 본문” | 시각 전에 재발송하거나 재시도에만 본문을 바꾸면 각각 실패했다. 첫 요청과 재시도에 같은 잘못된 본문을 보내면 통과했다. 본문 보존을 직접 검증하며 최초 본문의 업무 규칙은 별도로 확인한다. | **좋음** |
| s109 · “수신자 변경 뒤 재시도 중지” | 저장한 담당자의 번호가 바뀐 뒤 기존·새 번호 어느 쪽에도 추가 전송 없이 `FAILED`로 남긴다. 번호 대조를 건너뛰게 바꾸자 전송 건수가 1에서 2로 늘어 실패했다. | **매우 좋음** |
| s109 · “첫 요청에 잠근 최신 일정 시각 사용” | 호출 인자의 옛 일정 대신 DB에서 잠근 최신 일정의 한국 시각이 문자에 들어간다. 옛 일정으로 만들어 보내자 최신 시각 문자열 판정에서 실패했다. 문장 전체나 수신자는 이 판정의 범위 밖이다. | **좋음** |
| s109 · “단체 발송에서 앱 없는 담당자 제외” | 받은 토큰 목록이 정확히 한 건이며 SMS는 0건이다. 채널과 알림 행도 DB에서 확인한다. 같은 푸시를 두 번 보내자 토큰 목록 단언에서 실패했다. | **매우 좋음** |
| [s25](tests/handler/s25.cleaning-fcm-push.test.js) · `TC-WRK-CLEANING-FCM-PUSH`의 “상세 접수” | SDK에 전달된 토큰·제목·본문·옵션과 접수 ID를 확인한다. 수신 토큰과 접수 ID를 각각 바꾸자 해당 판정이 실패했다. | **매우 좋음** |
| s25 · “단체 발송 본문과 채널” · “크론 재안내 본문” | 두 시험은 첫 푸시의 대상과 내용을 정확히 검사한다. 동일한 푸시를 한 번 더 보내도 두 시험 모두 통과했다. 크론의 논리적 재안내 건수도 실제 푸시 건수를 대신하지 못했다. | **보통** |
| [s36](tests/handler/s36.sms-gateway-headers.test.js) · `TC-WRK-SMS-GATEWAY-HEADERS`의 “상세 첫 요청 헤더” | 게이트웨이에 보낸 실제 요청에서 방식·헤더·번호·본문을 고정 기대값과 비교한다. s109를 통과한 수신자·본문 변경이 이 시험을 실패시켰다. | **매우 좋음** |

이번 집계는 **매우 좋음 7건 · 좋음 5건 · 보통 3건 · 나쁨 3건**이다. 누적 **41건**을 평가했다. 실행 기록은 `artifacts/verification/tc-verdict/2026-12-02_priority-02/runs.json`과 같은 폴더의 로그에 있다.

재판정에서는 충돌 조회에 들어간 일정·담당자 값, FCM 첫 시도 여부, 제한 시각의 허용 범위, 외부 요청 총건수를 확인한다. 다음 묶음은 예약 변경·취소와 청소 일정 생성의 날짜·상태 경계를 검토한다.

### 12.7 3단계 3차 결과 — 예약·청소 일정과 집계 SQL 27건

2026-12-02 기준 `f56c0e1`의 시험을 사용했다. 실제 동기화·저장·예약 정리·통계 SQL을 PGlite에서 실행했다. iCal 본문과 일정은 테스트용이며, SMS·푸시·Slack은 호출 기록을 관측했다.

| 케이스 | 계약과 결함 실행 근거 | 충실도 |
| --- | --- | --- |
| [s115](tests/integration/s115.reservation-changes-sql.test.js) · `TC-SCH-RESERVATION-CHANGES-SQL`의 40일 뒤 새 퇴실 | 예약의 상태·청소 일정의 번호·차단 기록·발송 건수와 DB의 14일 전 요청 시각을 확인한다. 요청 시각을 하루 늦춰 저장하자 해당 단언에서 실패했다. | **매우 좋음** |
| s115 · 5일 뒤 새 퇴실 | 즉시 요청 1건·칸 열기·일정 상태를 확인한다. Slack이 다른 숙소와 날짜를 표시해도 `SHORT_NOTICE`라는 글자가 있으면 통과했다. | **보통** |
| s115 · 운영자가 취소하고 다시 막은 칸 · 동일 피드 반복 | 재가져오기로 차단을 풀도록 바꾸면 첫 시험이 실패하고, 충돌한 일정을 재발송 흐름에 넣도록 바꾸면 두 번째가 실패했다. 실제 차단 기록·일정 수·발송 수를 검사한다. | **매우 좋음** |
| s115 · 같은 예약 번호의 날짜 변경 | 새 일정·옛 일정 발송 차단·알림 반복 방지를 확인한다. DB 퇴실을 하루 앞당기면 중복 알림 단언에서 실패했지만, 5분 앞당겨도 통과했다. 저장 시각은 상한 비교에 그친다. | **좋음** |
| s115 · 새 번호로 날짜 변경 · 요청이 나간 퇴실 취소 | 첫 누락은 유지, 재누락은 취소임을 확인한다. 두 시험 모두 다른 숙소·날짜를 알려도 통과했다. 후자의 청소 의무 종료 상태를 빼면 DB 판정이 실패했다. | **좋음** |
| s115 · 번호 없는 예약 | 예약과 청소 일정의 번호가 일치하는지 확인한다. 예약 식별자에 입실 대신 퇴실을 쓰더라도 두 곳에서 같은 값을 쓰면 통과했다. | **나쁨** |
| s115 · 잘린 피드 · 취소 예약이 피드에 재등장 | 잘린 피드를 정상 처리하도록 바꾸면 실패하고, 재등장한 예약을 취소 상태로 유지해도 실패한다. 두 시험 모두 변경 전후 실제 DB 상태를 읽는다. | **매우 좋음** |
| [s113 핸들러](tests/handler/s113.vanished-reservations.test.js) · `TC-SCH-VANISHED-RESERVATIONS`의 번호 규칙 · 피드 완전성 | 고정 입실 시각을 포함한 기대 ID를 정확히 검사해 퇴실 시각 사용을 잡았다(**좋음**). 정상·빈 달력과 잘린 응답을 구분하는 시험은 종료 표시 제거를 잡았다(**매우 좋음**). | 개별 등급 |
| [s113 SQL](tests/integration/s113.vanished-reservations-sql.test.js) · `TC-SCH-VANISHED-RESERVATIONS-SQL`의 대량 누락 보호 | 최소 3건 기준을 4건으로 올리자 실패했다. 절반을 초과할 때만 막아야 하는 조건에 정확히 절반도 포함시켜도 통과했다. | **보통** |
| s113 SQL · 온전하지 않은 피드 · 한 시간 안의 누락 · 예약 기록 없는 일정 | 보호 조건 또는 유예를 바꾸면 해당 단언에서 실패했다. 피드 완전성은 이 SQL 시험에 boolean으로 주어지고, 유예 시험은 31분 사례를 확인한다. 기록 없는 일정은 평소 발송과 DB 상태까지 확인한다. | **좋음** |
| s113 SQL · 빈 예약 피드 · 직전 피드에 보인 예약 · 다른 동기화의 새 예약 | 빈 피드·직전 시각·조회 시점 보호를 각각 빼면 실패했다. 보존되는 예약과 정상 취소 대상의 ID가 분리돼 있다. | **매우 좋음** |
| s113 SQL · 알림 대상에서 취소 제외 · 같은 번호의 날짜 이동 | 취소된 일정을 알림에 넣거나 옛 날짜의 작업을 여전히 유효하다고 판단하게 바꾸면 실패했다. 알림 목록의 실제 행과 이전 작업의 발송 차단을 확인한다. | **매우 좋음** |
| [s158](tests/integration/s158.cleaning-day-slots-sql.test.js) · `TC-SCH-CLEANING-DAY-SLOTS-SQL`의 청소 있는 날 상태 · 한국 날짜 · 막힌 날 조회 | 취소 포함, 날짜 변환 UTC 변경, 가상 일정 포함을 개별 적용하면 3건 모두 해당 목록 판정에서 실패했다. 한국 자정과 실제/가상 행을 대조한다. | **매우 좋음** |
| s158 · 취소 통계 · 담당자 상세 · 숙소 교집합 | 실제 DB에 합계와 상세를 요청한다. 취소를 합계에 포함하거나 담당자 없는 요약 행을 버리거나 요청 숙소 필터를 무시하면 각각 실패했다. | **매우 좋음** |

이번 집계는 **매우 좋음 17건 · 좋음 7건 · 보통 2건 · 나쁨 1건**이며, 누적 **68건**이다. 실행 기록은 `artifacts/verification/tc-verdict/2026-12-02_priority-03/runs.json`에 있다.

### 12.8 3단계 4차 결과 — 운영·레포트 판정 23건

2026-12-02 기준 `f56c0e1`의 시험을 사용했다. `s23`과 `s38`의 서비스 시험은 DB 응답을 테스트 이벤트로 대체하고 제품 서비스를 실행한다. `s38` 도메인과 `s44`는 고정 시각과 입력값으로 제품 계산 함수를 실행한다.

| 케이스 | 계약과 결함 실행 근거 | 충실도 |
| --- | --- | --- |
| [s23](tests/handler/s23.stats-service.test.js) · `TC-RPT-STATS-SERVICE`의 전체 실시간 집계 · 지정 숙소 · 기록 없는 숙소 | 상태별 정확한 수와 요청 범위를 검사한다. 공실을 0으로 바꾸거나 숙소 필터를 버리면 해당 3건이 실패했다. | **매우 좋음** |
| s23 · 지난주 집계와 기간 | 입실 1건·퇴실 2건은 정확히 검사한다. 반환 시작일을 하루 늦춰도 기간 필드 존재만 검사해 통과했다. | **보통** |
| s23 · 이번 주 집계 · 다음 달 기간 | 이번 주 입실 건수를 임의의 숫자로 바꾸거나 다음 달 표시 시작일을 하루 변경해도 통과했다. 타입과 필드 존재 외에 기대값이 필요하다. | **나쁨** |
| [s38](tests/handler/s38.metric-drilldown.test.js) · `TC-RPT-METRIC-DRILLDOWN`의 정확히 3시간 · 3시간 1초 · 이벤트 시각 · 미지원 지표 | 경계 포함 조건이나 허용 시각·오류 응답을 각각 바꾸면 실패했다. 초 단위 고정 시각과 오류 계약을 사용한다. | **매우 좋음** |
| s38 · 여러 숙소 중 3시간 초과 · 서비스의 청소시간 상세 | 과다 청소를 정확한 숙소로 좁히지만 상세 시간에 1시간을 더해도 하한 비교를 통과했다. 분류는 지키고 잘못 표시한 소요 시간은 놓친다. | **좋음** |
| s38 · 같은 숙소의 청소 두 회를 각각 연결 | 실패 수와 3시간 초과만 검사한다. 잘못된 소요 시간을 통과시켰다. 선택된 시작·완료 쌍의 정확한 시각도 관측해야 한다. | **보통** |
| s38 · 퇴실 후 보안 상세 · 청소 후 보안 상세 | 퇴실 후 보안 상세의 숙소를 다른 값으로 바꿔도 건수만 맞으면 통과했다. 청소 후 보안 상세는 빈 입력만 사용해 감지기를 빈 배열 반환으로 바꿔도 통과했다. | **나쁨** |
| [s44](tests/unit/s44.future-week-report.test.js) · 주간 입퇴실 경계 `A4~A6`·`B3~B5` · 중복 체류 `C11-1` · 체류율 `C12` | 시작·끝 포함 여부와 시작 1ms 전, 겹치는 날짜, 체류율 분자를 독립 기대값으로 확인한다. 경계와 중복 규칙을 바꾸거나 공실률을 체류율로 반환하면 해당 판정이 실패했다. | **매우 좋음** |

이번 집계는 **매우 좋음 15건 · 좋음 2건 · 보통 2건 · 나쁨 4건**이며, 누적 **91건**이다. 실행 기록은 `artifacts/verification/tc-verdict/2026-12-02_priority-04/runs.json`에 있다.

### 12.9 케이스별 진행 기준

격리 검증 실행기에서 Node 3,726건과 브라우저 18건의 이름·파일·위치를 모아 `artifacts/verification/tc-verdict/case-inventory/inventory.json`에 저장했다. 브라우저 18건에는 격리 실행에서 건너뛰는 실제 HA E2E-003 1건이 포함된다. 최초 목록 작성 시 202개 파일의 3,744건 중 90건을 평가했다. 수동 실연동 파일 5개 중 IT-002 1건의 판정도 평가했다. 현재 누적 상태는 아래 최신 검토 결과를 따른다.

보완 전 91건은 **매우 좋음 47건 · 좋음 17건 · 보통 8건 · 나쁨 19건**이다. 각 등급에 위 검토 묶음과 실행 근거를 연결했다. 같은 선언에서 입력을 바꿔 반복 실행하는 시험은 공유 단언을 먼저 검토한 뒤 기대값과 변형 실행을 케이스별로 연결한다.

### 12.10 4단계 1차 결과 — 단언 보완과 재판정 31건

제품 동작은 그대로 두고, 위 검토에서 관측이 빠진 시험들의 단언을 보완했다. 변경한 케이스 31건 모두 원본 동작을 통과했다. 결함을 다시 넣자 아래 항목들이 의도한 판정에서 실패했다.

| 재판정 대상 | 확인한 기준 | 갱신 등급 |
| --- | --- | --- |
| s79 · 허용 요청 · 관리자 성공 · 인증 해제 · 관리자 DB · 영역 조회 복구 · 이력 조회 | 허용 요청은 HTTP `200`과 실제 HA 호출 1건을 확인한다. 관리자·인증 해제 경로는 가짜 DB 연결 객체를 제거했다. 잘못된 `502`, DB를 앞서 여는 변경, 다른 기기 조회를 각각 잡는다. | **좋음 1건 · 매우 좋음 5건** |
| s20 · WebSocket 인증과 구독 · 영역 센서 이벤트 · 처리 횟수 | 정확한 인증·구독 메시지, 실제 모니터에 전달된 모션 상태, 제품 처리 함수 호출 횟수를 관측한다. 구독 누락·센서 값 유실·두 번 처리가 모두 실패했다. | **매우 좋음 3건** |
| s30 통합 · 퇴실이 지난 예약 | 해당 예약 ID가 준비 컨트롤러의 실제 처리에서 완료된 뒤에 공실·준비 없음·장치 제어 0건을 판정한다. 퇴실 조건을 빼면 실패했다. | **매우 좋음** |
| s30 실제 HA · IT-002 | 시험 스위치와 템플릿 도어의 상태를 확인하고, 제품 모니터가 바뀐 도어 상태를 실제 입력으로 읽었는지 확인한다. 로컬에서 도어 이벤트는 통과했고 모션 이벤트만 보내거나 이벤트를 전혀 보내지 않으면 실패했다. 수정 뒤의 판정은 격리 HA로 확인했다. | **좋음** |
| s108 · FCM 최초 시도 · 알림 충돌 조회 · 미접수 API · Retry-After | FCM의 정확한 토큰과 SMS 0건, 두 조회의 일정·담당자 값, `409`와 발송 상태, 고정 시각에서 600초를 확인한다. 네 결함을 모두 잡았다. 조회의 DB 결과는 테스트용이다. | **매우 좋음 3건 · 좋음 1건** |
| s25 · 단체 발송과 크론 재안내 | 기존 메시지 단언에 실제 푸시 총건수 1건을 더했다. 같은 내용이 두 번 나가면 두 시험 모두 실패했다. | **매우 좋음 2건** |
| s115 · 정확한 퇴실 시각·대체 번호·예약 알림 | DB 퇴실 시각과 입실 기반 ID를 정확히 비교한다. 알림은 실제 테스트 숙소와 퇴실 날짜를 관측한다. 잘못된 시각·ID·알림을 잡았다. 가까운 퇴실은 발송 번호도 확인하며 우선순위 경쟁 후보는 별도 범위다. | **매우 좋음 4건 · 좋음 1건** |
| s113 SQL · 대량 누락 | 미래 6건 중 정확히 3건이 사라졌을 때 정상 정리되는 사례를 추가했다. 정확히 절반까지 일괄 차단하는 변경을 잡았다. | **매우 좋음** |
| s23 · 지난주·이번 주·다음 달 | 고정 기준일로 한국 시각 기간의 정확한 양 끝과 집계값을 검사한다. 시작일이 하루 틀리거나 집계값이 달라지면 실패했다. DB는 테스트 응답이다. | **좋음 3건** |
| s38 · 청소시간 3건 · 퇴실 후/청소 후 보안 상세 | 소요 시간과 실제 시작·끝 시각, 반환 숙소·발생 시각, 청소 종료 기준 이벤트를 검증한다. 소요 시간 부풀리기·잘못된 숙소·청소 후 감지 비활성화를 잡았다. | **매우 좋음 3건 · 좋음 2건** |

재판정 31건은 **매우 좋음 22건 · 좋음 9건**이다. 누적 91건의 현재 등급은 **매우 좋음 69건 · 좋음 21건 · 나쁨 1건**이다. 재판정 기록은 `artifacts/verification/tc-verdict/2026-12-02_recheck-01/`부터 `recheck-03/`까지의 `runs.json`에 있다. 남은 낮은 등급은 도어 이벤트를 식별할 관측값이 필요한 운영 E2E-003이다.

### 12.11 3단계 5차 및 4단계 2차 결과 — 레포트 계약 106건

[s92](tests/handler/s92.report-contract.test.js) · `TC-RPT-REPORT-CONTRACT` 파일 전체를 검토했다. 날짜와 문장 시험은 고정 시각·테스트 데이터를 사용해 제품 함수를 실행한다. API는 실제 핸들러를 호출하며 운영 DB는 조회를 기록하고 오류를 내는 대체 객체로 격리했다. 화면 시험은 실제 컴포넌트를 서버에서 렌더링하고 대체 훅·하위 컴포넌트에 전달된 값을 관측한다.

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| 서버 기간과 경계 22건 | 15개 기간의 시제·단위·이름과 한국 시간 범위 양 끝을 별도로 비교한다. 일요일·월요일, 연초, 윤년을 포함한다. 1ms 종료 시각 오류와 공통 계산의 1분 이동을 모두 잡았다. | **매우 좋음 22건** |
| 화면·서버 기간 일치 15건 | 이전에는 한쪽 계산의 1ms 오차만 잡고 두 쪽이 같이 1분 밀리면 통과했다. 화면의 시작 시각과 배타 종료를 고정 기대값으로 비교한 뒤 두 결함 모두 15건이 실패했다. | **매우 좋음 15건** |
| 기타 기간 규칙 5건 | 실시간의 범위 없음, 미지원 기간, 기능표, 표준 오프셋 이름을 확인한다. 패턴 분석 월의 키와 고정 월간 범위를 추가로 비교하자 날짜 범위가 맞고 월 키만 틀린 경우도 실패했다. | **매우 좋음 5건** |
| 기간별 API 18건 | 허용 요청은 데모에서 `200`과 패턴 필드 유무를, 운영 설정에서는 DB 조회 도달을 확인한다. 거절된 기간은 양쪽의 `400`, 해당 기간을 담은 오류와 DB 조회 0건을 확인한다. 데모의 `500`, DB 조회 없이 돌아온 운영 `500`, 잘못된 거절 상태·본문을 잡았다. 운영 응답 본문과 성공 조회 결과는 별도 SQL 시험의 범위다. | **좋음 18건** |
| 발견된 패턴 2건 | DB 실패 때 빈 결과와 로그를 확인하고, 지원 기간에서만 조회하는지 확인한다. 예외 전파와 금지된 기간의 조회를 잡았다. SQL 결과는 빈 테스트 응답이다. | **좋음 2건** |
| 요약 문장 18건 | 대표 데이터의 문장, 정상·이상·알 수 없는 기간·노쇼 안내 제외를 검사한다. 운영과 데모가 같은 오류를 반환해도 이전 비교는 통과했으나, 두 응답을 기간별 고정 문장과 각각 비교하자 실패했다. | **매우 좋음 18건** |
| 데모 예정 입실 9건 | 전체·일부·없음에 대해 각 기간의 테스트 입실 수 `8`·`1`·`0`을 통계와 요약 양쪽에서 확인한다. 요약만 다른 건수와 양쪽이 같은 잘못된 건수 모두 실패했다. | **매우 좋음 9건** |
| 타임라인 4건 | 렌더링 출력에서 범위의 폭·높이·색·그리기 순서와 범위 밖 표시 여부를 확인한다. 폭과 높이 오류를 잡은 2건은 매우 좋음이다. 나머지 2건은 대체 범위 또는 특정 색 요소의 부재를 관측했다. | **매우 좋음 2건 · 좋음 2건** |
| 화면 데이터 연결 13건 | 숙소 범위, 상세와 배너·캘린더에 전달한 값, 이동 콜백, 선택 없음과 오늘 데이터 대기를 확인한다. 상세 범위 제거, 완료 지표 숙소 제거, 빈 선택 통계 호출, 선택 수 오류, 로딩 유실을 잡았다. 렌더링과 전달 인자가 판정 범위다. | **좋음 13건** |

보완 대상 44건(기간 16건, API 18건, 요약 10건)을 포함한 원본 106건이 모두 통과했다. 이번 등급은 **매우 좋음 71건 · 좋음 35건**이다. 최초 결함 실행은 `artifacts/verification/tc-verdict/2026-12-02_priority-05/`와 `2026-12-02_priority-06/`, 보완 후 실행은 `2026-12-02_recheck-04/`의 `runs.json`에 있다.

누적 **197건**의 등급은 **매우 좋음 140건 · 좋음 56건 · 나쁨 1건**이다. 실행 목록의 3,744건 중 196건을 검토했고, **3,548건**이 미검토다. 수동 IT-002 1건은 누적 표에 포함했다. 운영 E2E-003은 과거 실연동 통과 기록이 있으며, `lastEventAt`만으로 도어 이벤트를 식별할 수 없어 충실도는 **나쁨**이다. 현재 운영 상태 API는 해당 엔티티의 수신·처리 기록을 노출하지 않는다.

### 12.12 3단계 6차 및 4단계 3차 결과 — 월간 일정과 정비 SQL 29건

세 파일의 원본이 모두 통과했다. 예약·설정·이벤트는 테스트 입력을 만들고 실제 제품 SQL을 격리 PGlite에서 실행했다. 월간 크론은 Google 연결이 실패하는 상황에서 iCal로 일정을 만드는 경로를 실행했다. iCal·Slack·SMS·푸시 전송은 각각 테스트 본문 또는 호출 기록으로 대체했다.

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| [s118](tests/integration/s118.monthly-reservation-sql.test.js) · 기존 예약의 월간 청소 일정 3건 | 고정 입실 날짜로 만들어 둔 예약 ID와 청소 일정의 연결, 실제 저장된 퇴실·시작·종료·발송 시각, 반복 실행 후 같은 행을 확인한다. 이전에는 퇴실 시각을 한 시간 늦추거나 청소를 한 시간 늘리거나 예약과 일정에서 같은 잘못된 대체 번호를 써도 통과했다. 기대값을 고정하자 모두 실패했다. | **매우 좋음 3건** |
| s118 · 예약 불가와 미저장 예약 3건 | 생성·실패 수와 예약·일정 행을 확인한다. 차단된 피드를 예약으로 읽거나 DB의 등록 실패를 응답에서 누락하면 실패했다. 고정 날짜를 사용하자 잘못된 월 때문에 미저장 예약 두 건이 검사에서 빠지는 경우도 잡았다. | **매우 좋음 3건** |
| [s160](tests/integration/s160.checkout-time-change-sql.test.js) · 시간 변경과 설정 유지 3건 | 변경 뒤 DB의 실제 시각·상태, Slack 메시지, 동일 설정 저장 시 부수 효과 0건을 확인한다. 두 일정 중 한 일정의 종료 시각만 그대로여도 이전 판정은 통과했다. 요청 전 두 일정과 배정 일정의 시각을 모두 검사하자 실패했다. | **매우 좋음 3건** |
| s160 · 기존 중복·자리 충돌·요청 재시도·새 예약 4건 | 기존 정확한 시간의 의무 연결, 충돌과 재시도 시 보존, 취소된 다른 예약과 새 일정의 실제 행을 확인한다. 네 보호 조건을 각각 바꾸면 관련 시험이 실패했다. | **매우 좋음 4건** |
| s160 · 숙소 이름과 시간 동시 변경 1건 | 이전 이름의 설정을 이용해 일정 3건을 옮긴 응답, 새 이름 소속의 실제 일정 한 건, Slack과 이전 캐시 키를 확인한다. 이전 이름의 설정 참조를 빼면 실패했다. | **좋음 1건** |
| [s119](tests/integration/s119.maintenance-state-sql.test.js) · 저장·현재·월간 보고서 14건 | 실제 DB에서 주요·후속 이벤트를 읽어 상태와 월초 구간을 비교한다. 이벤트 순서 변경, 월초 기준 이벤트 누락, 정비 완료 누락, 중복 덮어쓰기 등을 잡았다. 현재·월간 결과가 같은 잘못된 상위 상태를 내거나, 모의 이벤트가 실제 출처로 저장되면 이전 일부 판정은 통과했다. 양쪽 결과를 고정 상태와 비교하고 저장된 출처를 읽은 뒤 실패했다. | **매우 좋음 14건** |
| s119 · 하위 시험 묶음 1건 | 공통 DB 준비·정리와 하위 판정의 실패 전파를 실행한다. 실행기는 이 바깥 시험도 한 건으로 집계한다. | **좋음 1건** |

보완 10건을 포함한 29개 실행 항목의 현재 등급은 **매우 좋음 27건 · 좋음 2건**이다. 최초 결함 실행은 `artifacts/verification/tc-verdict/2026-12-02_priority-07/`과 `2026-12-02_priority-08/`, 보완 후 실행은 `2026-12-02_recheck-05/`와 `2026-12-02_recheck-06/`의 `runs.json`에 있다.

누적 **226건**의 현재 등급은 **매우 좋음 167건 · 좋음 58건 · 나쁨 1건**이다. 실행 목록 3,744건 중 225건을 검토했고, **3,519건**이 미검토다. 이 집계에 수동 IT-002 평가 1건도 포함했다.

### 12.13 3단계 7차 및 4단계 4차 결과 — 월간 달력 17건

월간 크론 시험은 고정된 iCal 본문의 제품 파싱과 크론의 SQL 호출을 실행한다. 달력 시험은 고정 시각과 숙소·예약·이벤트를 넣어 제품 계산을 실행한다. DB 응답은 조회 조건과 전달 인자를 확인하는 시험에서 대체했다.

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| [s118 핸들러](tests/handler/s118.monthly-reservation-contract.test.js) · 월간 크론 7건 | 차단·입실 누락은 SQL 삽입 호출 0건, 정상 숙박은 예약 키·퇴실 시각·시작과 종료·발송 시각을 관측한다. 차단 정보 무시, 입실 날짜 보충, 대체 ID 오류, 접힌 ID 손실, 잘못된 퇴실 시각, 월 필터 제거를 잡았다. 다음 달 범위와 DB 응답은 테스트 입력이다. | **좋음 7건** |
| [s51](tests/unit/s51.monthly-calendar.test.js) · 문제 항목과 날짜 집계 3건 | 실제 반환된 문제 항목의 숙소·발생 및 해결 시각·분류·유형·문구를 검사한다. 이전에는 잘못된 숙소도 통과했다. 한국 자정 양쪽과 같은 날 두 분류의 건수·내용까지 비교해 숙소 ID 오류와 분류 집계 오류를 잡았다. | **매우 좋음 3건** |
| s51 · 상태 재생과 숙소 조건 5건 | 같은 발생 시각의 서버 기록 순서와 기록 시각이 없는 경우의 입력 순서를 검사한 3건이 정렬 결함을 잡았다. 월초 상태 재생 시험은 기준 상태와 최외곽 시각을 검사하고, 지표 상세 시험은 설정한 숙소 ID로 SQL 조회가 나가는지 확인한다. | **매우 좋음 3건 · 좋음 2건** |
| s51 · 다음 달 집계와 예약 막대 2건 | 총수 외에 날짜별 숙소와 청소 작업을 확인하고, 예약 막대 두 개의 시작·종료·체류 상태를 검사한다. 합계가 맞아도 숙소 목록이 뒤바뀌거나 두 번째 예약 시작이 한 시간 늦던 경우를 잡았다. | **매우 좋음 2건** |

단언을 보완한 5건을 포함해 17건이 통과했다. 현재 등급은 **매우 좋음 8건 · 좋음 9건**이다. 근거는 `artifacts/verification/tc-verdict/2026-12-02_priority-09/runs.json`과 `artifacts/verification/tc-verdict/2026-12-02_recheck-07/runs.json`에 있다.

누적 **243건**의 현재 등급은 **매우 좋음 175건 · 좋음 67건 · 나쁨 1건**이다. 실행 목록 3,744건 중 242건을 검토했고, **3,502건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.14 3단계 8차 및 4단계 5차 결과 — 담당자 앱 토큰 SQL 22건

격리 DB에 테스트 담당자와 토큰을 넣고 실제 API와 SQL을 실행했다. 앱 복구 시험은 실제 앱 초기화 코드를 실행하며 기기 SDK·저장소·HTTP 응답을 대체한다. 등록 규칙 시험은 실제 등록문을 격리 DB에 실행한다.

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| [s111](tests/integration/s111.worker-token-sql.test.js) · 소유 확인·토큰 교체·앱 복구·동일 토큰 재시도 4건 | HTTP 응답과 캐시 정책, 실제 토큰·승인·등급, 응답 유실 후 앱 저장소와 재시도 횟수, 기존 DB 행의 보존을 확인한다. 캐시 허용, DB 갱신 누락, 확인 요청에서의 상태 변경이 각각 실패했다. | **매우 좋음 4건** |
| s111 · 충돌과 입력 오류 4건 | 다른 소유자의 토큰, 중복 소유, 잘못된 식별자를 거절하고 관련 DB 값을 확인한다. 이전 토큰을 찾을 수 없는 케이스 1건은 응답 상태가 관측 범위다. | **매우 좋음 3건 · 좋음 1건** |
| s111 · UUID 대소문자·동시 요청·저장 실패 3건 | UUID 정규화 뒤 실제 저장된 토큰과 상태를 확인한다. 동시 요청에서는 `200`을 받은 담당자가 새 토큰을 보유하고 `409`를 받은 담당자는 기존 토큰을 유지해야 한다. 응답만 성공시키거나 성공·실패 응답의 대상을 뒤바꾼 결함을 새 단언이 잡았다. 저장 실패 시험은 롤백, 오류 응답, 응답과 로그에 민감값이 없음을 확인한다. | **매우 좋음 3건** |
| [s137](tests/integration/s137.worker-register-guard-sql.test.js) · 전화·이메일 조건과 토큰 수명 9건 | 번호·이메일이 각각 일치해야 하며 상태별 기존 토큰 보존과 교체를 확인한다. 보완한 시험은 다른 번호에 같은 이메일이 있을 때도 연결하지 않는지, 같은 토큰 재시도는 발급 시각을 보존하는지, 새 토큰을 실제로 발급한 시각을 저장했는지 확인한다. 연결 조건 누락과 발급 시각 결함을 잡았다. | **매우 좋음 9건** |
| s137 · 재등록과 스키마 2건 | 삭제·재등록 뒤 같은 담당자, 지워진 기존 앱 연결, 새로 저장된 상태를 확인한다. 관리자 API와 등록 SQL 사이의 앱 호출은 대체한다(**좋음**). 스키마는 실제 테이블의 NULL 허용·상태 제한·색인을 읽으며 색인 이름 변경을 잡았다(**매우 좋음**). | 개별 등급 |

실제 저장·발급 시각 단언을 보완한 10건을 포함해 22건이 통과했다. 이번 등급은 **매우 좋음 20건 · 좋음 2건**이다. 최초 결함 실행은 `artifacts/verification/tc-verdict/2026-12-02_priority-10/`과 `2026-12-02_priority-11/`, 보완 후 실행은 `2026-12-02_recheck-08/`의 `runs.json`에 있다.

누적 **265건**의 현재 등급은 **매우 좋음 195건 · 좋음 69건 · 나쁨 1건**이다. 실행 목록 3,744건 중 264건을 검토했고, **3,480건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.15 3단계 9차 및 4단계 6차 결과 — 청소 하루 전 알림 17건

고정한 한국 날짜와 테스트 일정·담당자를 사용했다. 핸들러 시험은 제품 알림 코드와 야간 크론을 실행하고, 연동 시험은 실제 선정 SQL과 스키마를 PGlite에서 실행한다. 외부 발송·표시 저장·예약 확인은 기록 또는 대체 응답으로 관측했다.

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| [s139 핸들러](tests/handler/s139.act18-day-before-reminder.test.js) · 한국 날짜와 메시지 5건 | 다음 한국 날짜의 시작과 끝, 시간대별 푸시·SMS 문구를 고정값으로 비교한다. 오늘 범위와 잘못된 문구를 잡았다. SQL 규칙 1건은 실행 인자와 쿼리 조건을 관측한다. | **매우 좋음 4건 · 좋음 1건** |
| s139 핸들러 · 발송·중복·재시도·취소 5건 | 호출의 정확한 대상과 메시지, 실제 발송 호출 뒤의 표시 저장, 새 담당자의 표시 키, 취소 일정의 발송·표시 0건을 확인한다. 같은 함수로 예상 문구를 만들어 잘못된 문구가 통과하던 경우와 발송 전 저장이 통과하던 경우를 보완했다. KV 장애·실패 재시도 2건은 대체 응답에서 발송 시도와 표시 여부를 확인한다. | **매우 좋음 3건 · 좋음 2건** |
| s139 핸들러 · 실패 안내·야간 작업 6건 | 발송 불가·예외·담당자 활동 중지·예약 확인 실패는 정확한 운영자 메시지를 관측한다. 야간 작업은 후속 처리와 결산 사이에 알림을 호출하며, 예외가 결산을 막지 않는지 확인한다. 호출을 빼거나 예외 안내를 생략하면 실패했다. 야간 시험의 실제 메시지 전송은 대체했다. | **매우 좋음 4건 · 좋음 2건** |
| [s139 SQL](tests/integration/s139.day-before-reminder-sql.test.js) · 발송 대상 1건 | 시작·끝 날짜, 모의 일정, 진행 중·완료 일정을 실제 DB에 넣고 대상 담당자·메시지·표시 키·운영자 알림 0건을 확인한다. 완료 일정에 담당자를 저장하고 알림 호출을 기록하자 배정 조건 제거와 불필요한 운영자 알림 모두 실패했다. | **매우 좋음** |

단언을 보완한 3건을 포함해 17건이 통과했다. 이번 등급은 **매우 좋음 12건 · 좋음 5건**이다. 실행 근거는 `artifacts/verification/tc-verdict/2026-12-02_priority-12/runs.json`과 `artifacts/verification/tc-verdict/2026-12-02_recheck-09/runs.json`에 있다.

누적 **282건**의 현재 등급은 **매우 좋음 207건 · 좋음 74건 · 나쁨 1건**이다. 실행 목록 3,744건 중 281건을 검토했고, **3,463건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.16 3단계 10차 및 4단계 7차 결과 — 배정·요청 이력 SQL 2건

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| [s151](tests/integration/s151.rf32-cleaning-assignment-history-sql.test.js) · 배정 이력 | 실제 마이그레이션과 이력 SQL을 PGlite에서 실행해 기준선 1건, 중복 억제, 상태·주체·이유·이벤트 시각을 확인한다. 기준선을 과거로 소급해도 이전에는 통과했다. DB가 반환한 실행 전후 시각 안에서만 기준선을 허용하자 실패했다. 후속 이벤트의 테스트 시각도 그 실행 시점을 기준으로 만들었다. | **매우 좋음** |
| [s157](tests/integration/s157.worker-request-history.test.js) · 담당자 요청 이력 | 테스트 토큰으로 실제 API·SQL을 실행해 응답 전체, 응답 가능한 요청, 거절 후 DB 상태를 확인한다. 숙소·일정·발송 기록의 모의 출처와 실패 상태를 각각 독립 입력으로 추가했다. 조건을 하나씩 제거하자 해당 기록이 응답에 섞여 시험이 실패했다. SDK와 외부 알림은 대체했다. | **매우 좋음** |

보완 뒤 원본 2건이 통과했다. 근거는 `artifacts/verification/tc-verdict/2026-12-02_priority-13/runs.json`과 `artifacts/verification/tc-verdict/2026-12-02_recheck-10/runs.json`에 있다.

누적 **284건**의 현재 등급은 **매우 좋음 209건 · 좋음 74건 · 나쁨 1건**이다. 실행 목록 3,744건 중 283건을 검토했고, **3,461건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.17 3단계 11차 및 4단계 8차 결과 — 이벤트에서 객실 상태 복원 22건

[s48](tests/unit/s48.current-state-from-events.test.js)의 이벤트 상태 복원과 이벤트 분류 22건을 검토했다. 고정한 이벤트 코드·순서로 제품 상태 전이 함수를 직접 호출한다.

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| 출발 상태 7건 | 입실·퇴실·청소·정비의 실제 반환 상태를 고정값과 비교한다. 기준 이벤트가 없을 때는 `null`을 요구한다. 초기 상태를 하나씩 바꾸거나 기준 없이 상태를 만들면 실패했다. | **매우 좋음 7건** |
| 후속 이벤트 10건 | 민원·에너지 이상과 해소, 공실 절전, 입실 준비와 최적화 완료를 순서대로 적용하고 반환 상태 전체를 비교한다. 후속 이벤트 전체나 해소만 무시하면 각 케이스가 실패했다. | **매우 좋음 10건** |
| 처리할 수 없는 전이 4건 | 잘못된 전이는 상태를 유지하고 뒤의 유효한 전이는 적용하는지 확인한다. 허용 조건을 제거하면 네 시험 모두 실패했다. | **매우 좋음 4건** |
| 이벤트 분류 1건 | 주요·후속 목록의 중복을 검사한다. 기존에는 목록 크기를 유지하며 실제 후속 코드를 임의 값으로 바꿔도 통과했다. 후속 10개 값을 고정 목록과 비교하자 실패했다. | **매우 좋음** |

파일 전체 62건이 실행에서 통과했다. 이 가운데 판정 검토를 완료한 22건은 모두 **매우 좋음**이다. 조회·집계·배선의 나머지 40건은 검토 목록에 있다. 근거는 `artifacts/verification/tc-verdict/2026-12-02_priority-14/runs.json`과 `artifacts/verification/tc-verdict/2026-12-02_recheck-11/runs.json`에 있다.

누적 **306건**의 현재 등급은 **매우 좋음 231건 · 좋음 74건 · 나쁨 1건**이다. 실행 목록 3,744건 중 305건을 검토했고, **3,439건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.18 3단계 12차 및 4단계 9차 결과 — 객실 상태 조회와 집계 40건

[s48](tests/unit/s48.current-state-from-events.test.js)의 나머지 40건을 검토했다. 고정한 이벤트로 SQL 조회 응답을 구성하고 제품 조회·집계·요약 코드의 반환값을 확인했다. 장기 체류는 [s119](tests/integration/s119.maintenance-state-sql.test.js)의 실제 SQL에도 날짜가 오래된 입실 행을 넣어 확인했다.

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| 상태 조회 6건 | 전체·일부·빈 선택의 SQL 호출과 인자, 실제 반환 숙소와 상태를 확인한다. 빈 선택은 반환 행 0과 SQL 호출 0을 모두 확인한다. 시간 조건을 검사하는 기존 정규식은 날짜 상수 조건을 통과시켰다. 주요 이벤트 조회 절과 실제 SQL의 오래된 입실 행을 확인하자 누락을 잡았다. | **매우 좋음 1건 · 좋음 5건** |
| 현재·오늘의 집계와 요약 30건 | 상태별 수, 이상 건수, 조합별 합, 조회 범위와 요약을 관측한다. 중복 제거가 빠져도 대체 DB는 한 행을 반환했고, 전체와 부분 집계가 함께 두 배이면 합 비교는 통과했다. SQL 전달 ID와 숙소별 고정 기대값을 사용해 두 결함을 잡았다. 정상·이상 두 요약 문장 전체를 비교하는 2건은 문구 변형도 잡았다. | **매우 좋음 2건 · 좋음 28건** |
| 조회 연결과 코드 경계 4건 | 기록 조회를 주석에 남겨도 이전에는 통과했다. 호출과 결과를 관측하자 실패했다. 1곳과 20곳을 각각 한 질의로 조회하는 시험은 반복 조회를 잡았다. 임시 저장소 의존성은 코드 토큰으로, 폐기한 함수는 실제 공개 내보내기로 검사해 두 이름이 주석에 있을 때 통과하고 의존·내보내기가 돌아올 때 실패함을 확인했다. | **매우 좋음 1건 · 좋음 3건** |

s48 62건과 s119 15건이 통과했다. 이번 40건의 등급은 **매우 좋음 4건 · 좋음 36건**이다. 최초 결함 실행은 `artifacts/verification/tc-verdict/2026-12-02_priority-15/runs.json`, 보완 후 실행은 `artifacts/verification/tc-verdict/2026-12-02_recheck-12/runs.json`에 있다.

누적 **346건**의 현재 등급은 **매우 좋음 235건 · 좋음 110건 · 나쁨 1건**이다. 실행 목록 3,744건 중 345건을 검토했고, **3,399건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.19 3단계 13차 및 4단계 10차 결과 — 대시보드 브라우저 시험 2건

| 계약 | 관측한 값과 결함 실행 | 현재 충실도 |
| --- | --- | --- |
| [E2E-001](tests/browser/e2e/s40.dashboard.spec.js) · `TC-UI-DASHBOARD-001` | 실제 브라우저에서 대시보드·상태 카드 접힘과 펼침·페이지 오류를 확인한다. 이전에는 체류 숙소 수가 `8`이어도 숫자로 끝나면 통과했다. 데모 숙소의 고정 기대값 `7`을 비교하자 실패했다. | **좋음** |
| [E2E-002](tests/browser/e2e/s40.dashboard.spec.js) · `TC-UI-DASHBOARD-002` | 상태 카드 클릭이 리스트를 열고 데모의 체류 숙소 7곳을 표시하는지 확인한다. 공실과 청소 중 숙소도 각각 골라 제외되는지 확인한다. 필터 없이 전체 숙소 목록을 열면 이전에는 뒤로 버튼만 보고 통과했다. 목록 단언을 추가하자 실패했다. | **좋음** |

브라우저 원본 2건이 통과했고, 두 대표 결함은 보완한 시험에서 각각 실패했다. 실행 기록은 `artifacts/verification/tc-verdict/2026-12-02_priority-16/`과 `2026-12-02_recheck-13/`의 Playwright JSON에 있다. 데이터는 데모 프로필이며 HA 연결은 이 검토의 관측 범위 밖이다.

누적 **348건**의 현재 등급은 **매우 좋음 235건 · 좋음 112건 · 나쁨 1건**이다. 실행 목록 3,744건 중 347건을 검토했고, **3,397건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.20 2026-12-03 개선 후보와 데모 브라우저 결과

같은 계산끼리 비교하거나, 가짜 응답 때문에 실제 요청이 틀려도 통과하던 케이스를 먼저 골랐다. E2E-003은 도어 변경을 특정해야 하므로 우선순위가 가장 높다. 네 데모 케이스는 브라우저로 각각 기존 오판을 재현한 뒤 보완했다.

| 시험 | 보완 전 판정의 빈틈 | 개선 및 재검증 | 충실도 |
| --- | --- | --- | --- |
| [E2E-004](tests/browser/e2e/s40.dashboard.spec.js) | 지난달에 숙소 전체를 선택했기 때문에 지난달 API 요청에서 선택 ID가 빠져도 통과했다. 상세 응답 0건에서도 숙소 일치 검사가 통과했다. | `P001,P003`의 실제 날짜별 요청, 문제 날짜·내용 3건, 청소 상세 `P001` 0건과 `P003` 2건을 확인한다. 지난달 요청에서 숙소 조건을 제거하자 실패했다. | **좋음** |
| [E2E-005](tests/browser/e2e/s40.dashboard.spec.js) | 모든 상세 요청에 같은 응답을 주므로 다른 지표를 요청해도 화면의 숙소 이름 검사가 통과했다. | 브라우저가 보낸 지난달·`cleaning_time`·`P001,P012`와 표시된 `개포 L호`를 함께 확인한다. 다른 지표로 보내자 실패했다. | **좋음** |
| [E2E-007](tests/browser/e2e/s40.dashboard.spec.js) | 숙소 상세로 이동하는 요청은 보지만 패턴 팝업의 실패 상세 요청이 다른 지표를 사용해도 통과했다. | 브라우저의 이번 주·`cleaning_time`·`P012` 요청과 이동한 숙소의 날짜를 확인한다. 지표를 바꾸면 실패했다. | **좋음** |
| [E2E-011](tests/browser/e2e/s40.dashboard.spec.js) | 담당자 미정 행을 눌러 뒤로 버튼만 보이면 오늘 날짜로 열려도 통과했다. | 12월 11일 배정 1건과 `개포 L호`, 상세 조회의 `P012`·`days_ahead_37`을 관측한다. 배정 날짜를 넘기지 않자 실패했다. | **좋음** |

과거·미래 월간 합계 비교는 화면 간 일관성 검증으로 유지했다. 실행 근거는 `artifacts/verification/tc-verdict/2026-12-03_dashboard/`의 Playwright JSON에 있다. 정상 4건은 모두 통과했고, 기존 시험이 놓친 4개 판정이 각각 실패했다. 누적 352건의 등급은 **매우 좋음 235건 · 좋음 116건 · 나쁨 1건**이다.

<a id="tc-live-door-verdict"></a>

### 12.21 2026-12-03 E2E-003 도어 처리 판정 보완

E2E-003은 `binary_sensor.propos_test_door`의 변경 후 HA에서 새 상태와 변경 시각을 읽는다. 워처가 WebSocket으로 받은 동일 센서·상태·시각을 실제 판정 입력으로 사용하고 처리를 마쳤는지 `GET /api/monitoring/state?doorEntityId=...`에서 확인한다. 일반 조회는 기존 응답을 유지한다. 도어 관측을 요청할 때는 API에서 실제 관리자 세션, Pi에서 유효한 공유키가 필요하다.

| 확인 항목 | 격리 실행 근거 | 충실도 |
| --- | --- | --- |
| E2E-003의 새 단언 | 격리 환경에서 도어 열기와 닫기가 통과했다. 주기 갱신만 들어온 경우, 다른 도어가 처리된 경우, 이전 변경 시각이 들어온 경우는 실패했다. 관측 기능이 없는 워처에서는 변경 요청 0건으로 종료했다. 운영에서도 HA 변경을 동일 도어·상태·시각으로 확인했고, 시험 스위치·도어·감시 영역 복원까지 통과했다. | **매우 좋음** |
| [s20](tests/handler/s20.occupancy-watcher.test.js) · 실제 워처 처리 | REST 초기 도어 상태와 모션 처리에서는 관측값이 비어 있다. 감시 영역의 도어 이벤트가 실제 모니터에 전달되고 처리된 뒤에 ID·상태·시각과 `doorOpen`이 기록된다. 잘못된 스냅샷 값과 실제 이벤트 이전에 만든 관측값을 잡았다. | **매우 좋음** |
| [s79](tests/handler/s79.operator-device-scope.test.js) · 관측 중계 권한 | 세 인증 모드에서 비관리자는 워처 호출 0건이다. 관리자는 지정한 센서 한 개와 공유키를 중계하고 캐시를 쓰지 않는다. 일반 운영자 응답에서 관측값을 제외한다. | **매우 좋음** |
| [s122](tests/handler/s122.watcher-auth.test.js) · Pi 직접 조회 | 실제 Pi HTTP 핸들러에서 기록 모드라도 유효한 공유키가 필요하며 중복 센서 요청을 거절한다. 키 조건이 빠지면 실패했다. | **매우 좋음** |

격리 근거는 `artifacts/verification/tc-verdict/2026-12-03_door/`와 `2026-12-03_door-unit/runs.json`에 있다. 개선된 운영 시험은 **2026-12-03 09:11:13 KST 통과**이며, `artifacts/verification/live-ha/2026-12-03_09-11-13/`과 [최신 검증 요약](artifacts/verification/latest/summary.md)에 연결했다.

누적 **355건**의 현재 등급은 **매우 좋음 239건 · 좋음 116건**이다. 신규 권한·워처 시험 3건을 포함한 격리 실행 목록 3,747건 중 354건을 검토했고, **3,393건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

**운영 반영(2026-12-03).** Vercel Production과 Pi 워처에 `4a8e508`을 반영했다. 운영 도메인에서 익명 관측 조회 `401`, 관리자 조회 `200`, 캐시 금지를 확인했다. Pi는 백업 후 두 파일만 교체해 단일 워처를 재시작했다. 실행 뒤 독립 조회로 원래 감시 영역·객실 상태·HA 연결과 전송 대기·오류 0건을 확인하고 Pi 릴리스 기록을 갱신했다.

### 12.22 2026-12-03 이벤트 수신과 Pi 워처 인증 30건

| 케이스 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| [s107](tests/handler/s107.event-ingestion-auth.test.js) · 두 수신 경로의 거절 8건 | 키 누락·불일치·서버 미설정과 잘못된 JSON을 보낸다. 실제 수신 분기에서 `401`과 오류 본문을 받고 SQL·캐시·알림 등 외부 효과가 0건인지 검사한다. 거절 코드가 `403`으로 바뀌면 8건 모두 실패한다. | **매우 좋음** 8건 |
| s107 · 인증 후 처리 2건 | 고정 숙소·이벤트·시각으로 실제 검증기, 저장소와 이벤트 서비스를 실행한다. SQL 삽입 인자와 응답 이벤트 ID의 일치, 기본 수신의 캐시·알림·완료 상태, `/write`의 직접 저장을 확인한다. 잘못된 숙소·응답 ID와 빠진 캐시 갱신을 기존 판정은 놓쳤고 보완 후 잡았다. DB·캐시·알림은 호출을 기록하는 대체 경계다. | **좋음** 2건 |
| [s122](tests/handler/s122.watcher-auth.test.js) · 키 비교·요청 헤더·거절·기록 19건 | 실제 키 판정 함수와 Pi HTTP 핸들러를 실행한다. 7개 경로의 거절과 처리 호출 0건, 헤더 보존, 모드별 기록과 한국 시각을 검사한다. 고정 시계로 로그의 10분 직전과 정각을 확인해 1ms 늦게 기록하는 결함을 잡았다. | **매우 좋음** 19건 |
| s122 · 유효한 키로 7개 경로 호출 1건 | 실제 Pi 라우팅의 `200`과 정확한 응답, 이벤트·감시 설정·숙소 저장 인자를 검사한다. 카메라는 가짜 HA의 바이트와 실제 프록시 요청에 담긴 주소·헤더를 확인한다. 빈 설정 전달·숙소 응답 누락·오류 응답을 기존 시험은 놓쳤고 보완 후 잡았다. Pi 저장·HA는 대체 경계다. | **좋음** 1건 |

두 파일 31건이 통과했다. 여기에는 이전에 평가한 도어 관측 요청 1건이 포함된다. 이 시험에는 캐시 금지 헤더 단언을 추가했고, 캐시를 허용하는 결함이 해당 단언에서 실패했다. 신규 30건 각각의 대표 결함을 잡았으며, 기존 판정을 통과하던 결함 9개는 보완 뒤 실패했다. [격리 실행 기록](artifacts/verification/tc-verdict/2026-12-03_ingestion-watcher/runs.json)

누적 **385건**의 현재 등급은 **매우 좋음 266건 · 좋음 119건**이다. 격리 실행 목록 3,747건 중 384건을 검토했고, **3,363건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.23 2026-12-03 운영자 인증·숙소 범위·계정 SQL 21건

| 케이스 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| [s76 핸들러](tests/handler/s76.operator-auth.test.js) · 세션, 로그인·로그아웃, 역할, 거절, 단일 이벤트, Pi 쓰기 9건 | 고정 시각으로 발급 후 12시간의 만료 경계를 검사한다. 실제 로그인으로 발급한 쿠키와 관리자 역할·보안 속성·캐시 금지를 확인하고, 로그아웃의 성공 응답과 쿠키 삭제를 검사한다. 인증 없는 조회는 DB 호출 0건이어야 하며, 권한 밖 이벤트는 실제 미존재 응답과 상태·본문이 같아야 한다. | **매우 좋음** 9건 |
| s76 핸들러 · iCal·설정 관리자 범위, 숙소 통계·이벤트 목록, 운영자 생성 7건 | 관리자 진입 여부는 메서드 거절까지 확인한다. 통계와 이벤트 목록은 숙소 A·B·Z 시험 행을 사용해 실제 SQL의 숙소 조건·인자, 응답의 행과 건수를 검사한다. 운영자 생성은 입력한 비밀번호로 검증되는 해시, 배정 계정과 숙소, 트랜잭션의 롤백·연결 반환을 검사한다. DB 동작은 쿼리를 기록하는 대체 경계다. | **좋음** 7건 |
| [s76 SQL](tests/integration/s76.operator-list-sql.test.js) · 운영자 목록 1건 | PGlite에 배정된 계정과 미배정 계정을 저장한다. 역순으로 넣은 두 숙소가 ID 순으로 나오며 응답에는 공개 필드만 포함되는지 검사한다. SQL의 배정 순서를 뒤집거나 해시 열을 추가하면 시험이 실패한다. | **매우 좋음** 1건 |
| [s77 SQL](tests/integration/s77.operator-schema-sql.test.js) · 신규 설치 및 기존 DB 마이그레이션 4건 | 두 실제 SQL 파일을 각각 PGlite에 적용한다. 이메일 대문자·중복 거절, 계정·숙소 배정의 유일성과 이름 변경·삭제 이후의 재조회 결과를 검사한다. 각 설치 경로에서 소문자 제약을 빼거나 숙소 이름 변경 전파를 끄면 해당 시험이 실패한다. | **매우 좋음** 4건 |

s76 핸들러 60건과 운영자 SQL 5건이 통과했다. 이번에 평가한 21건 모두 관련 결함을 잡았다. 기존 시험에서 통과한 결함 12개는 보완 후 실패했다. [권한·계정 실행 기록](artifacts/verification/tc-verdict/2026-12-03_operator-scope/runs.json) · [스키마 실행 기록](artifacts/verification/tc-verdict/2026-12-03_operator-schema/runs.json)

이번 두 차수 반영 후 전체 격리 검증은 **3,746건 통과 · 실패 0건**이었다. 운영 HA E2E-003의 별도 통과 기록도 최신 요약에 표시된다. [전체 검증 기록](artifacts/verification/history/2026-12-03_09-28-50_full/summary.md) · [최신 검증 요약](artifacts/verification/latest/summary.md)

누적 **406건**의 현재 등급은 **매우 좋음 280건 · 좋음 126건**이다. 격리 실행 목록 3,747건 중 405건을 검토했고, **3,342건**이 미검토다. 수동 IT-002 1건은 누적 등급에 포함했다.

### 12.24 2026-12-03 청소 운영자 권한·관리자 배정 27건

[s78](tests/handler/s78.operator-scope-handlers.test.js)은 실제 청소 API 핸들러와 서명된 시험 세션을 사용한다. DB는 SQL·인자를 기록하고 시험 행을 반환한다. 실제 DB에 저장된 결과와 외부 발송은 별도 통합 시험의 범위다.

| 범위 | 결과와 결함 탐지 근거 | 충실도 |
| --- | --- | --- |
| 숙소·청소 일정·담당자·통계·계정 조회, 취소·배정 연결 14건 | 정확한 숙소 조건, 이름 목록과 응답 행, 역할별 토큰, 조회 건수, 예약 URL 노출 범위를 확인한다. 관리자 계정 목록 가짜 DB가 권한 조회와 목록 조회를 같은 요청으로 취급해 빈 응답을 돌려주던 문제를 고쳤다. 목록 누락, 잘못된 iCal 상태, 권한 필터 변경, 완료 알림 호출 누락 등을 잡았다. | **좋음** 14건 |
| 배정 없음·권한 거절·관리자 배정 조건·문자 링크 13건 | 미배정과 타 숙소, 미인증, 정지와 비밀번호 변경 뒤의 세션, 비활성 담당자, 가상 일정과 응답 없음에 대해 상태·오류와 금지된 조회 또는 저장 여부를 확인한다. 공개 거절 링크는 토큰 조회의 정확한 인자와 계정 조회 0건을 확인한다. | **매우 좋음** 13건 |

s78 원본 27건이 통과했다. 각 시험이 관련 결함 변형을 잡았고, 보완 전에 해당 시험을 통과하던 변형 15개가 보완 뒤 실패했다. 이번 정리에서 브라우저 SMOKE-003도 **좋음**으로 평가했으며, 통합한 s76 1건은 실행 목록에서 폐기 이력으로 옮겼다. 이 차수에서 누적 **433건(매우 좋음 292건 · 좋음 141건)**, 미검토 **3,297건**이다. [청소 권한 결함 실행 기록](artifacts/verification/tc-verdict/2026-12-03_cleaning-access/runs.json)

### 12.25 2026-12-03 현재 상태·기간 KPI 35건

[s20 KPI](tests/unit/s20.kpi-calculation.test.js)는 업무 규칙에 따라 고정한 숙소 상태와 이벤트 목록을 실제 집계 함수에 넘긴다. 공실 에너지 낭비, 체류 이상, 해결 이벤트, 청소·입실 준비와 HA 센서 이벤트의 개별 합계 및 혼합 집계 기대값을 확인한다.

두 빈 입력 시험은 전체 결과를 직접 비교하도록 보강했다. 이전에는 공실 에너지 낭비 카운터와 일부 기간 이상 카운터가 빈 입력에서 1이어도 통과했다. 독립 기대값을 갖는 현행 35건은 정상 코드에서 통과했고, 각 시험은 관련 결함 변형에서 실패했다. 화면 표시와 SQL 저장은 이 순수 함수 시험의 관측 범위 밖이다. [KPI 결함 실행 기록](artifacts/verification/tc-verdict/2026-12-03_kpi-counters/runs.json)

이번 등급은 **매우 좋음 27건 · 좋음 8건**이다. 이 차수에서 누적 **468건(매우 좋음 319건 · 좋음 149건)**, 미검토 **3,262건**이다. 수동 IT-002 1건은 누적에 포함했다. 이번 보강 후 전체 격리 검증 **3,728건이 통과**했다. [전체 검증 기록](artifacts/verification/history/2026-12-03_14-29-10_full/summary.md)

### 12.26 2026-12-03 입실 준비·워처 중지·외부 응답 19건

| 대상 | 판정 근거 | 충실도 |
| --- | --- | --- |
| [s30 HA 통합](tests/integration/s30.watcher-ha.test.js) · 신규 평가 4건 | 워처가 지정 예약을 실제 처리한 뒤 객실 상태와 준비 회차를 읽는다. 가짜 HA가 받은 지정 장치·23°C·냉방 모드와 준비 시작 기록을 확인한다. 센서 확인 불가로 실패하면 지정 기기에 정지만 보내고, 회차가 붙은 HA 알림과 운영자 알림을 한 번씩 요청하는지 확인한다. 잘못된 제어 온도·실패 알림·정지 누락을 잡았다. | **매우 좋음** 4건 |
| [s97 준비 워처](tests/handler/s97.preparation-watcher.test.js) · 3건 | 센서·설정이 없는 예약은 오류 사유와 준비 실패를 기록하고 장치 요청 0건이어야 한다. 정상 흐름은 동일 장치의 냉방→정지 순서다. 전송 실패 뒤 시험 시계를 1분 전진시켜도 발생 시각과 출처, 회차 ID, 요청 전문이 보존되는지 확인한다. HA와 이벤트 수신 API는 대체 응답을 쓴다. | **매우 좋음** 2건 · **좋음** 1건 |
| [s99 준비 어댑터](tests/handler/s99.preparation-adapters.test.js) · 8건 | 날씨 출처·온습도·관측 시각, 위경도, 90분 경계 양쪽, 알림 채널과 요청 본문을 확인한다. 좌표 오류는 요청 0건이어야 하고, HA 알림창만 성공하면 전달 성공으로 판정하지 않아야 한다. 모바일 정상 경로와 독립 Slack 경로의 실제 요청을 가짜 공급자에 기록한다. | **매우 좋음** 7건 · **좋음** 1건 |
| [s104 워처 종료](tests/handler/s104.watcher-shutdown.test.js) · 4건 | 시험용 소켓과 REST 관측으로 시작·재시작·종료의 순서를 고정한다. 종료한 소켓은 닫히고, 이전 REST 응답은 감시 주기를 시작하거나 HA 이력을 다시 읽을 수 없다. 소켓이 하나만 보이더라도 이전 이력을 요청하는 결함을 잡는다. | **매우 좋음** 4건 |

원본 20건이 통과했다. 기존에 평가한 s30 만료 예약 1건을 포함한 수치다. 격리 복제본에서 결함 21개를 실험했고, 보완 전에 통과하던 결함 15개가 보완 후 해당 단언에서 실패했다. 이 차수에서 누적 **487건(매우 좋음 336건 · 좋음 151건)**, 미검토 **3,243건**이다. [입실 준비·워처 종료 실행 기록](artifacts/verification/tc-verdict/2026-12-03_watcher-safety/runs.json)

### 12.27 2026-12-03 수동 상태 전환·워처 로그 9건

[s101](tests/handler/s101.manual-watcher-events.test.js)은 실제 수동 이벤트 핸들러와 워처에서 잘못된 본문과 허용되지 않은 이벤트의 거절, 청소 완료 중복 방지, 종료 시 대기 중인 요청의 거절을 검사한다. 잘못된 응답 코드, 수동 전환 뒤 준비 주기 누락, 종료 응답 코드 변형이 각각 관련 단언에서 실패했다. **매우 좋음 2건 · 좋음 1건**이다.

[s131](tests/handler/s131.watcher-log-timestamps.test.js)은 실제 `Console` 출력을 메모리 스트림에 받는다. 한국 시간 자정 경계·밀리초, 다섯 메서드, 퍼센트·오류 스택 보존, 출력 시각과 중복 설치를 확인한다. 각 조건을 바꾸면 해당 단언에서 실패했다. **매우 좋음 6건**이다.

현재 누적 **496건(매우 좋음 344건 · 좋음 152건)**, 미검토 **3,234건**이다. 수동 IT-002 1건을 누적에 포함했다. 전체 격리 검증 **3,728건 통과 · 실패 0건**과 운영 HA E2E-003의 최근 통과를 확인했다. [수동 상태 전환·로그 실행 기록](artifacts/verification/tc-verdict/2026-12-03_manual-and-logs/runs.json) · [전체 검증 기록](artifacts/verification/history/2026-12-03_15-19-32_full/summary.md)

### 12.28 2026-12-03 워처 이벤트 전송·기기 제어·파일 큐 41건

| 대상 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| [s106 워처 이벤트 전송](tests/handler/s106.event-delivery.test.js) 13건 | 고정 시각으로 실패 전후의 Pi 상태 파일과 전송 본문을 비교했다. 재시작과 저장 장애 복구 후에도 숙소·발생 시각·출처가 일치해야 한다. 중단된 요청의 재전송, 영구 거절 분리와 다음 이벤트 처리, 실제 수신 핸들러의 SQL 인자와 접수 ID 응답을 확인한다. HA와 DB는 기록용 대체 경계다. | **매우 좋음** 12건 · **좋음** 1건 |
| [s19 HA 기기 제어](tests/handler/s19.device-action-executor.test.js) 19건 | 실제 실행기가 요청한 HA 서비스·메서드·기기·본문을 전부 비교한다. 체류 24°C·입실 준비 23°C의 냉방, 거실 밝기 80%·청소 시 100%, 공실 잠금과 조명·플러그 정지, 미매핑 요청 0건을 확인한다. 지정 기기의 호출이 실패하면 정확한 오류와 다음 장치 요청을 확인한다. | **매우 좋음** 17건 · **좋음** 2건 |
| [s22 NDJSON 파일 큐](tests/handler/s22.outbox-ndjson.test.js) 9건 | 임시 파일의 줄과 전체 이벤트를 읽는다. 중간과 마지막에 손상된 줄이 있을 때 정상 이벤트를 보존하며, 재시도 값이 훼손되거나 실패 파일의 기존 이벤트가 덮이면 실패한다. 이 브랜치에서 NDJSON 도구를 실행하는 제품 호출자는 확인되지 않았다. 운영 워처의 전송 계약은 s106의 상태 파일과 HTTP 요청으로 확인한다. | **매우 좋음** 7건 · **좋음** 2건 |

원본 41건이 통과했다. 격리 복제본에서 결함 변형 45개를 실행했으며, 이전 단언에서 통과하던 변형 30개가 보강 후 대상 단언에서 실패했다. 누적 **537건(매우 좋음 380건 · 좋음 157건)**, 미검토 **3,193건**이다. [이벤트 전송·기기 제어·파일 큐 실행 기록](artifacts/verification/tc-verdict/2026-12-03_delivery-and-device-actions/runs.json)

### 12.29 2026-12-03 이벤트 검증·저장과 후속 처리 37건

| 대상 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| [s105 수신 계약](tests/handler/s105.event-ingestion-contract.test.js) 20건 | 실제 두 수신 경로에서 잘못된 입력과 데모의 응답 본문, SQL·캐시·알림 호출 0건을 확인한다. 예전 Pi 입력의 밀리초와 시차 포함 문자열이 같은 시각으로 저장되고, 응답 ID가 SQL 접수 ID와 같아야 한다. 기본 수신은 지정 숙소의 캐시 상태와 연결된 알림 인자, 고정 시각의 완료 갱신까지 검사한다. | **매우 좋음** 17건 · **좋음** 3건 |
| [s93 출처와 저장 계약](tests/handler/s93.event-provenance.test.js) 13건 | 실제 두 핸들러와 저장소 SQL에서 비기본 출처 `SENSOR_GATEWAY`의 보존, 구형 입력의 접수 ID 기반 출처 참조, NULL·공백 처리와 숙소별 데이터 출처 조건을 확인한다. 중복 결과는 대체 DB가 반환하며, SQL 충돌 키를 직접 확인한다. | **매우 좋음** 2건 · **좋음** 11건 |
| [s24 이벤트 서비스](tests/handler/s24.event-service.test.js) 4건 | 캐시 실패 뒤에도 같은 접수 ID로 알림을 시도하고 완료해야 한다. 미구현 이벤트의 완료 ID, 소프트 이벤트의 저장 플래그·캐시 호출 0건, 중복의 추가 캐시·알림·상태 쓰기 0건을 확인한다. | **매우 좋음** 2건 · **좋음** 2건 |

원본 37건이 통과했다. 격리 복제본에서 결함 변형 23개를 실행했고, 이전 단언에서 통과하던 변형 13개가 보강 후 대상 단언에서 실패했다. 누적 **574건(매우 좋음 401건 · 좋음 173건)**, 미검토 **3,156건**이다. [이벤트 검증·저장 실행 기록](artifacts/verification/tc-verdict/2026-12-03_event-storage-contracts/runs.json)

### 12.30 2026-12-03 워처 예약 동기화 25건

[s125](tests/handler/s125.rf27-watcher-reservation-sync.test.js)는 고정 시각에서 실제 예약 선택 함수, 서버 전달 함수, 야간 크론 핸들러, 대시보드 동기화 콜백을 실행한다. DB 응답과 워처 요청은 시험에서 기록한다.

| 범위 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| 예약 선택·날짜 경계·워처 요청과 실패 분리 19건 | 입실·퇴실 정각, 같은 입실 시각, 겹치는 예약과 잘못된 퇴실 시각을 확인한다. 요청을 주소별로 모두 세어 중복을 잡고, 목록 정보가 불완전하면 DB 조회와 요청이 0건인지 검사한다. 한 숙소의 DB 오류와 다른 숙소의 성공 및 요청 내용을 함께 관측한다. | **매우 좋음** 19건 |
| SQL 조건·상세 예약과 청소 일정·빈 목록·야간 크론·대시보드 6건 | 조회에 REAL 출처와 퇴실 시각이 쓰이는지 확인하고, 이전에 빠졌던 숙박 ID와 다른 퇴실에 딸린 청소를 검증한다. 야간 워처 전달이 실패해도 청소 후속 처리·하루 전 알림·결산이 순서대로 실행된다. 대시보드는 실제 콜백과 예약 변환을 실행해 취소 예약을 제외한 현재 예약의 ID·시각과 수신 워처를 확인한다. | **좋음** 6건 |

원본 25건이 통과했다. 격리 복제본에서 결함 변형 25개를 실행했고, 이전 단언에서 통과하던 변형 9개가 보강 후 대상 단언에서 실패했다. [워처 예약 동기화 실행 기록](artifacts/verification/tc-verdict/2026-12-03_watcher-reservation-sync/runs.json)

현재 누적 **599건(매우 좋음 420건 · 좋음 179건)**, 미검토 **3,131건**이다. 수동 IT-002 1건을 누적에 포함했다. [케이스별 판정 목록](artifacts/verification/tc-verdict/case-inventory/inventory.json)

이번 보강 후 전체 격리 검증은 **3,728건 통과 · 실패 0건**이다. 운영 HA E2E-003의 별도 통과 기록은 최신 요약에 연결돼 있다. [전체 검증 기록](artifacts/verification/history/2026-12-03_16-47-41_full/summary.md) · [최신 검증 요약](artifacts/verification/latest/summary.md)

### 12.31 2026-12-03 예정 퇴실·센서 사전 점검·입실 준비 집계 64건

| 대상 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| [s134 예정 퇴실](tests/handler/s134.rf29-scheduled-checkout.test.js) 22건 | 퇴실 정각과 유예 만료 정각, 재입실에 따른 퇴실 확인 취소, 예약 연장과 대기 예약의 보존을 확인했다. 저장 파일을 읽고 실제 워처를 시작시켜 퇴실을 보지 못한 경우의 확인 불가 기록, 휴대전화·HA 알림, 조명 구동 0건을 확인했다. 준비 취소는 지정 장치 정지와 취소 기록을 검사한다. | **매우 좋음** 18건 · **좋음** 4건 |
| [s142 센서 사전 점검](tests/handler/s142.sensor-precheck.test.js) 34건 | 현재·대기 예약의 점검 시각, 재시작 뒤 중복 방지, 정상 센서의 알림 0건, 입실을 기다릴 때 상태 파일 기록의 2분 경계를 검사한다. 입실 확인 뒤 지정 조명의 밝기와 저장된 확인 이벤트를 확인한다. 서버 시험은 저장 접수 ID·알림 링크의 일치, 중복 때 알림 0건, Slack 오류에도 같은 ID가 반환되는지 확인한다. DB와 외부 전송은 대체 경계다. | **매우 좋음** 27건 · **좋음** 7건 |
| [s98 입실 준비 집계](tests/handler/s98.sensor-preparation-report.test.js) 7건 | 월말을 넘긴 결과 조회의 숙소·회차·시각 범위, 실패 상세와 달력 항목의 숙소·회차·발생 시각, 중복 건너뜀과 미확정·취소의 집계 제외를 확인한다. 구형 회차가 입실 시각에 닫히는지도 검증했다. 조회 데이터는 시험용 행이다. | **매우 좋음** 1건 · **좋음** 6건 |
| [s103 체류 중 재시작](tests/handler/s103.occupied-rollout.test.js) 1건 | 입실 예정 시각 전후에 체류 상태를 저장해 실제 워처를 시작한다. 설정을 다시 저장해 예약과 기기 매핑이 유지되는지 검사하고, 제어·이벤트 전송 호출이 없는지 확인한다. | **매우 좋음** 1건 |

원본 64건이 통과했다. 격리 복제본에서 결함 변형 60개를 실행했고, 기존 단언을 통과하던 변형 35개가 보강 후 대상 단언에서 실패했다. 현재 누적 **663건(매우 좋음 467건 · 좋음 196건)**, 미검토 **3,067건**이다. 수동 IT-002 1건은 누적에 포함했다. [결함 실행 기록](artifacts/verification/tc-verdict/2026-12-03_checkout-and-sensor-prechecks/runs.json) · [케이스별 판정 목록](artifacts/verification/tc-verdict/case-inventory/inventory.json)

전체 격리 검증은 **3,728건 통과 · 실패 0건**이다. [전체 검증 기록](artifacts/verification/history/2026-12-03_17-23-23_full/summary.md)

### 12.32 2026-12-03 객실 상태·기기 명령·이벤트 형식 130건

| 대상 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| [s11 객실 상태](tests/unit/s11.room-state.test.js) 75건 | 상태별·공통 전환, 허용되지 않은 입력, 정상 상태 순환의 다음 상태를 고정값과 비교했다. 가능한 이벤트 목록은 허용 항목 전체를 비교한다. 상태 로그는 같은 개수라도 잘못된 세그먼트가 섞이거나 순서·ID·시각이 바뀌면 실패한다. | **매우 좋음** 73건 · **좋음** 2건 |
| [s17 역할](tests/unit/s17.device-roles.test.js) · [s18 상태별 명령](tests/unit/s18.state-actions.test.js) 30건 | 역할·도메인·커맨드 목록을 점검하고 체류 24°C, 입실 준비 23°C, 냉방 모드, 거실 밝기 80%를 독립 기대값으로 확인한다. 공실과 청소의 에어컨 정지 시험은 같은 이름의 서로 다른 케이스이므로 발생 순서와 소스 위치를 함께 연결했다. | **매우 좋음** 24건 · **좋음** 6건 |
| [s17 이벤트 종류](tests/unit/s17.event-types.test.js) · [s18 이벤트 검증](tests/unit/s18.event-validation.test.js) 25건 | 이벤트 코드와 이벤트 집합, 필수 필드와 날짜·숙소 길이 경계를 검사한다. 성공 시 파싱 결과에서 원래 UUID·타입·숙소·시각·데이터가 보존되는지 확인한다. | **매우 좋음** 25건 |

원본 130건이 통과했다. 결함 변형 79개를 격리 복제본에서 실행했고, 기존 단언을 통과한 변형 18개가 보강 후 실패했다. [상태·이벤트 실행 기록](artifacts/verification/tc-verdict/2026-12-03_state-and-event-contracts/runs.json)

### 12.33 2026-12-03 코드·정책·한국 날짜 계약 41건

직접 호출의 이름이 정의돼 있는지 검사하는 25개 파일별 TC에 선택적 호출도 포함했다. 브라우저 진입 HTML의 스크립트 소스는 `src` 속성의 개수와 값을 확인한다. UTC 날짜 자르기 소스 규칙은 공백 변화도 탐지하며, 청소 후속 처리의 배정 실패 알림은 실제 함수를 실행해 한국 자정 직후의 날짜를 확인한다. 공개 기기 설정·정책 헤더·화면 문구·코드 규칙은 각 TC가 선언한 범위에서 확인했다.

원본 41건이 통과했다. 결함 변형 41개 중 이전 단언을 통과한 29개가 보강 후 실패했다. 등급은 **매우 좋음 10건 · 좋음 31건**이다. [코드 계약 실행 기록](artifacts/verification/tc-verdict/2026-12-03_static-contracts/runs.json)

### 12.34 2026-12-03 입실 전 자동화·월말 정산·담당자 API 145건

| 대상 | 판정과 실행 근거 | 충실도 |
| --- | --- | --- |
| [s01 입실 전 자동화](tests/functional/s01.functional.test.js) 20건 | 취소 예약을 제외하고, 대상 도어락과 씬, 발송된 게스트 메시지에 같은 PIN이 담기는지 확인했다. 첫 숙소가 실패해도 둘째 숙소의 요청이 완료되며 알림도 각 숙소에 연결돼야 한다. 외부 효과는 요청 기록으로 관측한다. | **좋음** 20건 |
| [s05 월말 정산](tests/functional/s05.functional.test.js) 41건 | 요금 추천·순이익·세액과 플랫폼별 요청을 고정 기대값으로 확인하고, 오류 응답과 재시도 알림의 횟수·순서를 검사했다. 저장과 외부 플랫폼은 대체 응답으로 실행한다. | **좋음** 41건 |
| [s33 담당자 API](tests/handler/s33.worker-api.test.js) 84건 | 실제 등록·하트비트·프로필 핸들러의 입력·응답과 SQL 인자를 검사한다. 재설치는 이전 기기 토큰을 확인한 뒤 이전 연결 표시와 재등록이 순서대로 실행돼야 한다. 프로필 수정 응답은 조회한 기존 행의 내용과 구분해 갱신한 행을 반환하는지 검사한다. | **좋음** 84건 |

원본 145건이 통과했다. 결함 변형 76개 중 이전에 통과하던 44개가 보강 후 대상 단언에서 실패했다. [입실 준비·월말 정산 실행 기록](artifacts/verification/tc-verdict/2026-12-03_checkin-and-settlement/runs.json) · [담당자 API 실행 기록](artifacts/verification/tc-verdict/2026-12-03_worker-registration-profile/runs.json)

### 12.35 2026-12-03 청소 취소 55건

[s30 청소 취소](tests/handler/s30.job-cancellation.test.js)는 취소 전 읽은 일정 상태와 취소 SQL이 요구하는 상태를 같은 고정 입력으로 대조한다. 관리자와 운영자의 요청 및 변경 이력을 구분하고, 취소·재시도 오류의 응답과 알림에 대상 일정 및 수신자가 정확히 연결되는지 확인한다. DB·알림 전송은 요청 기록을 관측했다.

원본 55건이 통과했다. 결함 변형 27개 중 이전에 통과하던 9개가 보강 후 실패했다. 등급은 **좋음 55건**이다. [청소 취소 실행 기록](artifacts/verification/tc-verdict/2026-12-03_job-cancellation/runs.json)

### 12.36 2026-12-03 레포트 기간과 날짜 경계 93건

[s19 기간 계산](tests/unit/s19.period-calculation.test.js)과 [s49 기간 이동](tests/handler/s49.period-offsets.test.js)에서 한국 자정, 주·월의 첫날과 마지막 날, 윤년, 조회 종료 직전과 직후를 고정 UTC 시각으로 대조했다. 조회 결과와 SQL의 숙소·기간 인자를 함께 확인한다. 목록·상세·화면 연결 및 DB 경계의 일부는 대체 응답이나 진입점 연결로 확인했다.

원본 93건이 통과했다. 결함 변형 45개 중 이전에 통과하던 9개가 보강 후 실패했다. 등급은 **매우 좋음 85건 · 좋음 8건**이다. [기간 경계 실행 기록](artifacts/verification/tc-verdict/2026-12-03_report-period-boundaries/runs.json)

### 12.37 2026-12-03 미래 기간 예약 예측 68건

[s44 미래 레포트](tests/unit/s44.future-week-report.test.js)의 원본 76건을 실행했다. 기존 검토 8건을 제외한 68건은 고정 예약·청소 입력으로 기간별 입퇴실, 중복 제외, 객실·일수, 배정 상태별 집계 및 미래 요약을 확인했다. 주 전체와 지금부터 남은 기간의 집계값은 서로 다른 고정 기대값으로 대조했다.

결함 변형 29개 중 이전에 통과하던 2개가 보강 후 실패했다. 신규 등급은 **매우 좋음 68건**이다. [미래 예약 예측 실행 기록](artifacts/verification/tc-verdict/2026-12-03_reservation-forecast/runs.json)

### 12.38 2026-12-03 복수 숙소 집계와 기간 요약 57건

[s43 복수 숙소 집계](tests/unit/s43.multi-property-stats.test.js)에서 빈 선택·전체·숙소 한 곳·여러 곳의 파싱과 집계를 대조했다. 대체 DB로 조회 조건과 인자 순서, 선택한 숙소의 체크인·체크아웃 건수를 확인했다. [s21 기간 요약](tests/unit/s21.summary-sentence.test.js)은 현재·과거·미래 기간의 고정 건수와 문장, 노쇼 안내 제외, 금지 용어와 숫자 제한을 확인했다.

원본 57건이 통과했다. 결함 변형 42개 중 기존 단언을 통과하던 20개가 보강 후 실패했다. 등급은 **매우 좋음 43건 · 좋음 14건**이다. [집계·요약 실행 기록](artifacts/verification/tc-verdict/2026-12-03_report-filter-and-copy/runs.json)

### 12.39 2026-12-03 입실 감지·센서 폴링·퇴실 자동화 74건

| 대상 | 판정과 관측 범위 |
| --- | --- |
| [s02 입실 감지](tests/functional/s02.functional.test.js) 30건 | 요청 순서, 정확한 씬 ID·예약·게스트 및 입실 시각, 실패 뒤 호출 중단, 부분 실패의 점유 상태 요청을 확인했다. |
| [s03 센서 폴링](tests/functional/s03.functional.test.js) 19건 | 읽은 센서값이 반환과 화면 갱신에 그대로 전달되고, 조회 실패 시 기존 값을 덮지 않는지 확인했다. 일괄 폴링은 숙소별 결과를, 답장 초안은 올바른 숙소와 내용·시각을 대조했다. |
| [s04 퇴실 자동화](tests/functional/s04.functional.test.js) 25건 | PIN 만료 대상, 배정된 팀과 도착 예정 시각, 숙소별 체크리스트의 내용·우선순위, 알림의 대상과 시각, 메시지 실패 뒤 완료 상태를 확인했다. |

원본 74건이 통과했다. 결함 변형 53개 중 이전 단언을 통과하던 38개가 보강 후 실패했다. 외부 상태 변경과 메시지는 대체 클라이언트가 기록한 호출을 관측했다. 등급은 **좋음 74건**이다. [입실·모니터링·퇴실 실행 기록](artifacts/verification/tc-verdict/2026-12-03_guest-and-room-operations/runs.json)

### 12.40 2026-12-03 레포트 문제 목록 70건

[s54 레포트 상세](tests/handler/s54.violation-detail.test.js)는 같은 숙소에서 가장 가까운 기준 이벤트와 뒤이은 해소 기록을 고르는지, 청소·전력의 경계값별 색과 정렬, 배정 실패·취소 안내를 확인한다. 실제 조회 기간 안으로 고정 이벤트를 옮겼으며, 조회 횟수와 날짜·숙소 인자를 대조한다. 데모는 세 지표 모두 실제 표본이 출력되는지 확인한다. SQL·화면 배선은 소스 조건을 검증했다.

원본 70건이 통과했다. 결함 변형 56개 중 기존 단언을 통과하던 14개가 보강 후 실패했다. 등급은 **매우 좋음 53건 · 좋음 17건**이다. [레포트 문제 목록 실행 기록](artifacts/verification/tc-verdict/2026-12-03_drilldown-detail-and-cleaning-issues/runs.json)

### 12.41 2026-12-03 입실·PIN·센서 도메인 97건

[s01 예약·PIN](tests/unit/s01.domain.test.js), [s02 입실 판단](tests/unit/s02.domain.test.js), [s03 센서](tests/unit/s03.domain.test.js)에서 예약 ID와 상태, PIN 최솟값·최댓값·앞자리 0, 만료 시각 전체를 고정 데이터로 비교했다. 센서 지표별 임계값은 제품 함수와 독립적인 기대값으로 확인했다. 알림과 초안은 숫자·단위와 키워드별 내용, 각 인수 누락 오류를 검사한다.

원본 97건이 통과했다. 결함 변형 76개 중 이전에 통과하던 41개가 보강 후 실패했다. 등급은 **매우 좋음 97건**이다. [입실·PIN·센서 도메인 실행 기록](artifacts/verification/tc-verdict/2026-12-03_stay-and-sensor-domain/runs.json)

### 12.42 2026-12-03 퇴실·정산 도메인 113건

[s04 퇴실 도메인](tests/unit/s04.domain.test.js)에서는 경계 시각, 가용 청소팀과 도착 시각, 초기 상태·체크리스트의 ID와 PIN 항목, 퇴실 알림과 인수별 오류를 대조했다. 가용하지 않은 팀을 먼저 배치해 동률일 때 잘못 배정하는 경우를 검사했다. [s05 정산 도메인](tests/unit/s05.domain.test.js)은 분리된 플랫폼의 금액, 음수 순익, 공제와 세액, 점유율 70%·85% 경계, 예상 금액 및 알림 내용을 확인했다.

원본 113건이 통과했다. 결함 변형 97개 중 기존 단언을 통과하던 56개가 보강 후 실패했다. 등급은 **매우 좋음 113건**이다. [퇴실·정산 도메인 실행 기록](artifacts/verification/tc-verdict/2026-12-03_checkout-and-revenue-domain/runs.json)

### 12.43 2026-12-03 청소 푸시와 이전 토큰 확인 62건

[s25 청소 푸시](tests/handler/s25.cleaning-fcm-push.test.js)의 원본 65건을 실행했다. 기존 검토 3건을 제외한 62건은 Firebase 앱 초기화, 접수 불명과 확정 거절, 수신자 상태·SMS·Slack, 완료 및 재안내, 이전 토큰 확인 요청을 평가했다. 요청을 대체 SDK와 HTTP에 기록해 토큰, 검증 전용 옵션, 알림 본문과 수신 번호를 확인한다. 접수에 성공하면 예약한 타이머를 해제하는지 검사한다.

결함 변형 34개 중 이전 단언을 통과하던 9개가 보강 후 실패했다. 신규 등급은 **좋음 62건**이다. [푸시·이전 토큰 확인 실행 기록](artifacts/verification/tc-verdict/2026-12-03_fcm-and-token-probe/runs.json)

### 12.44 2026-12-03 운영자 스마트홈·워처·CCTV 범위 58건

[s79 운영자 기기 범위](tests/handler/s79.operator-device-scope.test.js) 원본 68건이 통과했다. 기존 평가 10건을 제외한 58건은 허용 영역의 실제 조회 목록, 5,000개 상태 조회 한도, 워처 주소와 캐시 만료, 관리자·운영자·익명의 응답과 중계 요청을 대조했다. 워처 메타데이터·모니터링·사진은 대체 HTTP로 대상, 본문, 수신 이미지와 헤더를 확인했다. 미허용·형식 오류는 외부 요청 0건을 검사한다.

결함 변형 45개 중 이전에 통과하던 25개가 보강 후 실패했다. 신규 등급은 **매우 좋음 25건 · 좋음 33건**이다. [기기·워처 범위 실행 기록](artifacts/verification/tc-verdict/2026-12-03_operator-device-and-watcher/runs.json)

### 12.45 2026-12-03 레포트 숙소 선택 25건

[s46 숙소 선택](tests/handler/s46.selection-scope.test.js)에서 전체·일부·없음의 ID와 개수, 화면 목록 순서, 새 숙소와 삭제 숙소의 반영, 기존 선택 유지와 토글을 확인했다. 공용 훅의 레포트 인자 전체를 직접 비교한다. 두 화면이 훅을 사용하는지는 소스에서 확인했다.

원본 25건이 통과했다. 결함 변형 15개 중 이전에 통과하던 5개가 보강 후 실패했다. 등급은 **매우 좋음 22건 · 좋음 3건**이다. [숙소 선택 실행 기록](artifacts/verification/tc-verdict/2026-12-03_report-property-selection/runs.json)

### 12.46 2026-12-03 레포트 집계와 표시 51건

[s45 집계·표시](tests/handler/s45.report-scope-audit.test.js)는 현재·기간별 집계에 고정 건수를 두고 숙소별 합과 전체를 함께 대조한다. 테스트 DB의 청소 이벤트는 실제 조회 날짜에 맞춰 배치하고 SQL에 전달된 숙소·시각을 확인한다. 오늘 상태 화면은 실제 렌더 결과에서 항목별 건수를 비교했다. 이전 요청 응답의 렌더 판정은 도메인 함수를 실행했고, 요청 효과의 정리와 컴포넌트 일부 연결은 소스로 검사했다.

원본 51건이 통과했다. 결함 변형 31개 중 기존 단언을 통과하던 13개가 보강 후 실패했다. 등급은 **매우 좋음 10건 · 좋음 41건**이다. [레포트 집계·표시 실행 기록](artifacts/verification/tc-verdict/2026-12-03_report-aggregation-and-display/runs.json)

### 12.47 2026-12-03 운영 지표·안심지수·패턴 70건

[s124 성공률 측정 조건](tests/handler/s124.rf26-rate-eligibility.test.js)과 [s62 운영 지표 요약](tests/unit/s62.operational-metrics-summary.test.js)에서 지표별 분자·분모·실패 건수, 제외 사유, 점수와 등급 경계를 확인했다. 월간·주간 패턴은 비교율과 반복·쏠림·연속의 근거 수치를 대조했다. 실패 배지와 드릴다운 화살표를 렌더 결과에서 확인했다. 일부 화면 배선은 소스에서 검사했다.

원본 70건이 통과했다. 결함 변형 52개 중 기존 단언을 통과하던 12개가 보강 후 실패했다. 등급은 **매우 좋음 49건 · 좋음 21건**이다. [운영 지표 실행 기록](artifacts/verification/tc-verdict/2026-12-03_metric-eligibility-and-summary/runs.json)

### 12.48 2026-12-03 월간·주간 패턴 56건

[s63 월간 패턴](tests/handler/s63.monthly-insights.test.js)과 [s65 주간 패턴](tests/handler/s65.weekly-insights.test.js)에서 월·주 경계, 이전 기간의 표본 수와 비교율, 중간 데이터가 빠진 연속 여부, 패턴 우선순위와 상세 건수를 확인했다. 대체 DB에서 각 조회 기간의 시작과 끝, 숙소별 청소 집계 범위를 대조했다. 주간 날짜 픽스처는 월요일부터 일요일까지로 맞췄다.

원본 56건이 통과했다. 결함 변형 47개 중 기존 단언을 통과하던 21개가 보강 후 실패했다. 등급은 **매우 좋음 45건 · 좋음 11건**이다. [월간·주간 패턴 실행 기록](artifacts/verification/tc-verdict/2026-12-03_monthly-and-weekly-insights/runs.json)

### 12.49 2026-12-03 예정 입실과 감지 대기 47건

[s141 예정 입실](tests/unit/s141.scheduled-checkin.test.js)에서 입실·퇴실 예약 키와 기록 시각, 자정 및 입실 전 2시간의 경계, 재시작 중 관측 공백, 센서 장애 사유를 확인했다. 청소 담당자가 먼저 퇴장해야 하는 경우와 빈방에서 바로 입실을 확인하는 경우를 나눠 검사했다. 재실이 확인되기 전에도 연기 경보는 심각도를 유지하고, 확인 후 전력 감지는 정해진 시각과 측정값을 반환해야 한다.

원본 47건이 통과했다. 결함 변형 29개 중 기존 단언을 통과하던 15개가 보강 후 실패했다. 등급은 **매우 좋음 47건**이다. [예정 입실 실행 기록](artifacts/verification/tc-verdict/2026-12-03_scheduled-arrival/runs.json)

### 12.50 2026-12-03 캘린더 예약과 배정 복구 47건

[s88 캘린더 배정](tests/handler/s88.calendar-cleaning-times.test.js)은 예약의 한국 날짜와 UTC 시각, 배정 작업과 이력 주체, 수동 조회 날짜 범위, 실제 두 번째 페이지 토큰을 확인했다. 외부 조회가 실패하면 저장·완료 알림이 없어야 한다. 배정 완료와 미등록 담당자 경고는 각각 수신 대상과 본문, 전송 중 60초와 성공 후 하루의 만료 경계를 대조했다. 외부 요청과 DB는 대체 경계로 실행했다.

원본 47건이 통과했다. 결함 변형 30개 중 기존 단언을 통과하던 15개가 보강 후 실패했다. 등급은 **매우 좋음 10건 · 좋음 37건**이다. [캘린더 예약·배정 실행 기록](artifacts/verification/tc-verdict/2026-12-03_calendar-booking-and-repair/runs.json)

### 12.51 2026-12-04 청소 거절과 캘린더 웹훅 97건

[s13 청소 거절](tests/handler/s13.cleaning-decline.test.js)은 거절 상태와 기록 시각, 재시도 시 한 번만 진행하는 다음 요청, 퇴실 취소를 확인할 예약 키, 전원 거절의 운영자 알림 본문을 대조했다. [s14 캘린더 웹훅](tests/handler/s14.cleaning-calendar-webhook.test.js)은 조회할 캘린더 ID와 페이지 토큰, 배정 완료의 수신자와 본문, HTTP·네트워크·응답 파싱 실패의 진단, 미등록 담당자 알림의 중복 방지 만료를 확인했다. SQL과 외부 요청은 대체 경계에서 관측했다.

원본 97건이 통과했다. 결함 변형 40개 중 기존 단언을 통과하던 16개가 보강 후 실패했다. 등급은 **좋음 97건**이다. [청소 거절·웹훅 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cleaning-decline-and-calendar-webhook/runs.json)

### 12.52 2026-12-04 객실 감시 44건

[s14 객실 감시](tests/unit/s14.occupancy-monitor.test.js)에서 경보의 유형·심각도·측정값·시각, 온습도 및 에너지의 3분 감지와 5분 복구, 현관문 15분의 직전과 경계를 확인했다. 소음은 7점과 8점, 정확히 10분 전 표본의 제외, 정상 상태 유지 시간을 검증했다. 입퇴실 이벤트는 예약 시각·예약 키·확인 여부를 검사하고, 조기 입실은 수신자까지 확인했다. 문과 소음의 복구 시험에서는 온도 표본을 비워 해당 경보의 복구만 관측했다.

원본 44건이 통과했다. 결함 변형 34개 중 기존 단언을 통과하던 23개가 보강 후 실패했다. 등급은 **매우 좋음 44건**이다. [객실 감시 실행 기록](artifacts/verification/tc-verdict/2026-12-04_occupancy-monitor/runs.json)

### 12.53 2026-12-04 숙소 식별자와 이력 이전 45건

[s47 숙소 식별자](tests/handler/s47.property-identity.test.js)는 이름 60자 경계와 기본 이름을 고정 기대값으로 확인했다. 이전 시험은 대상 테이블을 독립 목록에 대조하고, 이전할 행이 없거나 이미 이전된 요청의 롤백, DB 오류 코드·이름 충돌 사유, 구 이름의 캐시 정리와 새 설정의 저장을 확인했다. 화면은 실제 앱의 첫 로드와 설정 저장 콜백을 실행해 이전 키와 새 키가 청소 API에 전달되는지 봤다. 수동 SQL의 대상과 변수는 주석을 제외한 문장에서 추출했다.

원본 45건이 통과했다. 결함 변형 38개 중 기존 단언을 통과하던 22개가 보강 후 실패했다. 등급은 **매우 좋음 17건 · 좋음 28건**이다. [숙소 식별자 실행 기록](artifacts/verification/tc-verdict/2026-12-04_property-identity/runs.json)

### 12.54 2026-12-04 입실 준비 센서와 기기 제어 40건

[s96 입실 준비](tests/unit/s96.sensor-preparation.test.js)에서 방별 온습도와 측정 시각, 냉방·제습 제어의 대상·온도·모드, 명령을 중단할 기기 목록을 확인했다. 센서 손실, 재시작, 취소, 저장 장애의 경우 실패 이유·예약 키를 대조했다. 기기 정지를 확인하지 못했을 때 운영자에게 알릴 대상과 사유, 재시도 후 확인 시각도 검사했다. 적외선 장면은 정상·복구·종료 과정에서 같은 장면에 예상 횟수만큼 전달되는지 검증했다. 기기와 알림 요청은 가짜 경계에서 관측했다.

원본 40건이 통과했다. 결함 변형 27개 중 기존 단언을 통과하던 19개가 보강 후 실패했다. 등급은 **매우 좋음 40건**이다. [입실 준비 실행 기록](artifacts/verification/tc-verdict/2026-12-04_sensor-preparation/runs.json)

### 12.55 2026-12-04 캘린더 차단 42건

[s28 캘린더 차단](tests/handler/s28.calendar-blocker.test.js)의 캘린더 이벤트 생성·삭제는 실제 구현을 호출하고 가짜 HTTP에서 대상 주소, 시각, 공개 범위, 삭제 응답을 관측했다. 월간 배치와 저장·삭제는 실제 스키마를 적용한 PGlite에서 실행했다. 청소가 필요한 두 날짜를 열어 두는지, 동시에 등록된 차단 이벤트를 보존하는지, 삭제 대상 숙소·날짜 이외의 기록을 남기는지 확인했다. 가짜 구현에 맞춰 적혀 있던 제목 네 개를 현재 동작에 맞춰 수정했다.

원본 42건이 통과했다. 결함 변형 25개 중 기존 단언을 통과하던 18개가 보강 후 실패했다. 등급은 **매우 좋음 30건 · 좋음 12건**이다. [캘린더 차단 실행 기록](artifacts/verification/tc-verdict/2026-12-04_calendar-blocker/runs.json)

### 12.56 2026-12-04 외부 연동 토큰과 구독 갱신 39건

[s80 토큰 상태](tests/handler/s80.token-health.test.js)는 재알림 3시간과 구독 갱신 6일의 경계, 처음 실패한 시각의 보존, KV 만료 기간, 복구 알림의 정확한 장애 시간을 확인했다. 가짜 Google과 Slack에서 캘린더·메일별 요청과 알림의 목적지, 성공한 구독의 만료 시각, 실패 응답 세부 사항을 대조했다. 호출부의 KV 인수는 구문 트리에서 관측했다.

원본 39건이 통과했다. 결함 변형 31개 중 기존 단언을 통과하던 24개가 보강 후 실패했다. 등급은 **매우 좋음 16건 · 좋음 23건**이다. [연동 토큰·구독 실행 기록](artifacts/verification/tc-verdict/2026-12-04_token-health/runs.json)

### 12.57 2026-12-04 예약 이력 타임라인 39건

[s91 예약 이력](tests/unit/s91.reservation-history-timeline.test.js)은 겹치는 예약의 실제 체류 범위와 퇴실 키, 열린 현재 구간의 시작점, 상태 칩의 기대 상태를 고정 시각에 확인했다. 완료 청소의 담당자·시간과 예약 기록이 감지기 기록을 덮는 경계는 실제 화면 계산을 호출했다. 과거 막대와 미래 막대는 서로 다른 시각에 계산하더라도 공통 경계에서 이어지는지 검사했다.

원본 39건이 통과했다. 결함 변형 22개 중 기존 단언을 통과하던 6개가 보강 후 실패했다. 등급은 **매우 좋음 34건 · 좋음 5건**이다. [예약 이력 실행 기록](artifacts/verification/tc-verdict/2026-12-04_reservation-history/runs.json)

### 12.58 2026-12-04 청소 배정 38건

[s11 청소 배정](tests/handler/s11.cleaning-dispatch.test.js)에서 KST 시작·종료 시각, 문자 본문과 링크, 알림 등록의 조회·재시도 인자를 대조했다. VIP 공석은 단계별 조회와 배정 실패 알림을, SMS 전용 담당자는 수신 번호와 상태 변경 인자를 확인했다. ID 파싱 시험은 실제 청소 API의 응답과 DB 인자를 확인하도록 바꿨다.

원본 38건이 통과했다. 결함 변형 25개 중 보강 전 일부 단언을 통과한 24개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 20건 · 좋음 18건**이다. [청소 배정 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cleaning-dispatch/runs.json)

### 12.59 2026-12-04 레포트 기간과 완료·예정 집계 38건

[s42 레포트 기간·집계](tests/unit/s42.active-matrix.test.js)에서 연결된 기간이 함께 밀리는 오류를 잡도록 한국 자정에 해당하는 UTC 시각을 고정했다. 일요일 마감 1ms 전과 예정 구간의 시작·끝을 확인했다. 완료 집계는 전체 필드와 값을, 예정 집계는 입실 예정 건수만 반환하는지를 대조했다.

원본 38건이 통과했다. 결함 변형 20개 중 보강 전 일부 단언을 통과한 8개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 38건**이다. [레포트 기간·집계 실행 기록](artifacts/verification/tc-verdict/2026-12-04_active-matrix/runs.json)

### 12.60 2026-12-04 지표 표시와 청소 배정 집계 34건

[s40 지표·청소 집계](tests/unit/s40.shared-components.test.js)에서 70%·90%의 글자와 배경색, 333% 표시, 데이터 준비 중에도 건수 모드를 우선하는 조건을 확인했다. 청소 집계는 단계마다 전체·배정·미배정 건수를 함께 대조하고, 취소 1건이 섞인 경우 결과가 정확히 4건인지 확인했다.

원본 34건이 통과했다. 결함 변형 19개 중 보강 전 일부 단언을 통과한 6개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 34건**이다. [지표·청소 집계 실행 기록](artifacts/verification/tc-verdict/2026-12-04_shared-components/runs.json)

### 12.61 2026-12-04 미래 레포트 화면 37건

[s55 미래 레포트 화면](tests/unit/s55.future-panel-collapse.test.js)은 렌더 결과에서 체크인 1건·퇴실 2건과 각 행의 구조, 배정완료·미배정 건수, 미배정의 색, 팝업 목록 밖의 하단 버튼을 확인했다. 배정 단계별 문장과 숙소별 공실률에는 고정 기대값을 썼다. 팝업 전환과 페이지 이동의 연결은 소스에서 검사했다.

원본 37건이 통과했다. 결함 변형 33개 중 보강 전 일부 단언을 통과한 7개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 22건 · 좋음 15건**이다. [미래 레포트 화면 실행 기록](artifacts/verification/tc-verdict/2026-12-04_future-panel/runs.json)

### 12.62 2026-12-04 기기 준비와 체류 이상 판정 34건

[s39 미래 레포트 도메인](tests/unit/s39.future-report.test.js)에서 배터리 19%·20%, 무응답 24시간 경계와 장애 우선순위, 장애 목록의 ID·이름·문구를 확인했다. 체류 이상 판정은 같은 이상 상태를 공실·청소·입실 준비 중인 숙소에 넣어 체류 조건이 빠진 오류를 확인했다. 이상 숙소의 ID·이름·상태·잔여 박수를 고정값으로 대조했다.

원본 34건이 통과했다. 결함 변형 29개 중 보강 전 일부 단언을 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 34건**이다. [기기 준비·체류 이상 실행 기록](artifacts/verification/tc-verdict/2026-12-04_future-report/runs.json)

### 12.63 2026-12-04 현재 시각 표시와 청소 타임라인 36건

[s52 현재 시각 표시](tests/handler/s52.now-marker.test.js)는 한국 자정·정오·연말의 라벨과 날짜, 자정 직전 1ms의 진행 위치, 모바일·데스크톱의 오늘 칸과 범례를 확인했다. [s90 청소 타임라인](tests/unit/s90.booked-cleaning-timeline.test.js)은 예약된 청소 대기·진행 구간의 시작과 끝, 퇴실 시각 키, 담당자와 배정 상태를 확인했다. 상세·목록의 막대 계산을 실행했고, 훅 호출 순서와 인디케이터 일부는 화면 소스에서 확인했다.

원본 36건이 통과했다. 결함 변형 25개 중 보강 전 일부 단언을 통과한 10개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 30건 · 좋음 6건**이다. [현재 시각·청소 타임라인 실행 기록](artifacts/verification/tc-verdict/2026-12-04_now-and-booked-timeline/runs.json)

### 12.64 2026-12-04 일별 캘린더 집계 16건

[s56 일별 캘린더](tests/unit/s56.calendar-day-actions.test.js)는 고정 현재 시각에 한국 날짜 오프셋, 날짜별 체류 숙소, 퇴실일의 공실 전환을 확인했다. 숙소가 없어도 요청한 날짜 칸과 빈 집계를 제공하는지, 요청중·실패·취소 작업과 계획이 없는 퇴실이 올바른 항목에 배정되는지 확인했다.

원본 16건이 통과했다. 결함 변형 14개 중 보강 전 일부 단언을 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 16건**이다. [일별 캘린더 실행 기록](artifacts/verification/tc-verdict/2026-12-04_calendar-day-actions/runs.json)

### 12.65 2026-12-04 이벤트 이력 기간 16건

[s126 이벤트 이력](tests/handler/s126.events-history-period.test.js)은 실제 핸들러에서 UTC 날짜가 다른 한국의 오늘, 주·월 및 지난 한 시간의 끝 1ms, 기간 오류 응답과 DB 호출 유무를 확인했다. 숙소와 시각의 SQL 인자, 조회 건수 제한 전의 전체 건수를 대조했다. DB는 대체 경계로 실행했다.

원본 16건이 통과했다. 결함 변형 7개 중 보강 전 일부 단언을 통과한 2개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **좋음 16건**이다. [이벤트 이력 실행 기록](artifacts/verification/tc-verdict/2026-12-04_history-period/runs.json)

### 12.66 2026-12-04 입실 준비 집계와 상세 16건

[s94 입실 준비 일관성](tests/handler/s94.pre-stay-consistency.test.js)은 고정된 월 범위에서 KPI 분자·분모와 실패 항목의 숙소·시각을 대조했다. 완료가 기간 끝을 넘는 경우 조회할 숙소와 기간 끝·현재 시각을 확인했다. 다음 준비나 입실 이벤트 뒤의 완료가 앞 회차에 연결되지 않는지도 확인했다.

원본 16건이 통과했다. 결함 변형 15개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **좋음 16건**이다. [입실 준비 일관성 실행 기록](artifacts/verification/tc-verdict/2026-12-04_pre-stay-consistency/runs.json)

### 12.67 2026-12-04 숙소 상세 배정 표시 14건

[s83 숙소 상세 배정](tests/unit/s83.detail-cleaning-status-timewindow.test.js)에서 청소 슬롯의 시작·끝과 예약에 저장된 담당자를 대조했다. 화면의 배정 계산을 실행해 다른 예약과 구분하는 퇴실 키, 배정 상태와 담당자, 청소 데이터가 없는 경우를 확인했다. 화면 배선과 이름이 없을 때의 표기는 소스에서 검사했다.

원본 14건이 통과했다. 결함 변형 13개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건 · 좋음 4건**이다. [숙소 상세 배정 실행 기록](artifacts/verification/tc-verdict/2026-12-04_detail-cleaning/runs.json)

### 12.68 2026-12-04 이번 달 캘린더 13건

[s57 이번 달 캘린더](tests/handler/s57.calendar-this-month-mixed.test.js)에서 지난 날짜의 문제 배지, 오늘부터 나오는 체류·공실 칸 수, 청소 데이터의 로딩·오류 안내를 렌더 결과로 확인했다. 조회 훅의 기간과 숙소 인자도 대조했다. 청소 상태 막대의 과거·미래 연결 및 훅 호출 순서는 소스에서 확인했다.

원본 13건이 통과했다. 결함 변형 13개 중 보강 전 일부 단언을 통과한 2개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 5건 · 좋음 8건**이다. [이번 달 캘린더 실행 기록](artifacts/verification/tc-verdict/2026-12-04_mixed-calendar/runs.json)

### 12.69 2026-12-04 청소 계획 공통 집계 26건

[s112 청소 계획](tests/handler/s112.cleaning-plan-unified.test.js)에서 레포트와 캘린더의 퇴실·배정 수를 각각 확인했다. 범위 밖 청소는 퇴실 없는 작업에도 들어가지 않아야 하며, 같은 숙소의 다른 날 알림 기록이 실패·취소 문구를 바꾸지 않아야 한다. 동일 요청을 공유하고 완료된 요청은 다시 조회하는 동작을 대체 HTTP에서 확인했다. 상세 팝업의 목록 연결은 소스에서 확인했다.

원본 26건이 통과했다. 결함 변형 21개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 20건 · 좋음 6건**이다. [청소 계획 공통 집계 실행 기록](artifacts/verification/tc-verdict/2026-12-04_unified-cleaning-plan/runs.json)

### 12.70 2026-12-04 청소 알림 채널 34건

[s26 청소 알림 채널](tests/handler/s26.cleaning-notify-channel.test.js)에서 푸시 제목·본문·작업 ID, SMS 수신 번호와 횟수, 토큰 오류별 Slack 문구를 대조했다. SMS 설정이나 연락처가 없을 때의 결과와 완료 알림의 한국 날짜도 확인했다. Firebase·SMS·Slack·DB는 대체 경계에서 관측했다.

원본 34건이 통과했다. 결함 변형 25개 중 보강 전 일부 단언을 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **좋음 34건**이다. [청소 알림 채널 실행 기록](artifacts/verification/tc-verdict/2026-12-04_notify-channel/runs.json)

### 12.71 2026-12-04 Worker 앱 상태 점검 11건

[s27 Worker 앱 상태](tests/handler/s27.worker-health.test.js)는 격리 DB에서 미접속 7일·30일의 경계와 1ms 차이, 접속 이력이 없는 행을 확인했다. 비활성 전환과 경고 대상의 분리, 운영자 알림 문구, 오류가 났을 때 후속 호출과 DB 닫기를 대조했다.

원본 11건이 통과했다. 결함 변형 8개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 2건 · 좋음 9건**이다. [Worker 앱 상태 실행 기록](artifacts/verification/tc-verdict/2026-12-04_worker-health/runs.json)

### 12.72 2026-12-04 청소 후속 처리 11건

[s30 청소 후속 처리](tests/handler/s30.cleaning-followup.test.js)는 재안내 대상과 발송 1건, 알림 ID와 일정 ID에 대응하는 상태 갱신, 취소 조회에 전달한 예약, 한국 날짜로 여는 청소 칸을 확인했다. 다음 일정의 처리가 앞 일정의 실패에 영향을 받지 않는지도 확인했다.

원본 11건이 통과했다. 결함 변형 11개 중 보강 전 일부 단언을 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **좋음 11건**이다. [청소 후속 처리 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cleaning-followup/runs.json)

### 12.73 2026-12-04 센서 이벤트와 객실 상태 판정 35건

[s15 센서 이벤트](tests/unit/s15.sensor-event.test.js)는 입퇴실 확인 직전과 경계, 문이 닫힌 시각, 사용자가 돌아온 뒤 퇴실 후보가 사라지는지 확인했다. [s16 객실 상태 판정](tests/unit/s16.suspicion-tracker.test.js)은 예정 퇴실 이벤트의 예약 키·시각·확인 여부, 조기 퇴실 알림의 수신자, 청소 시작·완료 경계의 이벤트 전체를 대조했다.

원본 35건이 통과했다. 결함 변형 34개 중 보강 전 일부 단언을 통과한 21개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 35건**이다. [센서 이벤트·객실 상태 실행 기록](artifacts/verification/tc-verdict/2026-12-04_room-sensor-signals/runs.json)

### 12.74 2026-12-04 시뮬레이션 데이터와 참조 검증 24건

[s72 시뮬레이션 데이터](tests/unit/s72.data-simulator.test.js)는 생성 결과의 출처를 다시 쓰기 전에 숙소·예약·청소·이벤트 건수와 첫 이벤트를 대조했다. 예약 UID, 날짜 순서 오류의 대상, 알림 출처 오류의 알림 ID, 배정 추적 경고의 작업 ID를 확인했다. 레거시 작업은 기본 검증의 경고와 엄격 검증의 오류를 각각 확인했다.

원본 24건이 통과했다. 결함 변형 19개 중 보강 전 일부 단언을 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 24건**이다. [시뮬레이션 데이터 실행 기록](artifacts/verification/tc-verdict/2026-12-04_data-simulator/runs.json)

### 12.75 2026-12-04 청소 미배정 문제 기록 15건

[s136 청소 미배정 문제](tests/handler/s136.rf32-cleaning-problems.test.js)는 청소 시작과 퇴실 시각을 달리한 취소 작업의 문제 기록, 오류 이후에도 확인하는 작업 ID, 실패 원인 로그를 확인했다. 같은 작업의 과거 기록과 현재 상태는 한 건으로 집계되는지, 정기 작업이 미배정을 한 번 기록하는지 확인했다. 이벤트 입력에서 서버 전용 유형이 `type` 필드에서 거부되는지도 검사했다.

원본 15건이 통과했다. 결함 변형 14개 중 보강 전 일부 단언을 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **좋음 15건**이다. [청소 미배정 문제 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cleaning-problems/runs.json)

### 12.76 2026-12-04 최초 청소 요청 시각 29건

[s114 최초 청소 요청](tests/handler/s114.job-dispatch-time.test.js)에서 청소 시작 14일 전과 즉시 발송 경계, 가상 일정의 출처, 이번 퇴실과 기존 일정의 연결 키를 대조했다. 월간 배치는 연말 한국 자정의 조회 범위, 발송 간격, 칸을 막을 순서와 시간 한도, 일부 실패 후 계속되는 작업을 확인했다. 백필의 저장 필드와 공용 계산 함수 사용은 소스에서 확인했다.

원본 29건이 통과했다. 결함 변형 27개 중 보강 전 일부 단언을 통과한 6개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 4건 · 좋음 25건**이다. [최초 청소 요청 실행 기록](artifacts/verification/tc-verdict/2026-12-04_job-dispatch-time/runs.json)

### 12.77 2026-12-04 청소 시간대 변경 확인 22건

[s159 청소 시간대 변경](tests/handler/s159.slot-change-confirm.test.js)은 두 값이 함께 바뀔 때 표시되는 전·후 값과, 연락처·체크인만 바꾸면 확인 창 없이 저장되는지를 확인했다. 일정 이동은 고정 날짜에 새 시작·끝과 기존 퇴실 시각을 대조했다. 한 일정의 저장이 실패해도 뒤 일정으로 진행하는 경로와 운영자 안내도 확인했다.

원본 22건이 통과했다. 결함 변형 22개 중 보강 전 일부 단언을 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 6건 · 좋음 16건**이다. [청소 시간대 변경 실행 기록](artifacts/verification/tc-verdict/2026-12-04_slot-change-confirm/runs.json)

### 12.78 2026-12-04 청소 절차 점검 28건

[s117 청소 절차 점검](tests/handler/s117.cleaning-process-check.test.js)은 발송 예정 시각에서 14시간과 그 직후 1ms의 차이, 6주 날짜 범위, 요청 기록의 순서·시각·응답을 확인했다. 캘린더 구독은 만료 뒤 정확히 2주 동안 보관되는지 확인했다. 화면의 발송 함수가 확인 후 선택한 작업 ID를 넘기는지는 소스에서 검사했다.

원본 28건이 통과했다. 결함 변형 28개 중 보강 전 일부 단언을 통과한 7개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 16건 · 좋음 12건**이다. [청소 절차 점검 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cleaning-process-check/runs.json)

### 12.79 2026-12-04 예정 청소 감시 31건

[s144 예정 청소 감시](tests/handler/s144.scheduled-cleaning.test.js)는 일정·실제 시작과 종료의 시각 및 작업 ID, 센서 장애의 상세 정보, 재시작 뒤 중복 이벤트 방지를 확인했다. 청소 담당자의 퇴장이 확인된 다음에 들어온 손님만 입실로 기록되는지도 확인했다.

원본 31건이 통과했다. 결함 변형 28개 중 보강 전 일부 단언을 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 31건**이다. [예정 청소 감시 실행 기록](artifacts/verification/tc-verdict/2026-12-04_scheduled-cleaning/runs.json)

### 12.80 2026-12-04 지표 상세 19건

[s38 지표 상세](tests/handler/s38.metric-drilldown.test.js)는 청소가 끝난 시각, 같은 숙소의 여러 위반 시각, 준비를 완료하지 못한 숙소의 시각과 상세 값을 대조했다. 서비스 평가는 대역 DB가 반환한 이벤트로 응답을 확인했다.

파일의 원본 28건이 통과했다. 이번에 검토한 19건의 결함 변형 14개 중 보강 전 일부 단언을 통과한 6개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건 · 좋음 9건**이다. [지표 상세 실행 기록](artifacts/verification/tc-verdict/2026-12-04_metric-drilldown/runs.json)

### 12.81 2026-12-04 사라진 예약 후속 처리 24건

[s113 사라진 예약](tests/handler/s113.vanished-reservations.test.js)은 알림 실패 뒤 같은 내용이 다시 발송되는지, 알림 기록 조회 실패 시 저장이 발생하지 않는지 확인했다. 이미 접수된 청소 요청은 퇴실 재확인이나 재발송 없이 정확한 작업 상태로 반영되는지 응답·SQL 파라미터·외부 호출 기록을 대조했다.

파일의 원본 26건이 통과했다. 이번에 검토한 24건의 결함 변형 24개 중 보강 전 일부 단언을 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 16건 · 좋음 8건**이다. [사라진 예약 후속 처리 실행 기록](artifacts/verification/tc-verdict/2026-12-04_vanished-reservations/runs.json)

### 12.82 2026-12-04 ERD 생성기 16건

[s75 ERD 생성기](tests/unit/s75.erd-generator.test.js)는 같은 행에 있는 관계의 방향, 실제 FK로 대체됐을 때 논리 관계 중복 제거, draw.io의 모든 엣지 연결과 점선 여부를 대조했다. 동일한 테이블을 역순으로 넘겨도 PlantUML이 같은 결과를 내는지 확인했다. 카탈로그 쿼리는 문자열로 검사했다.

원본 16건이 통과했다. 결함 변형 16개 중 보강 전 일부 단언을 통과한 7개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 11건 · 좋음 5건**이다. [ERD 생성기 실행 기록](artifacts/verification/tc-verdict/2026-12-04_erd-generator/runs.json)

### 12.83 2026-12-04 모바일 화면 15건

[s22 모바일 화면](tests/handler/s22.mobile-ui-logic.test.js)은 임계값에 도달한 센서 다섯 종류의 경고를 각각 확인했다. 숙소 목록은 두 비교 대상이 모두 보이는지 먼저 확인하고, 선택된 숙소가 없을 때 긴급 상태 세 가지와 정상 상태의 행 테두리를 각각 대조했다.

원본 15건이 통과했다. 결함 변형 10개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 9건 · 좋음 6건**이다. [모바일 화면 실행 기록](artifacts/verification/tc-verdict/2026-12-04_mobile-ui/runs.json)

### 12.84 2026-12-04 검증 결과 보고 12건

[s162 검증 결과 보고](tests/handler/s162.verification-report.test.js)는 네 가지 출력 설정에서 실제 실패 1건을 읽는지 확인했다. 요약의 네트워크 상태와 가장 최근 운영 HA 결과의 파일 경로도 검사했다.

원본 12건이 통과했다. 결함 변형 9개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건 · 좋음 2건**이다. [검증 결과 보고 실행 기록](artifacts/verification/tc-verdict/2026-12-04_verification-report/runs.json)

### 12.85 2026-12-04 주간·월간 인사이트 회귀 12건

[s67 주간·월간 인사이트](tests/unit/s67.review-fixes.test.js)는 상세 화면이 받는 제목과 조회 실패 때 출력되는 메시지를 실행으로 확인했다. 이벤트 조회를 멈춰 둔 동안 같은 기간의 청소 집계가 시작되는지 확인하고, 청소 집계가 실패해도 이벤트에서 계산한 반복 인사이트가 응답에 남는지 검증했다.

원본 12건이 통과했다. 결함 변형 12개 중 보강 전 일부 단언을 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건 · 좋음 2건**이다. [인사이트 회귀 실행 기록](artifacts/verification/tc-verdict/2026-12-04_insight-fixes/runs.json)

### 12.86 2026-12-04 숙소 설정 조회와 이전 15건

[s68 숙소 설정 조회와 이전](tests/handler/s68.property-cloud-fallback.test.js)은 DB에 연결하지 못했을 때의 요청 목록, 설정 이전과 워처 갱신의 순서, 동기화 뒤 표시되는 예약의 입퇴실 시각을 확인했다. 점검 제외는 기기를 두 개 등록하고 선택한 기기만 정확한 시각까지 적용되는지 검증했다.

원본 15건이 통과했다. 결함 변형 15개 중 보강 전 일부 단언을 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건 · 좋음 5건**이다. [숙소 설정 조회와 이전 실행 기록](artifacts/verification/tc-verdict/2026-12-04_property-cloud/runs.json)

### 12.87 2026-12-04 담당자 앱 흐름 22건

[s31 담당자 앱](tests/handler/s31.worker-app-flow.test.js)은 거절 토큰의 인코딩과 요청 방식, 알림 권한 거절 시 로컬 저장 0건, 백그라운드와 활성 상태의 요청 갱신 차이를 확인했다. 거절 완료 뒤 닫기 동작과 응답 또는 연결 오류 뒤 다시 거절할 수 있는 상태도 검사했다.

원본 22건이 통과했다. 결함 변형 21개 중 보강 전 일부 단언을 통과한 6개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 15건 · 좋음 7건**이다. [담당자 앱 실행 기록](artifacts/verification/tc-verdict/2026-12-04_worker-app-flow/runs.json)

### 12.88 2026-12-04 최초 청소 발송 SQL 33건

[s109 최초 청소 발송](tests/integration/s109.cleaning-initial-delivery.test.js)은 동시 요청 뒤 저장된 시도 횟수와 발송 결과, 취소나 일정 변경 뒤의 접수 시각과 실패 사유, 예전 요청 행의 보존을 확인했다. 앱이 삭제된 담당자의 푸시 상태 변경과 대체 발송 없이 건너뛴 결과도 PGlite와 대역 발송 기록에서 대조했다.

파일의 원본 41건이 통과했다. 이번에 검토한 33건의 결함 변형 31개 중 보강 전 일부 단언을 통과한 9개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 29건 · 좋음 4건**이다. [최초 청소 발송 SQL 실행 기록](artifacts/verification/tc-verdict/2026-12-04_initial-delivery/runs.json)

### 12.89 2026-12-04 아침·저녁 정기 작업 18건

[s34 정기 작업](tests/handler/s34.cron-tick.test.js)은 한국 날짜가 UTC 날짜와 다른 시각을 고정해 일일 결산 범위와 알림 수치를 확인했다. 아침 작업은 Gmail과 Calendar 구독을 각각 점검하는지, 매월 15일 청소 일정 생성이 후속 발송보다 먼저 실행되는지 확인했다.

원본 18건이 통과했다. 결함 변형 16개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 12건 · 좋음 6건**이다. [정기 작업 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cron-tick/runs.json)

### 12.90 2026-12-04 청소 토큰·전화번호·일정 시각 19건

[s12 청소 토큰과 전화번호](tests/handler/s12.cleaning-token-phone.test.js)는 복제한 함수 대신 실제 알림 생성 함수와 전화번호 변환 함수를 실행한다. 알림은 대역 저장소에서 반환 형식과 1,000건의 고유성을 확인했다. iCal 퇴실 시각은 한국 자정과 전날 UTC의 경계에서 검증했다.

원본 19건이 통과했다. 결함 변형 14개 중 보강 전 일부 단언을 통과한 11개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건 · 좋음 9건**이다. [토큰·전화번호·일정 시각 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cleaning-token-phone/runs.json)

### 12.91 2026-12-04 Gmail 알림과 구독 35건

[s36 Gmail 알림과 구독](tests/handler/s36.cleaning-integration.test.js)은 메일 본문을 한 번만 읽는지, 늦거나 중복된 알림에서 Gmail 요청과 기록 갱신이 없는지 확인했다. 시작점을 잃은 경우의 Gmail 조회 순서, 잠금 경합 때의 응답과 저장 옵션, 구독 응답의 만료 시각도 대조했다.

원본 35건이 통과했다. 결함 변형 28개 중 보강 전 일부 단언을 통과한 8개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 25건 · 좋음 10건**이다. [Gmail 알림과 구독 실행 기록](artifacts/verification/tc-verdict/2026-12-04_gmail-integration/runs.json)

### 12.92 2026-12-04 시험 목록 검사 14건

[s163 시험 목록](tests/unit/s163.tc-registry.test.js)은 운영에 닿는 항목별 실행 단계·읽기 및 쓰기 방식·DB 설정, 하위 smoke 시험의 실행기와 수집 여부, 요약의 네 분류별 건수를 확인했다. 실연동 허락 값에 대한 목록 검사는 정적 근거를 확인한다.

원본 14건이 통과했다. 결함 변형 14개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 9건 · 좋음 5건**이다. [시험 목록 검사 실행 기록](artifacts/verification/tc-verdict/2026-12-04_tc-registry/runs.json)

### 12.93 2026-12-04 테스트 저장 경로 격리 18건

[s50 저장 경로 격리](tests/handler/s50.test-data-isolation.test.js)는 임시 경로의 실제 위치와 저장된 객실 상태·숙소 설정 값을 확인했다. 별도 프로세스에는 임시 저장 폴더만 넘겼다. 소스 점검은 구문 트리에서 격리 도우미를 실제로 가져오는지 확인한다.

원본 18건이 통과했다. 결함 변형 18개 중 보강 전 일부 단언을 통과한 15개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 2건 · 좋음 16건**이다. [저장 경로 격리 실행 기록](artifacts/verification/tc-verdict/2026-12-04_data-isolation/runs.json)

### 12.94 2026-12-04 운영자 인증 43건

[s76 운영자 인증](tests/handler/s76.operator-auth.test.js)은 서명키 길이, 쿠키 속성, 익명·만료 세션의 거절 응답과 DB 호출 여부, 계정별 로그인 시도 제한의 시간 경계를 확인했다. 운영자 관리 경로의 rewrite는 대상 경로와 전달되는 ID를 함께 대조했다.

파일의 원본 58건이 통과했다. 이번에 검토한 43건의 결함 변형 36개 중 보강 전 일부 단언을 통과한 11개는 보강 후 대상 단언에서 모두 실패했다. 거절 시험은 거절을 유지하는 변형으로 응답 형태를 확인했다. 등급은 **매우 좋음 30건 · 좋음 13건**이다. [운영자 인증 실행 기록](artifacts/verification/tc-verdict/2026-12-04_operator-auth/runs.json)

### 12.95 2026-12-04 청소 API 경로 연결 19건

[s32 청소 API 경로](tests/handler/s32.cleaning-api-routing.test.js)는 URL과 쿼리의 ID가 다를 때 요청에 지정된 담당자만 비활성화하는 SQL과 성공 응답을 확인했다. 예약 주소가 비어 있는 설정 행은 오류 페이지를 반환하는지 확인했다.

원본 19건이 통과했다. 결함 변형 9개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 11건 · 좋음 8건**이다. [청소 API 경로 실행 기록](artifacts/verification/tc-verdict/2026-12-04_cleaning-api-routing/runs.json)

### 12.96 2026-12-04 담당자 토큰 복구 22건

[s110 담당자 토큰 복구](tests/handler/s110.worker-token-recovery.test.js)는 갱신 실패 뒤 저장되는 이전·신규 토큰과 계정 ID를 대조했다. 9,999ms에는 요청이 유지되고 10,000ms에 중단되는지 확인했다. 서버 DB 롤백은 마지막 SQL과 연결 반환 사유까지 확인했다.

원본 22건이 통과했다. 결함 변형 16개 중 보강 전 일부 단언을 통과한 10개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 15건 · 좋음 7건**이다. [담당자 토큰 복구 실행 기록](artifacts/verification/tc-verdict/2026-12-04_token-recovery/runs.json)

### 12.97 2026-12-04 데이터 프로필과 데모 무결성 17건

[s70 데이터 프로필](tests/handler/s70.data-profile-integrity.test.js)은 데모 숙소 ID와 외부 연동 필드, 청소 상세 목록과 집계, 캘린더 날짜별 분류를 대조했다. 현재 주·월의 DB 조회는 한국 기준 시작 시각부터 고정된 현재 시각까지 정확히 전달되는지 확인했다.

원본 17건이 통과했다. 결함 변형 15개 중 보강 전 일부 단언을 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 11건 · 좋음 6건**이다. [데이터 프로필 실행 기록](artifacts/verification/tc-verdict/2026-12-04_data-profile/runs.json)

### 12.98 2026-12-04 화면 표시 기준 15건

[s145 화면 표시 기준](tests/unit/s145.screen-criteria-fixes.test.js)은 0~100점의 안심지수 단계와 요약 문장을 독립 기대값으로 확인했다. 레포트 카드의 세 단계와 미집계 상태의 배경색, 데모 절차 점검 안내 줄은 실제 컴포넌트를 그려 대조했다. 목록에서 상세로 넘기는 날짜 경로는 소스에서 확인했다.

원본 15건이 통과했다. 결함 변형 14개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 4건 · 좋음 11건**이다. [화면 표시 기준 실행 기록](artifacts/verification/tc-verdict/2026-12-04_screen-criteria/runs.json)

### 12.99 2026-12-04 담당자 승인 15건

[s35 담당자 승인](tests/handler/s35.worker-approval.test.js)은 이름별로 상태·앱 표시·가능한 버튼이 같은 행에 있는지 확인했다. 비활성화는 대상 ID와 PATCH 본문, 목록 재조회 순서를 대조했다. 없는 담당자를 수정할 때는 404와 SQL 파라미터를 확인했다.

원본 15건이 통과했다. 결함 변형 13개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 9건 · 좋음 6건**이다. [담당자 승인 실행 기록](artifacts/verification/tc-verdict/2026-12-04_worker-approval/runs.json)

### 12.100 2026-12-04 격리·실연동 실행 분류 15건

[s128 실행 분류](tests/handler/s128.test-runner-classification.test.js)는 건너뛴 각 시험의 사유, 대역 서비스 요청의 대상과 횟수, 캐시 정리 실패 때의 종료 결과를 확인했다. 운영 DB와 Google 진단을 불러오는 자식 프로세스는 임시 작업 폴더에서 실행해 프로젝트의 로컬 환경 파일을 읽지 않도록 했다.

원본 15건이 통과했다. 결함 변형 15개 중 보강 전 일부 단언을 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 11건 · 좋음 4건**이다. [실행 분류 실행 기록](artifacts/verification/tc-verdict/2026-12-04_test-runner/runs.json)

### 12.101 2026-12-04 시험 상태 복원 장치 12건

[s165 시험 상태 복원](tests/handler/s165.isolation-guard.test.js)은 남은 환경변수와 fetch 변경을 실제로 남긴 시험에 각각 한 번만 보고하는지 확인했다. 원복 콜백 실행 중의 값과 임시 fetch의 반환값도 대조했다.

원본 12건이 통과했다. 결함 변형 11개 중 보강 전 일부 단언을 통과한 2개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건 · 좋음 2건**이다. [시험 상태 복원 실행 기록](artifacts/verification/tc-verdict/2026-12-04_isolation-guard/runs.json)

### 12.102 2026-12-04 지표 색상·레포트 기간·인사이트 상세 29건

[s41 지표 색상](tests/unit/s41.eventmatrix-fixes.test.js)은 70%·90% 경계의 글자색과 배경색을 각각 확인한다. [s58 기간 표시](tests/unit/s58.period-highlight.test.js)는 한국 시간 자정을 고정값으로 두고 일·주 구간의 위치와 양쪽 창 경계를 대조한다. [s64 인사이트 상세](tests/unit/s64.insight-drilldown.test.js)는 유형별 안내와 지표별 점검 항목이 모두 표시되는지, 주간 비교에 주간 레이블이 쓰이는지 확인한다.

원본 29건이 통과했다. 결함 변형 25개 중 보강 전 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 26건 · 좋음 3건**이다. [레포트 표시 실행 기록](artifacts/verification/tc-verdict/2026-12-04_report-details/runs.json)

### 12.103 2026-12-04 청소 관리자 경로와 숙소 이름 22건

[s30 관리자 경로](tests/handler/s30.cleaning-admin-routes.test.js)는 월별 블로커 조회에 전달되는 숙소와 날짜를 대조한다. 유효하지 않은 월의 대체값은 UTC와 한국 시간의 월이 다른 경계에서 확인했다. [s69 숙소 이름](tests/handler/s69.property-identity-integrity.test.js)은 자기 자신을 중복 조회에서 제외한 다음 저장 행을 반환하는지, 숙소 화면에서 이름을 유지하면서 편집한 청소 시간을 보내는지 확인한다.

원본 22건이 통과했다. 결함 변형 19개 중 보강 전 일부 단언을 통과한 3개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 19건 · 좋음 3건**이다. [관리자 경로 실행 기록](artifacts/verification/tc-verdict/2026-12-04_admin-properties/runs.json)

### 12.104 2026-12-04 소음·빈방 에너지·기기 오프라인 감지기 23건

[s153 소음](tests/handler/s153.rf25-noise-detector.test.js), [s154 빈방 에너지](tests/handler/s154.rf25-vacant-energy-detector.test.js), [s155 기기 오프라인](tests/handler/s155.rf25-device-offline-detector.test.js)의 감지 경계와 해결 대기 시간을 확인했다. 빈방 장치 재발은 원래 장치 목록과 시각을, 기기 오프라인은 확인 시 유지하는 정상 시작 시각과 기기별 전송 시각을 각각 대조한다. 중복 신호는 저장된 이벤트 ID로 알림을 한 번 호출하는지도 확인했다.

원본 23건이 통과했다. 결함 변형 23개 중 보강 전 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 23건**이다. [감지기 실행 기록](artifacts/verification/tc-verdict/2026-12-04_anomaly-detectors/runs.json)

### 12.105 2026-12-04 월말 정산과 예약 가져오기 14건

[s08 정산 날짜](tests/unit/s08.monthstart.test.js)는 인수 없이 실행할 때의 월 경계와 연도 경계를 고정 시계로 확인했다. 날짜를 직접 지정한 시험은 서울과 로스앤젤레스 시간대에서 각각 실행했다. [s115 예약 가져오기](tests/handler/s115.daily-reservation-sync.test.js)는 이미 사라진 캘린더 이벤트의 410 응답도 성공으로 처리하는지, 정확한 캘린더에 삭제 요청을 보내는지, 지정 숙소와 전체 가져오기의 응답을 구분하는지 확인한다.

원본 14건이 통과했다. 결함 변형 13개 중 보강 전 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 13건 · 좋음 1건**이다. [정산·예약 실행 기록](artifacts/verification/tc-verdict/2026-12-04_monthly-sync/runs.json)

### 12.106 2026-12-04 통합 시험 격리와 데모 데이터 저장 16건

[s120 통합 시험 격리](tests/handler/s120.integration-isolation.test.js)의 자식 프로세스는 필요한 시험 환경변수와 예제 설정만 읽는다. HA 실행 여부를 나눠 확인하면서 가짜 HTTP가 받은 요청 주소와 횟수를 대조했다. [s121 데모 데이터 저장](tests/handler/s121.simulated-seed-transaction.test.js)은 같은 연결에서 네 테이블에 쓰는지와 충돌 조회에서 숙소 ID와 이름을 각각 전달하는지 확인한다.

원본 16건이 통과했다. 결함 변형 13개 중 보강 전 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 15건 · 좋음 1건**이다. [격리·데모 저장 실행 기록](artifacts/verification/tc-verdict/2026-12-04_seed-isolation/runs.json)

### 12.107 2026-12-04 청소 API 데모 응답 9건

[s127 청소 API 데모 응답](tests/handler/s127.cleaning-demo-contract.test.js)은 운영 프로필의 대역 DB에서 가져온 건수를 응답값과 대조한다. 잘못된 기간의 전체 응답과 데모 경로별 예상 HTTP 상태를 고정해, 공유 함수가 같은 잘못된 값을 반환해도 검출할 수 있다.

원본 9건이 통과했다. 결함 변형 7개 중 보강 전 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 8건 · 좋음 1건**이다. [데모 응답 실행 기록](artifacts/verification/tc-verdict/2026-12-04_demo-cleaning/runs.json)

### 12.108 2026-12-04 캘린더 배정 복구와 전달 응답 15건

[s87 배정 복구](tests/handler/s87.ical-sync-assignment-repair.test.js)는 API가 복구 실패를 지정 숙소의 응답에 남기는지, 대시보드가 같은 숙소 워처로 예약을 전달하는지, 성공 시각이 정확한지 확인한다. [s108 전달 응답](tests/handler/s108.cleaning-delivery-results.test.js)은 문자와 푸시의 오류를 구분하고, 대체 문자 수신자·본문과 트랜잭션 원복 순서를 대조했다. 정기·수동 후속 작업이 전달 이력을 복구한 뒤 만료를 판단하는지도 확인했다.

원본 21건이 통과했다. 6건은 앞서 평가했고 이번에 15건을 추가했다. 결함 변형 14개 중 보강 전 통과한 10개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 14건 · 좋음 1건**이다. [복구·전달 실행 기록](artifacts/verification/tc-verdict/2026-12-04_repair-delivery/runs.json)

### 12.109 2026-12-04 숙소 이름 제약과 캘린더 배정 SQL 19건

[s69 숙소 이름 제약](tests/integration/s69.property-name-unique-sql.test.js)은 두 설치 경로에서 이름 충돌을 거절하는지 확인하고, 자기 이름을 유지해 다시 저장했을 때 SQL로 체크아웃 시각을 다시 읽는다. [s89 캘린더 배정](tests/integration/s89.calendar-cleaning-times.test.js)은 숙소와 담당자 조회도 격리 DB에서 실행한다. 자동 알림과 수동 스캔에서 저장된 배정과 시작·종료 시각을 확인했다.

원본 19건이 통과했다. 결함 변형 15개 중 보강 전 자동 알림·수동 스캔 모두 통과한 종료 시각 변형은 보강 후 두 경로의 대상 단언에서 실패했다. 등급은 **매우 좋음 18건 · 좋음 1건**이다. [이름·배정 SQL 실행 기록](artifacts/verification/tc-verdict/2026-12-04_calendar-property-sql/runs.json)

### 12.110 2026-12-04 계정 범위와 비밀값 거절 응답 21건

[s77 운영자 계정](tests/handler/s77.operator-accounts.test.js)은 미등록 계정의 더미 비밀번호 검증을 경과 시간 대신 실제 scrypt 호출로 확인한다. 첫 조회와 이후 조회에서 더미 해시를 재사용하는지도 대조했다. [s129 비밀값 비교](tests/handler/s129.secret-compare.test.js)는 거절 상태뿐 아니라 응답 본문과 DB·외부 호출이 없는지도 확인한다.

원본 21건이 통과했다. 결함 변형 20개 중 보강 전 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 19건 · 좋음 2건**이다. [계정·거절 응답 실행 기록](artifacts/verification/tc-verdict/2026-12-04_credential-contracts/runs.json)

### 12.111 2026-12-04 달력 이동과 레포트 네비게이터 19건

[s56 달력 이동](tests/contract/s56.calendar-day-navigation.test.js)은 퇴실과 대응하지 않는 청소를 분리해 표시하는지, 팝업에서 클릭한 숙소와 날짜를 전달하는지, 달력에서 받은 체류 목록을 사용하는지 확인한다. [s59 상세 기간 표시](tests/unit/s59.detail-period-highlight.test.js)는 한국 시간 기준으로 실제 렌더링된 지난날의 하이라이트 위치와 색을 대조한다. [s60 목록 네비게이터](tests/handler/s60.list-nav-above-report.test.js)와 [s61 월간 네비게이터](tests/handler/s61.monthly-nav-style-reorder.test.js)는 표시 순서와 버튼이 실제로 전달하는 기간을 확인한다.

원본 19건이 통과했다. 결함 변형 18개 중 보강 전 통과한 7개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 15건 · 좋음 4건**이다. [달력·네비게이터 실행 기록](artifacts/verification/tc-verdict/2026-12-04_calendar-nav/runs.json)

### 12.112 2026-12-04 브라우저 동작 10건

[화면 스모크 시험](tests/browser/smoke/app.smoke.spec.js)은 재등록 전 Gmail 구독 상태와 약관 페이지 제목을 확인하도록 보강했다. [대시보드 시나리오](tests/browser/e2e/s40.dashboard.spec.js)는 미배정 배지의 건수를 확인한 뒤 상세로 이동한다. 가짜 API와 데모 서버에서 10건을 실행했고, 10개 결함 변형은 모두 대상 브라우저 단언에서 실패했다. Gmail 초기 표시와 약관 제목 변형 2개는 보강 전 통과했다.

등급은 **매우 좋음 9건 · 좋음 1건**이다. [브라우저 실행 기록](artifacts/verification/tc-verdict/2026-12-04_browser-review/runs.json)

### 12.113 2026-12-04 워처 재연결·예약 전환 10건

[s20 워처](tests/handler/s20.occupancy-watcher.test.js)는 재연결에 쓰는 센서 ID, 새 소켓의 구독 메시지, 독립 처리 두 번의 센서 관측값을 각각 대조한다. 예약을 제거할 때 취소 이력을 한 번 추가하는지, 처음부터 예약이 없을 때는 이력이 유지되는지 확인한다. WebSocket과 HTTP에는 시험 주소를 사용하고 설정은 예제에서 읽는다.

원본 15건이 통과했다. 5건은 앞서 평가했고 이번에 10건을 추가했다. 결함 변형 10개 중 보강 전 통과한 4개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 10건**이다. [워처 실행 기록](artifacts/verification/tc-verdict/2026-12-04_watcher-cycles/runs.json)

### 12.114 2026-12-04 iCal 날짜와 타임라인 경계 17건

[s13 예약 타임라인](tests/unit/s13.calendar-sync.test.js)은 입실 준비 시작 직전·시작 시각·최적화 완료 경계에서의 상태와 실제 구간 시작을 대조한다. [s84 시간대 변환](tests/unit/s84.ical-kst-timezone.test.js)은 한국 시간 자정 체크인과 이른 체크아웃이 UTC의 전날로 넘어가는지 확인한다. [s29 체크아웃 목록](tests/unit/s29.future-checkouts.test.js)은 기존 파서의 UTC 날짜 경계와 중복 UID 처리를 확인했다. 이 파서를 호출하는 제품 코드는 찾지 못했다. 현재 예약 가져오기는 s115에서 다룬다.

원본 17건이 통과했다. 결함 변형 16개 중 보강 전 통과한 8개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 11건 · 좋음 6건**이다. [iCal 날짜 실행 기록](artifacts/verification/tc-verdict/2026-12-04_ical-date-contracts/runs.json)

### 12.115 2026-12-04 이상 정책과 온습도 신호 15건

[s147 이상 정책](tests/unit/s147.rf25-anomaly-policy.test.js)은 분 단위에 소수값을 거절하고, 숙소의 다른 유형에 재정의가 있어도 현재 유형에 적용된 마스터 정책 버전과 시각을 유지하는지 확인한다. [s156 온습도 신호](tests/unit/s156.rf25-guest-complaint-sensor.test.js)는 발생 직전·정확한 발생 시각, 관측이 끊긴 뒤 다시 잡는 안정화 시작, 이벤트 수신이 저장소에 넘긴 시각을 대조한다. [s149 사건 열쇠](tests/handler/s149.rf25-anomaly-recording.test.js)와 [s152 미배정 알림](tests/handler/s152.rf25-cleaning-unassigned-detector.test.js)도 검토했다.

원본 15건이 통과했다. 결함 변형 15개 중 보강 전 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 15건**이다. [이상 정책 실행 기록](artifacts/verification/tc-verdict/2026-12-04_anomaly-policy/runs.json)

### 12.116 2026-12-04 이상 기록과 예약 신원 SQL 22건

[s148 예약 신원](tests/integration/s148.rf25-reservation-identity-sql.test.js)은 동시에 들어온 저장 응답의 의무 ID를 실제 활성 행과 대조한다. [s149 이상 이력](tests/integration/s149.rf25-anomaly-recording-sql.test.js)과 [s150 정책 설정](tests/integration/s150.rf25-policy-settings-sql.test.js)은 미래 정책이 이미 발생한 사건을 바꾸지 않는지, 지정 시각으로 정책을 다시 읽을 수 있는지, 개입의 주체와 세부 내용이 함께 저장되는지 확인한다. [s156 게스트 불만](tests/integration/s156.rf25-guest-complaint-sensor-sql.test.js)은 동일 메일을 다시 처리할 때 사건 알림을 반복하지 않는지 확인한다.

격리 DB에서 원본 22건이 통과했다. 결함 변형 22개 중 보강 전 통과한 5개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 22건**이다. [이상 기록 SQL 실행 기록](artifacts/verification/tc-verdict/2026-12-04_anomaly-history-sql/runs.json)

### 12.117 2026-12-04 숙소 이름과 데모·모바일 표시 20건

[s53 숙소 이름](tests/unit/s53.property-name-display.test.js)은 목록에 빈 행이 있거나 목록을 받지 못했을 때도 표시할 이름을 확인한다. [s56 데모 청소 통계](tests/unit/s56.demo-cleaning-stats.test.js)는 조회 범위를 좁혀도 같은 퇴실의 배정 상태가 유지되는지, 월 범위에 들어온 퇴실이 모두 한 번씩 나오는지 확인한다. [s66 모바일 표](tests/handler/s66.mobile-report-layout.test.js)는 헤더와 줄의 간격을, [s146 데모 청소 화면](tests/handler/s146.demo-tab-notice.test.js)은 안내 줄의 개수와 일반 화면의 추가 버튼을 실제 렌더링에서 대조한다.

원본 20건이 통과했다. 결함 변형 19개 중 보강 전 통과한 8개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 18건 · 좋음 2건**이다. [숙소·데모 표시 실행 기록](artifacts/verification/tc-verdict/2026-12-04_report-display/runs.json)

### 12.118 2026-12-04 숙소 상세 갱신과 상태 집계 16건

[s23 상태 집계](tests/handler/s23.stats-service.test.js)는 빈 응답의 전체 항목과 실시간 응답의 형태를 확인하고, 이벤트·청소 일정 집계에 같은 기간과 숙소가 전달되는지 대조한다. [s81 상세 갱신](tests/handler/s81.detail-view-refresh.test.js)은 상세 진입 시 캐시를 사용하지 않는 요청과 자동 동기화의 숙소 ID를 확인한다. [s82 청소 상태 API](tests/handler/s82.property-cleaning-status-match.test.js)와 [s82 청소 상태 SQL](tests/integration/s82.property-cleaning-status-sql.test.js)은 한국 날짜로 매칭한 예약의 퇴실과 실제 청소 시작 시각을 각각 대조했다.

원본 22건이 통과했다. 6건은 앞서 평가했고 이번에 16건을 추가했다. 결함 변형 16개 중 보강 전 통과한 8개는 보강 후 대상 단언에서 모두 실패했다. 등급은 **매우 좋음 13건 · 좋음 3건**이다. [숙소 상태 실행 기록](artifacts/verification/tc-verdict/2026-12-04_property-status/runs.json)

### 12.119 2026-12-04 예약 재확인과 청소 칸 SQL 15건

[s113 사라진 예약](tests/integration/s113.vanished-reservations-sql.test.js)은 번호 재발행, 실제 취소, 피드 복구를 각각 격리 DB에서 구분한다. [s115 예약 변경](tests/integration/s115.reservation-changes-sql.test.js)은 빈 피드에서 오류 없이 종료하고, 취소 정리나 운영자 알림이 실패해도 신규 예약의 정확한 번호로 청소 일정이 생기는지 확인한다. [s158 청소 칸](tests/integration/s158.cleaning-day-slots-sql.test.js)은 한국 날짜를 고정하고 월간 배치가 확보해야 하는 12개월 전체 범위와 퇴실 예외를 대조한다.

원본 40건이 통과했다. 앞서 평가한 25건을 제외하고 15건을 추가했다. 결함 변형 14개 중 보강 전 통과한 2개는 보강 후 대상 단언에서 실패했다. 등급은 **매우 좋음 15건**이다. [예약 재확인 실행 기록](artifacts/verification/tc-verdict/2026-12-04_booking-reconcile-sql/runs.json)

### 12.120 2026-12-04 데이터 출처·스키마·시드 SQL 17건

[s71 스키마](tests/integration/s71.real-only-sql.test.js)는 신규 설치 순서를 바꿔도 외래 키가 생기고 월간 배치가 실제 행을 선택하는지 확인한다. [s74 마이그레이션](tests/integration/s74.property-rename-migrations.test.js)은 숙소 이름 변경이 기존 이력과 권한에 전파되는지, 기존 고아 이력은 보존하면서 새 고아 이력이 거절되는지 확인한다. [s121 시드](tests/integration/s121.simulated-seed-transaction.test.js)는 가상 청소 일정의 예약 번호와 원본 참조를 저장된 예약과 직접 대조한다. [s127 데모 계약](tests/integration/s127.cleaning-demo-contract-sql.test.js)은 숙소를 하나로 제한했을 때 실제 SQL의 전체 상태별 집계도 고정한다.

원본 18건이 통과했다. 이전 평가 1건을 제외하고 17건을 추가했다. 결함 변형 16개 중 보강 전 통과한 2개는 보강 후 실패했다. 시드 시험의 부모 케이스는 격리 DB 준비를 검증해 **좋음**, 나머지 16건은 **매우 좋음**이다. [스키마·시드 실행 기록](artifacts/verification/tc-verdict/2026-12-04_schema-seed-sql/runs.json)

### 12.121 2026-12-04 HA·iCal 프록시와 설정 15건

[s09 설정](tests/unit/s09.private-config.test.js)과 [s10 HA 핸들러](tests/handler/s10.ha-api-handlers.test.js)는 예시 파일과 가짜 설정을 사용한다. s09는 환경값이 비었을 때 예시 파일의 HA 설정을 그대로 유지하는지 확인한다. s10은 서비스 요청의 메서드, 전체 본문, 인증 헤더와 경로 미일치 시 호출 0건을 대조한다. [s12 iCal 핸들러](tests/handler/s12.ical-api-handlers.test.js)는 응답 본문 전체와 호출 1건을 확인한다. [s132 iCal 중계](tests/handler/s132.v1-ical-relay.test.js)와 [s36 문자 게이트웨이](tests/handler/s36.sms-gateway-headers.test.js)는 동일 출처 요청과 가짜 게이트웨이 요청 규약을 각각 검증한다.

원본 16건이 통과했다. 앞서 평가한 문자 발송 경로 1건을 제외하고 15건을 추가했다. HA는 보강 전후에 같은 가짜 주소와 토큰을 사용했다. 결함 변형 15개 중 보강 전 통과한 2개는 보강 후 실패했다. 등급은 **매우 좋음 15건**이다. [프록시·설정 실행 기록](artifacts/verification/tc-verdict/2026-12-04_proxy-fixtures/runs.json)

### 12.122 2026-12-04 데이터 경계·시험 기반·워처 클라이언트 30건

[s71 데이터 출처](tests/handler/s71.source-aware-data-contract.test.js)와 [s73 Pi 데이터 경계](tests/handler/s73.data-source-unification.test.js)는 실제 출처의 발송 객체, 정기 작업 시간 조건, 공유키가 없을 때의 거절 응답과 저장 파일을 확인한다. [s123 단위 시험 차단](tests/handler/s123.no-production-network.test.js)과 [s161 통합 시험 차단](tests/handler/s161.integration-network-guard.test.js)은 차단된 요청의 응답 코드와 종료 상태를 하위 프로세스에서 확인한다.

[s100 공유 실행 환경](tests/unit/s100.shared-runtime.test.js)은 로컬 Vite 중계에서 쓰기 요청의 본문과 상류 응답의 상태 코드를 대조한다. [s102 워처 클라이언트](tests/unit/s102.monitoring-client.test.js)는 워처가 반환한 상태, 오류 메시지, 가상 숙소의 호출 횟수를 확인한다. [s86 담당자 매칭](tests/unit/s86.calendar-assignment-matching.test.js)은 등록된 주최자도 후보에서 빠지고 후보 순서가 유지되는지 확인한다. [s164 추적 지도](tests/unit/s164.trace-tests.test.js)는 현재 문서의 계산 결과와 경로·하위 기능·기반 시험 행의 개별 규칙을 대조한다.

원본 30건이 통과했다. 결함 변형 30개 중 보강 전 통과한 11개는 보강 후 해당 단언에서 실패했다. 명령 구조 2건, 정기 작업의 SQL 구조 2건, 추적 지도 동기화 1건은 **좋음**, 나머지 25건은 **매우 좋음**이다. [마지막 30건 실행 기록](artifacts/verification/tc-verdict/2026-12-04_final-contracts/runs.json)

등록된 검증 목록 **3,729건**과 별도로 판정을 확인한 수동 IT-002 1건을 합쳐 **3,730건(매우 좋음 2,412건 · 좋음 1,318건)**을 검토했다. 목록의 미검토는 **0건**이다. [케이스별 판정 목록](artifacts/verification/tc-verdict/case-inventory/inventory.json)

2026-12-04 최종 전체 격리 검증에서 단위·기능 3,497건, 통합 214건, 브라우저 17건으로 총 **3,728건이 통과하고 실패는 0건**이었다. 별도 실연동 대상인 HA E2E-003은 2026-12-03 09:11 KST의 통과 기록을 확인했다. [전체 검증 기록](artifacts/verification/history/2026-12-04_21-26-35_full/summary.md)

<a id="tc-cleanup-review"></a>

## 13. 현재 TC 중복·폐기 후보

2026-12-03 정리 전에 시험 파일 207개에서 `test`·`it` 콜백 선언 3,241개를 구문 트리로 비교했다. 반복문에서 만드는 시험은 콜백 한 개로 셌다. 본문이 동일한 한 쌍은 실행에서 서로 다른 결함을 잡았다. 호출자·입력·관측값까지 읽어 미사용 코드, 부분 중복, 대체 근거가 있는 약한 판정을 추가로 찾았다.

| 우선순위 | 대상 | 제안 | 근거와 확인할 범위 |
| --- | --- | --- | --- |
| 1 | [s45 레포트 범위 감사](tests/handler/s45.report-scope-audit.test.js) · 현재 레포트의 이상 건수 비교 1건 | **삭제 완료** | 체류 중 에너지 낭비를 공용 판정 집합에서 빼면 이전 s45는 통과하고, 기대 건수를 고정한 [s20 KPI](tests/unit/s20.kpi-calculation.test.js)와 [s39 미래 레포트](tests/unit/s39.future-report.test.js)는 실패한다. 현재 KPI와 미래 레포트 중 한쪽 경로에서만 누락되는 결함도 각각의 시험이 잡았다. |
| 2 | s06 HA WebSocket 9건, s07 HA 센서 6건 | **삭제 완료** | 앱·API·워처·배포 스크립트의 로드 경로에 두 구형 클라이언트가 없고, 프로젝트는 비공개 패키지이며 공개 진입점 선언이 없다. 현재 워처 연결·처리는 [s20 워처](tests/handler/s20.occupancy-watcher.test.js)와 [운영 E2E-003](tests/browser/e2e/s40.dashboard.spec.js)이 확인한다. |
| 3 | [s76 운영자 인증](tests/handler/s76.operator-auth.test.js) · Pi 이벤트 쓰기 1건과 [s107 이벤트 수신 인증](tests/handler/s107.event-ingestion-auth.test.js)의 `/write` | **통합 완료** | s107이 URL 기반 진입과 Vercel의 `req.query.slug` 기반 진입을 모두 검사한다. 실제 핸들러에서 키 누락 `401`, 유효한 키로 보낸 빈 입력 `400`, SQL 0건을 확인한다. |
| 4 | [s76 AuthGate 소스 검사](tests/handler/s76.operator-auth.test.js)와 [브라우저 SMOKE-003](tests/browser/smoke/app.smoke.spec.js) | **부분 통합 완료** | 세션 만료 후 관리자 재로그인, 이전 창 닫힘, 자동·수동 iCal 동기화를 브라우저에서 검사한다. s76에는 권한 확인 실패·명시적 로그아웃·쿠키 정책·레이아웃 단언을 둔다. |
| — | [s39 미래 레포트](tests/unit/s39.future-report.test.js) 34건 | **보류** | 기기 준비 판정 20건은 복귀 가능성이 레포트 설계 문서 13-3절에 남은 [D-019 보류 기능](docs/report-architecture.md)이다. 체류 중 이상 감지 14건의 제품 호출자는 찾지 못했고, s45의 비교에서는 이 함수 참조가 제거됐다. 기능 유지 결정을 확인한다. |
| — | [s18 기기 동작](tests/unit/s18.state-actions.test.js) · `AC_MAIN OFF 포함` 2건 | **유지** | 본문은 같고 각 케이스가 읽는 배치가 다르다. 청소 또는 공실에서만 에어컨 명령을 바꾸면 해당 상태의 시험 1건만 실패했다. |

정리 판단은 충실도 등급과 함께 기록한다. 같은 계약과 실패 원인을 남길 시험이 모두 잡는 경우에 통합한다. 공식적으로 종료된 기능, 제품 호출자가 없는 코드, 대체 응답만 검사하는 시험은 유지 의도와 고유 관측값을 확인한 뒤 삭제를 제안한다. 권한·날짜 경계, SQL·브라우저·실연동처럼 서로 다른 실패 원인을 가려내는 케이스는 유지한다.

### 13.1 s45 이상 건수 비교 제거

s45의 단언은 두 도메인 함수의 건수만 비교했다. 목록 행의 긴급 테두리는 `PropertyListView`에서 결정하며, 12.83의 s22가 목록 행을 렌더링해 직접 확인한다.

s45의 남은 51건과 s20 KPI 35건, s39 미래 레포트 34건이 통과했다. 임시 복제본에서 비교 양쪽이 공유하는 상태 집합과 두 개별 경로를 각각 바꿔, 각 현행 시험의 기대값 단언이 실패하는지 확인했다. 추적 지도에서 제거한 시험의 참조를 갱신하고, 개별 목록에는 폐기 이력을 남겼다. [후보 조사](artifacts/verification/tc-verdict/2026-12-03_redundancy/runs.json) · [제거 후 실행 기록](artifacts/verification/tc-verdict/2026-12-03_s45-removal/runs.json)

전체 격리 검증은 **3,745건 통과 · 실패 0건**이다. 실행 목록은 3,746건이며, 실연동 대상 E2E-003의 통과 기록을 최신 요약에서 확인할 수 있다. 판정 충실도 누적 평가 406건 가운데 수동 실연동이 1건이며, 현재 실행 목록의 미검토는 **3,341건**이다. [전체 검증 기록](artifacts/verification/history/2026-12-03_09-45-18_full/summary.md) · [최신 검증 요약](artifacts/verification/latest/summary.md)

### 13.2 미사용 HA 시험 폐기와 권한 단언 통합

s06·s07의 15건과 s76에서 겹치던 2건을 실행 목록에서 폐기했다. 두 HA 시험 파일은 기준 커밋 `4a8e508`의 `tests/unit/s06.hawebsocket.test.js`와 `tests/unit/s07.sensor.test.js`에서 찾을 수 있다. 시험 등록 목록과 추적 지도를 갱신하고, 개별 목록에 앞선 s45를 포함한 폐기 이력 18건을 남겼다.

s107의 정상 10건이 통과했고, Vercel의 `slug` 처리가 잘못되면 통합한 단언이 실패했다. SMOKE-003은 정상 실행에서 통과했고, 세션 만료 처리 누락, 관리자 창 상태 미초기화, 자동 iCal 동기화 누락, 수동 iCal 동기화 비활성화에서 각각 관련 단언이 실패했다. [권한·화면 통합 실행 기록](artifacts/verification/tc-verdict/2026-12-03_tc-consolidation/runs.json)

정리와 청소 권한 판정 보강을 반영한 전체 격리 검증은 **3,728건 통과 · 실패 0건**이다. 실행 목록 3,729건에는 별도로 실행한 운영 HA E2E-003 1건이 포함된다. [전체 검증 기록](artifacts/verification/history/2026-12-03_10-11-37_full/summary.md) · [최신 검증 요약](artifacts/verification/latest/summary.md)
