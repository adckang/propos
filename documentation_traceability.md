# PROPOS 봇 지도 (Traceability)

> 작성일: 2026-11-13 · **매니저 지도로 재구성: 2026-11-27** (DEC-25) · **봇 이름·경계 규약: 2026-12-21** (DP-16) (Asia/Seoul)  
> 목적: 변하지 않는 기능(봇 — 가상 현장관리자의 일을 나눈 것)에서 시작해 하위 기능 → 규칙 → 코드 → 시험으로 한 단계씩 내려가고, 봇 사이 약속(인터페이스)과 두 봇에 걸친 일의 경계 규약을 키로 찾는다  
> 프로젝트·문서 탐색: [design_overview.md](design_overview.md) · 사람·화면·봇이 대신하는 일: [actor_ui_scenarios.md](actor_ui_scenarios.md) · 대체율: [field_manager_replacement.md](field_manager_replacement.md) · API·외부·순서도: [runtime_interfaces_and_collaboration.md](runtime_interfaces_and_collaboration.md) · 오류·로그: [error_observability.md](error_observability.md)  
> 작업·결정 상태: 주제별 문서([문서 지도](design_overview.md#source-of-truth)) · 구조 개선: [docs/maintainability_plan.md](docs/maintainability_plan.md#mp-phases) · 문서 충돌: [refactoring_mdfile.md](refactoring_mdfile.md)  
> 검색 키워드: `SCH` `DEV` `STA` `WRK` `RPT` `REC` `AUTH` `ALR` `CLK` `A>B` `BND-` `IF-EXT` `일정봇` `기기봇` `상태봇` `작업봇` `레포트봇`

<a id="trace-rules"></a>

## 1. 읽는 법

### 1.1 계층

```text
사용자 시나리오      누가 무엇을 하면 무엇이 되나 (관리자·운영자·청소 담당자·게스트·가상 현장관리자) → 수용 시험
L1 봇               SCH 일정봇 · DEV 기기봇 · STA 상태봇 · WRK 작업봇 · RPT 레포트봇         → 봇 시험
L2 하위 기능         SCH.1 예약 가져오기 …                                                    → 기능 시험
L3 규칙              WRK.6.1 … (3.4절 표에 올리거나 시험에 태그를 붙일 때 발급. 그 밖은 근거 규칙 칸의 DEC·RF·D) → 규칙 시험
공통 기반            REC 기록 · AUTH 권한 · ALR 알림 · CLK 시계 — 모든 봇이 쓰는 도구(봇이 아니다)
외부 연결            Airbnb·Google·HA·Pi·FCM·Slack·Postgres (IF-EXT01~09)                    → 연결 시험
```

봇은 사람이 아니라 PROPOS 안의 오브젝트다. 다섯 봇을 합친 것이 PROPOS가 대신하는 사람, **가상 현장관리자**다 — 봇마다 현장관리자의 어떤 일을 대신하는지는 [actor_ui_scenarios.md 2.5절](actor_ui_scenarios.md#virtual-actors), 얼마나 대신하는지(대체율)는 [field_manager_replacement.md](field_manager_replacement.md)에 있다. 이름(일정봇 등)은 4절 제목에 적은 표시이고, 키(`SCH` 등)는 시험 id·[시험 목록](tests/tc-registry.yaml) `domain`에 박혀 있어 바꾸지 않는다. Pi 워처·Vercel 정기 작업·Postgres는 봇이 도는 곳과 도구다(봇이 아니다 — [2.1](#diagram-runtime)).

문제가 생기면 위에서 아래로 내려간다. 사용자 시나리오가 실패하면 → 그 경로의 인터페이스 → 봇 → 하위 기능 → 규칙 순서로 범위를 좁힌다.

### 1.2 키 규칙

| 키 | 모양 | 예 | 뜻 |
| --- | --- | --- | --- |
| 봇 | 영문 대문자 | `STA` | L1 — 바꾸지 않는다. 이름은 4절 제목(`4.3 STA 상태봇`), 유스케이스 액터 번호는 `BOT-STA`([actor_ui_scenarios.md 2.5](actor_ui_scenarios.md#virtual-actors)) |
| 하위 기능 | 봇.번호 | `STA.2` | L2 — 번호는 다시 쓰지 않는다. 없어지면 줄에 "폐지" |
| 규칙 | 하위 기능.번호 | `WRK.6.1` | L3 — [3.4절](#rule-owners) 표에 올리거나 시험 태그를 붙일 때 발급 |
| 인터페이스 | 주는쪽`>`받는쪽 | `SCH>STA.1` | 받는 하위 기능까지 적어 키만 보고 누가 누구에게 주는지 안다. 사용자·외부 연결도 같은 모양이다: `AC-04>WRK.4` · `IF-EXT01>SCH.1` · `WRK>IF-EXT06` |
| 경계 규약 | `BND-`번호 | `BND-01` | 두 봇이 함께 아는 일. 주인 봇 하나와 데이터·행동 약속을 [3.3절](#boundaries)에 적는다 |
| 외부 연결 | `IF-EXT` 번호 | `IF-EXT06` | [런타임 문서 4절](runtime_interfaces_and_collaboration.md#external-interfaces) 키를 그대로 쓴다 |
| 변경 이력 | `DEC`·`RF`·`ACT`·`D` | `DEC-15` | 왜 바뀌었는지. 규칙 줄의 "근거"로만 적는다. 시험 키로 쓰지 않는다 |

근거 규칙의 `DEC`·`RF`·`ACT`는 [docs/refactoring.md 6절](docs/refactoring.md#rules)과 커밋, `D-`는 [.claude/rules/decisions.md](.claude/rules/decisions.md)(목차)에 있다. `D-` 본문은 이 지도의 영역별 파일 넷(레포트봇, 기록, 권한·기기 접근, 지도 밖 기반)에 있고, 4절에서 그 결정을 근거로 적은 줄의 코드 파일과 5절에서 그 줄로 가는 진입점 파일을 다룰 때 읽힌다(2026-12-23 [MP-6](docs/maintainability_plan.md#mp-phases)).

### 1.3 지키는 규칙

1. **봇끼리는 [3절 인터페이스 표](#interfaces)에 적힌 것으로만 주고받는다.** 남의 DB 표를 직접 쓰지 않는다. 지금 코드가 어기는 곳은 표에 `✗`·`△`로 적었다 — 문서가 기준이고 코드는 차차 맞춘다.
2. **판단은 봇, 기록은 REC, 바깥 연결은 외부 연결만** 한다. RPT(레포트봇)는 읽기만 한다.
3. **두 봇에 걸친 일은 주인 봇이 하나다.** 함께 아는 봇은 [3.3 경계 규약](#boundaries)에 적힌 데이터만 받고, 적힌 행동만 한다 — 같은 일을 두 봇이 따로 판정해 운영자에게 두 번 넘기지 않는다.
4. **근거는 따로 판정한다.** 코드가 있다 ≠ 운영에 배포됐다 ≠ 실물에서 확인됐다. 이 문서는 저장소 코드 기준이고, 운영·실물 확인은 [docs/refactoring.md](docs/refactoring.md#sec-02) 3절과 날짜 붙은 감사 문서가 맡는다.

<a id="diagram-layers"></a>

## 2. 전체 구조도

```mermaid
flowchart TB
  USER["사용자 시나리오 — 6절<br/>AC-01 관리자 · AC-02 운영자 · AC-03 호스트 · AC-04 청소 담당자 · AC-05 게스트 · SCN-07 가상 현장관리자"]
  subgraph BIZ["L1 봇 — 가상 현장관리자"]
    direction LR
    SCH["SCH 일정봇<br/>SCH.1–5<br/>(IF-EXT01·02·03)"]
    STA["STA 상태봇<br/>STA.1–6<br/>(IF-EXT03·05)"]
    DEV["DEV 기기봇<br/>DEV.1–6<br/>(IF-EXT04·05)"]
    WRK["WRK 작업봇<br/>WRK.1–6<br/>(IF-EXT02·06)"]
    RPT["RPT 레포트봇<br/>RPT.1–6"]
  end
  subgraph BASE["공통 기반"]
    direction LR
    AUTH["AUTH 권한<br/>AUTH.1–5"]
    CLK["CLK 시계<br/>CLK.1<br/>(IF-EXT09)"]
    REC["REC 기록<br/>REC.1–4<br/>(Postgres)"]
    ALR["ALR 알림<br/>ALR.1<br/>(IF-EXT08)"]
  end
  EXT["외부 연결 IF-EXT01–09<br/>Airbnb iCal · Google Calendar · Gmail · Home Assistant · Pi 워처 · FCM · SMS · Slack · Vercel cron"]
  USER ~~~ STA
  STA ~~~ AUTH
  AUTH ~~~ EXT
  click EXT href "runtime_interfaces_and_collaboration.md#external-interfaces" "외부 연결"
  click USER href "#user-paths" "사용자 시나리오"
  click SCH href "#sch" "SCH 지도"
  click DEV href "#dev" "DEV 지도"
  click STA href "#sta" "STA 지도"
  click WRK href "#wrk" "WRK 지도"
  click RPT href "#rpt" "RPT 지도"
  click REC href "#rec" "REC 지도"
  click AUTH href "#auth" "AUTH 지도"
  click ALR href "#alr" "ALR 지도"
  click CLK href "#clk" "CLK 지도"
```

괄호 안은 그 봇이 쓰는 외부 연결이다. 공통 기반은 모든 봇이 쓴다. 상자를 누르면 해당 절로 간다 — GitHub처럼 그림 클릭을 막는 화면에서는 아래 표의 링크를 쓴다.

| 키 | 링크 | 키 | 링크 |
| --- | --- | --- | --- |
| `SCH` | [4.1](#sch) | `REC` | [4.6](#rec) |
| `DEV` | [4.2](#dev) | `AUTH` | [4.7](#auth) |
| `STA` | [4.3](#sta) | `ALR` | [4.8](#alr) |
| `WRK` | [4.4](#wrk) | `CLK` | [4.9](#clk) |
| `RPT` | [4.5](#rpt) | `IF-EXT01~09` | [런타임 문서 4절](runtime_interfaces_and_collaboration.md#external-interfaces) |
| 사용자 시나리오 | [6절](#user-paths) · [SCN-01~07](actor_ui_scenarios.md#actor-scenarios) | 실행 장소 | [2.1](#diagram-runtime) |

<a id="diagram-runtime"></a>

### 2.1 실행 장소

봇은 기능 단위이고, 한 봇이 여러 곳에서 돌 수 있다. 실행 장소는 계층이 아니라 각 하위 기능의 속성이다.

```mermaid
flowchart LR
  subgraph WEB["브라우저 — 운영 웹"]
    W1["화면: RPT.1–6 · STA.5<br/>DEV.1·2·6 보기 · AUTH.1 로그인"]
  end
  subgraph APP["담당자 앱 — worker-app"]
    P1["WRK.1 연결 · WRK.4 응답"]
  end
  subgraph VER["Vercel — api/ · server/"]
    V1["SCH.1–5 · WRK.1–6 · STA.4 판정<br/>REC.1–4 · AUTH.1–5 · ALR.1 · CLK.1 · RPT 집계"]
  end
  subgraph PI["Pi 워처 — STA.PI"]
    Q1["STA.1–3 · STA.4 신호 추적 · STA.6<br/>DEV.3–5 · REC.1 보내기 대기열"]
  end
  WEB -->|"/api/*"| VER
  APP -->|"/api/workers/*"| VER
  VER -->|"SCH>STA.1"| PI
  PI -->|"STA>REC.1"| VER
  click Q1 href "#sta-pi" "Pi 실행 장소"
```

<a id="interfaces"></a>

## 3. 봇 사이 인터페이스

2절 구조도와 같은 상자에 주고받는 화살표를 그린 협력도다. 한 장에 모두 그리면 화살표가 30개라 읽을 수 없어서 두 장으로 나눴다.
- [3.1 안쪽](#interfaces-inner): 봇과 공통 기반끼리
- [3.2 바깥](#interfaces-outer): 사용자·외부 연결과 봇 사이
- [3.3 경계 규약](#boundaries): 두 봇에 걸친 일 — 주인 봇과 데이터·행동 약속
- [3.4 여러 곳에 적힌 규칙](#rule-owners): 같은 뜻이 여러 파일에 적힌 규칙 — 책임 봇·정본·지키는 시험

화살표 읽는 법:
- 방향은 데이터가 가는 쪽이다.
- 글은 세 줄이다.
  1. 화살표가 시작하는 쪽이 하는 일(동사)
  2. 키와 판정
  3. 그 일을 하는 코드
- 코드 표기:
  - `이름()`: 함수
  - `블록`: 함수 안의 코드 덩어리 (표에 그 함수와 조건, 예: `action === "write"` 블록)
  - `함수 없음`: 정해진 자리 없이 여러 곳에서 직접 한다
  - `코드 밖`: 사람이 바깥 서비스에서 직접 한다
- 봇 상자 테두리에 붙은 화살표의 받는·주는 봇은 키로 본다. 예: `REC>RPT`는 RPT가 받는다. 화살표를 봇 상자에 바로 이으면 Mermaid가 줄 배치를 무시하고 상자를 흩어 놓는다.
- 판정:
  - 검은 실선 `✓`: 약속이 코드 한 곳에 정의돼 있다.
  - 주황 `△`: 정의는 있지만 두 곳 이상에 나뉘었거나 다른 일과 섞여 있다.
  - 빨간 점선 `✗`: 정의 없이 서로의 내부를 직접 쓴다.
  - 회색 점선: 코드 밖.
- `△`와 `✗`가 문서 기준으로 코드를 고칠 1차 대상이다.
- 코드 링크는 각 그림 아래 표에 있다. 링크는 파일로 걸고 글자에 함수 이름을 적는다 — 줄 번호는 코드가 바뀌면 밀리므로 쓰지 않는다([MD-R24](refactoring_mdfile.md#md-r24)).

<a id="interfaces-inner"></a>

### 3.1 안쪽 — 봇과 공통 기반

```mermaid
flowchart TB
  subgraph BIZ["L1 봇"]
    direction LR
    SCH["SCH 일정봇"]
    STA["STA 상태봇"]
    DEV["DEV 기기봇"]
    WRK["WRK 작업봇"]
    RPT["RPT 레포트봇"]
    SCH -->|"일정을 넘긴다<br/>SCH>STA.1 ✓<br/>pushCurrentReservationsToWatchers()"| STA
    SCH -->|"청소할 일을 넘긴다<br/>SCH>WRK.2 ✓<br/>syncOneProperty() 블록"| WRK
    WRK -->|"배정 결과를 알린다<br/>WRK>SCH.5 △<br/>함수 없음 · 같은 표"| SCH
    WRK -->|"칸을 열어 달라고 한다<br/>WRK>SCH.4 △<br/>openCleaningSlot()"| SCH
    DEV -->|"센서 신호를 올린다<br/>DEV>STA.2 ✓<br/>SensorEventGenerator.update()"| STA
    STA -->|"기기를 움직인다<br/>STA>DEV.3 ✓<br/>executeStateActions()"| DEV
    STA -->|"준비 구간을 열고 닫는다<br/>STA>DEV.5 ✓<br/>planPreparation() → PreStayDeviceController"| DEV
  end
  subgraph BASE["공통 기반"]
    AUTH["AUTH 권한"]
    CLK["CLK 시계"]
    REC["REC 기록"]
    ALR["ALR 알림"]
  end
  BIZ ~~~ AUTH
  BIZ ~~~ CLK
  AUTH -->|"출입을 확인한다<br/>AUTH>진입점 ✓<br/>requireScope() · guardAdmin()"| BIZ
  CLK -->|"정해진 시각에 깨운다<br/>CLK>SCH·WRK·RPT ✓<br/>cron handler() 블록"| BIZ
  BIZ -->|"기록을 남긴다<br/>STA>REC.1 · *>REC △<br/>reportEventToVercel() · SQL 직접"| REC
  REC -->|"레포트에 기록을 내준다<br/>REC>RPT △<br/>getStatsForPeriod() · getCleaningStats()"| BIZ
  BIZ -->|"운영자에게 알린다<br/>*>ALR △<br/>서버 postSlack() · Pi 출구 2개"| ALR
  %% 색: linkStyle 번호 = 위에서부터 센 화살표 순서(0부터, ~~~ 포함). 화살표를 더하거나 빼면 번호를 다시 맞춘다.
  linkStyle 2,3,6,11,12,13 stroke:#d97706,stroke-width:2px
  click SCH href "#sch" "SCH"
  click STA href "#sta" "STA"
  click WRK href "#wrk" "WRK"
  click DEV href "#dev" "DEV"
  click RPT href "#rpt" "RPT"
  click REC href "#rec" "REC"
  click AUTH href "#auth" "AUTH"
  click ALR href "#alr" "ALR"
  click CLK href "#clk" "CLK"
```

| 키 | 하는 일 | 코드 (링크) | 판정 |
| --- | --- | --- | --- |
| <a id="i-clk"></a>`CLK>SCH·WRK·RPT` | **정해진 시각에 깨운다** — 08:00 morning · 22:00 evening이 하위 작업을 부른다 | [cron `handler()`](api/cron/%5B...slug%5D.js) 안의 `action === "morning"` · `action === "evening"` 블록 두 개. 시각은 [vercel.json](vercel.json)의 `crons`, 작업 목록은 [CRON-02](runtime_interfaces_and_collaboration.md#cron-task-tree) | ✓ |
| <a id="i-sch-sta"></a>`SCH>STA.1` | **일정을 넘긴다** — 지금 예약(입실·퇴실 시각), 다음 청소 일정(시작·끝·배정 여부) — 서버 → Pi. 배정 여부는 작업봇이 정한 값을 해석 없이 나른다([BND-01](#bnd-01)) | 보냄: [`pushCurrentReservationsToWatchers()`](server/watcherReservationSync.js) — 정기 작업 하루 두 번, 그리고 Pi의 퇴실 기록을 받을 때 그 숙소 워처에 곧바로([`pushReservationAfterCheckout()`](server/watcherReservationSync.js), [api/events `handler()`](api/events/%5B...slug%5D.js)의 `write` 블록 — 같은 날 교대, [PREP-07](docs/pre-stay-optimization.md#prep-todo)), 멈췄던 워처가 돌아올 때 그 숙소 워처에 곧바로([`pushReservationAfterRecovery()`](server/watcherReservationSync.js), 부르는 곳: [`checkWatchersNow()`](server/watcherLiveness.js) — [기기 DM-Q8](docs/device_maintenance.md#decisions)). 모양: [`toMonitoringReservation()`](src/domain/monitoringReservationDomain.js) · [`pickCurrentCleaning()`](src/domain/monitoringReservationDomain.js) — 청소는 지난 퇴실의 청소가 끝나지 않았으면 그것, 아니면 보내는 예약의 퇴실 청소. Pi 받음: [`planMonitoringReservationUpdate()`](src/domain/monitoringReservationDomain.js) (부르는 곳: [`setMonitoringConfig()`](server/occupancyWatcher.js)) | ✓ |
| <a id="i-sch-wrk"></a>`SCH>WRK.2` | **청소할 일을 넘긴다** — 퇴실마다 생긴 청소 의무 → 청소 작업(요청 대상) | [`syncOneProperty()`](server/cleaning/_icalSync.js) 안의 `INSERT INTO cleaning_jobs` 블록 하나 — 퇴실마다 청소 의무에 이어 만든다. 요청 시각은 [`planJobDispatch()`](src/domain/cleaningDispatchRule.js). 15일 월간 작업의 일정 만들기와 쓰지 않던 `POST /api/cleaning/jobs`는 의무를 잇지 않는 다른 길이라 2026-12-23 지웠다([MP-7 K7](docs/maintainability_plan.md#mp-candidates)) | ✓ |
| <a id="i-wrk-sch"></a>`WRK>SCH.5` | **배정 결과를 알린다** — 배정 확정 → Pi에 보낼 청소 일정의 배정 여부([BND-01](#bnd-01)) | 함수 없음. [`assignFromCalendarEvents()`](server/cleaning/_calendarAssign.js)가 `cleaning_jobs`를 바꾸고, 다음 정기 작업의 [`pushCurrentReservationsToWatchers()`](server/watcherReservationSync.js)가 같은 표를 읽는다 | △ |
| <a id="i-wrk-sch4"></a>`WRK>SCH.4` | **칸을 열어 달라고 한다** — 요청을 보낼 때 막아 둔 구글 캘린더 칸을 연다 (DEC-07) | 여는 함수는 [`openCleaningSlot()`](server/cleaning/_calendar.js) 하나다. 부르는 곳은 넷이다.<br/>① [`advanceJob()`](server/cleaning/_dispatch.js)이 받는 콜백 — [`makeBlockerDeleter()`](api/cleaning/%5B...slug%5D.js) · [`makeCronBlockerDeleter()`](api/cron/%5B...slug%5D.js)<br/>② 직접 — [`syncOneProperty()`](server/cleaning/_icalSync.js) · [`handleCleaningFollowup()` 다시 열기](api/cron/%5B...slug%5D.js) | △ |
| <a id="i-dev-sta"></a>`DEV>STA.2` | **센서 신호를 올린다** — HA 센서 값 → 입장·퇴장 같은 의미 있는 신호 | [`SensorEventGenerator.update()`](src/application/sensorEventGenerator.js) — [`OccupancyMonitor.process()`](src/application/occupancyMonitor.js)가 부른다 | ✓ |
| <a id="i-sta-dev3"></a>`STA>DEV.3` | **기기를 움직인다** — 상태가 바뀌면 할 기기 동작(청소 모드·체류 모드) | [`executeStateActions()`](server/deviceActionExecutor.js) — 상태별 동작표는 [`STATE_DEVICE_ACTIONS`](src/domain/device-control/stateActions.js), Pi의 [`runStateActions()`](server/occupancyWatcher.js)가 부른다 | ✓ |
| <a id="i-sta-dev5"></a>`STA>DEV.5` | **준비 구간을 열고 닫는다** — 이 예약을 준비할지·멈출지는 상태봇, 구간 안에서 언제 켜고 끌지는 기기봇([BND-02](#bnd-02)) | 상태봇 [`PreStayOptimizationController`](src/application/preStayOptimizationController.js)가 [`planPreparation()`](src/domain/preStayPreparationWindow.js)·[`preparationOnLifecycle()`](src/domain/preStayPreparationWindow.js)로 정하고, 기기봇 [`PreStayDeviceController`](src/application/preStayDeviceController.js)의 `start()`(새 구간)·`advance()`(이어 가기)·`stop()`(멈추는 이유)·`markArrived()`·`recordSkipped()`를 부른다. Pi 워처는 앞의 이름(`tick()`·`onLifecycleEvent()`)을 그대로 부른다 | ✓ |
| <a id="i-sta-rec"></a>`STA>REC.1` | **기록을 남긴다** — Pi 이벤트·문제·이상 신호 → 서버 원장 (`/api/events/write`) | 보냄: Pi의 [`reportEventToVercel()`](server/occupancyWatcher.js) → [`flushPreparationOutbox()`](server/occupancyWatcher.js). 받음: [api/events `handler()`](api/events/%5B...slug%5D.js)의 `action === "write"` 블록 — 형식 검사 [`validateWriteEvent()`](src/domain/eventValidation.js), 종류 [eventTypes.js](src/config/eventTypes.js). 이상 기준값(소음 65dB·3분, 빈방 30분, 기기 꺼짐 30분)은 Pi 감지기 [src/application/*AnomalyDetector.js](src/application)가 정하고, 서버 [server/*Anomalies.js](server)는 그 값을 불러 받은 기록이 같은 기준인지 확인한다(다르면 422 — Pi는 그 기록만 따로 두고 다음 기록을 보내고, 밤 결산에 한 줄. `STA.4.1`, [DEC-41](error_observability.md#err-todo-rules)). 2026-12-23 [MP-7 K9](docs/maintainability_plan.md#mp-candidates) 전에는 두 곳에 따로 적혀 있었다 | ✓ |
| <a id="i-any-rec"></a>`*>REC` | **기록을 남긴다** — 서버 쪽 봇의 기록(청소 작업·배정 이력·이상·문제) | 함수 없음. 각 봇이 자기 표에 SQL을 직접 쓴다. 예: [`openAnomaly()`](server/anomalyRepository.js) · [`recordCleaningProblem()`](server/cleaning/_problems.js) | △ |
| <a id="i-rec-rpt"></a>`REC>RPT` | **레포트에 기록을 내준다** — 기록 조회 | 두 경로다.<br/>① `/api/stats` → [`getStatsForPeriod()`](src/application/reportingService.js) → [`queryEvents()`](src/infrastructure/eventRepository.js) · [`queryCleaningJobCounts()`](src/infrastructure/cleaningJobRepository.js)<br/>② `/api/cleaning/stats` → [`getCleaningStats()`](api/cleaning/%5B...slug%5D.js) 안의 SQL | △ |
| <a id="i-auth"></a>`AUTH>진입점` | **출입을 확인한다** — 누가 어느 숙소를 볼 수 있나 | [`requireScope()`](server/auth/operatorAuth.js) · [`guardAdmin()`](server/auth/operatorAuth.js) — 모든 `api/` 진입점이 먼저 부른다 | ✓ |
| <a id="i-alr"></a>`*>ALR` | **운영자에게 알린다** — 사람이 판단할 일을 넘긴다 | 서버 출구는 하나다. Pi 출구 둘은 서버에 닿지 못할 때의 길이라 따로 둔다.<br/>① 서버 [`postSlack()`](server/cleaning/_slack.js) — 보내기 전에 가린다(`ALR.1.1`) ← WRK.2 · WRK.3 · WRK.6 · AUTH.5 · CLK 정기 작업(DEV.4 아침 브리핑 기기 줄·감시 멈춤 포함). 같은 파일의 [`notifyEvent()`](server/cleaning/_slack.js) · [`notifyDeviceAlert()`](server/cleaning/_slack.js)도 이것을 부른다 ← REC.1 이벤트 기록 · DEV.4 기기 지금 바로 1회<br/>② Pi의 [`notifyPreparationSafety()`](server/slackNotifier.js) ← DEV.5 입실 준비 (Slack)<br/>③ Pi의 [`sendOperatorAlert()`](server/occupancyWatcher.js) ← STA.PI (HA 앱 알림) | △ |

<a id="interfaces-outer"></a>

### 3.2 바깥 — 사용자·외부 연결과 봇

```mermaid
flowchart TB
  subgraph USR["사용자 시나리오 — 6절"]
    OPS["관리자·운영자<br/>AC-01·02 운영 웹"]
    CLN["청소 담당자<br/>AC-04 담당자 앱"]
    GST["게스트<br/>AC-05 숙소 현장"]
  end
  subgraph BIZ["L1 봇"]
    direction LR
    SCH["SCH 일정봇"]
    STA["STA 상태봇"]
    DEV["DEV 기기봇"]
    WRK["WRK 작업봇"]
    RPT["RPT 레포트봇"]
    SCH ~~~ STA ~~~ DEV ~~~ WRK ~~~ RPT
  end
  subgraph BASE["공통 기반"]
    AUTH["AUTH 권한"]
    CLK["CLK 시계"]
    REC["REC 기록"]
    ALR["ALR 알림"]
  end
  subgraph EXT["외부 연결"]
    AIR["Airbnb iCal<br/>IF-EXT01"]
    GML["Gmail<br/>IF-EXT03"]
    GCAL["Google Calendar<br/>IF-EXT02"]
    HA["Home Assistant<br/>IF-EXT04"]
    FCM["FCM 푸시<br/>IF-EXT06"]
    SLK["Slack<br/>IF-EXT08"]
    CRON["Vercel cron<br/>IF-EXT09"]
  end
  BIZ ~~~ AUTH
  BIZ ~~~ CLK
  BIZ ~~~ REC
  AUTH ~~~ AIR
  AUTH ~~~ GML
  CLK ~~~ GCAL
  CLK ~~~ CRON
  REC ~~~ HA
  ALR ~~~ FCM
  ALR ~~~ SLK
  OPS -->|"레포트를 본다<br/>AC-01·02>RPT.1 ✓<br/>getStatsForPeriod()"| BIZ
  OPS -->|"기기를 보고 켠다<br/>AC-01·02>DEV.1 ✓<br/>handleVercelService()"| BIZ
  OPS -->|"청소 요청을 보낸다<br/>AC-01·02>WRK.2 ✓<br/>dispatchJob()"| BIZ
  OPS -->|"로그인한다<br/>AC-01·02>AUTH.1 ✓<br/>handleAuthRoute()"| AUTH
  CLN -->|"요청을 보고 거절한다<br/>AC-04>WRK.4 ✓<br/>listWorkerRequests() · handleDecline()"| BIZ
  CLN -.->|"빈 칸을 예약한다<br/>AC-04>IF-EXT02<br/>코드 밖"| GCAL
  GST -.->|"예약한다<br/>AC-05>IF-EXT01<br/>코드 밖"| AIR
  GST -.->|"드나든다<br/>AC-05>IF-EXT04<br/>코드 밖"| HA
  AIR -->|"예약을 내준다<br/>IF-EXT01>SCH.1 ✓<br/>syncAllPropertiesIcal()"| BIZ
  GML -->|"예약 메일을 알린다<br/>IF-EXT03>SCH.1 ✓<br/>handleGmailWebhook()"| BIZ
  BIZ -->|"청소 칸을 연다<br/>SCH>IF-EXT02 ✓<br/>openCleaningSlot()"| GCAL
  GCAL -->|"잡힌 칸을 알린다<br/>IF-EXT02>WRK.4 ✓<br/>handleCalendarWebhook()"| BIZ
  HA -->|"센서 값을 준다<br/>IF-EXT04>DEV.1 ✓<br/>getHaStates()"| BIZ
  BIZ -->|"기기를 켜고 끈다<br/>DEV>IF-EXT04 ✓<br/>callHaService()"| HA
  BIZ -->|"청소 요청을 보낸다<br/>WRK>IF-EXT06 ✓<br/>sendPush()"| FCM
  ALR -->|"메시지를 보낸다<br/>ALR>IF-EXT08 △<br/>postSlack() · notifyPreparationSafety()"| SLK
  CRON -->|"정해진 시각에 부른다<br/>IF-EXT09>CLK.1 ✓<br/>cron handler()"| CLK
  %% 색: linkStyle 번호 = 위에서부터 센 화살표 순서(0부터, ~~~ 포함 — 상자 안 ~~~ 4개가 0~3). 화살표를 더하거나 빼면 번호를 다시 맞춘다.
  linkStyle 19,20,21 stroke:#94a3b8,stroke-width:1px
  linkStyle 29 stroke:#d97706,stroke-width:2px
  click OPS href "#user-paths" "사용자 시나리오"
  click CLN href "#user-paths" "사용자 시나리오"
  click GST href "#user-paths" "사용자 시나리오"
  click SCH href "#sch" "SCH"
  click STA href "#sta" "STA"
  click WRK href "#wrk" "WRK"
  click DEV href "#dev" "DEV"
  click RPT href "#rpt" "RPT"
  click REC href "#rec" "REC"
  click AUTH href "#auth" "AUTH"
  click ALR href "#alr" "ALR"
  click CLK href "#clk" "CLK"
```

그림에 없는 것:
- `IF-EXT05` Pi 워처: 바깥 시스템이 아니라 상태봇·기기봇이 도는 장소라 [2.1](#diagram-runtime)에 그렸다. `SCH>STA.1`과 `STA>REC.1`이 이 연결 위를 지난다.
- `IF-EXT07` SMS: 정책상 쓰지 않는다(ACT-11). 코드는 남아 있다.
- AC-03 호스트: 시스템 안 역할이 없다.
- 그 밖의 화면 진입점(숙소 설정, CCTV, 담당자 관리 등)은 [5절](#entry-points)에 있다.

| 키 | 하는 일 | 코드 (링크) | 판정 |
| --- | --- | --- | --- |
| <a id="i-ac-rpt"></a>`AC-01·02>RPT.1` | **레포트를 본다** — 기간별 운영 지표 | `/api/stats` [`handler()`](api/stats.js) → [`getStatsForPeriod()`](src/application/reportingService.js) | ✓ |
| <a id="i-ac-dev"></a>`AC-01·02>DEV.1` | **기기를 보고 켠다** — 자기 숙소 기기만 (D-035) | `/api/ha/*` [`handler()`](api/ha/%5B...slug%5D.js) → 보기 [`handleVercelStates()`](server/haApiHandlers.js) · 켜기 [`handleVercelService()`](server/haApiHandlers.js) | ✓ |
| <a id="i-ac-wrk"></a>`AC-01·02>WRK.2` | **청소 요청을 보낸다** — 화면에서 바로 요청 | `/api/cleaning/*` [`dispatchJob()`](api/cleaning/%5B...slug%5D.js) → [`advanceJob()`](server/cleaning/_dispatch.js) | ✓ |
| <a id="i-ac-auth"></a>`AC-01·02>AUTH.1` | **로그인한다** | `/api/auth/*` → [api/config.js `handler()`](api/config.js) → [`handleAuthRoute()`](server/auth/operatorAuth.js) | ✓ |
| <a id="i-cln-wrk"></a>`AC-04>WRK.4` | **요청을 보고 거절한다** | 앱 `/api/workers/requests`: [`handleRequests()`](api/workers/%5B...slug%5D.js) → [`listWorkerRequests()`](server/cleaning/_workerRequests.js). 문자 링크 `/d/:token`: [`handleDecline()`](api/cleaning/%5B...slug%5D.js) | ✓ |
| <a id="i-cln-gcal"></a>`AC-04>IF-EXT02` | **빈 칸을 예약한다** — 수락은 이것으로 한다 | 코드 밖. 담당자가 구글 캘린더 예약 화면에서 직접 잡는다. 결과는 `IF-EXT02>WRK.4`로 들어온다 | — |
| <a id="i-gst-air"></a>`AC-05>IF-EXT01` | **예약한다** | 코드 밖. Airbnb에서 예약한다. 결과는 `IF-EXT01>SCH.1`로 들어온다 | — |
| <a id="i-gst-ha"></a>`AC-05>IF-EXT04` | **드나든다** | 코드 밖. 숙소 센서가 감지한다. 결과는 `IF-EXT04>DEV.1`로 들어온다 | — |
| <a id="i-ext01"></a>`IF-EXT01>SCH.1` | **예약을 내준다** | [`syncAllPropertiesIcal()`](server/cleaning/_icalSync.js) → 해석 [`parseVEvents()`](src/domain/room-state/icalParser.js) · [`airbnbEventsToReservations()`](src/domain/room-state/icalParser.js) | ✓ |
| <a id="i-ext03"></a>`IF-EXT03>SCH.1` | **예약 메일을 알린다** — 메일이 오면 예약을 다시 가져온다 | [`handleGmailWebhook()`](api/cleaning/%5B...slug%5D.js) → [`handleGmailNotification()`](server/cleaning/_gmailHistory.js) → `syncAllPropertiesIcal()` | ✓ |
| <a id="i-sch-ext02"></a>`SCH>IF-EXT02` | **청소 칸을 연다** — 막아 둔 칸을 지워 담당자가 예약할 수 있게 한다 | [`openCleaningSlot()`](server/cleaning/_calendar.js) → [`deleteBlockerEvent()`](server/cleaning/_calendar.js). 부르는 쪽은 `WRK>SCH.4` | ✓ |
| <a id="i-ext02-wrk"></a>`IF-EXT02>WRK.4` | **잡힌 칸을 알린다** — 담당자가 칸을 잡으면 배정이 확정된다 | [`handleCalendarWebhook()`](api/cleaning/%5B...slug%5D.js) → [`assignFromCalendarEvents()`](server/cleaning/_calendarAssign.js) | ✓ |
| <a id="i-ext04-dev"></a>`IF-EXT04>DEV.1` | **센서 값을 준다** | [`getHaStates()`](server/haProxy.js) — 웹 화면과 Pi가 같이 쓴다 | ✓ |
| <a id="i-dev-ext04"></a>`DEV>IF-EXT04` | **기기를 켜고 끈다** | [`callHaService()`](server/haProxy.js) | ✓ |
| <a id="i-wrk-ext06"></a>`WRK>IF-EXT06` | **청소 요청을 보낸다** — 담당자 앱 푸시 (WRK.3) | [`notify()`](server/cleaning/_notify.js) → [`sendPush()`](server/cleaning/_push.js). SMS [`sendSms()`](server/cleaning/_sms.js)는 정책상 쓰지 않는다 | ✓ |
| <a id="i-alr-ext08"></a>`ALR>IF-EXT08` | **메시지를 보낸다** — Slack | 모듈이 둘이다: 서버는 [`postSlack()`](server/cleaning/_slack.js) 하나, Pi는 [`notifyPreparationSafety()`](server/slackNotifier.js)(서버에 닿지 못할 때의 길). 웹훅 주소는 같은 환경변수 하나다 | △ |
| <a id="i-ext09"></a>`IF-EXT09>CLK.1` | **정해진 시각에 부른다** | [vercel.json](vercel.json) `crons` → [cron `handler()`](api/cron/%5B...slug%5D.js) | ✓ |

외부 시스템과의 약속(`IF-EXT01~09`)과 API 요청별 계약은 [런타임 문서 3·4절](runtime_interfaces_and_collaboration.md#api-contracts)이 소유한다. 순서도는 [SEQ-01~07](runtime_interfaces_and_collaboration.md#collaboration-sequences).

<a id="boundaries"></a>

### 3.3 경계 규약 — 두 봇이 함께 아는 일

어떤 일은 두 봇에 걸친다. 그 일의 **주인 봇은 하나**이고, 함께 아는 봇은 아래 데이터만 받고 아래 행동만 한다. 규약은 데이터(무엇이 어느 인터페이스로 가나)와 행동(누가 무엇을 하고 무엇을 하지 않나) 둘 다 적는다. 판정 `✓`·`△`·`✗`는 3.1과 같다 — 코드가 규약 모양과 같은지다.

<a id="bnd-01"></a>

#### BND-01 · 청소 미배정 — 주인: WRK 작업봇

청소할 사람을 구하는 것이 작업봇의 일이므로, 구하지 못한 것을 챙기는 것도 작업봇이다(2026-12-21 사용자 결정).

| 구분 | 약속 |
| --- | --- |
| 데이터 | **배정 여부**(담당자가 정해졌나)는 작업봇이 정한다(`WRK.4`). 상태봇에는 [`WRK>SCH.5`](#i-wrk-sch) → `SCH.5` → [`SCH>STA.1`](#i-sch-sta)로 다음 청소 일정의 배정 여부가 간다. 일정봇은 그 값을 해석하지 않고 나른다 |
| 작업봇이 하는 일 | 다음 체크인 12시간 전부터 담당자 없는 청소를 이상으로 연다(시작 → 안정화 → 해결). 청소 시작 시각에 담당자가 없으면(취소 포함) 문제 1건으로 기록한다. 둘 다 운영자에게 넘긴다(`*>ALR`) |
| 상태봇이 하는 일 | 청소 일정대로 청소중·공실로 바꾼다 — 배정 여부와 상관없다(상태 = 스케줄, DEC-10). **배정된 청소에만** "담당자가 들어온 것이 안 보임"을 판정한다 |
| 상태봇이 하지 않는 일 | 배정 안 된 청소를 다시 판정하거나 알리지 않는다 — 작업봇이 이미 넘겼다 |
| 코드 | 작업봇: [`reconcileCleaningUnassignedAnomalies()`](server/cleaning/_unassignedAnomalies.js) · [`recordUnassignedAtStart()`](server/cleaning/_problems.js). 나르기: [`pickCurrentCleaning()`](src/domain/monitoringReservationDomain.js)의 `assigned`. 상태봇: [`SuspicionTracker`](src/application/suspicionTracker.js)의 청소 일정 끝 판정(`cl.assigned`). 이상 기록은 STA.4의 이상 생명주기 코드([anomalyRepository.js](server/anomalyRepository.js))를 같이 쓴다(`*>REC`) |
| 판정 | △ — 질문마다 판단 근거를 정했다(2026-12-21, [계획 3.2절](docs/maintainability_plan.md#mp-assigned)): 시작 시각 문제와 이상은 배정 이력(이력 수집 전 청소의 시작 시각 문제만 상태 값), Pi로 보내는 값은 지금 상태 값. 기본 뜻(`ASSIGNED`·`COMPLETED`)은 코드·SQL 모두 공용 값 하나를 쓴다(2026-12-22, [계획 6.4절](docs/maintainability_plan.md#mp-protect-mp4)) |
| 근거 규칙 | RF-25 · DEC-14 · DEC-15 · DEC-10 |

<a id="bnd-02"></a>

#### BND-02 · 입실 준비 — 주인: STA 상태봇(숙소 차원) · 그 아래 기기 차원은 DEV 기기봇

입실 준비를 할지·멈출지는 숙소를 관리하는 일이라 상태봇이고, 그 아래 기기를 언제 어떻게 움직일지는 기기봇이다(2026-12-21 사용자 결정).

| 구분 | 약속 |
| --- | --- |
| 데이터 상태봇 → 기기봇 | **준비 구간** — 예약 키·숙소·입실 시각. 방이 준비 가능하고 입실 120분 전부터 퇴실 전까지일 때만 연다(퇴실 시각과 방 상태는 여는 판단에 쓰고 넘기지 않는다). 그 밖에 손님 입장이 확인된 시각, 멈출 때는 멈추는 이유. 거꾸로 기기봇은 지금 준비의 요약(예약 키·상태·입실 시각·도착 시각)만 보여 준다 |
| 데이터 기기봇 → 기록·운영자 | 준비 결과 — 준비 시작·끝·건너뜀·실패 이유를 이벤트로(`STA>REC.1`), 기기 이상이면 안전 알림(`*>ALR`) |
| 상태봇이 하는 일 (`STA.6`) | 예약이 바뀌거나 취소되면 멈춘다. 가상 숙소는 준비하지 않는다. 방이 준비 가능할 때만 구간을 연다 — 공실이고 정비 중이 아니거나, 입실 시각이 지났어도 손님을 기다리는 중(DEC-10). 입실 전 최대 선행 시간 안, 퇴실 전까지만. 입장이 확인되면 도착으로 표시하고(준비 전에 왔으면 건너뜀), 퇴실·청소·정비가 일어나면 멈춘다 |
| 기기봇이 하는 일 (`DEV.5`) | 열린 구간 안에서: 준비할 방·기기가 연결돼 있나(없으면 꺼짐), 영역 기기 확인, 날씨로 목표값, 실내 측정값으로 언제 시작할지(선행 시간), 냉난방 제어, 온도 추세로 IR 토글 확인, 고장·읽기 실패·최대 실행 시간이면 끄고 실패로 넘긴다 |
| 서로 하지 않는 일 | 상태봇은 기기를 켜고 끄지 않는다. 기기봇은 예약을 해석하거나 숙소 상태를 바꾸지 않는다 |
| 코드 | 상태봇: [`PreStayOptimizationController`](src/application/preStayOptimizationController.js)(Pi 워처가 만드는 이름 그대로) + 규칙 [preStayPreparationWindow.js](src/domain/preStayPreparationWindow.js) — `preparationReservationKey()`·`planPreparation()`·`preparationOnLifecycle()`, 구간 길이 `PREPARATION_MAX_LEAD_MS`. 기기봇: [`PreStayDeviceController`](src/application/preStayDeviceController.js) + 규칙 [preStayOptimizationDomain.js](src/domain/preStayOptimizationDomain.js) — 목표·측정 판정·시작 시각(`preparationLeadMs()`는 구간 길이를 넘지 않는다). 준비 기록(`snapshot()`)은 기기봇이 가지고 모양은 나누기 전과 같다 |
| 판정 | ✓ — 두 판단이 다른 모듈에 있고 준비 구간으로만 주고받는다(2026-12-23, [PREP-07](docs/pre-stay-optimization.md#prep-todo) 끝난 일). 동작·기록·알림은 나누기 전과 같다 |
| 근거 규칙 | DEC-01 · DEC-10 · DEC-19 · ACT-21 |

<a id="rule-owners"></a>

### 3.4 여러 곳에 적힌 규칙

| 규칙 | 뜻·책임 | 현재 코드 정의 | 관련 시험 |
| --- | --- | --- | --- |
| `WRK.6.1` | 다음 체크인 12시간 전부터 담당자 없는 청소를 이상으로 연다(`WRK.6`) | [_unassignedAnomalies.js](server/cleaning/_unassignedAnomalies.js) — `CHECKIN_WINDOW_MS`와 SQL·알림 문구 | [실제 SQL](tests/integration/s152.rf25-cleaning-unassigned-detector-sql.test.js) — 상수·SQL·문구 · [미배정 감지](tests/handler/s152.rf25-cleaning-unassigned-detector.test.js) — 문구만 |
| `WRK.4.1` | 담당자가 정해진 청소의 배정 상태(`WRK.4`) | 기본 뜻의 정본은 [cleaningAssignedStatus.js](src/domain/cleaningAssignedStatus.js)의 `ASSIGNED_STATUSES`([MP-Q1](docs/maintainability_plan.md#mp-assigned) ①). SQL은 그 값에서 만든 `ASSIGNED_STATUSES_SQL`을 쓴다(MP-4, 2026-12-22). 질문마다 판단 근거가 다르다 — 시작 시각 문제·이상은 배정 이력, 지난 배정률은 퇴실이 남은 날 취소도 미배정 | 정본 `ASSIGNED_STATUSES` — [예약 이력 타임라인](tests/unit/s91.reservation-history-timeline.test.js). 공용 값을 쓰는 자리 한 곳씩([계획 6.5절](docs/maintainability_plan.md#mp-remeasure)) — [가상 데이터](tests/unit/s72.data-simulator.test.js) · [배정률·지난 청소 문제](tests/integration/s181.report-checkout-gone-sql.test.js) · [청소 문제](tests/handler/s136.rf32-cleaning-problems.test.js) · [거절 링크](tests/handler/s13.cleaning-decline.test.js) · [캘린더 하루 동작](tests/unit/s56.calendar-day-actions.test.js) · [Pi로 보내는 청소 일정](tests/handler/s144.scheduled-cleaning.test.js) · [절차 점검](tests/handler/s117.cleaning-process-check.test.js) · [새 퇴실 의무로 잇기](tests/integration/s160.checkout-time-change-sql.test.js). 가상 데이터·데모의 청소 완료는 시험이 닿지 않는다(만들지 않음) |
| `WRK.2.1` | 전체 요청을 처음 보낸 뒤 3시간 안에 배정되지 않으면 배정 실패로 넘기고 운영자에게 알린다(`WRK.2`). 3시간은 전체 요청 첫 발송부터 센다(BUG-001). 그날 퇴실이 없어졌으면 넘기지 않는다(RF-16). 전체 요청 기록을 하나도 못 남겼으면 기다리지 않고 바로 배정 실패(MP-Q7) | [_dispatch.js](server/cleaning/_dispatch.js)의 `escalateExpiredBulkRequests` 하나 — 정기 작업 [api/cron](api/cron/%5B...slug%5D.js) cleaning-followup과, 청소 일정 목록을 열어 두면 도는 화면 후속 처리 [api/cleaning](api/cleaning/%5B...slug%5D.js) `runFollowupChecks`가 부른다(2026-12-22 [MP-7 K1](docs/maintainability_plan.md#mp-candidates) 전에는 두 곳이 따로 적었다) | [공용 함수·두 곳 실제 SQL](tests/integration/s189.bulk-escalation-start-sql.test.js) · [공용 함수](tests/handler/s30.cleaning-followup.test.js) · [퇴실 없어진 날](tests/handler/s113.vanished-reservations.test.js) · [퇴실 없어진 날 실제 SQL](tests/integration/s113.vanished-reservations-sql.test.js) · [실제 숙소만](tests/handler/s71.source-aware-data-contract.test.js) · [실제 숙소만 실제 SQL](tests/integration/s71.real-only-sql.test.js) · [두 곳이 부름](tests/handler/s108.cleaning-delivery-results.test.js) · [요청 기록 없음](tests/integration/s109.cleaning-initial-delivery.test.js) |
| `WRK.2.2` | 담당자 한 명에게 같은 날(한국 날짜) 요청은 하나만 — 그날 다른 청소 요청을 받고 있는 담당자는 건너뛴다(`WRK.2`, RF-51) | [_initialDelivery.js](server/cleaning/_initialDelivery.js)의 SQL 조각 `sameDayRequestSql` 하나 — [_dispatch.js](server/cleaning/_dispatch.js)의 1~3순위 고르기·전체 요청 대상과 보내기 직전 다시 확인이 부른다(2026-12-22 [MP-7 K2](docs/maintainability_plan.md#mp-candidates) 전에는 세 곳이 같은 SQL을 따로 적었다) | [같은 날 한국 날짜 실제 SQL](tests/integration/s140.same-day-korean-date-sql.test.js) — 세 곳 모두, 세 곳이 조각을 쓰는지도 · [첫 요청 실제 SQL](tests/integration/s109.cleaning-initial-delivery.test.js) · [예약 변경 실제 SQL](tests/integration/s115.reservation-changes-sql.test.js) · [퇴실 없어진 날 실제 SQL](tests/integration/s113.vanished-reservations-sql.test.js) — 조건을 통째로 뺐을 때 |
| `WRK.2.3` | "요청 중" = 끝난 네 상태(배정 완료·청소 완료·배정 실패·취소)가 아닌 청소(`WRK.2`). `WRK.2.2`가 "그날 다른 요청을 받는 중"을 이 묶음으로 판단하고, 보내기 직전에도 이미 끝난 청소인지 본다 | 정본은 [cleaningRequestStatus.js](src/domain/cleaningRequestStatus.js)의 `REQUESTING_CLEANING_STATUSES`(요청 중 여섯)·`REQUEST_ENDED_STATUSES`(끝난 넷)([MP-Q8](docs/maintainability_plan.md#mp-open) ②). 나머지 묶음은 둘에서 만든다 — `CLEANING_JOB_STATUSES`(열 개 전체 — [dataSimulator.js](src/data/dataSimulator.js) 데이터 검사), `UNASSIGNED_OPEN_STATUSES`(배정 실패를 더함 — [cleaningCancelDomain.js](src/domain/cleaningCancelDomain.js) 취소 버튼, [_calendarAssign.js](server/cleaning/_calendarAssign.js) 캘린더 배정 대상), `REQUEST_SENT_STATUSES`(요청 전을 빼고 배정 실패를 더함 — [cleaningProcessCheckDomain.js](src/domain/cleaningProcessCheckDomain.js) 절차 점검. 전에는 이름이 같은 `REQUESTING`이었다). 끝난 넷은 [_initialDelivery.js](server/cleaning/_initialDelivery.js)의 같은 날 조각과 보내기 직전 확인이, 요청 중 여섯은 [monthlyCalendarDomain.js](src/domain/monthlyCalendarDomain.js)가 쓴다(2026-12-22 [MP-7 K3](docs/maintainability_plan.md#mp-candidates) 전에는 아홉 곳이 따로 적었다) | [정본이 DB 상태 제약을 나눔](tests/unit/s190.cleaning-request-status.test.js) · [같은 날 한국 날짜 실제 SQL](tests/integration/s140.same-day-korean-date-sql.test.js) — 요청 중 여섯은 바쁨·끝난 넷은 안 바쁨 · [캘린더 칸 동작](tests/unit/s56.calendar-day-actions.test.js) — 요청 중 여섯 · [취소 버튼](tests/unit/s180.cleaning-cancel-button.test.js) · [캘린더 웹훅](tests/handler/s14.cleaning-calendar-webhook.test.js) — 배정 실패를 더한 목록 · [절차 점검](tests/handler/s117.cleaning-process-check.test.js) — 요청이 나간 청소 · [데이터 검사](tests/unit/s72.data-simulator.test.js) — 열 개 전체 · [첫 요청 실제 SQL](tests/integration/s109.cleaning-initial-delivery.test.js) — 보내기 직전 이미 끝난 넷이면 보내지 않음 |
| `SCH.3.1` | 청소 일정은 청소 의무 하나에 하나 — 예약 가져오기가 퇴실마다 의무에 이어 만든다(`SCH.3` → `SCH>WRK.2`, DEC-28). 의무가 없으면 만들지 않고, 같은 날 다른 시각의 일정이 있으면 그 일정을 지금 의무에 잇는다 | [_icalSync.js](server/cleaning/_icalSync.js) `syncOneProperty` 한 곳 — 2026-12-23 15일 월간 작업의 일정 만들기와 `syncJobs`를 지웠다([MP-7 K7](docs/maintainability_plan.md#mp-candidates)) | [첫 요청 시각](tests/handler/s114.job-dispatch-time.test.js) — 같은 날 다른 시각 일정·요청 시각, 일정을 만드는 곳이 예약 가져오기·백필·시뮬레이션 시드뿐 · [체크아웃 시각 변경 실제 SQL](tests/integration/s160.checkout-time-change-sql.test.js) — 같은 날 일정·이미 있던 일정 다시 잇기 · [예약 변경 실제 SQL](tests/integration/s115.reservation-changes-sql.test.js) · [청소 있는 날 실제 SQL](tests/integration/s158.cleaning-day-slots-sql.test.js) — 요청 시각, 새 일정을 만들 때부터 의무에 잇는다, 15일 작업은 피드를 받지 않고 일정을 만들지 않는다 · [칸 막기](tests/handler/s28.calendar-blocker.test.js) · [실제 숙소만 실제 SQL](tests/integration/s71.real-only-sql.test.js) — 15일 작업은 피드를 받지 않는다 · [청소 API 경로](tests/handler/s32.cleaning-api-routing.test.js) — 지운 일괄 등록 주소는 404 |
| `ALR.1.1` | 운영자 Slack은 보내기 전에 가린다 — 경로 있는 URL은 출처만, 이메일은 첫 글자 + 도메인, 전화는 끝 4자리, `Bearer` 값은 지운다([오류·관측 7.4](error_observability.md#target-masking), DEC-30·31). 경로가 있어야 하는 링크(`할 일:` 안내)는 가린 뒤에 붙인다(DEC-36). 보내는 곳마다 챙겨야 한다(`*>ALR` → `ALR.1`) | [_slack.js](server/cleaning/_slack.js) `postSlack` 한 곳 — 청소·정기 작업과 Pi 이벤트·기기 점검 알림(같은 파일의 `notifyEvent`·`notifyDeviceAlert`가 부른다). 2026-12-23 이벤트·기기 알림을 이 출구로 옮겼다([MP-7 K8](docs/maintainability_plan.md#mp-candidates)). Pi의 입실 준비 안전 알림([slackNotifier.js](server/slackNotifier.js) `notifyPreparationSafety`)은 서버에 닿지 못할 때의 길이라 따로다 — 가리지 않는다(Pi가 만든 문장) | [요청 맥락·가리기](tests/handler/s173.observability-request-context.test.js) — 서버 Slack이 가린 문장을 보낸다, 이벤트 링크는 가린 뒤 붙는다, 이벤트·기기 알림의 제한 시간과 "설정 없음", 서버에서 웹훅으로 보내는 곳은 `postSlack`과 Pi 출구뿐 · [조치 안내 링크](tests/unit/s179.operator-runbook-links.test.js) — 가린 뒤 `할 일:` 링크 · [토큰 상태](tests/handler/s80.token-health.test.js) — 실패 알림의 `할 일:` 링크가 살아 있다 · [센서 사전 점검](tests/handler/s142.sensor-precheck.test.js) — 이벤트 알림의 링크 · [기기 넘기기 연결](tests/handler/s169.device-handoff-wiring.test.js) — 기기 알림의 "설정 없음"은 다시 보내지 않는다 · [입실 준비 어댑터](tests/handler/s99.preparation-adapters.test.js) — Pi 입실 준비 알림의 제한 시간 |
| `STA.4.1` | 이상 기준값 — 소음 65dB 초과 3분, 빈방에 기기 가동 30분, 기기 꺼짐 30분(`STA.4`). Pi 감지기가 이 기준으로 재고, 서버는 기록을 받을 때 같은 기준인지 확인해 다르면 422로 거절한다 — Pi는 그 기록만 따로 두고, 밤 결산에 한 줄([DEC-41](error_observability.md#err-todo-rules), `STA>REC.1`) | Pi 감지기 [noiseAnomalyDetector.js](src/application/noiseAnomalyDetector.js) · [vacantEnergyAnomalyDetector.js](src/application/vacantEnergyAnomalyDetector.js) · [deviceOfflineAnomalyDetector.js](src/application/deviceOfflineAnomalyDetector.js)의 상수 한 곳 — 서버 [noiseAnomalies.js](server/noiseAnomalies.js) · [vacantEnergyAnomalies.js](server/vacantEnergyAnomalies.js) · [deviceOfflineAnomalies.js](server/deviceOfflineAnomalies.js)는 그 값을 불러 쓴다(실내 환경 센서의 [guestComplaintAnomalies.js](server/guestComplaintAnomalies.js)와 같은 방식). 2026-12-23 [MP-7 K9](docs/maintainability_plan.md#mp-candidates) 전에는 서버가 같은 숫자를 따로 적었다 | [소음 감지기](tests/handler/s153.rf25-noise-detector.test.js) · [빈방 에너지 감지기](tests/handler/s154.rf25-vacant-energy-detector.test.js) · [기기 꺼짐 감지기](tests/handler/s155.rf25-device-offline-detector.test.js) — Pi 쪽 숫자를 고정하고, 서버 파일이 숫자를 따로 적지 않는지, Pi 감지기가 만든 기록이 서버의 기준 확인을 지나는지(가짜 DB) 본다 · [소음 실제 SQL](tests/integration/s153.rf25-noise-detector-sql.test.js) · [빈방 에너지 실제 SQL](tests/integration/s154.rf25-vacant-energy-detector-sql.test.js) · [기기 꺼짐 실제 SQL](tests/integration/s155.rf25-device-offline-detector-sql.test.js) — Pi 감지기가 만든 기록을 서버가 그대로 받는지 본다 |

규칙이 적힌 자리의 전후 측정은 [유지보수 계획 4절](docs/maintainability_plan.md#mp-measure)을 따른다. 관련 시험 칸에는 같은 뜻이 적힌 코드 자리를 바꿨을 때 실제로 실패하는 시험만 적는다 — 변형 검사로 확인했다([계획 6.2절](docs/maintainability_plan.md#mp-protect)).

<a id="trace-matrix"></a>

## 4. 봇별 지도

칸 설명: **코드** = 그 하위 기능을 정하는 파일 · **근거 규칙** = 그렇게 하기로 한 결정 · **닿는 시험** = 그 코드를 시험 파일이 직접 불러오거나 경로로 가리키는 시험의 [시험 목록](tests/tc-registry.yaml) id(파일 위치·수준도 목록에 있다). 닿는 시험은 손으로 고치지 않는다 — `npm run trace:tests`가 다시 계산해 쓰고, `npm run verify:trace`(verify:pr·full·CI)가 계산과 다르면 실패한다. 한 시험이 여러 하위 기능에 닿을 수 있다. 시험 도우미(`tests/helpers`)를 거쳐서만 그 코드를 실행하는 시험은 세지 않는다 — 공용 도우미 하나가 여러 모듈을 함께 불러와 칸이 잡음이 되기 때문이다.

<a id="sch"></a>

### 4.1 SCH 일정봇

**맡는 것:** 숙소 일정(입실·퇴실), 청소 의무(퇴실마다 언제 청소해야 하나), Pi에 일정 전달. **맡지 않는 것:** 누가 청소하나(WRK) — 배정 여부는 작업봇이 정한 값을 해석 없이 Pi에 나른다([BND-01](#bnd-01)).


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="sch-1"></a>`SCH.1` | 예약 가져오기 | Airbnb iCal을 08:00·22:00과 예약 메일이 올 때 가져온다 | [_icalSync.js](server/cleaning/_icalSync.js), [icalProxy.js](server/icalProxy.js), [icalApiHandlers.js](server/icalApiHandlers.js), [ical.js](api/ical.js), [icalParser.js](src/domain/room-state/icalParser.js), [_gmailHistory.js](server/cleaning/_gmailHistory.js), [calendarSyncService.js](src/application/calendarSyncService.js) | RF-20 · RF-39 · D-016 | TC-AUTH-OPERATOR-AUTH · TC-REC-DATA-PROFILE-INTEGRITY · TC-SCH-BOOKED-CLEANING-TIMELINE · TC-SCH-CALENDAR-SYNC · TC-SCH-CHECKOUT-TIME-CHANGE-SQL · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-SCH-DETAIL-CLEANING-STATUS-TIMEWINDOW · TC-SCH-ICAL-API-HANDLERS · TC-SCH-ICAL-KST-TIMEZONE · TC-SCH-RESERVATION-CHANGES-SQL · TC-SCH-RESERVATION-HISTORY-TIMELINE · TC-SCH-VANISHED-RESERVATIONS · TC-SCH-WATCHER-RESERVATION-SYNC · TC-WRK-CLEANING-TOKEN-PHONE · TC-WRK-JOB-DISPATCH-TIME |
| <a id="sch-2"></a>`SCH.2` | 사라진 예약 정리 | 피드에서 두 번 연속 안 보인 미래 예약은 취소, 퇴실이 없어진 청소는 멈추고 운영자에게 | [_reservationSync.js](server/cleaning/_reservationSync.js), [checkoutGoneSql.js](src/infrastructure/checkoutGoneSql.js) | RF-16 | TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-SCH-RESERVATION-CHANGES-SQL · TC-SCH-VANISHED-RESERVATIONS · TC-SCH-VANISHED-RESERVATIONS-SQL · TC-WRK-CALENDAR-CLEANING-TIMES · TC-WRK-CLEANING-INITIAL-DELIVERY · TC-WRK-CLEANING-PROCESS-CHECK · TC-WRK-JOB-DISPATCH-TIME |
| <a id="sch-3"></a>`SCH.3` | 숙박·청소 의무 발급 | 예약마다 내부 숙박 ID, 퇴실마다 청소 의무 1건(체크아웃 시각·청소 시간을 바꿔도 1건). 지난·앞으로 타임라인 구간 | [_reservationIdentity.js](server/cleaning/_reservationIdentity.js), [reservationHistoryDomain.js](src/domain/reservationHistoryDomain.js), [cleaningScheduleDomain.js](src/domain/cleaningScheduleDomain.js), [_slotChange.js](server/cleaning/_slotChange.js) | DEC-22 · DEC-05 · DEC-28 | TC-SCH-BOOKED-CLEANING-TIMELINE · TC-SCH-RESERVATION-HISTORY-TIMELINE · TC-SCH-RESERVATION-IDENTITY-SQL · TC-SCH-SLOT-CHANGE-CONFIRM · TC-STA-ANOMALY-RECORDING-SQL · TC-STA-GUEST-COMPLAINT-SENSOR-SQL · TC-STA-NOISE-DETECTOR-SQL · TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL · TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL |
| <a id="sch-4"></a>`SCH.4` | 청소 칸 막기 | 구글 캘린더에 청소 칸(블로커)을 요청하는 날 연다. 체크아웃 시각·청소 시간을 바꾸면 막아 둔 칸이 옛 시간대로 남는다고 저장 전에 묻는다 | [_calendar.js](server/cleaning/_calendar.js), [cleaningSlotSettingsDomain.js](src/domain/cleaningSlotSettingsDomain.js) | DEC-07 · DEC-27 | TC-AUTH-TOKEN-HEALTH · TC-REC-REAL-ONLY-SQL · TC-RUNTIME-REDACT · TC-SCH-CALENDAR-BLOCKER · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-SCH-DAILY-RESERVATION-SYNC · TC-SCH-SLOT-CHANGE-CONFIRM · TC-WRK-CLEANING-PROCESS-CHECK |
| <a id="sch-5"></a>`SCH.5` | Pi에 일정 전달 | 지금 예약·청소 일정(시작·끝·배정 여부)을 Pi 워처에 보낸다 — 정기 작업 하루 두 번과, Pi의 퇴실 기록을 받을 때(같은 날 교대에서 다음 손님 예약이 밤까지 늦지 않게, PREP-07), 멈췄던 워처가 돌아올 때(멈춘 동안 바뀐 예약, 기기 DM-Q8) | [watcherReservationSync.js](server/watcherReservationSync.js), [monitoringReservationDomain.js](src/domain/monitoringReservationDomain.js) | RF-27 · RF-52 | TC-SCH-CHECKOUT-RESERVATION-PUSH · TC-SCH-WATCHER-RESERVATION-SQL · TC-SCH-WATCHER-RESERVATION-SYNC · TC-STA-SCHEDULED-CHECKOUT · TC-STA-SCHEDULED-CLEANING · TC-WRK-ICAL-SYNC-ASSIGNMENT-REPAIR |

<a id="dev"></a>

### 4.2 DEV 기기봇

**맡는 것:** 기기 상태 보기·제어, CCTV, 센서 사전 점검, 입실 준비 구간 안의 기기 판단·제어(준비할 기기가 있나·언제 켜나·고장이면 끄기). **맡지 않는 것:** 언제 제어할지 숙소 차원 판단(STA) — 입실 준비는 [BND-02](#bnd-02).


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="dev-1"></a>`DEV.1` | 기기 상태 보기 | 숙소 HA 영역 기기 상태를 서버 중계로 조회 (브라우저 직접 호출 금지) | [api/ha/*](api/ha/%5B...slug%5D.js), [haProxy.js](server/haProxy.js), [haApiHandlers.js](server/haApiHandlers.js), [haAreaTemplate.js](src/domain/haAreaTemplate.js), [haBrowserClient.js](src/infrastructure/haBrowserClient.js) | D-012 · D-035 | TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-WATCHER-AUTH · TC-DEV-HA-API-HANDLERS · TC-REC-DATA-SOURCE-UNIFICATION · TC-RUNTIME-REQUEST-CONTEXT · TC-RUNTIME-SCREEN-ERROR-MESSAGE · TC-RUNTIME-SERVER-ERROR-LEDGER |
| <a id="dev-2"></a>`DEV.2` | CCTV | 워처의 스냅샷 사진 중계 | [snapshot.js](api/camera/snapshot.js) | D-035 | TC-AUTH-OPERATOR-DEVICE-SCOPE |
| <a id="dev-3"></a>`DEV.3` | 상태 전환 기기 제어 | 청소 모드·체류 모드 기기 동작을 실행. 입실 시각이 지나 시작한 입실 준비의 웰컴 조명은 지금 상태를 읽고 바꿔야 할 것만(`executeActionsForCurrentState`, PREP-07). 청소 담당자가 나간 것을 확인하기 전엔 입실 준비 시작 때 조명·환풍기를 끄지 않고, 확인하면 공실 기기 제어(냉난방 빼고, PREP-Q2) | [deviceActionExecutor.js](server/deviceActionExecutor.js), [deviceRoles.js](src/domain/device-control/deviceRoles.js), [stateActions.js](src/domain/device-control/stateActions.js) | DEC-11 | TC-DEV-DEVICE-ACTION-EXECUTOR · TC-DEV-DEVICE-ROLES · TC-DEV-STATE-ACTIONS · TC-STA-TURNOVER-CLEANING-WELCOME |
| <a id="dev-4"></a>`DEV.4` | 센서 점검·기기 건강·정비 예외 | 감지 센서 하루 전·2시간 전 점검, 정기 재시작·펌웨어 예외, 기기 건강 점검 목록(DM)·원인 추정(DMC)·배터리 규칙(B1~B6)·사람에게 넘기기(아침 한 줄·지금 바로 1회·사전 점검 합류·외부 하트비트·감시 멈춤 브리핑·결산 한 줄)·서버가 워처에 직접 묻기(DM-23 워처 응답, 층별 확인·Cloudflare 터널 알림 받기)·기기 관리 화면·월간 기기 점검 | [sensorHealthDomain.js](src/domain/sensorHealthDomain.js), [deviceMaintenanceDomain.js](src/domain/deviceMaintenanceDomain.js), [deviceHealthDomain.js](src/domain/deviceHealthDomain.js), [deviceBatteryDomain.js](src/domain/deviceBatteryDomain.js), [deviceCauseDomain.js](src/domain/deviceCauseDomain.js), [deviceCheckRunDomain.js](src/domain/deviceCheckRunDomain.js), [deviceMaintenanceItemDomain.js](src/domain/deviceMaintenanceItemDomain.js), [deviceHealthStore.js](server/deviceHealthStore.js), [deviceHealthRunner.js](server/deviceHealthRunner.js), [deviceHandoffDomain.js](src/domain/deviceHandoffDomain.js), [heartbeat.js](server/heartbeat.js), [watcherLiveness.js](server/watcherLiveness.js), [deviceMaintenanceScreenDomain.js](src/domain/deviceMaintenanceScreenDomain.js), [deviceMonthlyReportDomain.js](src/domain/deviceMonthlyReportDomain.js), [DeviceMaintenanceView.jsx](src/components/v2/DeviceMaintenanceView.jsx) | DEC-12 · DEC-21 · [기기 유지보수 13절](docs/device_maintenance.md#decisions) | TC-DEV-BATTERY-FORECAST · TC-DEV-CHECK-CATALOG · TC-DEV-CHECK-RUN · TC-DEV-DEVICE-CAUSE-RULES · TC-DEV-DEVICE-HEALTH-CHECKS · TC-DEV-DEVICE-HEALTH-REPORT · TC-DEV-HA-AUTO-RESTART-SETUP · TC-DEV-HANDOFF-SQL · TC-DEV-HANDOFF-WIRING · TC-DEV-HEALTH-ALERT-TIMING · TC-DEV-HEALTH-API · TC-DEV-HEALTH-RUNNER · TC-DEV-HEALTH-WATCHDOG · TC-DEV-HOME-BEACON · TC-DEV-LIVENESS-LADDER · TC-DEV-MAINTENANCE-API · TC-DEV-MAINTENANCE-ITEMS · TC-DEV-MAINTENANCE-ITEMS-SQL · TC-DEV-MAINTENANCE-SCREEN · TC-DEV-MAINTENANCE-SCREEN-SQL · TC-DEV-SENSOR-PRECHECK · TC-DEV-WATCHER-RESPONSE-SQL · TC-DEV-WATCHER-STOP-LINE · TC-DEV-WATCHER-STOP-LINE-SQL · TC-RUNTIME-ERROR-CATALOG · TC-RUNTIME-SCREEN-ERROR-MESSAGE · TC-STA-DEVICE-OFFLINE-DETECTOR · TC-STA-SCHEDULED-CLEANING · TC-UI-APP-SMOKE |
| <a id="dev-5"></a>`DEV.5` | 입실 준비 제어 | 상태봇이 연 준비 구간 안에서: 방 연결이 없으면 꺼짐(겨울엔 끔), 날씨·실내 측정값으로 목표와 시작 시점, 목표 온습도까지 냉난방 제어, 온도 추세로 IR 토글 확인, 고장이면 끄고 실패로 넘김 | [preStayDeviceController.js](src/application/preStayDeviceController.js), [preStayOptimizationDomain.js](src/domain/preStayOptimizationDomain.js), [preparationAdapters.js](server/preparationAdapters.js), [weatherService.js](server/weatherService.js), [weather.js](api/weather.js), [weatherClient.js](src/infrastructure/weatherClient.js) | DEC-01 · DEC-19 · ACT-21 | TC-DEV-PREPARATION-ADAPTERS · TC-DEV-SENSOR-PREPARATION · TC-RUNTIME-ERROR-BOUNDARY · TC-SCH-CHECKOUT-RESERVATION-PUSH · TC-STA-PREPARATION-WINDOW |
| <a id="dev-6"></a>`DEV.6` | 워처 감시 연결 | 워처 상태·설정·수동 이벤트 중계 | [api/monitoring/*](api/monitoring/%5B...slug%5D.js), [monitoringClient.js](src/infrastructure/monitoringClient.js), [monitoringEventHandler.js](server/monitoringEventHandler.js) | D-035 | TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-WATCHER-AUTH · TC-DEV-MANUAL-WATCHER-EVENTS · TC-DEV-MONITORING-CLIENT · TC-REC-DATA-SOURCE-UNIFICATION · TC-RUNTIME-REQUEST-CONTEXT · TC-RUNTIME-SCREEN-ERROR-MESSAGE |

<a id="sta"></a>

### 4.3 STA 상태봇

**맡는 것:** 숙소 상태와 이상 상태, 일정 구간에서 기대한 일이 일어났는지 확인, 입실 준비를 할지·멈출지(숙소 차원, STA.6). **맡지 않는 것:** 기기를 직접 켜고 끄기와 기기 차원 판단(DEV — [BND-02](#bnd-02)), 청소 미배정(WRK — [BND-01](#bnd-01)). 정본: [room-state-machine.md 0절](docs/room-state-machine.md) — 상태는 일정이 정하고 감지는 확인에 쓴다.


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="sta-1"></a>`STA.1` | 숙소 상태 전환 | 예약·청소 일정대로 공실→입실 전→체류→청소대기→청소중→공실. 청소 일정 끝이 다음 손님 입실과 겹치면 청소 끝을 입실 1분 전으로 남기고 입실과 함께 순서대로(PREP-07) | [roomStateDomain.js](src/domain/room-state/roomStateDomain.js), [statusLogDomain.js](src/domain/room-state/statusLogDomain.js), [eventTypes.js](src/config/eventTypes.js) | DEC-10 · DEC-16 · DEC-17 | TC-DEV-MONITORING-CLIENT · TC-DEV-SENSOR-PRECHECK · TC-REC-EVENT-PROVENANCE · TC-REC-EVENT-TYPES · TC-STA-CLEANING-PROBLEMS · TC-STA-ROOM-STATE · TC-STA-SCHEDULED-CHECKIN · TC-STA-SCHEDULED-CHECKOUT · TC-STA-SCHEDULED-CLEANING · TC-STA-TURNOVER-CLEANING-WELCOME |
| <a id="sta-2"></a>`STA.2` | 기대한 일 확인 | 입실·퇴실·청소 담당자 입장을 센서로 확인, 안 되면 문제로 남기고 운영자에게. 청소 끝 뒤 담당자가 나가는 것은 입실 준비 중에도 본다(`awaitingCleanerExit`, PREP-Q2). 워처가 다시 켜져도 10분 안이면 문·움직임 감지를 이어 가고, 더 길면 확인 불가로(PREP-Q3). Pi가 통째로 멈춘 동안 지나간 시점은 워처가 돌아오고 한 시간 뒤 서버가 정기 작업에서 확인 불가(감시 멈춤)로 채운다 — Pi 기록이 없는 것만(기기 DM-Q2) | [suspicionTracker.js](src/application/suspicionTracker.js), [sensorEventGenerator.js](src/application/sensorEventGenerator.js), [watchStopGapDomain.js](src/domain/watchStopGapDomain.js), [watchStopGaps.js](server/watchStopGaps.js) | DEC-11 · DEC-16 · DEC-18 · [기기 유지보수 13절](docs/device_maintenance.md#decisions) | TC-DEV-WATCH-STOP-GAP · TC-DEV-WATCH-STOP-GAP-SQL · TC-STA-CLEANER-EXIT-RESTART · TC-STA-PREP-CLEANER-EXIT · TC-STA-SCHEDULED-CHECKIN · TC-STA-SCHEDULED-CHECKOUT · TC-STA-SCHEDULED-CLEANING · TC-STA-SENSOR-EVENT · TC-STA-SUSPICION-TRACKER · TC-STA-TURNOVER-CLEANING-WELCOME |
| <a id="sta-3"></a>`STA.3` | 체류 중 감시 | 체류 중 센서로 소음 민원 등 판정 | [occupancyMonitor.js](src/application/occupancyMonitor.js), [monitoringThresholds.js](src/config/monitoringThresholds.js) | room-state-machine 9절 | TC-STA-CLEANER-EXIT-RESTART · TC-STA-OCCUPANCY-MONITOR · TC-STA-OCCUPANCY-WATCHER · TC-STA-SCHEDULED-CHECKIN · TC-STA-WATCHER-HA · TC-STA-WATCHER-HA-LIVE |
| <a id="sta-4"></a>`STA.4` | 이상 상태 | 4가지 이상(소음·빈방 에너지·기기 꺼짐·게스트 불만)의 시작→안정화→해결. 이상 생명주기 코드(정책·저장)는 작업봇의 청소 미배정 이상(WRK.6)도 같이 쓴다. 빈방 에너지는 청소 끝 뒤 담당자가 나간 것을 확인하기 전엔 재지 않는다(`vacancyUnconfirmed`, PREP-Q3) | [noiseAnomalyDetector.js](src/application/noiseAnomalyDetector.js), [vacantEnergyAnomalyDetector.js](src/application/vacantEnergyAnomalyDetector.js), [deviceOfflineAnomalyDetector.js](src/application/deviceOfflineAnomalyDetector.js), [environmentSensorAnomalyDetector.js](src/application/environmentSensorAnomalyDetector.js), [noiseAnomalies.js](server/noiseAnomalies.js), [vacantEnergyAnomalies.js](server/vacantEnergyAnomalies.js), [deviceOfflineAnomalies.js](server/deviceOfflineAnomalies.js), [guestComplaintAnomalies.js](server/guestComplaintAnomalies.js), [guestComplaintEmailDomain.js](src/domain/guestComplaintEmailDomain.js), [anomalyPolicyDomain.js](src/domain/anomalyPolicyDomain.js), [anomalyPolicySettings.js](server/anomalyPolicySettings.js), [anomalyRepository.js](server/anomalyRepository.js) | RF-25 · DEC-21 · DEC-23 · DEC-24 | TC-RUNTIME-ERROR-CATALOG · TC-STA-ANOMALY-POLICY · TC-STA-ANOMALY-RECORDING · TC-STA-ANOMALY-RECORDING-SQL · TC-STA-DEVICE-OFFLINE-DETECTOR · TC-STA-DEVICE-OFFLINE-DETECTOR-SQL · TC-STA-GUEST-COMPLAINT-SENSOR · TC-STA-GUEST-COMPLAINT-SENSOR-SQL · TC-STA-NOISE-DETECTOR · TC-STA-NOISE-DETECTOR-SQL · TC-STA-POLICY-SETTINGS-SQL · TC-STA-VACANT-ENERGY-DETECTOR · TC-STA-VACANT-ENERGY-DETECTOR-SQL |
| <a id="sta-5"></a>`STA.5` | 지금 상태 계산 | 저장된 이벤트로 화면에 보일 지금 상태를 계산 | [roomStateFromEventsDomain.js](src/domain/roomStateFromEventsDomain.js) | MD-R04 | TC-STA-CURRENT-STATE-FROM-EVENTS |
| <a id="sta-6"></a>`STA.6` | 입실 준비 판단 | 이 예약을 준비할지·멈출지 — 예약이 바뀌거나 취소되면 멈춤, 방이 준비 가능한가(공실·정비 아님, 입실 시각이 지났어도 손님을 기다리는 중), 입실 전 최대 선행 구간, 입장·퇴실·청소·정비가 일어나면 멈춤([BND-02](#bnd-02)) | [preStayOptimizationController.js](src/application/preStayOptimizationController.js), [preStayPreparationWindow.js](src/domain/preStayPreparationWindow.js) | DEC-10 · DEC-01 | TC-DEV-PREPARATION-WATCHER · TC-DEV-SENSOR-PREPARATION · TC-STA-PREPARATION-WINDOW · TC-STA-SCHEDULED-CHECKOUT · TC-STA-WATCHER-HA |

<a id="sta-pi"></a>

`STA.PI`는 하위 기능이 아니라 **실행 장소**다. Pi 워처 [occupancyWatcher.js](server/occupancyWatcher.js)·[occupancy-watcher-standalone.mjs](scripts/occupancy-watcher-standalone.mjs) 한 프로세스에서 STA.1~3, STA.4 신호 추적, STA.6, DEV.3~5, REC.1 보내기 대기열이 함께 돈다. 닿는 시험: TC-AUTH-WATCHER-AUTH · TC-DEV-MANUAL-WATCHER-EVENTS · TC-DEV-PREPARATION-WATCHER · TC-DEV-SENSOR-PRECHECK · TC-REC-DATA-SOURCE-UNIFICATION · TC-REC-EVENT-DELIVERY · TC-RUNTIME-REQUEST-CONTEXT · TC-SCH-CHECKOUT-RESERVATION-PUSH · TC-STA-CLEANER-EXIT-RESTART · TC-STA-OCCUPANCY-WATCHER · TC-STA-OCCUPIED-ROLLOUT · TC-STA-PREP-CLEANER-EXIT · TC-STA-SCHEDULED-CHECKOUT · TC-STA-SCHEDULED-CLEANING · TC-STA-TURNOVER-CLEANING-WELCOME · TC-STA-WATCHER-SHUTDOWN · TC-TEST-DATA-ISOLATION · TC-TEST-INTEGRATION-ISOLATION

<a id="wrk"></a>

### 4.4 WRK 작업봇

**맡는 것:** 담당자, 요청·거절·배정 확정, 담당자 알림, 청소 미배정 챙기기(이상·문제로 남기고 운영자에게 — [BND-01](#bnd-01)). **맡지 않는 것:** 청소 시각 계산(SCH), 담당자가 실제로 들어왔는지 확인(STA). **이름이 "청소봇"이 아니라 작업봇인 까닭:** 나중에 설비·시설 작업 담당자의 일정도 이 봇이 배정한다(2026-12-21 사용자 결정). 지금 코드는 청소 담당자만 다루고, **설비·시설 작업 담당자 배정은 계획이며 코드가 없다**("정비"는 숙소 상태 값으로만 있다).


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="wrk-1"></a>`WRK.1` | 담당자·앱 연결 | 관리자가 저장한 번호·이메일이 모두 맞을 때만 앱 기기 연결, 담당자 앱, 알림·로그에 쓰는 담당자 표시 이름(전화번호 없이) | [api/workers/*](api/workers/%5B...slug%5D.js), [App.tsx](worker-app/App.tsx), [_cleanerLabel.js](server/cleaning/_cleanerLabel.js) | DEC-09 · ACT-11 · RF-57 | TC-RUNTIME-REQUEST-CONTEXT · TC-WRK-WORKER-REGISTER-GUARD-SQL |
| <a id="wrk-2"></a>`WRK.2` | 요청 시각·발송 | 첫 요청은 시작 14일 전, 같은 날 10분 간격, 닿을 수 있는 사람에게만 | [cleaningDispatchRule.js](src/domain/cleaningDispatchRule.js), [_dispatch.js](server/cleaning/_dispatch.js), [_initialDelivery.js](server/cleaning/_initialDelivery.js), [cleaningRequestStatus.js](src/domain/cleaningRequestStatus.js) | RF-17 · RF-19 · RF-56 | TC-AUTH-TOKEN-HEALTH · TC-REC-REAL-ONLY-SQL · TC-REC-SOURCE-AWARE-DATA-CONTRACT · TC-SCH-CALENDAR-BLOCKER · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-SCH-DAILY-RESERVATION-SYNC · TC-SCH-RESERVATION-CHANGES-SQL · TC-SCH-VANISHED-RESERVATIONS · TC-SCH-VANISHED-RESERVATIONS-SQL · TC-TEST-SERVER-UNBOUND-CALLS · TC-WRK-BULK-ESCALATION-SQL · TC-WRK-CALENDAR-CLEANING-TIMES · TC-WRK-CALENDAR-CLEANING-TIMES-SQL · TC-WRK-CLEANING-DELIVERY-RESULTS · TC-WRK-CLEANING-DISPATCH · TC-WRK-CLEANING-FCM-PUSH · TC-WRK-CLEANING-FOLLOWUP-HANDLER · TC-WRK-CLEANING-INITIAL-DELIVERY · TC-WRK-CLEANING-NOTIFY-CHANNEL · TC-WRK-CLEANING-TOKEN-PHONE · TC-WRK-ICAL-SYNC-ASSIGNMENT-REPAIR · TC-WRK-JOB-CANCELLATION · TC-WRK-JOB-DISPATCH-TIME · TC-WRK-KOREAN-DATES · TC-WRK-REQUEST-STATUS · TC-WRK-SAME-DAY-KOREAN-DATE-SQL |
| <a id="wrk-3"></a>`WRK.3` | 담당자 알림 채널 | 앱 푸시(FCM). 문자 경로는 코드에만 있고 정책상 쓰지 않음 | [_notify.js](server/cleaning/_notify.js), [_push.js](server/cleaning/_push.js), [_pushTag.js](server/cleaning/_pushTag.js), [_sms.js](server/cleaning/_sms.js) | ACT-11 · MD-R07 | TC-AUTH-TOKEN-HEALTH · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-WRK-CLEANING-DELIVERY-RESULTS · TC-WRK-CLEANING-FCM-PUSH · TC-WRK-CLEANING-NOTIFY-CHANNEL · TC-WRK-CLEANING-TOKEN-PHONE · TC-WRK-LEGACY-SMS-RETRY · TC-WRK-SMS-GATEWAY-HEADERS |
| <a id="wrk-4"></a>`WRK.4` | 응답·배정 확정 | 거절 링크, 담당자가 구글 예약 캘린더에 잡은 일정으로 배정, "배정됨"(담당자가 정해진 청소)의 뜻 | [_workerRequests.js](server/cleaning/_workerRequests.js), [_calendarAssign.js](server/cleaning/_calendarAssign.js), [calendarAssignmentDomain.js](src/domain/calendarAssignmentDomain.js), [cleaningAssignedStatus.js](src/domain/cleaningAssignedStatus.js) | RF-14 · DEC-03 · RF-22 | TC-SCH-BOOKED-CLEANING-TIMELINE · TC-SCH-DETAIL-CLEANING-STATUS-TIMEWINDOW · TC-SCH-RESERVATION-HISTORY-TIMELINE · TC-WRK-CALENDAR-ASSIGNMENT-MATCHING · TC-WRK-CALENDAR-CLEANING-TIMES · TC-WRK-CALENDAR-CLEANING-TIMES-SQL · TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL · TC-WRK-ICAL-SYNC-ASSIGNMENT-REPAIR · TC-WRK-JOB-DISPATCH-TIME · TC-WRK-REAL-CLEANER-ASSIGNMENT |
| <a id="wrk-5"></a>`WRK.5` | 하루 전 알림 | 밤 10시에 내일 배정된 청소를 담당자에게 한 번 | [_dayBeforeReminder.js](server/cleaning/_dayBeforeReminder.js) | DEC-13 · ACT-18 | TC-WRK-DAY-BEFORE-REMINDER · TC-WRK-DAY-BEFORE-REMINDER-SQL |
| <a id="wrk-6"></a>`WRK.6` | 청소 미배정·문제·절차 점검 | 다음 체크인 12시간 전부터 담당자 없는 청소를 이상으로(시작→안정화→해결), 취소·시작 시 미배정을 문제로 기록([BND-01](#bnd-01)), 운영자의 청소 취소 규칙, 청소 관리 절차 점검 | [_unassignedAnomalies.js](server/cleaning/_unassignedAnomalies.js), [_problems.js](server/cleaning/_problems.js), [cleaningCancelDomain.js](src/domain/cleaningCancelDomain.js), [cleaningProcessCheckDomain.js](src/domain/cleaningProcessCheckDomain.js) | RF-25 · DEC-15 · RF-32 · RF-18 · DEC-39 | TC-SCH-CALENDAR-BLOCKER · TC-STA-CLEANING-PROBLEMS · TC-TEST-SERVER-UNBOUND-CALLS · TC-WRK-CANCEL-BUTTON · TC-WRK-CLEANING-PROCESS-CHECK · TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL · TC-WRK-CLEANING-UNASSIGNED-DETECTOR · TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL |

<a id="rpt"></a>

### 4.5 RPT 레포트봇

**맡는 것:** 기록을 모아 기간별로 보여주기. **읽기만 한다.** 계획: 자동화 개선율 표시([RF-58](docs/refactoring.md#rules), 이상 기록이 쌓인 뒤). 아침 브리핑·저녁 결산 Slack은 RPT의 일이지만 코드는 [api/cron/*](api/cron/%5B...slug%5D.js) 안(`handleDailyPlan`·`handleDailyResult`)에 있다.


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="rpt-1"></a>`RPT.1` | 기간·집계 | 기간 경계(한국 날짜), 숙소 선택 범위, 이벤트·청소 집계 | [stats.js](api/stats.js), [reportingService.js](src/application/reportingService.js), [statsQueryParser.js](src/application/statsQueryParser.js), [reportingDomain.js](src/domain/reportingDomain.js), [periodDomain.js](src/domain/periodDomain.js), [activeWeekDomain.js](src/domain/activeWeekDomain.js), [futureWeekDomain.js](src/domain/futureWeekDomain.js), [selectionScopeDomain.js](src/domain/selectionScopeDomain.js), [cleaningJobRepository.js](src/infrastructure/cleaningJobRepository.js) | D-017 · ACT-08 | TC-AUTH-OPERATOR-AUTH · TC-DEV-SENSOR-PRECHECK · TC-DEV-WATCH-STOP-GAP-SQL · TC-REC-CLEANING-DEMO-CONTRACT-SQL · TC-REC-DATA-PROFILE-INTEGRITY · TC-REC-PROPERTY-IDENTITY · TC-RPT-ACTIVE-MATRIX · TC-RPT-CALENDAR-THIS-MONTH-MIXED · TC-RPT-CHECKOUT-GONE-SQL · TC-RPT-CLEANING-PLAN-UNIFIED · TC-RPT-DETAIL-PERIOD-HIGHLIGHT · TC-RPT-FUTURE-PANEL-COLLAPSE · TC-RPT-FUTURE-WEEK-REPORT · TC-RPT-KPI-CALCULATION · TC-RPT-MAINTENANCE-STATE-SQL · TC-RPT-METRIC-DRILLDOWN · TC-RPT-MONTHLY-CALENDAR · TC-RPT-MONTHLY-INSIGHTS · TC-RPT-MULTI-PROPERTY-STATS · TC-RPT-OPERATIONAL-METRICS-SUMMARY · TC-RPT-PERIOD-CALCULATION · TC-RPT-PERIOD-HIGHLIGHT · TC-RPT-PERIOD-OFFSETS · TC-RPT-PRE-STAY-CONSISTENCY · TC-RPT-PRE-STAY-CONTEXT · TC-RPT-RATE-ELIGIBILITY · TC-RPT-REPORT-CONTRACT · TC-RPT-REPORT-SCOPE-AUDIT · TC-RPT-REVIEW-FIXES · TC-RPT-SCREEN-WORDING · TC-RPT-SELECTION-SCOPE · TC-RPT-SENSOR-PREPARATION-REPORT · TC-RPT-STATS-SERVICE · TC-RPT-SUMMARY-SENTENCE · TC-RPT-VIOLATION-DETAIL · TC-RPT-WEEKLY-INSIGHTS · TC-RUNTIME-ERROR-BOUNDARY · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-SCH-RESERVATION-HISTORY-TIMELINE · TC-STA-CURRENT-STATE-FROM-EVENTS · TC-STA-SCHEDULED-CHECKOUT · TC-STA-SCHEDULED-CLEANING · TC-TEST-SERVER-UNBOUND-CALLS |
| <a id="rpt-2"></a>`RPT.2` | 안심지수·운영 지표 | 7개 운영 지표, 안심지수, 요약 문장 등급 | [operationalMetricsDomain.js](src/domain/operationalMetricsDomain.js), [metricRowDomain.js](src/domain/metricRowDomain.js), [reportSummaryDomain.js](src/domain/reportSummaryDomain.js) | DEC-02 · RF-26 · DEC-20 · D-026 | TC-RPT-EVENTMATRIX-FIXES · TC-RPT-OPERATIONAL-METRICS-SUMMARY · TC-RPT-PRE-STAY-CONSISTENCY · TC-RPT-PRE-STAY-CONTEXT · TC-RPT-RATE-ELIGIBILITY · TC-RPT-SCREEN-CRITERIA-FIXES · TC-RPT-SCREEN-WORDING · TC-RPT-SHARED-COMPONENTS |
| <a id="rpt-3"></a>`RPT.3` | 문제 목록·드릴다운 | 건수를 누르면 뜨는 문제 한 줄 목록 | [metricDrilldownDomain.js](src/domain/metricDrilldownDomain.js), [violationDetailDomain.js](src/domain/violationDetailDomain.js) | D-018 | TC-RPT-CLEANING-PLAN-UNIFIED · TC-RPT-FUTURE-PANEL-COLLAPSE · TC-RPT-METRIC-DRILLDOWN · TC-RPT-PRE-STAY-CONSISTENCY · TC-RPT-SENSOR-PREPARATION-REPORT · TC-RPT-VIOLATION-DETAIL · TC-STA-SCHEDULED-CHECKOUT · TC-STA-SCHEDULED-CLEANING |
| <a id="rpt-4"></a>`RPT.4` | 발견된 패턴 | 월·주 레포트 요약 아래 규칙 기반 인사이트 최대 3문장 | [insightDomain.js](src/domain/insightDomain.js), [insightActionGuideDomain.js](src/domain/insightActionGuideDomain.js) | D-027 · D-028 · D-029 | TC-RPT-INSIGHT-DRILLDOWN · TC-RPT-MONTHLY-INSIGHTS · TC-RPT-REVIEW-FIXES · TC-RPT-WEEKLY-INSIGHTS |
| <a id="rpt-5"></a>`RPT.5` | 캘린더 | 대시보드 월 캘린더 칸, "지금" 표시, 청소 배정 완료·미배정 | [monthlyCalendarDomain.js](src/domain/monthlyCalendarDomain.js), [nowMarkerDomain.js](src/domain/nowMarkerDomain.js) | D-020 · D-021 · ACT-14 | TC-DEV-SENSOR-PRECHECK · TC-RPT-CALENDAR-DAY-ACTIONS · TC-RPT-CALENDAR-DAY-NAVIGATION · TC-RPT-CALENDAR-THIS-MONTH-MIXED · TC-RPT-CHECKOUT-GONE-SQL · TC-RPT-CLEANING-PLAN-UNIFIED · TC-RPT-MONTHLY-CALENDAR · TC-RPT-NOW-MARKER · TC-SCH-RESERVATION-HISTORY-TIMELINE · TC-STA-CLEANING-PROBLEMS · TC-STA-SCHEDULED-CHECKOUT · TC-STA-SCHEDULED-CLEANING · TC-WRK-KOREAN-DATES |
| <a id="rpt-6"></a>`RPT.6` | 데모 레포트 | 가상 숙소용 레포트 데이터 | [demoReportingService.js](src/application/demoReportingService.js) | DEC-20 | TC-DEMO-CLEANING-STATS · TC-REC-DATA-PROFILE-INTEGRITY · TC-RPT-RATE-ELIGIBILITY · TC-RPT-REPORT-CONTRACT · TC-RPT-SCREEN-WORDING · TC-RPT-VIOLATION-DETAIL · TC-UI-APP-SMOKE |

<a id="rec"></a>

### 4.6 REC 기록 (공통 기반)

**맡는 것:** 이벤트·문제·이상 원장, 식별자, 실제/가상 구분, 숙소 기준 정보. **맡지 않는 것:** 판단. 지금 이상 기록 저장은 STA.4의 [anomalyRepository.js](server/anomalyRepository.js)가 생명주기와 함께 갖고 있다(작업봇의 청소 미배정 이상도 이 코드를 쓴다).


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="rec-1"></a>`REC.1` | 이벤트 원장 | Pi 이벤트 수신·검증·중복 방지·저장 — `/api/events/write` → Postgres(KV는 안 쓴다). Pi 쪽 보내기 대기열은 워처의 `preparationOutbox`([STA>REC.1](#i-sta-rec)) | [api/events/*](api/events/%5B...slug%5D.js)의 `write` 블록, [eventValidation.js](src/domain/eventValidation.js)(`validateWriteEvent`), [eventRepository.js](src/infrastructure/eventRepository.js). 뿌리 `POST /api/events`의 옛 경로(eventService·KV)는 2026-12-14에 지웠다 | RF-06 · RF-55 · D-014 | TC-AUTH-OPERATOR-AUTH · TC-AUTH-SECRET-COMPARE · TC-DEV-HANDOFF-WIRING · TC-DEV-HEALTH-API · TC-DEV-HOME-BEACON · TC-DEV-LIVENESS-LADDER · TC-DEV-MAINTENANCE-API · TC-DEV-TUNNEL-ALERT · TC-DEV-WATCH-STOP-GAP-SQL · TC-DEV-WATCHER-STOP-LINE-SQL · TC-REC-EVENT-INGESTION-AUTH · TC-REC-EVENT-PROVENANCE · TC-REC-EVENT-VALIDATION · TC-REC-EVENTS-HISTORY-PERIOD · TC-RPT-MAINTENANCE-STATE-SQL · TC-RPT-MULTI-PROPERTY-STATS · TC-RPT-PRE-STAY-CONTEXT · TC-RUNTIME-REQUEST-CONTEXT · TC-STA-CLEANING-PROBLEMS · TC-STA-CURRENT-STATE-FROM-EVENTS |
| <a id="rec-2"></a>`REC.2` | 숙소 식별자 | 숙소 이름 = ID, 이름을 바꾸면 이력을 한 번에 이전 | [propertyIdentityDomain.js](src/domain/propertyIdentityDomain.js), [propertyNameDomain.js](src/domain/propertyNameDomain.js), [propertyRenameRepository.js](src/infrastructure/propertyRenameRepository.js) | D-016 · D-031 · D-032 | TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-REC-PROPERTY-IDENTITY · TC-REC-PROPERTY-RENAME-INTEGRITY · TC-RPT-PROPERTY-NAME-DISPLAY · TC-RUNTIME-ERROR-CATALOG · TC-SCH-WATCHER-RESERVATION-SYNC |
| <a id="rec-3"></a>`REC.3` | 실제/가상 구분 | REAL·SIMULATED·DEMO 데이터 구분, 가상 데이터 생성 | [dataProfile.js](src/config/dataProfile.js), [dataSimulator.js](src/data/dataSimulator.js), [data-simulator.mjs](scripts/data-simulator.mjs), [seed-simulated-data.mjs](scripts/seed-simulated-data.mjs) | RF-11 · D-032 | TC-REC-DATA-PROFILE-INTEGRITY · TC-REC-DATA-SIMULATOR · TC-REC-EVENT-PROVENANCE · TC-REC-SIMULATED-SEED-TRANSACTION · TC-REC-SIMULATED-SEED-TRANSACTION-SQL · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-WRK-JOB-DISPATCH-TIME |
| <a id="rec-4"></a>`REC.4` | 숙소 기준 정보 | 숙소 설정(퇴실 시각·청소 시간·기기), Pi 메타데이터, 공개·비공개 설정 | [properties.js](api/properties.js), [propertiesStore.js](server/propertiesStore.js), [configApiHandlers.js](server/configApiHandlers.js), [publicConfig.js](src/config/publicConfig.js), [privateConfig.js](src/config/privateConfig.js) | D-031 · D-009 · RF-45 | TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-WATCHER-AUTH · TC-REC-CLEANING-DEMO-CONTRACT · TC-REC-DATA-SOURCE-UNIFICATION · TC-REC-NO-HARDCODED-ENTITY-IDS · TC-REC-PRIVATE-CONFIG · TC-RUNTIME-REQUEST-CONTEXT · TC-TEST-DATA-ISOLATION |

<a id="auth"></a>

### 4.7 AUTH 권한 (공통 기반)

**맡는 것:** 사람의 로그인·세션, 숙소 범위, 시스템이 받는 비밀값, 외부 토큰 만료.


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="auth-1"></a>`AUTH.1` | 로그인·세션 | 비밀번호 로그인, 12시간 서명 쿠키 | [operatorAuth.js](server/auth/operatorAuth.js), [authDb.js](server/auth/authDb.js), [config.js](api/config.js) | D-033 | TC-AUTH-OPERATOR-AUTH · TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-OPERATOR-SCOPE-HANDLERS · TC-DEV-MAINTENANCE-API · TC-REC-CLEANING-DEMO-CONTRACT · TC-REC-CLEANING-DEMO-CONTRACT-SQL · TC-REC-DATA-PROFILE-INTEGRITY · TC-REC-DATA-SOURCE-UNIFICATION · TC-REC-EVENTS-HISTORY-PERIOD · TC-REC-PROPERTY-IDENTITY-INTEGRITY · TC-REC-PROPERTY-NAME-UNIQUE-SQL · TC-REC-SOURCE-AWARE-DATA-CONTRACT · TC-RUNTIME-REQUEST-CONTEXT · TC-SCH-CHECKOUT-TIME-CHANGE-SQL · TC-SCH-SCREEN-RESERVATION-SYNC · TC-WRK-CLEANING-ADMIN-ROUTES · TC-WRK-CLEANING-API-ROUTING · TC-WRK-CLEANING-DISPATCH · TC-WRK-CLEANING-INTEGRATION · TC-WRK-JOB-CANCELLATION · TC-WRK-PROPERTY-CLEANING-STATUS-MATCH · TC-WRK-PROPERTY-CLEANING-STATUS-SQL · TC-WRK-WORKER-APPROVAL · TC-WRK-WORKER-REGISTER-GUARD-SQL |
| <a id="auth-2"></a>`AUTH.2` | 운영자 계정·숙소 범위 | 운영자 계정, 배정된 숙소만 조회 | [operatorAccounts.js](server/auth/operatorAccounts.js), [operatorAdmin.js](server/auth/operatorAdmin.js) | D-034 | TC-AUTH-OPERATOR-ACCOUNTS · TC-AUTH-OPERATOR-AUTH · TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-OPERATOR-LIST-SQL · TC-AUTH-OPERATOR-SCOPE-HANDLERS · TC-DEV-MAINTENANCE-API · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-WRK-JOB-CANCELLATION |
| <a id="auth-3"></a>`AUTH.3` | 기기·워처 범위 | 운영자의 스마트홈·CCTV 요청을 자기 숙소로 제한 | [haScope.js](server/auth/haScope.js), [watcherScope.js](server/auth/watcherScope.js) | D-035 | TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-WATCHER-AUTH · TC-RUNTIME-REQUEST-CONTEXT |
| <a id="auth-4"></a>`AUTH.4` | 받는 비밀값 | Pi·웹훅·정기 작업이 보내는 비밀값을 상수 시간 비교 | [secretMatch.js](server/auth/secretMatch.js), [watcherAuth.js](server/watcherAuth.js) | RF-21 · RF-44 | TC-AUTH-SECRET-COMPARE · TC-AUTH-WATCHER-AUTH · TC-REC-DATA-SOURCE-UNIFICATION · TC-REC-EVENT-PROVENANCE · TC-RUNTIME-REQUEST-CONTEXT · TC-WRK-CALENDAR-CLEANING-TIMES-SQL |
| <a id="auth-5"></a>`AUTH.5` | 외부 토큰·Watch 만료 | 구글 로그인 토큰·Watch 채널 상태 추적 — Calendar Watch는 캘린더마다(숙소 이름으로 알림) | [_tokenHealth.js](server/cleaning/_tokenHealth.js), [_calendarWatch.js](server/cleaning/_calendarWatch.js) | RF-40 · RF-41 · DEC-37 | TC-AUTH-TOKEN-HEALTH · TC-SCH-CALENDAR-WATCH-LIST-SQL |

<a id="alr"></a>

### 4.8 ALR 알림 (공통 기반)

**맡는 것:** 운영자에게 넘기는 단일 출구. **언제 보낼지는 각 봇이 정한다.** Pi가 넘기는 알림은 Slack + HA 앱 둘 다(DEC-16) — HA 앱 알림은 Pi 워처 안에 있다.


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="alr-1"></a>`ALR.1` | Slack 출구 | 운영자 Slack 알림 — 서버는 `_slack.js` 하나가 가린 뒤 보낸다(`ALR.1.1`). Pi의 입실 준비 안전 알림만 `slackNotifier.js`. 사람이 움직일 청소·정기 작업 알림은 끝에 [운영자 조치 안내](docs/operator-runbook.md) 링크 한 줄 | [slackNotifier.js](server/slackNotifier.js), [_slack.js](server/cleaning/_slack.js), [_runbook.js](server/cleaning/_runbook.js) | DEC-16 · DEC-36 | TC-AUTH-TOKEN-HEALTH · TC-DEV-SENSOR-PRECHECK · TC-REC-EVENTS-HISTORY-PERIOD · TC-RUNTIME-REQUEST-CONTEXT · TC-RUNTIME-RUNBOOK-LINKS · TC-SCH-VANISHED-RESERVATIONS · TC-WRK-CALENDAR-CLEANING-TIMES · TC-WRK-JOB-DISPATCH-TIME · TC-WRK-KOREAN-DATES |

<a id="clk"></a>

### 4.9 CLK 시계 (공통 기반)

**맡는 것:** 정해진 시각에 봇을 깨운다. **깨운 뒤의 일은 맡지 않는다.** Pi 안의 30초 감시 타이머는 STA.PI에 있다.


| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="clk-1"></a>`CLK.1` | 정기 작업 | 08:00 morning · 22:00 evening이 하위 작업을 부른다 | [api/cron/*](api/cron/%5B...slug%5D.js) | RF-20 · MD-R09 | TC-AUTH-SECRET-COMPARE · TC-AUTH-TOKEN-HEALTH · TC-RUNTIME-REQUEST-CONTEXT · TC-SCH-CALENDAR-BLOCKER · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-SCH-DAILY-RESERVATION-SYNC · TC-SCH-VANISHED-RESERVATIONS · TC-SCH-VANISHED-RESERVATIONS-SQL · TC-SCH-WATCHER-RESERVATION-SYNC · TC-TEST-SERVER-UNBOUND-CALLS · TC-WRK-CLEANING-DELIVERY-RESULTS · TC-WRK-CLEANING-FCM-PUSH · TC-WRK-JOB-DISPATCH-TIME · TC-WRK-KOREAN-DATES |

<a id="entry-points"></a>

## 5. 진입점 → 봇

Vercel 함수 12개 한도 때문에 주소 묶음과 봇이 일치하지 않는다. 특히 `api/cleaning/*` 한 파일이 여러 봇의 요청을 받는다. 진입점은 외부 연결(받는 쪽)이며, 먼저 `AUTH>진입점`을 거친다.

| 진입점 | 부르는 쪽 | 요청 → 키 |
| --- | --- | --- |
| [api/config.js](api/config.js) (`/api/auth/*`) | 운영 웹 | 로그인·세션 → `AUTH.1` |
| [api/stats.js](api/stats.js) (`/api/stats*`) | 운영 웹 | `RPT.1`~`RPT.6` |
| [api/cleaning/*](api/cleaning/%5B...slug%5D.js) | 운영 웹·담당자 링크·Google | properties → `REC.4` · stats → `RPT.5` · cleaners → `WRK.1` · operators → `AUTH.2` · anomaly-policy → `STA.4` · jobs·dispatch → `WRK.2`·`WRK.4` · blockers·bootstrap·blocker-cleanup → `SCH.4` · ical-sync → `SCH.1` · gmail-watch·calendar-watch → `AUTH.5` · calendar-scan·calendar-webhook·`c`·`d` → `WRK.4` · gmail-webhook → `SCH.1`·`STA.4` |
| [api/workers/*](api/workers/%5B...slug%5D.js) | 담당자 앱 | register·heartbeat·token·profile → `WRK.1` · requests → `WRK.4` |
| [api/events/*](api/events/%5B...slug%5D.js) | Pi 워처·운영 웹·Cloudflare 알림·외부 감시 서비스·HA 본체(집 안 신호) | write → `REC.1`(+ `STA.4` 서버 판정 · 퇴실 기록이면 `SCH.5`) · history → `RPT.1` · device-health·device-registry(Pi)·device-maintenance(운영 웹)·tunnel-alert(Cloudflare)·health(외부 감시 서비스 — 층별 확인)·home-beacon(HA 본체 — 집 안 신호) → `DEV.4` |
| [api/ha/*](api/ha/%5B...slug%5D.js) | 운영 웹 | `DEV.1` (`AUTH.3` 검사) |
| [api/monitoring/*](api/monitoring/%5B...slug%5D.js) | 운영 웹 | `DEV.6` (`AUTH.3` 검사) |
| [api/camera/snapshot.js](api/camera/snapshot.js) | 운영 웹 | `DEV.2` (`AUTH.3` 검사) |
| [api/properties.js](api/properties.js) | 운영 웹·Pi | `REC.4` |
| [api/ical.js](api/ical.js) | 운영 웹(관리자) | `SCH.1` |
| [api/weather.js](api/weather.js) | 운영 웹·Pi | `DEV.5` |
| [api/cron/*](api/cron/%5B...slug%5D.js) | Vercel cron | `CLK.1` → `SCH.1`·`SCH.5`·`WRK.2`~`WRK.6`·`DEV.4`·`AUTH.5`·RPT 브리핑 |

`api/cleaning/*`에 닿는 시험(여러 봇): TC-AUTH-OPERATOR-AUTH · TC-AUTH-OPERATOR-SCOPE-HANDLERS · TC-AUTH-SECRET-COMPARE · TC-AUTH-TOKEN-HEALTH · TC-REC-PROPERTY-IDENTITY · TC-RPT-ACTIVE-MATRIX · TC-RPT-REPORT-SCOPE-AUDIT · TC-RPT-VIOLATION-DETAIL · TC-RUNTIME-ERROR-BOUNDARY · TC-RUNTIME-REQUEST-CONTEXT · TC-SCH-CLEANING-DAY-SLOTS-SQL · TC-SCH-DAILY-RESERVATION-SYNC · TC-SCH-SCREEN-RESERVATION-SYNC · TC-SCH-VANISHED-RESERVATIONS · TC-TEST-SERVER-UNBOUND-CALLS · TC-WRK-BULK-ESCALATION-SQL · TC-WRK-CALENDAR-CLEANING-TIMES · TC-WRK-CALENDAR-CLEANING-TIMES-SQL · TC-WRK-CLEANING-API-ROUTING · TC-WRK-CLEANING-DELIVERY-RESULTS · TC-WRK-CLEANING-INITIAL-DELIVERY · TC-WRK-CLEANING-PROCESS-CHECK · TC-WRK-CLEANING-TOKEN-PHONE · TC-WRK-ICAL-SYNC-ASSIGNMENT-REPAIR · TC-WRK-JOB-DISPATCH-TIME · TC-WRK-KOREAN-DATES · TC-WRK-WORKER-REQUEST-HISTORY

<a id="user-paths"></a>

## 6. 사용자 시나리오 → 지나가는 키

사용자 시나리오는 별도 계층이 아니라 봇을 가로지르는 **경로**다. 상위 수용 시험은 이 경로 하나를 처음부터 끝까지 확인한다. 시나리오를 열다섯 가지 일로 줄인 유스케이스(`UCD-`)와 그 그림은 [actor_ui_scenarios.md 핵심 유스케이스](actor_ui_scenarios.md#use-cases)에 있다 — 유스케이스마다 이 표의 시나리오로 이어진다.

| 액터 | 시나리오 | 경로 | 상세 |
| --- | --- | --- | --- |
| AC-01 관리자 | 운영자와 숙소 범위를 관리한다 | `AUTH.1` → `AUTH.2` → `REC.4` | [SCN-01](actor_ui_scenarios.md#admin-scenarios) |
| AC-02 운영자 | 맡은 숙소의 현황을 본다 | `AUTH.1` → `AUTH.2` → `RPT.1`~`RPT.5` → `STA.5` → `DEV.1`·`DEV.2` (`AUTH.3`) | [SCN-02](actor_ui_scenarios.md#operator-scenarios) |
| AC-03 호스트 | 청소 협의 연락처가 된다 | `SCH.1` → `SCH.3` → `SCH>WRK.2` → `WRK.2` → `WRK.3` → `WRK.4` → `RPT.5` | [SCN-03](actor_ui_scenarios.md#host-scenarios) |
| AC-04 청소 담당자 | 처음 앱을 연결한다 | `WRK.1` → `IF-EXT06` | [SCN-04](actor_ui_scenarios.md#cleaner-scenarios) |
| AC-04 청소 담당자 | 요청을 받고 응답한다 | `SCH.3` → `SCH>WRK.2` → `WRK.2` → `WRK.3` → `IF-EXT06` → `WRK.4` → `WRK>SCH.5` → `SCH.5` | [SCN-05](actor_ui_scenarios.md#cleaner-response-scenarios) |
| AC-05 게스트 | 예약부터 퇴실까지 | `SCH.1` → `SCH.3` → `SCH>STA.1` → `STA.6` → `STA>DEV.5` → `DEV.5` → `STA.1`·`STA.2` (+ `DEV>STA.2`) → `STA>DEV.3` → `STA.3`·`STA.4` → `STA>REC.1` → `REC.1` → `REC>RPT` | [SCN-06](actor_ui_scenarios.md#guest-scenarios) |
| 가상 현장관리자 | 사람 없이 동기화·점검하고, 확인 안 되면 넘긴다 | `CLK.1` → `SCH.1`·`SCH.5`·`WRK.2`·`WRK.5`·`WRK.6`·`DEV.4` → `*>ALR` · Pi에서 `STA.2`·`STA.4` → `*>ALR` | [SCN-07](actor_ui_scenarios.md#system-scenarios) |

처음 제품 시나리오 S01~S05와의 관계([7절](actor_ui_scenarios.md#legacy-scenarios)): S01 체크인 전날 → `STA.6`·`DEV.5` · S02 체크인 → `STA.1`·`STA.2` · S03 체류 → `STA.3`·`STA.4` · S04 퇴실·청소 → `STA.2`·`DEV.3`·`WRK` · S05 정산 → 데모만 있음(7절).

<a id="outside-map"></a>

## 7. 지도 밖

| 무엇 | 파일 | 닿는 시험 | 이유 |
| --- | --- | --- | --- |
| 화면 | `src/components/`, `src/hooks/`, `src/data/`(화면용 목업), `src/lib/`, `src/utils/toast.js`, `worker-app/` | TC-AUTH-OPERATOR-AUTH · TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-TOKEN-HEALTH · TC-DEMO-CLEANING-STATS · TC-DEV-MONITORING-CLIENT · TC-REC-DATA-PROFILE-INTEGRITY · TC-REC-DATA-SIMULATOR · TC-REC-PROPERTY-IDENTITY · TC-REC-SIMULATED-SEED-TRANSACTION · TC-REC-SIMULATED-SEED-TRANSACTION-SQL · TC-RPT-CALENDAR-DAY-NAVIGATION · TC-RPT-CALENDAR-THIS-MONTH-MIXED · TC-RPT-CLEANING-PLAN-UNIFIED · TC-RPT-DETAIL-PERIOD-HIGHLIGHT · TC-RPT-FUTURE-PANEL-COLLAPSE · TC-RPT-MONTHLY-INSIGHTS · TC-RPT-NOW-MARKER · TC-RPT-OPERATIONAL-METRICS-SUMMARY · TC-RPT-PERIOD-HIGHLIGHT · TC-RPT-PERIOD-OFFSETS · TC-RPT-PROPERTY-NAME-DISPLAY · TC-RPT-RATE-ELIGIBILITY · TC-RPT-REPORT-CONTRACT · TC-RPT-REPORT-SCOPE-AUDIT · TC-RPT-REVIEW-FIXES · TC-RPT-SCREEN-CRITERIA-FIXES · TC-RPT-SCREEN-WORDING · TC-RPT-SELECTION-SCOPE · TC-RPT-VIOLATION-DETAIL · TC-RUNTIME-SCREEN-ERROR-MESSAGE · TC-SCH-BOOKED-CLEANING-TIMELINE · TC-SCH-DETAIL-CLEANING-STATUS-TIMEWINDOW · TC-SCH-RESERVATION-HISTORY-TIMELINE · TC-SCH-SLOT-CHANGE-CONFIRM · TC-SCH-WATCHER-RESERVATION-SYNC · TC-TEST-SERVER-UNBOUND-CALLS · TC-UI-CODE-RULES · TC-UI-DEMO-TAB-NOTICE · TC-UI-LIST-NAV-ABOVE-REPORT · TC-UI-MOBILE-REPORT-LAYOUT · TC-UI-MOBILE-UI-LOGIC · TC-UI-MONTHLY-NAV-STYLE-REORDER · TC-UI-TOAST-REQUEST-NUMBER · TC-UI-V1-ICAL-RELAY · TC-WRK-CANCEL-BUTTON · TC-WRK-CLEANING-PROCESS-CHECK · TC-WRK-ICAL-SYNC-ASSIGNMENT-REPAIR | 사용자 축. 화면 → 봇 연결은 [6절](#user-paths)과 [화면 → API 표](actor_ui_scenarios.md#screen-data-map) |
| v1 데모 | [checkinPreparationService.js](src/application/checkinPreparationService.js), [checkinService.js](src/application/checkinService.js), [checkoutService.js](src/application/checkoutService.js), [settlementService.js](src/application/settlementService.js), [monitoringService.js](src/application/monitoringService.js), [bookingDomain.js](src/domain/bookingDomain.js), [checkinDomain.js](src/domain/checkinDomain.js), [checkoutDomain.js](src/domain/checkoutDomain.js), [pinDomain.js](src/domain/pinDomain.js), [messageDomain.js](src/domain/messageDomain.js), [revenueDomain.js](src/domain/revenueDomain.js), [sensorDomain.js](src/domain/sensorDomain.js), [haBrowserPolling.js](src/infrastructure/haBrowserPolling.js), [operationsModel.js](src/config/operationsModel.js), [settlementSchedule.js](src/utils/settlementSchedule.js) | TC-DEMO-CHECKIN-DAY-FLOW · TC-DEMO-CHECKIN-WINDOW · TC-DEMO-CHECKOUT-CLEANING · TC-DEMO-CHECKOUT-CLEANING-FLOW · TC-DEMO-DAY-BEFORE-FLOW · TC-DEMO-MONTHSTART · TC-DEMO-SENSOR-THRESHOLDS · TC-DEMO-SETTLEMENT · TC-DEMO-SETTLEMENT-FLOW · TC-DEMO-STAY-MONITORING-FLOW · TC-DEMO-TOMORROW-CHECKINS | v1 화면에서만 쓰인다. 운영 경로가 아니다. `docs/scenarios.yaml`(S01~S05)과 `npm run verify:scenarios`가 이 경로를 검사한다 |
| 쓰이지 않는 코드 | [haClient.js](src/infrastructure/haClient.js), [haWebSocket.js](src/infrastructure/haWebSocket.js), [futureReportDomain.js](src/domain/futureReportDomain.js) | TC-UNUSED-FUTURE-REPORT | 운영 코드에서 부르는 곳이 없다. `futureReportDomain.js`의 기기 준비 판정은 D-019 보류 |
| 실행 보조 | [logTimestamps.js](server/logTimestamps.js), [httpBoundary.js](server/observability/httpBoundary.js), [errorCatalog.js](server/observability/errorCatalog.js), [logger.js](server/observability/logger.js), [redact.js](server/observability/redact.js), [requestContext.js](server/observability/requestContext.js), [console.js](server/observability/console.js), [appError.js](src/domain/appError.js), [apiResponse.js](src/infrastructure/apiResponse.js), [pgConnectionString.js](server/db/pgConnectionString.js), [serverErrorLedger.js](server/observability/serverErrorLedger.js) | TC-AUTH-OPERATOR-DEVICE-SCOPE · TC-AUTH-TOKEN-HEALTH · TC-AUTH-WATCHER-AUTH · TC-DEV-HOME-BEACON · TC-DEV-LIVENESS-LADDER · TC-REC-DATA-SOURCE-UNIFICATION · TC-REC-EVENT-PROVENANCE · TC-RUNTIME-ERROR-BOUNDARY · TC-RUNTIME-ERROR-CATALOG · TC-RUNTIME-PG-SSLMODE · TC-RUNTIME-REDACT · TC-RUNTIME-REQUEST-CONTEXT · TC-RUNTIME-SCREEN-ERROR-MESSAGE · TC-RUNTIME-SERVER-ERROR-LEDGER · TC-RUNTIME-WATCHER-LOG-TIMESTAMPS · TC-WRK-ICAL-SYNC-ASSIGNMENT-REPAIR | Pi 로그 시각(RF-30). API 오류 경계·응답 code 목록·구조화 로그·가리기·공통 오류 타입([error_observability.md](error_observability.md) 8절 1~5번), 요청 맥락(한 요청의 로그에 같은 요청 번호·호출자)·서버 console 구조화(10절) — api/* 12개 진입 파일이 모두 거친다. 운영 DB 접속 주소의 sslmode 를 verify-full 로(DEC-38) — DB 에 붙는 서버·스크립트가 모두 거친다. 5xx 를 KV 에 14일 남기고 밤 결산에 한 줄(DEC-35) |
| 기반 시험 | — | TC-TEST-CSP-POLICY · TC-TEST-DATA-ISOLATION · TC-TEST-DECISION-RULES · TC-TEST-ERD-GENERATOR · TC-TEST-FIELD-MANAGER-REPLACEMENT · TC-TEST-INTEGRATION-ISOLATION · TC-TEST-INTEGRATION-NETWORK-GUARD · TC-TEST-ISOLATION-GUARD · TC-TEST-NO-PRODUCTION-NETWORK · TC-TEST-RUNNER-CLASSIFICATION · TC-TEST-SERVER-UNBOUND-CALLS · TC-TEST-SHARED-RUNTIME · TC-TEST-STRUCTURE-BASELINE · TC-TEST-TC-REGISTRY · TC-TEST-TRACE-TESTS · TC-TEST-USECASE-DIAGRAM · TC-TEST-VERIFICATION-REPORT | 특정 봇이 아니라 시험 격리·운영 요청 차단·시험 분류·CSP·ERD·유스케이스 그림을 지킨다 |

<a id="tr-01"></a><a id="tr-02"></a><a id="tr-03"></a><a id="tr-04"></a><a id="tr-05"></a><a id="tr-06"></a><a id="tr-07"></a><a id="tr-08"></a><a id="tr-09"></a><a id="tr-10"></a><a id="tr-11"></a><a id="tr-12"></a><a id="tr-13"></a>

## 8. 이전 TR 키 → 새 키

2026-11-26까지 이 문서는 TR-01~13으로 나뉘어 있었다. 옛 링크(`#tr-10` 등)는 이 절로 온다. 옛 표 전체: `git show 562b353:documentation_traceability.md`.

| 옛 키 | 옛 주제 | 새 키 |
| --- | --- | --- |
| TR-01 | 숙소 상태 머신 | `STA.1` · `STA.2` · `STA.PI` |
| TR-02 | 센서 이벤트 수신과 상태 재건 | `REC.1` · `STA.5` · `STA>REC.1` |
| TR-03 | 예약 동기화와 청소 작업 | `SCH.1`~`SCH.4` · `SCH>WRK.2` · `WRK.2` · `WRK.4` |
| TR-04 | 청소 담당자 알림 | `WRK.1` · `WRK.3` · `WRK.5` |
| TR-05 | 레포트와 안심지수 | `RPT.1`~`RPT.6` |
| TR-06 | 인증과 숙소 권한 | `AUTH.1`~`AUTH.3` |
| TR-07 | 운영 스케줄과 하위 작업 | `CLK.1` · `CLK>SCH·WRK·RPT` |
| TR-08 | 센서 기반 입실 준비 | `STA.6` · `DEV.5` · `STA>DEV.5` · [BND-02](#bnd-02) |
| TR-09 | 데이터 프로필과 외부 동작 경계 | `REC.3` |
| TR-10 | 액터·권한·UI 시나리오 | [6절](#user-paths) |
| TR-11 | API·외부 인터페이스·런타임 협업 | [3절](#interfaces) · [5절](#entry-points) · [런타임 문서](runtime_interfaces_and_collaboration.md) |
| TR-12 | 오류·재시도·로그·운영 알림 | `ALR.1` · `*>ALR` · [오류·관측 문서](error_observability.md) |
| TR-13 | 이상 감지와 자동화 개선율 | `STA.4` · `WRK.6` · RPT 계획(RF-58) |

열린 문서 갭은 없다. [refactoring_mdfile.md](refactoring_mdfile.md#review-findings)의 MD-R07·R15·R22~R24·R26~R28은 2026-12-04 종결(DP-09) — 이 문서의 코드 링크도 줄 번호 대신 함수 이름으로 건다(R24). R27에서 넘긴 코드 작업 RF-60은 같은 날 고쳤다(`docs/refactoring.md` 5절).

<a id="maintenance"></a>

## 9. 유지 규칙

- 봇 키(L1)는 바꾸지 않는다. 바꿀 일이 생기면 사용자에게 다시 묻는다(DEC-25). 이름(일정봇 등)은 2026-12-21 사용자가 정했다(DP-16) — 이름을 바꾸면 4절 제목, [actor_ui_scenarios.md 2.5절](actor_ui_scenarios.md#virtual-actors), [시험 목록](tests/tc-registry.yaml) `domain` 이름표([tcRegistry.mjs](scripts/lib/tcRegistry.mjs)), [대체율 문서](field_manager_replacement.md)를 함께 고친다. 넷이 다르면 `npm test`가 실패한다.
- 두 봇에 걸친 일이 새로 생기면 [3.3절](#boundaries)에 주인 봇과 데이터·행동 규약을 먼저 적는다.
- 새 코드 파일은 하위 기능 하나에 넣는다. 넣을 곳이 없으면 새 하위 기능을 만들거나 7절에 이유와 함께 적는다.
- [구조 관찰 지표](docs/maintainability_plan.md#mp-baseline)(봇 영역끼리 직접 부르기 등, 관찰용이라 실패하지 않는다)는 봇 영역을 4절 코드 칸에서 읽는다. 코드 칸을 고치면 숫자가 달라질 수 있다 — `node scripts/check-structure.mjs`.
- 4절 줄의 코드 칸이나 근거 규칙 칸의 `D-`, 5절 진입점이 가는 키, 또는 [화면 → API 표](actor_ui_scenarios.md#screen-data-map)의 hook을 바꾸면, 그 결정 본문 파일(`.claude/rules/decisions-*.md`)의 `paths:`도 맞춘다 — 그래야 그 코드를 고칠 때 결정이 함께 읽힌다. 어긋나면 [s191](tests/contract/s191.decision-rules.test.js)이 실패한다.
- [3.4절](#rule-owners)에 규칙을 올리거나 그 규칙의 글자 모양이 바뀌면 [structureCheck.mjs](scripts/lib/structureCheck.mjs)의 `RULES`도 함께 고친다 — 표를 읽어 맞추는 장치는 두지 않는다(측정 도구를 따로 유지보수하지 않으려고). 둘이 어긋나도 시험은 실패하지 않는다.
- 인터페이스를 새로 만들거나 바꾸면 3절 표와 그림을 함께 고친다. 판정(`✓`·`△`·`✗`)은 코드 모양이고, 작업 진행 상태는 [해당 주제 문서](design_overview.md#source-of-truth)에 적는다.
- 닿는 시험 칸(4절·7절·표 밖 "닿는 시험:" 목록)은 손으로 고치지 않고 `npm run trace:tests`로 다시 계산한다. 시험을 더하거나 코드 경로를 바꾸면 계산이 달라져 `verify:trace`가 알린다.
- 이 문서에 설계 설명을 복사하지 않는다. 설명은 분야별 설계 문서와 통합 문서에 두고 여기에는 키와 링크만 둔다. 문서 동기화는 [doc_plan.md 5절](doc_plan.md#maintenance-flow)을 따른다.
