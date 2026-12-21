# PROPOS 액터·UI·사용 시나리오

> 목적: 사람이 PROPOS를 **누가 왜 쓰는지**부터 이해한 뒤, 실제 화면·행동·시스템 연결까지 내려가도록 안내한다.  
> 대상 독자: 운영 책임자, 호스트, 청소 담당자, 기획자, 개발자, 테스트 담당자  
> 읽는 순서: [1. 역할 구분](#actor-role-boundary) → [2. 액터 지도](#actor-map)·[2.5 가상 현장관리자](#virtual-actors) → [4. UI 트리](#ui-navigation) → [6. 핵심 유스케이스](#use-cases)·[시나리오](#actor-scenarios) → [8. 남은 결정](#evidence-index)  
> 마지막 동기화: 2026-11-26 (Asia/Seoul) — DP-08, 검증 기준은 [doc_plan.md](doc_plan.md#validation) · 핵심 유스케이스 절 추가 2026-12-20(DP-15) · 가상 현장관리자와 봇 다섯 2026-12-21(DP-16)  
> 사실 범위: 현재 저장소 구현을 설명한다. 배포·환경·실기 상태는 날짜가 붙은 운영 근거 없이는 확정하지 않는다.  
> 상위 문서: [design_overview.md](design_overview.md) · 계획: [doc_plan.md](doc_plan.md)  
> 검색 키워드: `[AC-]` `[BOT-]` `[UI-]` `[UCD-]` `[SCN-]` `[MAP-]` `[CURRENT]` `[LIMIT]` `가상 현장관리자` `봇`

---

<a id="actor-role-boundary"></a>

## 1. 먼저 구분할 것: 로그인 역할, 업무 역할, 가상 액터

PROPOS에서 `ADMIN`과 `OPERATOR`는 서버가 식별하는 **인증 역할**이다. `host`와 청소 담당자, 게스트는 업무 흐름에서의 **업무 역할**이다. 두 종류를 같은 권한 계층으로 해석하면 안 된다. 세 번째 종류인 **가상 액터**는 사람이 아니다 — PROPOS가 대신하는 현장관리자를 다섯 봇으로 나눈 것이다([2.5절](#virtual-actors)).

| 종류 | 이름 | 현재 구현에서의 의미 | 주의점 |
| --- | --- | --- | --- |
| 인증 역할 | `ADMIN` | 전체 숙소 scope, 운영자 계정·배정 관리 | 이메일 없이 관리자 비밀번호로 로그인하는 구현 |
| 인증 역할 | `OPERATOR` | 계정에 배정된 숙소만 조회·처리 | 배정이 없으면 조회 결과도 없어야 하는 기본 거부 구조 |
| 업무 역할 | host | 숙소 운영 정책·일정·청소 협의를 책임지는 사람 | 별도 `host` 세션 role은 현재 코드에서 확인되지 않음 |
| 업무 역할 | 청소 담당자 | Worker App에서 요청을 받고 예약·거절·협의를 수행 | 웹 `OPERATOR`와 다른 앱·인증·업무 흐름 |
| 업무 역할 | 게스트 | 예약·체크인·체류·체크아웃의 대상이자 이벤트 발생 주체 | 운영 웹이나 Worker App의 로그인 사용자가 아님 |
| 가상 액터 | 가상 현장관리자 (일정봇·기기봇·상태봇·작업봇·레포트봇) | 예약 정리·청소 담당자 섭외·입실·퇴실 확인·기기 제어·보고를 사람 대신 한다 | 로그인하지 않는 PROPOS 안의 오브젝트. 확인되지 않은 일은 운영자에게 넘긴다 |

현재 인증 동작은 `PROPOS_AUTH_MODE`에 의존한다. `off`·`log`에서는 전체 scope를 허용하고, `enforce`일 때 세션 인증이 실제 접근을 막는다. 따라서 코드에 로그인 화면이 있다는 사실만으로 특정 배포에서 인증이 강제된다고 단정하지 않는다. 운영(`www.proposonline.com`)은 2026-11-10~14 관측에서 로그인 없는 API 호출이 401로 거절돼 그 시점에 `enforce`였다([MD-R26](refactoring_mdfile.md#md-r26)). 근거: [operatorAuth.js](server/auth/operatorAuth.js), [AuthGate.jsx](src/components/AuthGate.jsx).

---

<a id="actor-map"></a>

## 2. 액터 지도

<a id="actor-context-diagram"></a>

### 2.1 사람·가상 현장관리자·시스템의 관계

```mermaid
flowchart LR
  subgraph Human[사람 액터]
    ADMIN[ADMIN\n전체 운영·계정 관리]
    OPERATOR[OPERATOR\n배정 숙소 운영]
    HOST[host\n숙소 업무 책임]
    CLEANER[청소 담당자\n현장 작업]
    GUEST[게스트\n예약·체류]
  end

  subgraph Product[PROPOS]
    WEB[운영 웹]
    WORKER[Worker App]
    API[Vercel API·서버 모듈]
    LEDGER[(Postgres\n운영 원장)]
    WATCHER[Pi watcher]
    BOTS[가상 현장관리자\n일정봇·기기봇·상태봇\n작업봇·레포트봇]
  end

  subgraph External[외부 시스템 액터]
    AIRBNB[Airbnb iCal]
    GOOGLE[Google Calendar·Gmail]
    HA[Home Assistant]
    FCM[Firebase·FCM]
    SLACK[Slack]
    CRON[Vercel cron]
  end

  ADMIN --> WEB
  OPERATOR --> WEB
  HOST -. 업무 협의 .-> WEB
  CLEANER --> WORKER
  GUEST --> AIRBNB

  WEB --> API
  WORKER --> API
  API <--> LEDGER
  API <--> WATCHER
  WATCHER <--> HA
  API -. 서버에서 돈다 .- BOTS
  WATCHER -. Pi에서 돈다 .- BOTS
  AIRBNB --> API
  API <--> GOOGLE
  API --> FCM
  API --> SLACK
  CRON --> API
  FCM --> WORKER
```

- 보여주는 것: 사람의 진입 채널, 가상 현장관리자(봇)가 도는 곳, 외부 시스템의 상위 협업 관계.
- 보여주지 않는 것: API method·path, 요청 필드, 재시도 규칙.
- 구현 근거: [웹 루트](src/main.jsx), [Worker App 루트](worker-app/App.tsx), [API 진입점](api), [청소 서버 모듈](server/cleaning).
- 미검증 범위: 실제 배포 환경변수 값(인증 모드는 [MD-R26](refactoring_mdfile.md#md-r26)의 날짜 붙은 관측만), 외부 계정 연결 상태, 실기 수신 상태.

<a id="actor-hierarchy"></a>

### 2.2 액터·권한 하이어라키

```mermaid
flowchart TD
  PEOPLE[사람 액터]
  PEOPLE --> WEBROLE[운영 웹 인증 역할]
  PEOPLE --> BIZROLE[업무 역할]

  WEBROLE --> ADMIN[ADMIN\n전체 숙소 scope]
  WEBROLE --> OPERATOR[OPERATOR\n배정 숙소 scope]

  BIZROLE --> HOST[host\n숙소 정책·협의]
  BIZROLE --> CLEANER[청소 담당자\nWorker App]
  BIZROLE --> GUEST[게스트\n예약·체류]

  ADMIN --> ADMINONLY[관리자 전용\n운영자 계정·숙소 배정\n숙소 설정·담당자 관리·HA·CCTV]
  OPERATOR --> SCOPED[공통 운영 기능\n단, 배정 숙소만]

  HOST -. 별도 인증 role 아님 .-> ADMIN
  HOST -. 조직에 따라 수행 가능 .-> OPERATOR
```

`host`와 `ADMIN`은 동의어가 아니다. 한 사람이 두 역할을 함께 수행할 수는 있지만, 현재 서버 권한 모델은 `admin`/`operator`만 세션에 저장한다. 이 관계를 제품 정책으로 더 세분화하려면 문서 충돌 대장에서 별도 결정이 필요하다.

<a id="actor-catalog"></a>

### 2.3 사람 액터 카탈로그

| ID | 액터 | 목표 | 주 진입점 | 현재 구현 권한·행동 | 성공 기준 |
| --- | --- | --- | --- | --- | --- |
| AC-01 | ADMIN | 전체 숙소와 운영 계정을 통제 | 운영 웹 로그인 | 전체 scope 조회, 운영자 추가·정지·복구·비밀번호 변경·숙소 배정 | 필요한 숙소와 계정을 제한 없이 관리 |
| AC-02 | OPERATOR | 맡은 숙소의 상태와 예외를 처리 | 운영 웹 로그인 | 배정 숙소 조회·업무 처리, 관리자 전용 기능 제외 | 자기 scope 밖 데이터를 보지 않고 맡은 업무 완료 |
| AC-03 | host | 예약·숙소·청소 운영을 책임지고 현장과 협의 | 조직에 따라 운영 웹 또는 연락 채널 | 별도 세션 role 없음; 청소 요청 payload의 연락처로 협의 대상이 됨 | 예약과 현장 작업 사이의 정책·협의 완료 |
| AC-04 | 청소 담당자 | 요청을 확인하고 수락·거절·협의 | Worker App | 관리자가 미리 저장한 전화번호·이메일로 앱 연결(문자 인증 없음), FCM 수신, Google Calendar 예약 화면, 거절 API, host와 문자 협의 | 작업 배정 여부가 명확해지고 현장 일정 반영 |
| AC-05 | 게스트 | 예약한 숙소에 입실·체류·퇴실 | Airbnb·숙소 현장 | 운영 UI 직접 사용은 확인되지 않음; 예약·도어·센서 이벤트의 업무 대상 | 예약 일정과 실제 체류 상태가 운영 흐름에 반영 |

<a id="system-actors"></a>

### 2.4 시스템 액터 카탈로그

| ID | 시스템 액터 | PROPOS에 주는 것 | PROPOS가 요청하는 것 | 현재 책임 경계 |
| --- | --- | --- | --- | --- |
| AC-S01 | Airbnb iCal | 예약 일정 원천 | iCal 동기화 요청 | 브라우저가 직접 원천을 읽지 않고 서버 동기화 후 Postgres를 읽음 |
| AC-S02 | Google Calendar/Gmail | 청소 일정·참석자·예약 페이지·메일 연계 | 일정 생성·배정 확인·변경 | 외부 일정과 내부 청소 작업을 연결 |
| AC-S03 | Home Assistant | 센서·기기 상태 | area 조회·서비스 제어 | Pi/서버·브라우저 client를 통해 숙소 상태와 제어에 사용 |
| AC-S04 | Pi watcher | 숙소 watcher 상태·측정·스냅샷 | watcher 설정·이벤트 요청 | 예약 원장이 아니라 현장 HA watcher 메타데이터·측정 책임. 상태봇·기기봇이 도는 곳이라 유스케이스의 액터로는 그 봇을 쓴다([2.5](#virtual-actors)) |
| AC-S05 | Vercel cron | 시간 기반 실행 신호 | morning/evening 및 하위 작업 실행 | 사람 없이 예약 동기화·청소·상태 점검을 시작. 봇을 깨우는 시계라 유스케이스의 액터로는 깨어난 봇을 쓴다([2.5](#virtual-actors)) |
| AC-S06 | Firebase/FCM | 앱 토큰·푸시 전달 채널 | 청소 요청·토큰 갱신 | 접수 성공과 실제 사용자 확인은 구분해야 함 |
| AC-S07 | Slack | 운영 알림 수신 채널 | 실패·보류·상태 알림 | 업무 원장이나 상세 로그의 대체물이 아님 |
| AC-S08 | Postgres | 숙소·예약·청소·인증·운영 기록 | 조회·갱신·감사 근거 | 외부 원천을 복사한 캐시가 아니라 내부 업무 판단의 원장 |

<a id="virtual-actors"></a>

### 2.5 가상 액터 — 가상 현장관리자와 봇 다섯

PROPOS가 대신하는 사람은 숙소 현장을 챙기던 **현장관리자**다 — 예약을 확인해 일정을 정리하고, 청소 담당자를 구하고, 입실·퇴실을 확인하고, 기기를 켜고 끄고, 결과를 보고하던 사람. 이 일을 다섯 봇으로 나눠 맡긴다. 봇은 사람이 아니라 PROPOS 안의 오브젝트라 로그인하지 않고, 확인되지 않은 일은 운영자에게 넘긴다(예외는 사람에게 — [CLAUDE.md](CLAUDE.md) 운영 원칙). 유스케이스 표에는 Pi watcher·Vercel cron 대신 그 일을 하는 봇을 액터로 쓴다 — Pi 워처는 봇이 도는 곳, 정기 작업은 봇을 깨우는 시계다.

| ID | 봇 | 현장관리자의 어떤 일을 대신하나 | 일하는 곳 · 쓰는 도구 | 하위 기능 |
| --- | --- | --- | --- | --- |
| BOT-SCH | 일정봇 | 예약을 확인하고 입실·퇴실·청소해야 할 때를 정리해 현장에 알린다 | Vercel 정기 작업·예약 메일 알림 · Airbnb iCal, Gmail, Google Calendar 청소 칸, Pi에 일정 | [SCH](documentation_traceability.md#sch) |
| BOT-DEV | 기기봇 | 기기를 켜고 끄고, 입실 전에 냉난방을 맞추고, 센서·배터리를 미리 점검한다 | Pi 워처·Vercel · Home Assistant, 날씨 | [DEV](documentation_traceability.md#dev) |
| BOT-STA | 상태봇 | 일정대로 숙소 상태를 바꾸고, 입실·퇴실·청소 담당자 입장을 확인하고, 체류 중 이상을 살피고, 입실 준비를 할지 정한다 | Pi 워처 30초 감시·서버 이상 판정 · Home Assistant 센서 | [STA](documentation_traceability.md#sta) |
| BOT-WRK | 작업봇 | 청소 담당자를 구하고, 배정을 확정하고, 전날 알려 주고, 못 구하면 운영자에게 넘긴다 | Vercel · Firebase/FCM, Google Calendar 예약 확인, Slack | [WRK](documentation_traceability.md#wrk) |
| BOT-RPT | 레포트봇 | 아침 브리핑·저녁 결산과 기간 레포트로 운영 결과를 보고한다 | Vercel·운영 웹 · 기록 읽기만, Slack | [RPT](documentation_traceability.md#rpt) |

- 봇 번호는 `BOT-<봇 키>`다 — 사람(`AC-01`~)·시스템(`AC-S01`~) 번호와 한눈에 갈리게. 키는 [봇 지도](documentation_traceability.md) 4절의 키 그대로다.
- 작업봇을 "청소봇"이라 부르지 않는 까닭: 나중에 설비·시설 작업 담당자의 일정도 작업봇이 배정한다(2026-12-21 사용자 결정). 지금 코드는 청소 담당자만 다룬다([봇 지도 4.4](documentation_traceability.md#wrk)).
- 두 봇에 걸친 일은 주인 봇이 하나다. 청소 미배정은 작업봇, 입실 준비는 상태봇(그 아래 기기 판단은 기기봇)이다. 무엇을 주고받고 누가 무엇을 하지 않는지는 [봇 지도 3.3 경계 규약](documentation_traceability.md#boundaries)이 정본이다.
- 기록·권한·알림·시계는 봇이 아니라 봇이 쓰는 도구다(공통 기반 — [봇 지도 1.1](documentation_traceability.md#trace-rules)).
- 봇이 현장관리자의 일을 얼마나 대신하는지는 [field_manager_replacement.md](field_manager_replacement.md)가 잰다.
- 봇 이름은 이 표, 봇 지도 4절 제목, 시험 목록 `domain` 이름표, 대체율 문서에서 같아야 한다 — 다르면 `npm test`가 실패한다.

---

<a id="permission-matrix"></a>

## 3. 액터별 기능 범위

`현재 저장소 구현` 기준의 상위 매트릭스다. API별 정확한 method와 세부 scope 판정은 후속 인터페이스 문서에서 다룬다.

| 기능 | ADMIN | OPERATOR | host | 청소 담당자 | 게스트 |
| --- | :---: | :---: | :---: | :---: | :---: |
| 운영 웹 로그인 | 전체 scope | 배정 scope | 별도 role 없음 | 해당 없음 | 해당 없음 |
| Room State 조회 | 가능 | 배정 숙소 한정이 목표인 서버 scope | 조직 역할에 따라 간접 | 불가 | 불가 |
| 운영자 계정·숙소 배정 | 가능 | 불가 | 별도 role 없음 | 불가 | 불가 |
| 숙소 설정·청소 담당자 관리 | 관리자 전용 UI 설명에 명시 | 불가 | 별도 role 없음 | 불가 | 불가 |
| 청소 요청 수신 | 관리 화면에서 상태 확인 | scope 내 상태 확인 | 협의 상대 | Worker App FCM | 불가 |
| 청소 요청 수락 | 관리 화면 직접 수락 흐름과 구분 | 동일 | 협의 | Google Calendar 예약 페이지로 이동 | 불가 |
| 청소 요청 거절 | 상태 확인·후속 배정 | 상태 확인 | 협의 | 거절 API 호출 | 불가 |
| 현장 입실·퇴실 이벤트 발생 | 관측·대응 | 관측·대응 | 관측·대응 | 청소 작업 이벤트 | 실제 행동 주체 |

중요한 현재 한계:

- `OPERATOR` scope는 서버 API에서 강제돼야 한다. 화면에 컴포넌트가 보이는 것만으로 권한이 보장되는 것은 아니다.
- Worker App의 “수락” 버튼은 현재 코드상 Google Calendar 예약 WebView를 연다. 그 버튼 자체가 내부 DB의 `ASSIGNED` 상태를 직접 갱신한다고 표현하지 않는다.
- host는 업무 개념이므로 별도의 로그인 권한으로 추정하지 않는다.

---

<a id="ui-navigation"></a>

## 4. 전체 UI Navigation Tree

<a id="web-navigation"></a>

### 4.1 운영 웹

```text
브라우저 진입 · src/main.jsx
├─ /privacy-policy, /privacy → PrivacyPolicy
├─ /terms-of-service, /terms → TermsOfService
└─ 나머지 경로 → AuthGate
   ├─ checking → 빈 렌더
   ├─ login → PROPOS 운영자 로그인
   └─ open → App
      ├─ 기본 screen: rsm → RoomStateApp
      │  ├─ dashboard → MonthlyView
      │  │  ├─ 상태 카드/필터 → list
      │  │  ├─ 월간 캘린더 숙소 선택 → detail
      │  │  ├─ 동기화·설정 → SettingsModal
      │  │  ├─ 청소 관리 → cleaning
      │  │  └─ 기기 관리 → devices
      │  ├─ list → PropertyListView
      │  │  └─ 숙소 선택 → detail
      │  ├─ detail → PropertyDetailView
      │  │  └─ 뒤로 → list
      │  ├─ cleaning → CleaningManager
      │  │  └─ 뒤로 → dashboard
      │  └─ devices → DeviceMaintenanceView
      │     └─ 뒤로 → dashboard
      ├─ landing → v1 운영 랜딩 또는 v2 OperationsPortal
      │  ├─ Command Center → cc
      │  ├─ 대표 숙소 상세 → ha
      │  └─ Room State → rsm
      ├─ cc → CommandCenter v1/v2
      │  ├─ 숙소 상세 → ha
      │  └─ 단계 콘솔 → d1/s02/s03/s04/s05
      ├─ ha → HomeAssistant v1/v2
      ├─ d1 → D1AutomationPanel
      ├─ s02 → S02CheckinPanel
      ├─ s03 → S03MonitoringPanel
      ├─ s04 → S04CheckoutPanel
      ├─ s05 → S05RevenuePanel
      ├─ marketing → LandingPageV2
      ├─ v1 → LandingPageV1
      └─ v2 → LandingPage

AuthGate의 open 상태 보조 UI
├─ enforce 인증 + ADMIN → 운영자 관리, 로그아웃
├─ enforce 인증 + OPERATOR → 로그아웃
└─ off/log 또는 인증 API 부재 → 보조 인증 UI 없이 앱 진입
```

`App`의 초기값은 현재 `screen = "rsm"`, `uiVersion = "v1"`이다. `uiVersion = "v2"`에서 Command Center와 Home Assistant는 현재 “개발 예정” 화면이며, S01~S05 패널은 v1 구현을 계속 사용한다. 근거: [App.jsx](src/components/App.jsx), [v2 CommandCenter](src/components/v2/CommandCenter.jsx), [v2 HomeAssistant](src/components/v2/HomeAssistant.jsx).

<a id="worker-navigation"></a>

### 4.2 Worker App

```text
Worker App 시작
├─ 등록 상태 확인 중 → ActivityIndicator
├─ 미등록 → PhoneAuthScreen (한 화면)
│  └─ 전화번호 + 이메일 입력 (관리자가 PROPOS에 미리 저장한 값)
│     └─ FCM token과 함께 등록 → 둘 다 맞으면 Home, 하나라도 다르면 연결하지 않음
└─ 등록됨 → Navigation
   ├─ HomeScreen
   │  ├─ heartbeat 전송
   │  ├─ 포그라운드 FCM → JobScreen
   │  ├─ 백그라운드 알림 탭 → JobScreen
   │  └─ 종료 상태 알림 탭 → JobScreen
   └─ JobScreen
      ├─ 수락 → Google Calendar 예약 WebView
      ├─ 거절 → 확인 → decline API → 완료/실패
      └─ 협의 필요 → host 전화번호로 SMS 앱 열기
```

근거: [App.tsx](worker-app/App.tsx), [navigation](worker-app/src/navigation/index.tsx), [PhoneAuthScreen](worker-app/src/screens/PhoneAuthScreen.tsx), [HomeScreen](worker-app/src/screens/HomeScreen.tsx), [JobScreen](worker-app/src/screens/JobScreen.tsx).

---

<a id="component-hierarchy"></a>

## 5. 주요 화면과 컴포넌트 하이어라키

<a id="room-state-hierarchy"></a>

### 5.1 Room State

```mermaid
flowchart TD
  Root[src/main.jsx · Root] --> Auth[AuthGate]
  Auth --> App[App]
  App --> RSM[RoomStateApp]
  RSM --> Monthly[MonthlyView · dashboard]
  RSM --> List[PropertyListView · list]
  RSM --> Detail[PropertyDetailView · detail]
  RSM --> Cleaning[CleaningManager · cleaning]
  RSM --> Devices[DeviceMaintenanceView · devices]
  RSM --> Settings[SettingsModal]

  Monthly --> Period[PeriodReport]
  Monthly --> Calendar[MonthlyCalendar]
  Monthly --> Filters[MonthlyViewFilter·PropertyMultiSelectDropdown]
  List --> ListFilter[ListViewFilter]
  List --> ListReport[PeriodReport]
  Detail --> DetailFilter[DetailViewFilter]
  Detail --> Daily[DailyActivityReportPanel]
  Detail --> DetailReport[PeriodReport]
  Cleaning --> Process[CleaningProcessCheck]
```

화면 전환의 정본은 URL router가 아니라 `App.screen`과 `RoomStateApp.view` 상태다. 따라서 브라우저 주소만 보고 내부 화면을 식별할 수 있다고 가정하지 않는다.

<a id="screen-data-map"></a>

### 5.2 화면 → state/hook → API → 데이터 연결 [MAP-01]

| 화면 | state·hook·client | 주요 API | 주요 데이터 의미 | 구현 근거 |
| --- | --- | --- | --- | --- |
| 로그인·세션 | `AuthGate` local state, 전역 fetch 401 감지 | `/api/auth/me`, `/api/auth/login`, `/api/auth/logout` | 세션 role·인증 필요 여부 | [AuthGate.jsx](src/components/AuthGate.jsx) |
| 운영자 관리 | `OperatorManager` local state | `/api/cleaning/operators`, `/api/cleaning/properties?view=names` | 운영자·숙소 배정 | [OperatorManager.jsx](src/components/OperatorManager.jsx) |
| Room State 루트 | `RoomStateApp` state·polling, monitoring/weather clients | `/api/cleaning/properties`, `/api/cleaning/ical-sync`, `/api/properties`, `/api/monitoring/*`, `/api/weather` | Postgres 숙소·예약 원장 + Pi/HA 측정·메타데이터 | [RoomStateApp.jsx](src/components/v2/RoomStateApp.jsx) |
| 현황 대시보드 | `usePropertySelection`, `useMonthlyCalendar`, `useFutureCleaningStats` | `/api/stats/calendar`, 통계·청소 조회 | 선택 숙소의 상태·기간 리포트·미래 청소 | [MonthlyView.jsx](src/components/v2/MonthlyView.jsx) |
| 숙소 목록 | `usePropertySelection`, 로컬 Gantt window | 통계는 `PeriodReport` 하위 hook 사용 | 여러 숙소의 상태·예약 시간축 | [PropertyListView.jsx](src/components/v2/PropertyListView.jsx) |
| 숙소 상세 | `useMonthlyCalendar`, local timeline·operation callbacks | 상위 `RoomStateApp`의 monitoring event, 하위 보고 API | 단일 숙소 센서·기기·체류·청소·보고 | [PropertyDetailView.jsx](src/components/v2/PropertyDetailView.jsx) |
| 청소 관리 | `CleaningManager` local state·`apiFetch` | `/api/cleaning/*` | 담당자·작업·숙소·배정·처리 상태 | [CleaningManager.jsx](src/components/v2/CleaningManager.jsx) |
| 기기 관리 | `DeviceMaintenanceView` local state | `/api/events/device-maintenance` | 숙소별 기기 안심 줄·정비 목록·기기 목록·월간 점검. 기기를 켜고 끄지 않는다 | [DeviceMaintenanceView.jsx](src/components/v2/DeviceMaintenanceView.jsx) |
| Worker 등록 | `PhoneAuthScreen`, FCM service | `/api/workers/register` | 관리자가 저장한 전화번호·이메일 확인 후 FCM 기기 연결 | [Worker API client](worker-app/src/services/api.ts) |
| Worker 대기 | `HomeScreen`, FCM listener | `/api/workers/heartbeat` | 앱 활동·푸시 수신 대기 | [HomeScreen](worker-app/src/screens/HomeScreen.tsx) |
| Worker 작업 | `JobScreen` | `/api/cleaning/d?token=…&format=api`, Google Calendar URL | 거절 처리·외부 예약·host 협의 | [JobScreen](worker-app/src/screens/JobScreen.tsx) |

데이터 경계 요약:

```mermaid
flowchart LR
  Airbnb[Airbnb iCal] --> Sync[서버 iCal 동기화]
  Google[Google Calendar·Gmail] --> Assign[청소 일정·담당자 연결]
  Sync --> PG[(Postgres 운영 원장)]
  Assign <--> PG
  HA[Home Assistant] <--> Pi[Pi watcher]
  Pi --> Runtime[측정·watcher 상태]
  PG --> RSM[Room State·리포트]
  Runtime --> RSM
  PG --> Dispatch[청소 배정]
  Dispatch --> FCM[FCM]
  FCM --> Worker[Worker App]
```

- 보여주는 것: 화면이 섞어 보여주는 원장 데이터와 실시간 측정 데이터의 출처 차이.
- 보여주지 않는 것: 테이블명·SQL·API 필드의 전체 계약.
- 핵심 원칙: 예약·iCal·청소 일정의 정본과 Pi watcher 메타데이터를 같은 저장소로 취급하지 않는다.

---

<a id="actor-scenarios"></a>

## 6. 액터별 사용 시나리오

<a id="use-cases"></a>

### 핵심 유스케이스 한눈에 보기 [UCD-]

아래 시나리오 SCN-01~07에서 사람·가상 현장관리자(봇)·외부 시스템이 하는 일을 열다섯 가지로 추렸다. **이 표가 정본이다.** 그림은 `npm run usecase`가 이 표로 그린다(아래 그림과 [myPlantUML/propos-usecase.uml](myPlantUML/propos-usecase.uml)). 표·그림·액터 목록(2.3~2.5절)·시나리오가 서로 어긋나면 `npm test`가 실패한다.

- "어디서"는 그 일이 일어나는 곳이다. 운영 웹·Worker App은 사람이 쓰는 화면이고, 자동 실행은 봇이 서버·Pi에서 사람 없이 하는 일이다. 그림은 이 칸마다 한 장씩 그린다. 한 장에 모두 넣으면 선이 서로 가로질러 읽을 수 없다. 다른 장의 유스케이스와 이어지는 관계는 회색 참조 상자로 보여 준다.
- 액터 칸에는 [사람 액터](#actor-catalog)·[시스템 액터](#system-actors)·[봇](#virtual-actors) 목록의 이름을 그대로 쓰고 ` · `로 잇는다. 사람 없이 일어나는 일의 주 액터는 그 일을 맡은 봇이다.
- 주 액터는 그 일을 시작하는 쪽(그림의 화살표), 보조 액터는 그 일에 함께 쓰이는 쪽(그림의 선)이다. 주 액터가 없는 줄은 다른 유스케이스에 포함·확장될 때만 일어난다.
- 관계: `포함 UCD-NN`은 이 일을 하면 늘 그 일도 한다(«include»). `확장 UCD-NN`은 조건이 맞을 때만 그 일에 덧붙는다(«extend»).
- 추적: 유스케이스 → 시나리오(이 절) → [대표 시험](#scenario-tests) → [봇 지도 6절](documentation_traceability.md#user-paths)의 지나가는 키 → 코드.

| ID | 유스케이스 | 어디서 | 주 액터 | 보조 액터 | 관계 | 시나리오 |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="ucd-01"></a>`UCD-01` | 로그인한다 | 운영 웹 | ADMIN · OPERATOR | — | — | [SCN-01](#admin-scenarios) · [SCN-02](#operator-scenarios) |
| <a id="ucd-02"></a>`UCD-02` | 운영자 계정과 숙소 범위를 관리한다 | 운영 웹 | ADMIN | — | 포함 UCD-01 | [SCN-01](#admin-scenarios) |
| <a id="ucd-03"></a>`UCD-03` | 숙소 현황·레포트·청소 상태를 본다 | 운영 웹 | ADMIN · OPERATOR | 레포트봇 · 상태봇 | 포함 UCD-01 | [SCN-02](#operator-scenarios) · [SCN-03](#host-scenarios) |
| <a id="ucd-04"></a>`UCD-04` | 예약을 가져와 Pi에 일정을 보낸다 | 자동 실행 | 일정봇 | Airbnb iCal · 상태봇 | — | [SCN-03](#host-scenarios) · [SCN-07](#system-scenarios) |
| <a id="ucd-05"></a>`UCD-05` | 청소 담당자에게 요청을 보낸다 | 자동 실행 | 작업봇 | Firebase/FCM · Google Calendar/Gmail | — | [SCN-03](#host-scenarios) · [SCN-07](#system-scenarios) |
| <a id="ucd-06"></a>`UCD-06` | 담당자 앱을 연결한다 | Worker App | 청소 담당자 | Firebase/FCM | — | [SCN-04](#cleaner-scenarios) |
| <a id="ucd-07"></a>`UCD-07` | 청소 요청을 수락한다 (캘린더 예약 화면을 연다) | Worker App | 청소 담당자 | Google Calendar/Gmail | — | [SCN-05](#cleaner-response-scenarios) |
| <a id="ucd-08"></a>`UCD-08` | 캘린더 예약을 읽어 배정을 확정한다 | 자동 실행 | 작업봇 | Google Calendar/Gmail · Slack | — | [SCN-05](#cleaner-response-scenarios) · [SCN-07](#system-scenarios) |
| <a id="ucd-09"></a>`UCD-09` | 청소 요청을 거절한다 | Worker App | 청소 담당자 | — | 포함 UCD-05 | [SCN-05](#cleaner-response-scenarios) |
| <a id="ucd-10"></a>`UCD-10` | host와 일정을 협의한다 | Worker App | 청소 담당자 | host | — | [SCN-03](#host-scenarios) · [SCN-05](#cleaner-response-scenarios) |
| <a id="ucd-11"></a>`UCD-11` | 일정대로 입실·퇴실을 확인한다 | 자동 실행 | 상태봇 | 게스트 · Home Assistant · 기기봇 | — | [SCN-06](#guest-scenarios) · [SCN-07](#system-scenarios) |
| <a id="ucd-12"></a>`UCD-12` | 확인되지 않은 일을 운영자에게 넘긴다 | 자동 실행 | 상태봇 · 작업봇 · 기기봇 | Slack · Home Assistant | 확장 UCD-11 · 확장 UCD-05 · 확장 UCD-13 · 확장 UCD-14 | [SCN-06](#guest-scenarios) · [SCN-07](#system-scenarios) |
| <a id="ucd-13"></a>`UCD-13` | 입실 전에 숙소를 준비한다 | 자동 실행 | 상태봇 | 기기봇 · Home Assistant | — | [SCN-06](#guest-scenarios) |
| <a id="ucd-14"></a>`UCD-14` | 기기·센서를 미리 점검한다 | 자동 실행 | 기기봇 | Home Assistant | — | [SCN-07](#system-scenarios) |
| <a id="ucd-15"></a>`UCD-15` | 아침·저녁에 운영 결과를 보고한다 | 자동 실행 | 레포트봇 | Slack | — | [SCN-07](#system-scenarios) |

<!-- usecase-diagram:begin — 자동 생성. 위 표를 고치고 npm run usecase -->
**PROPOS · 운영 웹** — UCD-01 · UCD-02 · UCD-03

```mermaid
flowchart LR
  classDef person fill:#eff6ff,stroke:#2563eb,color:#1e3a8a
  classDef system fill:#f8fafc,stroke:#64748b,color:#334155,stroke-dasharray:4 3
  classDef bot fill:#f0fdf4,stroke:#16a34a,color:#14532d
  classDef usecase fill:#ffffff,stroke:#0f766e,color:#134e4a
  classDef ref fill:#f1f5f9,stroke:#94a3b8,color:#64748b,stroke-dasharray:4 3
  AC01["👤 ADMIN<br/>AC-01"]:::person
  AC02["👤 OPERATOR<br/>AC-02"]:::person
  BOTSTA["🤖 상태봇<br/>가상 현장관리자<br/>BOT-STA"]:::bot
  BOTRPT["🤖 레포트봇<br/>가상 현장관리자<br/>BOT-RPT"]:::bot
  UCD01(["로그인한다<br/>UCD-01 · SCN-01·02"]):::usecase
  UCD02(["운영자 계정과 숙소<br/>범위를 관리한다<br/>UCD-02 · SCN-01"]):::usecase
  UCD03(["숙소 현황·레포트·청소<br/>상태를 본다<br/>UCD-03 · SCN-02·03"]):::usecase
  AC01 --> UCD01
  AC02 --> UCD01
  AC01 --> UCD02
  AC01 --> UCD03
  AC02 --> UCD03
  UCD03 --- BOTRPT
  UCD03 --- BOTSTA
  UCD02 -. «include» .-> UCD01
  UCD03 -. «include» .-> UCD01
```

**PROPOS · 자동 실행** — UCD-04 · UCD-05 · UCD-08 · UCD-11 · UCD-12 · UCD-13 · UCD-14 · UCD-15

```mermaid
flowchart LR
  classDef person fill:#eff6ff,stroke:#2563eb,color:#1e3a8a
  classDef system fill:#f8fafc,stroke:#64748b,color:#334155,stroke-dasharray:4 3
  classDef bot fill:#f0fdf4,stroke:#16a34a,color:#14532d
  classDef usecase fill:#ffffff,stroke:#0f766e,color:#134e4a
  classDef ref fill:#f1f5f9,stroke:#94a3b8,color:#64748b,stroke-dasharray:4 3
  BOTSCH["🤖 일정봇<br/>가상 현장관리자<br/>BOT-SCH"]:::bot
  BOTDEV["🤖 기기봇<br/>가상 현장관리자<br/>BOT-DEV"]:::bot
  BOTSTA["🤖 상태봇<br/>가상 현장관리자<br/>BOT-STA"]:::bot
  BOTWRK["🤖 작업봇<br/>가상 현장관리자<br/>BOT-WRK"]:::bot
  BOTRPT["🤖 레포트봇<br/>가상 현장관리자<br/>BOT-RPT"]:::bot
  AC05["👤 게스트<br/>AC-05"]:::person
  ACS01["«시스템»<br/>Airbnb iCal<br/>AC-S01"]:::system
  ACS02["«시스템»<br/>Google Calendar/Gmail<br/>AC-S02"]:::system
  ACS03["«시스템»<br/>Home Assistant<br/>AC-S03"]:::system
  ACS06["«시스템»<br/>Firebase/FCM<br/>AC-S06"]:::system
  ACS07["«시스템»<br/>Slack<br/>AC-S07"]:::system
  UCD04(["예약을 가져와 Pi에<br/>일정을 보낸다<br/>UCD-04 · SCN-03·07"]):::usecase
  UCD05(["청소 담당자에게<br/>요청을 보낸다<br/>UCD-05 · SCN-03·07"]):::usecase
  UCD08(["캘린더 예약을 읽어<br/>배정을 확정한다<br/>UCD-08 · SCN-05·07"]):::usecase
  UCD11(["일정대로 입실·퇴실을<br/>확인한다<br/>UCD-11 · SCN-06·07"]):::usecase
  UCD12(["확인되지 않은 일을<br/>운영자에게 넘긴다<br/>UCD-12 · SCN-06·07"]):::usecase
  UCD13(["입실 전에 숙소를 준비한다<br/>UCD-13 · SCN-06"]):::usecase
  UCD14(["기기·센서를 미리 점검한다<br/>UCD-14 · SCN-07"]):::usecase
  UCD15(["아침·저녁에 운영<br/>결과를 보고한다<br/>UCD-15 · SCN-07"]):::usecase
  UCD09(["청소 요청을 거절한다<br/>UCD-09 · Worker App 그림"]):::ref
  BOTSCH --> UCD04
  UCD04 --- ACS01
  BOTSTA --- UCD04
  BOTWRK --> UCD05
  UCD05 --- ACS06
  UCD05 --- ACS02
  BOTWRK --> UCD08
  UCD08 --- ACS02
  UCD08 --- ACS07
  BOTSTA --> UCD11
  UCD11 --- AC05
  UCD11 --- ACS03
  BOTDEV --- UCD11
  BOTSTA --> UCD12
  BOTWRK --> UCD12
  BOTDEV --> UCD12
  UCD12 --- ACS07
  UCD12 --- ACS03
  BOTSTA --> UCD13
  BOTDEV --- UCD13
  UCD13 --- ACS03
  BOTDEV --> UCD14
  UCD14 --- ACS03
  BOTRPT --> UCD15
  UCD15 --- ACS07
  UCD12 -. «extend» .-> UCD11
  UCD12 -. «extend» .-> UCD05
  UCD12 -. «extend» .-> UCD13
  UCD12 -. «extend» .-> UCD14
  UCD09 -. «include» .-> UCD05
  BOTSCH ~~~ UCD09
  BOTDEV ~~~ UCD09
  BOTSTA ~~~ UCD09
  BOTWRK ~~~ UCD09
  BOTRPT ~~~ UCD09
```

**PROPOS · Worker App** — UCD-06 · UCD-07 · UCD-09 · UCD-10

```mermaid
flowchart LR
  classDef person fill:#eff6ff,stroke:#2563eb,color:#1e3a8a
  classDef system fill:#f8fafc,stroke:#64748b,color:#334155,stroke-dasharray:4 3
  classDef bot fill:#f0fdf4,stroke:#16a34a,color:#14532d
  classDef usecase fill:#ffffff,stroke:#0f766e,color:#134e4a
  classDef ref fill:#f1f5f9,stroke:#94a3b8,color:#64748b,stroke-dasharray:4 3
  AC04["👤 청소 담당자<br/>AC-04"]:::person
  AC03["👤 host<br/>AC-03"]:::person
  ACS02["«시스템»<br/>Google Calendar/Gmail<br/>AC-S02"]:::system
  ACS06["«시스템»<br/>Firebase/FCM<br/>AC-S06"]:::system
  UCD06(["담당자 앱을 연결한다<br/>UCD-06 · SCN-04"]):::usecase
  UCD07(["청소 요청을 수락한다<br/>(캘린더 예약<br/>화면을 연다)<br/>UCD-07 · SCN-05"]):::usecase
  UCD09(["청소 요청을 거절한다<br/>UCD-09 · SCN-05"]):::usecase
  UCD10(["host와 일정을 협의한다<br/>UCD-10 · SCN-03·05"]):::usecase
  UCD05(["청소 담당자에게<br/>요청을 보낸다<br/>UCD-05 · 자동 실행 그림"]):::ref
  AC04 --> UCD06
  UCD06 --- ACS06
  AC04 --> UCD07
  UCD07 --- ACS02
  AC04 --> UCD09
  AC04 --> UCD10
  UCD10 --- AC03
  UCD09 -. «include» .-> UCD05
```
<!-- usecase-diagram:end -->

- 보여주는 것: 누가(사람·봇·외부 시스템) 어떤 일을 시작하고 누가 함께하는지, 일 사이의 포함·확장. 봇(🤖)은 가상 현장관리자의 일부다([2.5절](#virtual-actors)).
- 보여주지 않는 것: 화면 이동([4절](#ui-navigation)), API·실행 순서([런타임 문서](runtime_interfaces_and_collaboration.md#collaboration-sequences)), 운영에서 확인된 범위(각 시나리오 본문 — 예: 입·퇴실 확인 `UCD-11`은 현관 센서가 끊겨 퇴장을 확인할 수 없다, SCN-06).
- 읽을 때 주의: 수락(`UCD-07`)은 캘린더 예약 화면을 여는 일이고, 배정 확정(`UCD-08`)은 서버가 그 예약을 읽은 뒤다([LIMIT-03](#evidence-index)). 거절(`UCD-09`)은 늘 다음 담당자에게 요청을 보내고, 더 보낼 사람이 없거나 기대한 일이 확인되지 않으면 운영자에게 넘긴다(`UCD-12`).
- Postgres(AC-S08)는 PROPOS 안의 저장소라 그림에 넣지 않는다. Pi watcher(AC-S04)·Vercel cron(AC-S05)은 봇이 도는 곳·봇을 깨우는 시계라 그 자리에 봇을 그린다. 처음 제품 시나리오의 `UC-001`~`UC-005`(v1 데모, [7절](#legacy-scenarios))와 다른 번호다.

<a id="admin-scenarios"></a>

### SCN-01 · ADMIN이 운영자와 숙소 접근을 관리한다

| 구분 | 내용 |
| --- | --- |
| 액터·목표 | ADMIN · 운영자에게 필요한 숙소만 보이게 한다 |
| 진입 | 인증 강제 상태에서 관리자 로그인 → `운영자 관리` |
| 정상 흐름 | 운영자 추가 → 이메일·임시 비밀번호 입력 → 숙소 선택 → 저장 → 필요 시 정지·복구·비밀번호 재설정 |
| 성공 기준 | 서버가 운영자와 `property_ids`를 저장하고, 다음 요청부터 변경 scope가 반영됨 |
| 예외 흐름 | 잘못된 이메일·짧은 비밀번호·중복 계정·서버 오류 → 대화상자 내 오류 표시 |
| 보안 경계 | OPERATOR에는 관리 버튼이 보이지 않으며 서버도 관리자 scope를 확인해야 함 |
| 구현 근거 | [OperatorManager.jsx](src/components/OperatorManager.jsx), [operatorAccounts.js](server/auth/operatorAccounts.js), [operatorAdmin.js](server/auth/operatorAdmin.js) |

<a id="operator-scenarios"></a>

### SCN-02 · OPERATOR가 배정된 숙소의 현황을 확인한다

| 구분 | 내용 |
| --- | --- |
| 액터·목표 | OPERATOR · 맡은 숙소의 현재 상태와 예외를 빠르게 찾는다 |
| 진입 | 이메일+비밀번호 로그인 → 기본 `rsm` 화면 |
| 정상 흐름 | MonthlyView에서 상태·기간·숙소 필터 → 목록 → 숙소 상세 → 필요한 운영 조치 |
| 성공 기준 | 배정된 숙소만 API 결과에 포함되고 선택·보고·상세가 같은 scope를 유지 |
| 예외 흐름 | 세션 만료·정지·비밀번호 재설정 → API 401 → AuthGate가 로그인 화면으로 전환 |
| 거부 흐름 | 미배정 숙소 단건 접근은 조회 결과에서 숨기거나 404로 처리하는 서버 원칙 |
| 구현 근거 | [AuthGate.jsx](src/components/AuthGate.jsx), [operatorAuth.js](server/auth/operatorAuth.js), [operatorAccounts.js](server/auth/operatorAccounts.js) |

<a id="host-scenarios"></a>

### SCN-03 · host가 청소 일정과 현장 협의를 연결한다

| 구분 | 내용 |
| --- | --- |
| 액터·목표 | host · 예약 뒤 필요한 청소가 담당자에게 전달되고 일정으로 확정되게 한다 |
| 진입 | 조직의 운영 웹 계정 또는 Worker App에서 온 SMS 협의 |
| 정상 흐름 | 예약 동기화 → 청소 작업 생성·배정 → 담당자 알림 → 담당자가 일정 예약 → 운영 화면에서 상태 확인 |
| 예외 흐름 | 담당자 거절·미응답·앱 미설치·일정 충돌 → 다음 tier·bulk·운영자 개입 경로 |
| 현재 한계 | host 전용 계정·화면은 확인되지 않으며, host 전화번호는 Worker payload의 협의 연락처로 사용됨 |
| 구현 근거 | [청소 자동화 설계](docs/cleaning-automation-design.md), [Worker JobScreen](worker-app/src/screens/JobScreen.tsx), [dispatch](server/cleaning/_dispatch.js) |

<a id="cleaner-scenarios"></a>

### SCN-04 · 청소 담당자가 처음 앱을 등록한다

| 구분 | 내용 |
| --- | --- |
| 액터·목표 | 청소 담당자 · 관리자가 미리 만들어 둔 자기 담당자 정보에 알림 받을 기기를 연결한다 |
| 선행 조건 | 관리자가 PROPOS에 담당자의 이름·전화번호·이메일을 먼저 저장한다. 앱 등록으로 새 담당자가 생기지 않는다 |
| 정상 흐름 | 전화번호·이메일 입력 → FCM 토큰 획득 → `/api/workers/register` → 서버가 두 값이 모두 맞는 기존 담당자를 확인하고 기기 연결 → 등록 상태 저장 → Home |
| 성공 기준 | 서버 등록 성공 뒤 로컬 `registered`가 저장되고 token refresh 감시가 시작됨 |
| 예외 흐름 | 번호 형식 오류·두 값 중 하나 불일치·이미 다른 기기에 연결된 번호·FCM token 없음 → 등록 완료로 전환하지 않음. 휴대폰을 바꿨는데 옛 연결이 살아 있어 막히면 관리자가 담당자를 삭제 후 다시 추가하고(앱 연결 초기화), 담당자는 앱을 새로 설치하거나 앱 데이터를 지운 뒤 같은 번호·이메일로 연결한다(ACT-11) |
| 현재 한계 | 문자 인증이 없어 두 값을 아는 사람이 대신 연결할 수 있다(사용자가 감수하기로 함). 앱 연결과 실제 업무 승인 `active`는 같은 의미가 아님. 설치용 앱(APK)에는 아직 반영되지 않음 — [docs/refactoring.md 3절](docs/refactoring.md) |
| 구현 근거 | [Worker App](worker-app/App.tsx), [PhoneAuthScreen](worker-app/src/screens/PhoneAuthScreen.tsx), [Worker API](api/workers/%5B...slug%5D.js) |

<a id="cleaner-response-scenarios"></a>

### SCN-05 · 청소 담당자가 요청을 수락·거절·협의한다

| 구분 | 내용 |
| --- | --- |
| 액터·목표 | 청소 담당자 · 새 요청에 명확히 응답한다 |
| 정상 흐름 A | FCM 알림 탭 → JobScreen → 수락 → Google Calendar 예약 WebView에서 일정 처리 |
| 정상 흐름 B | 거절 → 확인 → token 기반 decline API → 완료 화면 → 다음 담당자 전달 |
| 정상 흐름 C | 협의 필요 → host 전화번호로 SMS 앱 열기 |
| 예외 흐름 | 이미 처리된 요청·연결 실패 → “처리 불가”; throw → 재시도 안내 |
| 해석 주의 | 수락 버튼은 외부 Calendar 페이지를 여는 동작이며, 내부 `ASSIGNED` 확정은 후속 Calendar 연계 흐름과 구분 |
| 구현 근거 | [HomeScreen](worker-app/src/screens/HomeScreen.tsx), [JobScreen](worker-app/src/screens/JobScreen.tsx), [api.ts](worker-app/src/services/api.ts) |

<a id="guest-scenarios"></a>

### SCN-06 · 게스트의 예약부터 퇴실까지 운영 상태가 이어진다

| 단계 | 게스트 행동·상태 | PROPOS의 관측·처리 | 관련 기존 시나리오 |
| --- | --- | --- | --- |
| 예약 | Airbnb에서 예약 | iCal 동기화 후 내부 예약 원장 반영 | S01 준비 입력 |
| 입실 전 | 체크인 예정 | 상태봇이 방이 준비 가능하고 입실이 가까우면 준비 구간을 열고, 기기봇이 실내 측정값으로 냉난방을 맞춘다(`UCD-13`, [경계 규약 BND-02](documentation_traceability.md#bnd-02)). 기기가 이상하면 끄고 운영자에게 넘긴다. PIN·메시지는 v1 데모에만 있다 | S01 |
| 입실 | 입실 시각 도래·실제 입장 | 입실 시각에 체류로 바뀐다. 입장이 확인되면 체류 기기 제어, 그날 자정까지 확인되지 않으면 `입실 미감지` 문제와 운영자 알림 | S02 |
| 체류 | 센서·메시지·기기 사용 | 이상·에너지·민원 관측과 운영자 대응 | S03 |
| 퇴실 | 퇴실 시각 도래·실제 퇴장 | 퇴실 시각에 청소대기로 바뀐다. 퇴장이 확인되면 청소 모드 기기 제어, 20분 안에 확인되지 않으면 `퇴실 지연`, 센서가 꺼져 있으면 `확인 불가` — 기기 제어는 운영자에게 넘긴다. 청소는 일정의 시작 시각에 청소중, 끝 시각에 공실 | S04 |
| 사후 | 매출·운영 결과 | 기간 리포트·정산 모델 | S05 |

상태는 예약·청소 일정이 정하고, 센서 감지는 그 구간에서 기대한 일이 일어났는지 확인해 안 되면 문제로 남기는 데 쓴다(DEC-10·16·17, [room-state-machine.md 0절](docs/room-state-machine.md)). 이 표는 기존 S01~S05의 제품 시나리오를 현재 UI·데이터 구조에 연결하기 위한 상위 설명이다. 실제 운영에서 모든 단계가 자동 실행된다는 증거는 아니다. 운영에서 실제로 검증된 범위는 청소 자동화뿐이다(DEC-04). 입·퇴실 감지(S02·S04)는 현관 움직임 센서가 10월 30일부터 연결되지 않아, 입장은 문 뒤 스위치·조명 같은 보조 신호로 확인할 수 있지만(DEC-18) 퇴장은 확인할 수 없다. S01 입실 준비는 Pi의 준비 설정이 비어 있어 운영에서 켜져 있지 않다([pre-stay-optimization.md](docs/pre-stay-optimization.md)). S03은 연결만 확인, S05 정산은 데모만 있다.

<a id="system-scenarios"></a>

### SCN-07 · 가상 현장관리자가 사람 없이 동기화와 점검을 한다

봇 다섯이 사람 없이 하는 일이다. 깨우는 것은 정기 작업(Vercel cron)·외부 알림·Pi의 30초 감시이고, 확인되지 않거나 실패하면 운영자에게 넘긴다(`UCD-12`).

| 봇 | 깨우는 것 | 하는 일 | 사람이 확인하는 곳 | 안 되면 |
| --- | --- | --- | --- | --- |
| 일정봇 | 08:00·22:00 정기 작업, 예약 메일 알림 | 예약을 가져와 숙박·청소 의무를 정리하고 Pi에 지금 예약·다음 청소 일정을 보낸다(`UCD-04`) | 운영 웹, Slack 브리핑 | 가져오지 못하면 브리핑·결산에 한 줄 |
| 작업봇 | 정기 작업, Google Calendar 알림 | 청소 담당자에게 앱 푸시로 요청, 거절이면 다음 사람, 캘린더 예약으로 배정 확정, 전날 밤 알림(`UCD-05`·`UCD-08`) | 청소 관리, Worker JobScreen | 못 구하면 다음 체크인 12시간 전부터 미배정 이상·시작 시각에 문제로 남기고 운영자에게([BND-01](documentation_traceability.md#bnd-01)) |
| 상태봇 | Pi 30초 감시 | 서버가 보낸 예약·청소 일정대로 숙소 상태를 바꾸고, 센서·HA로 기대한 일이 일어났는지 확인하고, 입실 준비를 할지 정한다(`UCD-11`·`UCD-13`) | 숙소 상세, Slack, HA 앱 | 확인하지 못하면 기기 제어 없이 운영자에게 넘김(DEC-11·16) |
| 기기봇 | Pi 감시, 정기 작업 | 상태가 바뀌면 기기 동작, 감지 센서 하루 전·2시간 전 점검, 기기 건강 점검(`UCD-14`) | 기기 관리 화면, 아침 브리핑 기기 줄 | 지금 바로 한 번 알리고 아침 브리핑에 남김 |
| 레포트봇 | 08:00·22:00 정기 작업 | 아침 브리핑·저녁 결산을 Slack으로 보낸다(`UCD-15`) | Slack | 정기 작업 실패는 서버 로그·결산 한 줄 |

상세 실행 순서와 cron 하위 작업 구조는 [런타임 협업 문서](runtime_interfaces_and_collaboration.md#collaboration-sequences)에서 확인한다.

<a id="scenario-tests"></a>

### 시나리오의 시험 근거

아래 시험은 각 흐름의 확인된 부분을 연결한다. 운영 확인 범위는 각 시나리오 본문에서 확인한다.

| 시나리오 | 대표 시험 |
| --- | --- |
| [SCN-01](#admin-scenarios) | [TC-AUTH-OPERATOR-AUTH](tests/handler/s76.operator-auth.test.js) · [TC-AUTH-OPERATOR-LIST-SQL](tests/integration/s76.operator-list-sql.test.js) |
| [SCN-02](#operator-scenarios) | [TC-AUTH-OPERATOR-SCOPE-HANDLERS](tests/handler/s78.operator-scope-handlers.test.js) · [TC-AUTH-OPERATOR-DEVICE-SCOPE](tests/handler/s79.operator-device-scope.test.js) · [TC-UI-DASHBOARD](tests/browser/e2e/s40.dashboard.spec.js) |
| [SCN-03](#host-scenarios) | [TC-SCH-RESERVATION-CHANGES-SQL](tests/integration/s115.reservation-changes-sql.test.js) · [TC-WRK-CLEANING-INITIAL-DELIVERY](tests/integration/s109.cleaning-initial-delivery.test.js) |
| [SCN-04](#cleaner-scenarios) | [TC-WRK-WORKER-REGISTER-GUARD-SQL](tests/integration/s137.worker-register-guard-sql.test.js) · [TC-WRK-WORKER-APP-FLOW](tests/handler/s31.worker-app-flow.test.js) |
| [SCN-05](#cleaner-response-scenarios) | [TC-WRK-WORKER-APP-FLOW](tests/handler/s31.worker-app-flow.test.js) · [TC-WRK-CLEANING-DECLINE](tests/handler/s13.cleaning-decline.test.js) · [TC-WRK-CALENDAR-CLEANING-TIMES-SQL](tests/integration/s89.calendar-cleaning-times.test.js) |
| [SCN-06](#guest-scenarios) | [TC-STA-SCHEDULED-CHECKIN](tests/unit/s141.scheduled-checkin.test.js) · [TC-STA-SCHEDULED-CHECKOUT](tests/handler/s134.rf29-scheduled-checkout.test.js) · [TC-STA-SCHEDULED-CLEANING](tests/handler/s144.scheduled-cleaning.test.js) · [TC-DEV-PREPARATION-WATCHER](tests/handler/s97.preparation-watcher.test.js) |
| [SCN-07](#system-scenarios) | [TC-CLK-CRON-TICK](tests/handler/s34.cron-tick.test.js) · [TC-SCH-WATCHER-RESERVATION-SYNC](tests/handler/s125.rf27-watcher-reservation-sync.test.js) · [TC-WRK-CLEANING-INTEGRATION](tests/handler/s36.cleaning-integration.test.js) · [TC-WRK-CLEANING-UNASSIGNED-DETECTOR](tests/handler/s152.rf25-cleaning-unassigned-detector.test.js) · [TC-DEV-SENSOR-PRECHECK](tests/handler/s142.sensor-precheck.test.js) |

---

<a id="legacy-scenarios"></a>

## 7. 기존 S01~S05와 현재 UI의 관계

| 구분 | 기존 레지스트리·UML | 현재 구현에서의 위치 | 문서 해석 |
| --- | --- | --- | --- |
| 운영 탐색 | Command Center·Home Assistant | `cc`, `ha`; v1 구현과 v2 개발 예정 화면 공존 | 버전과 구현 상태를 함께 표시해야 함 |
| S01 | D-1 자동화 | `d1`, `checkinPreparationService` | 단계별 batch console 모델 |
| S02 | 체크인 당일 | `s02`, `checkinService` | 이벤트 기반 입실 모델 |
| S03 | 체류 모니터링 | `s03`, `monitoringService`; Room State 상세에도 측정 표시 | 기존 패널과 현재 RSM을 동일 화면으로 보면 안 됨 |
| S04 | 퇴실·청소 | `s04`, `checkoutService`; 별도 CleaningManager·Worker App 존재 | 청소 운영의 현재 범위가 기존 UML보다 큼 |
| S05 | 정산 | `s05`, `settlementService`; Room State reporting 컴포넌트 존재 | 정산 시나리오와 기간 운영 리포트는 구분 |

정본 관계:

- S01~S05 등록 정보: [docs/scenarios.yaml](docs/scenarios.yaml)
- 기존 시퀀스: [myPlantUML](myPlantUML)
- 현재 화면 전환: [App.jsx](src/components/App.jsx), [RoomStateApp.jsx](src/components/v2/RoomStateApp.jsx)
- 현재 Worker 흐름: [worker-app](worker-app)

기존 UML을 폐기하거나 현재 전체 구조라고 이름만 바꾸지 않는다. 기존 도식은 S01~S05의 제한된 범위를 설명하는 자료로 유지하고, 이 문서가 현재 액터와 UI의 상위 지도를 담당한다.

---

<a id="evidence-index"></a>

## 8. 근거와 남은 결정

시나리오가 지나가는 봇 키와 코드·테스트 매핑은 [봇 지도 6절](documentation_traceability.md#user-paths)이 소유한다. 이 문서에서는 화면과 시나리오를 이해하는 데 필요한 근거만 본문 가까이에 연결한다.

### 남은 검증·결정

| ID | 항목 | 현재 처리 |
| --- | --- | --- |
| LIMIT-01 | 실제 배포에서 `PROPOS_AUTH_MODE`가 무엇인지 | 운영 관측(2026-11-10~14): 로그인 없는 호출 401 → `enforce`. 환경변수 값 자체는 확인하지 않음([MD-R26](refactoring_mdfile.md#md-r26)) |
| LIMIT-02 | host를 별도 계정 역할로 둘지 | 현재 구현에 없으므로 제품 결정으로 남김 |
| LIMIT-03 | Worker “수락”의 내부 확정 시점 | [런타임 SEQ-03](runtime_interfaces_and_collaboration.md#seq-03)에서 단계별로 구분 |
| LIMIT-04 | UI v1/v2의 최종 유지 범위 | 현재 공존 상태만 기록하고 임의 통합하지 않음 |

문서에서 발견한 용어 충돌·중복·결정 필요 항목은 [refactoring_mdfile.md](refactoring_mdfile.md)에 연결하고, 실제 소스 리팩터링 상태는 복제하지 않는다.
