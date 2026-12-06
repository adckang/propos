# 청소 자동화 시스템 설계

> 작성: 2026-08-09 | 최종 확정: **2026-08-29** | 상태: **아키텍처 확정, 구현 진행 중**
> 수정/삭제 로직은 이 문서 범위 제외 — 별도 문서로 추후 수립
> 알림 운영 기준 보완: **2026-11-09 사용자 확인 — 앱 푸시(FCM)를 우선 사용하며 문자는 실제로 사용하지 않는다.** 문자 인터페이스·폴백 코드는 남아 있으나, 문자 설정·발송용 휴대폰 확보를 운영 반영의 필수 조건으로 삼지 않는다. 이번 명세 정정으로 폴백 코드를 제거하거나 실제 문자 발송을 활성화하지 않는다.

---

## 확정된 결정

| 항목 | 결정 | 비고 |
|------|------|------|
| 청소자 관리 UI | PROPOS 내 자체 UI + Postgres | |
| 직원 알림 수단 | **앱 푸시(FCM)** (`_notify.js` NotificationService) | 2026-11-09 사용자 확인. SMS는 미사용 인터페이스·기존 폴백 코드이며 운영 필수 채널이 아님 |
| 슬롯 제어 방식 | **구글 예약 캘린더 + 블로커 이벤트** | 아래 섹션 9 참고 |
| 선착순 보장 | 구글 예약 캘린더 슬롯 1개 (Google이 처리) + DB 조건부 UPDATE 이중 방어 | |
| 호스트 캘린더 뷰 | Google Calendar UI (숙소별 캘린더) | 별도 PROPOS UI 불필요 |
| 청소자 일정 등록 | 예약 시 청소자 구글 캘린더에 자동 등록 | Google이 처리 |
| 배정 감지 | Google Calendar Webhook → 이메일로 cleaner 매핑 | |
| 구글 예약 캘린더 양식 | 이메일 필드 (무료 기본 필드) | 전화번호 필드는 유료 |
| Google OAuth | OAuth2 refresh token — Gmail용·Calendar용 계정별(`GOOGLE_REFRESH_TOKEN`·`GOOGLE_CALENDAR_REFRESH_TOKEN`). 설계 초안의 서비스 계정에서 바뀜(13절) | Gmail Watch + Calendar Webhook + 블로커 이벤트 모두 필요 |
| VIP 창 만료 후 뒤늦은 수락 | 블로커 삭제 후 오픈된 슬롯을 다른 사람이 이미 예약했으면 자동 차단 | |
| 블로커 생성 타이밍 | **매월 15일** 배치에서 **다음 달부터 1년 앞까지**(12개월) 날짜 중 **청소가 없는 날만** 블로커 생성 — 청소가 있는 날은 처음부터 열려 있다. 이미 막힌 날은 건너뛰므로 평소엔 15일마다 새 달 하나(약 30칸)만 추가된다 | iCal 폴링과 동일 크론에서 처리. 2026-11-29 DEC-26·DEC-27 |
| 체크아웃 시각·청소 시간 변경 | **퇴실 하나에 청소 일정 하나는 그대로다(DEC-28).** 설정을 저장하면 앞으로의 요청 전 일정은 새 시간으로 옮기고, 요청이 나갔거나 배정된 일정은 담당자에게 간·담당자가 예약한 시간 그대로 두고 운영자 Slack 에 목록을 보낸다(요청 진행 검사가 시각으로 같은 일정인지 확인하므로 시각을 바꾸면 진행 중인 요청이 멈춘다 — 맞추는 건 운영자 몫). 요청 전이어도 첫 요청이 이미 시작된 일정(보내는 중·재시도 대기)·새 시간이 이미 지난 일정·새 시간 자리에 다른 일정이 있는 일정은 옮기지 않고 그 목록에 넣는다. 일정을 만드는 곳(매일 예약 가져오기·15일 작업·관리자 일괄 등록·백필)은 그 숙소의 그날에 다른 시각의 살아 있는 일정이 있으면(취소된 일정은 같은 예약의 것만 — 취소된 옛 예약의 일정이 새 예약을 막지 않게) 새로 만들지 않고, 예약 가져오기는 그 일정을 지금 퇴실 의무에 잇는다(살아 있는 일정을 먼저, 의무가 이미 다른 일정에 이어져 있으면 가져오지 않음)(예전엔 퇴실 시각이 바뀐 것으로 보고 같은 날 일정을 하나 더 만들어 둘 다 요청이 나갔다). 블로커는 "체크아웃 시각부터 청소 시간만큼"만 막으므로 막아 둔 1년 치 칸과 구글 예약 일정 시간은 자동으로 안 바뀐다(사람 몫). 대시보드 ⚙설정·청소 관리 › 숙소 설정이 저장 전에 팝업으로 이 결과를 보여 주고 다시 묻는다. ⚙설정은 이 두 값을 DB 값으로 채우고 저장 뒤 다시 읽는다 | 2026-11-29 DEC-27·11-30 DEC-28. 체크인 시각은 칸·일정에 쓰이지 않아 묻지 않음 |
| 문제 기준 (2026-11-22) | **청소 일정은 스케줄이다.** 그 스케줄 안에서 배정·시작이 처리됐는지를 보고, 안 됐으면 레포트 문제로 남긴다(상태는 되돌리지 않음) | `room-state-machine.md` 0절 |
| 청소 시작 시 담당자 없음 | `청소 미배정`·`청소 배정 실패` 문제 1건(청소 1건에 1번) | RF-32 |
| 청소 취소 | `청소 미배정(취소)` 문제 1건. 별도 "뒤처리 실패" 같은 개념은 두지 않는다. 배정된 청소의 담당자 구글 일정을 지우지 못하면 운영자 Slack 한 줄 | 2026-11-22·23 사용자 확정(DEC-14·15) |
| 담당자 앱 | **알림을 받는 보조 수단**(문자 대신). 배정의 근본은 예약 캘린더 주소 | 2026-11-22 사용자 확정 |
| 담당자 청소 알림 | **하루 전** — 청소 시작 시각과 무관하게 같은 규칙(밤 10시 정기 작업이 다음 날 청소를 알림). 2시간 전 알림은 나중에 | 2026-11-22 사용자 확정. 구현 중 |
| 예외 | 예상하지 못한 상황은 기록하고 운영자가 직접 처리하도록 넘긴다 | `CLAUDE.md` 운영 원칙 |

---

## 1. 개요

에어비앤비 체크아웃 일정을 자동 감지하고, 청소자에게 앱 푸시(FCM)로 순차/동시 알림을 보내 청소를 배정하는 시스템. SMS 인터페이스는 있으나 현재 운영에서는 사용하지 않는다.

**핵심 원리**: 구글 예약 캘린더를 슬롯 관리의 단일 진실 원천으로 사용. PROPOS는 체크아웃 일정에 맞춰 캘린더 슬롯을 "오픈"하고, 나머지는 구글이 처리(선착순, 청소자 캘린더 등록, 호스트 뷰).

### 트리거 2가지

| 트리거 | 조건 | 발동 시점 |
|--------|------|----------|
| **월간 일괄** | 매월 15일 | 다음 달 청소 일정 만들기(요청은 청소 2주 전) + 1년 앞까지 청소 없는 날 칸 막기(DEC-27) |
| **즉시 처리** | 2주 이내 신규 예약 | Gmail API 감지 후 즉시 발동 |
| **매일 예약 가져오기** | 매일 아침 8시·밤 10시(요청 작업 직전) + 대시보드가 열려 있는 동안 15분마다 | 예약 추가·날짜 변경·취소 반영 → 청소 일정·요청 (2026-11-12 RF-20) |

> **청소가 있는 날은 칸이 열려 있고, 청소가 없는 날만 막힌다(2026-11-29 DEC-26, DEC-07 "요청 날 연다"를 대체):** 배정은 담당자가 예약
> 캘린더에서 직접 하고 청소 요청(2주 전)은 알림이라, 청소가 필요한 날이 처음부터 보여야 한다. 예약 가져오기·관리자 일괄 등록은 새 청소 일정이
> 생기면 그날 칸을 바로 열고, 15일 작업은 청소 일정을 먼저 만든 뒤 청소 없는 날만 막는다. 매일 요청 작업(아침·밤)은 청소가 있는데 아직 막힌
> 앞으로의 날을 연다(구글 실패 재시도 포함). "청소가 있는 날" = 취소되지 않은 청소 일정이 있는 날. 단 요청 전인데 퇴실이 없어진 일정(RF-16)은
> 새로 열지 않고, 다음 15일 작업이 막는다(15일 작업은 매달 1년 앞까지 다시 본다, DEC-27). 15일 작업 범위를 지난 날(이번 달)에서 먼저
> 열린 칸은 자동으로 다시 막지 않는다 — 운영자가 그 일정을 취소할 때 막힌다(그 전에 담당자가 예약하면 배정되고 운영자 Slack 경고). 구글에서 실제로 지워졌을 때만 기록을 지운다.

---

## 2. 기술 스택

| 컴포넌트 | 기술 | 비고 |
|---------|------|------|
| 예약 감지 (즉시) | Gmail API Watch (Pub/Sub) | 에어비앤비 예약 확정 이메일 감지 |
| 예약 파싱 | 기존 iCal 파서 | 이메일 감지 후 iCal 재폴링 트리거 |
| 직원 알림 (FCM) | Firebase Admin SDK | 현재 운영 기준. Worker App 설치·등록자. `server/cleaning/_push.js` |
| 직원 알림 (SMS) | android-sms-gateway 인터페이스 | 현재 미사용. 설정·실발송 계약 미검증이며 운영 선행 조건이 아님. `server/cleaning/_sms.js` |
| 알림 채널 결정 | **NotificationService** | `server/cleaning/_notify.js` — 채널 선택/발송 진입점. ACT-11의 `_initialDelivery.js`가 최초 VIP 요청 접수를 기록. 운영 반영 상태는 `refactoring.md` SEC-02 기준 |
| 슬롯 제어 | Google Calendar API (events.insert/delete) | 블로커 이벤트 생성/삭제로 예약 가능 날짜 제어 |
| 배정 감지 | Google Calendar Webhook | 청소자 예약 완료 → 이메일로 cleaner 매핑 |
| 거절 링크 | `proposonline.com/d/[TOKEN]` | 6자 토큰, 1회성. FCM(앱 내 버튼) + SMS(URL 클릭) 양쪽 동작 |
| 구글 예약 링크 | 숙소별 구글 예약 캘린더 | `proposonline.com/c/{property_id}` → redirect |
| 호스트 알림 | Slack (기존 인프라) | 에스컬레이션 시 |
| 청소자 DB | Vercel Postgres | `cleaners` 테이블 |
| 스케줄러 | Vercel Cron | 월간 배치 + 주기적 후속 처리 |
| 당근마켓 공고 | 수동 | 자동화 제외 |

---

## 3. 청소자 우선순위 모델

### 2티어 구조

```
VIP 티어 (순차 발송)
├── VIP_1  — 최우선. 한 명.
├── VIP_2  — VIP_1 불가 시. 한 명.
└── VIP_3  — VIP_2 불가 시. 한 명.

BULK 티어 (동시 발송)
└── 나머지 전원 — VIP 전원 불가 시 동시 발송.
```

### 타임라인

```
T+0h    VIP_1에게 알림 발송 (FCM or SMS — NotificationService 결정)
T+1h    VIP_1 무응답 or 거절 → VIP_2에게 알림
T+2h    VIP_2 무응답 or 거절 → VIP_3에게 알림
T+3h    VIP_3 무응답 or 거절 → BULK 전원 동시 알림
T+4h    BULK 발송 후 1시간 내 무응답자 → 리마인드 알림 1회
T+6h    BULK 발송 후 3시간까지 배정 없음 → 호스트 Slack 알림
```

### 핵심 정책

- **슬롯 오픈 타이밍**: 청소 일정이 생기면 그날 블로커를 지워 슬롯을 연다(DEC-26). `dispatch_after`(청소 2주 전)에는 알림만 보낸다(칸이 막혀 있으면 함께 연다).
  ~~`dispatch_after` 도달 시 블로커 삭제 + 알림~~(DEC-07, 2026-11-29 대체).
- **VIP 창 만료**: 다음 단계 알림 발송 전에 이전 VIP가 슬롯을 예약해도 유효. 단, 다음 단계로 넘어갔을 때 이미 다른 사람이 예약 완료했다면 구글 캘린더 자체에서 예약 불가.
- **BULK 중복 예약 방지**: 구글 예약 캘린더 슬롯 1개 → 선착순 1명만 예약 가능. Calendar Webhook에서도 조건부 UPDATE로 이중 방어.
- **배정 확정(ASSIGNED) 시**: 앱의 "수락"은 예약 페이지를 여는 것뿐이고, 확정은 Calendar Webhook·수동 스캔·관리자 수동 배정이 `ASSIGNED`를 저장할 때다([SEQ-03](../runtime_interfaces_and_collaboration.md#seq-03)). 확정 즉시 나머지 notif 전원에게 "배정 완료됐습니다" 알림을 자동 발송하고, 캘린더 경로는 운영자 Slack에도 알린다.

---

<a id="cleaning-job-states"></a>

## 4. 상태 머신

### cleaning_jobs 상태

청소 작업 상태의 정의는 이 절 하나에 둔다. 시나리오 매트릭스·담당자 앱 명세는 여기로 링크하고, 감사 문서의 상태 이름은 그 시점의 증거로만 남는다. 코드 기준 상태 목록은 `data/schema-cleaning.sql`의 `cleaning_jobs_status_check` 10개다. 숙소 상태([room-state-machine.md](room-state-machine.md))와는 다른 상태 머신이다 — 청소 작업 상태는 "담당자를 구했는가", 숙소 상태는 "그 시각에 숙소가 어떤 구간인가"를 말한다.

```mermaid
stateDiagram-v2
    [*] --> PENDING : 청소 일정 생성\n(15일 작업·예약 가져오기)

    PENDING --> NOTIFYING_VIP_1 : dispatch_after(청소 2주 전) 도달\n[VIP_1 요청]
    NOTIFYING_VIP_1 --> NOTIFYING_VIP_2 : 접수 1시간 뒤 무응답·거절\n[VIP_2 요청]
    NOTIFYING_VIP_2 --> NOTIFYING_VIP_3 : 접수 1시간 뒤 무응답·거절\n[VIP_3 요청]
    NOTIFYING_VIP_3 --> NOTIFYING_BULK  : 접수 1시간 뒤 무응답·거절\n[BULK 전원 동시 요청]
    NOTIFYING_VIP_3 --> ESCALATED       : BULK에 받을 사람 없음

    NOTIFYING_BULK  --> BULK_REMINDED   : 1시간 경과\n[미응답자 리마인드]
    NOTIFYING_BULK  --> ESCALATED       : 전원 거절 즉시\nor 3시간 경과
    BULK_REMINDED   --> ESCALATED       : 3시간 경과\n[운영자 Slack]

    PENDING         --> ASSIGNED : 구글 캘린더 예약 확인
    NOTIFYING_VIP_1 --> ASSIGNED : 구글 캘린더 예약 확인
    NOTIFYING_VIP_2 --> ASSIGNED : 구글 캘린더 예약 확인
    NOTIFYING_VIP_3 --> ASSIGNED : 구글 캘린더 예약 확인
    NOTIFYING_BULK  --> ASSIGNED : 구글 캘린더 예약 확인\n(선착순 1명)
    BULK_REMINDED   --> ASSIGNED : 구글 캘린더 예약 확인
    ESCALATED       --> ASSIGNED : 구글 캘린더 예약 확인\nor 관리자 수동 배정

    ASSIGNED --> COMPLETED : 청소 완료 처리\n[미구현]

    PENDING         --> CANCELLED : 운영자 취소
    NOTIFYING_VIP_1 --> CANCELLED : 운영자 취소
    NOTIFYING_VIP_2 --> CANCELLED : 운영자 취소
    NOTIFYING_VIP_3 --> CANCELLED : 운영자 취소
    NOTIFYING_BULK  --> CANCELLED : 운영자 취소
    BULK_REMINDED   --> CANCELLED : 운영자 취소
    ESCALATED       --> CANCELLED : 운영자 취소
    ASSIGNED        --> CANCELLED : 운영자 취소\n[담당자 구글 일정 삭제]
```

그림에 다 담지 않은 규칙(코드 기준 — `server/cleaning/_dispatch.js`, `_calendarAssign.js`, `api/cleaning/[...slug].js`):

- **단계 건너뛰기**: 그 단계에 요청을 보낼 담당자가 없으면(등록 없음·그날 다른 청소로 바쁨·앱 연결이 없어 닿을 수 없음) 바로 다음 단계로 넘긴다. 앱 연결이 없어 건너뛴 담당자가 있으면 운영자에게 Slack 한 줄(RF-56). 그래서 `PENDING`에서 `NOTIFYING_VIP_2`·`NOTIFYING_BULK`로 바로 갈 수 있다.
- **그날 퇴실이 없어지면**(예약 취소·날짜 변경) 요청을 보내지 않고 상태를 그대로 둔다. 취소할지는 운영자가 정한다(RF-16).
- **`ASSIGNED` 확정 시점**: 앱의 "수락"이 아니라 담당자의 구글 캘린더 예약을 Webhook 또는 수동 스캔이 읽어 담당자를 찾았을 때다([SEQ-03](../runtime_interfaces_and_collaboration.md#seq-03)). 청소 칸은 일정이 생길 때부터 열려 있어(DEC-26) 요청 전이나 배정 실패 상태에서 예약해도 배정된다.
- **관리자 수동 배정**(`PATCH /api/cleaning/jobs/:id`)은 `ASSIGNED`가 아닌 상태면 저장하고 나머지 요청 대상에게 "배정 완료"를 알린다. 실제 숙소는 활동 중인 담당자가 있어야 한다(RF-22). 화면에서 부르는 곳은 없다(화면의 PATCH는 취소뿐).
- **`CANCELLED`**는 운영자 취소로만 생긴다(`COMPLETED`·`CANCELLED`에서는 409). 취소하면 아직 응답하지 않은 요청 대상에게 취소 알림을 보내고 그날 칸을 다시 막는다(블로커 재생성). 배정된 청소였으면 담당자 구글 일정도 지우고, 못 지우면 운영자 Slack 한 줄. 레포트 문제 이름은 `청소 미배정(취소)`(DEC-14·15).
- **`COMPLETED`**는 상태 목록에만 있고 저장하는 코드가 없다. 실제 청소 시작·끝 시각은 Pi 감지로 따로 기록한다(RF-52).

---

## 5. 데이터 모델

### property_cleaning_config

```sql
CREATE TABLE IF NOT EXISTS property_cleaning_config (
  property_id                TEXT PRIMARY KEY,   -- = 숙소 표시 이름 (D-016). 이름 변경 시 서버가 이력과 함께 이전
  name                       TEXT NOT NULL,      -- property_id 와 항상 같은 값
  checkout_hour              INT  NOT NULL DEFAULT 11,
  cleaning_duration_hours    FLOAT NOT NULL DEFAULT 2.5,
  google_calendar_id         TEXT,            -- Webhook calendarId 매핑용 (예: bnb.paju@gmail.com)
  google_calendar_booking_url TEXT,           -- 구글 예약 캘린더 공개 URL
  host_phone                 TEXT,            -- 호스트 연락처 (협의용 딥링크)
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### cleaners

```sql
CREATE TABLE cleaners (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name             TEXT,
  phone            TEXT NOT NULL UNIQUE,
  email            TEXT NOT NULL UNIQUE,       -- 구글 예약 캘린더 매핑 키
  tier             TEXT NOT NULL CHECK (tier IN ('VIP_1','VIP_2','VIP_3','BULK')),
  active           BOOLEAN NOT NULL DEFAULT true,
  fcm_token        TEXT,
  fcm_token_at     TIMESTAMPTZ,
  fcm_status       TEXT DEFAULT 'uninstalled'
                     CHECK (fcm_status IS NULL OR fcm_status IN ('uninstalled','active','inactive','invalid','unregistered')),
  app_installed_at TIMESTAMPTZ,
  last_seen_at     TIMESTAMPTZ,
  notes            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

`fcm_status` 의미:

| 값 | 의미 | 알림 채널 |
|----|------|---------|
| `uninstalled` | 앱 미설치 | SMS |
| `active` | 앱 설치 + 정상 | FCM (실패 시 SMS 폴백) |
| `inactive` | 30일 이상 미접속 | SMS (앱 재활성화 유도 문구 포함) |
| `invalid` | 잘못된 토큰 | SMS |
| `unregistered` | 앱 삭제됨 | SMS |

### cleaning_jobs

```sql
CREATE TABLE cleaning_jobs (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id             TEXT NOT NULL,
  reservation_uid         TEXT,
  checkout_at             TIMESTAMPTZ NOT NULL,
  cleaning_start_at       TIMESTAMPTZ NOT NULL,
  cleaning_end_at         TIMESTAMPTZ,
  dispatch_after          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status                  TEXT NOT NULL DEFAULT 'PENDING',
  assigned_cleaner_id     UUID REFERENCES cleaners(id),
  google_blocker_event_id TEXT,               -- 블로커 이벤트 ID (삭제 시 필요)
  source                  TEXT NOT NULL CHECK (source IN ('MONTHLY_BATCH','SHORT_NOTICE')),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (property_id, checkout_at)
);
```

### cleaning_notifs

```sql
CREATE TABLE cleaning_notifs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      UUID NOT NULL REFERENCES cleaning_jobs(id) ON DELETE CASCADE,
  cleaner_id  UUID NOT NULL REFERENCES cleaners(id),
  tier        TEXT NOT NULL,
  token       CHAR(6) NOT NULL UNIQUE,
  channel     TEXT NOT NULL DEFAULT 'SMS'
                CHECK (channel IN ('FCM','SMS','SMS_FALLBACK')),  -- 실제 발송된 채널
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reminded_at TIMESTAMPTZ,
  response    TEXT CHECK (response IS NULL OR response IN ('DECLINED','DECLINED_AFTER_ASSIGNED')),
  response_at TIMESTAMPTZ,
  UNIQUE (job_id, cleaner_id)
);
```

`channel` 컬럼: 호스트가 PROPOS UI에서 "이 직원은 앱으로 받았나, 문자로 받았나" 확인 가능.

---

## 6. API 엔드포인트

### 자동화 흐름 (내부)

| 메서드 | 경로 | 역할 |
|--------|------|------|
| **GET** | `/api/cron/monthly-cleaning` | 매월 15일 KST 08:00 아침 정기 작업(`/api/cron/morning`) 안에서 실행 — 1년 앞까지 블로커 생성(DEC-27) + iCal 폴링 + dispatch_after 스케줄링 |
| **GET** | `/api/cron/cleaning-followup` | 독립 일정 없음 — 아침 08:00·저녁 22:00(KST) 정기 작업 안에서, 그리고 관리자가 청소 일정 목록을 열어 두면 1분마다(`runFollowupChecks`) 돈다(등록 일정은 `vercel.json` 2개, Hobby 한도). PENDING 발동 + 리마인드 + 에스컬레이션 |
| POST | `/api/gmail/webhook` | Gmail Pub/Sub 수신 |
| POST | `/api/calendar/webhook` | 구글 예약 완료 수신 → 배정 처리 |

### 공개 링크

| 메서드 | 경로 | 역할 |
|--------|------|------|
| GET | `/api/d/[token]` | 거절 처리 (토큰 1회성) — HTML(SMS 클릭용) + `?format=api`(Worker App용) 양쪽 지원 |
| GET | `/api/c/[propertyId]` | 숙소별 구글 예약 캘린더로 302 redirect |

### 관리자 UI용

| 메서드 | 경로 | 역할 |
|--------|------|------|
| GET/POST | `/api/cleaning/cleaners` | 청소자 목록/등록 |
| PATCH/DELETE | `/api/cleaning/cleaners/[id]` | 청소자 수정/비활성화 |
| GET/POST | `/api/cleaning/properties` | 숙소 청소 설정 목록/등록·수정 |
| GET | `/api/cleaning/jobs` | 청소 일정 목록 (?status=&limit=) |
| GET | `/api/cleaning/jobs/[id]` | 청소 일정 상세 (notifs + channel 포함) |
| POST | `/api/cleaning/dispatch/[jobId]` | 수동 발송 시작 (PENDING job 전용) |

---

## 7. NotificationService 설계 (`_notify.js`)

모든 알림 발송은 `_dispatch.js`에서 채널을 직접 결정하지 않고 `_notify.js`의 `notify()` 하나만 호출한다. 채널 결정·폴백·기록은 내부에서만 처리.

### 채널 선택 로직

아래 SMS 분기는 기존 코드에 남아 있는 인터페이스를 설명한다. 현재 운영에서 문자를 실제 사용하거나 FCM 실패를 SMS가 복구한다고 보장하는 기준이 아니다. 앱 등록·토큰 갱신·FCM 발송을 검증하며, SMS 설정 누락을 앱 푸시 장애의 원인으로 단정하지 않는다. [최신 확인과 범위](cleaning-notification-reliability-audit.md#act11-fcm-scope)

```
cleaner.fcm_status = 'active' + fcm_token 있음
  → FCM 발송 시도
  → 성공 → channel = 'FCM'
  → UNREGISTERED/INVALID 에러 → SMS 폴백, channel = 'SMS_FALLBACK', fcm_status 갱신

cleaner.fcm_status = 'uninstalled'
  → SMS 직접 발송, channel = 'SMS'

cleaner.fcm_status = 'inactive'
  → SMS 발송 (앱 재활성화 안내 문구 포함), channel = 'SMS'

cleaner.fcm_status = 'invalid' | 'unregistered'
  → SMS 발송, channel = 'SMS'

fcm_token 자체가 NULL
  → SMS 발송, channel = 'SMS'
```

### FCM → SMS 자동 전환 (리마인드 시)

FCM 발송 성공 후 N분 무응답인 경우, `cleaning-followup` 크론의 리마인드 로직에서 **SMS 추가 발송** 가능 (channel = 'SMS_FALLBACK'). 이는 FCM 알림을 읽지 않은 경우에 대한 안전망.

### SMS → FCM 자동 전환

Worker App 설치 시 `POST /api/workers/register` → `fcm_status = 'active'` 갱신. 다음 알림부터 자동으로 FCM 채널 선택. 별도 전환 작업 없음.

### 인터페이스

```javascript
// api/cleaning/_notify.js (유일한 공개 함수)
export async function notify(db, cleaner, {
  title,       // FCM 제목
  body,        // FCM 본문
  smsText,     // SMS 문자 내용 (앱 설치 유도 링크 포함)
               // ⚠️ 필수: smsText 없으면 FCM 실패 시 SMS 폴백 불가 → 'NONE' 반환
  data         // FCM data payload { jobId, token, calendarUrl, hostPhone }
}) → { ok, channel }  // 'FCM' | 'SMS' | 'SMS_FALLBACK' | 'NONE'
```

> `_dispatch.js`에서 `notify()` 호출 시 반드시 `smsText`를 함께 전달할 것.
> FCM 전용 의도라도 폴백 보장을 위해 생략 금지.

### 파일 구조

```
api/cleaning/
  _notify.js    ← NotificationService (채널 결정 + 발송 + cleaning_notifs.channel 기록)
  _push.js      ← FCM 발송 유틸 (Firebase Admin SDK)
  _sms.js       ← SMS 발송 유틸 (android-sms-gateway)
  _dispatch.js  ← notify() 호출만. 채널 로직 없음.
```

### ⚠️ `_notify.js` 구현 시 반드시 함께 수정해야 하는 DB 쿼리

현재 `_dispatch.js`의 `getAvailableVip`와 `dispatchBulk` SQL에는 아래 조건이 있다:

```sql
AND fcm_token IS NOT NULL AND fcm_status='active'
```

이 조건은 **SMS 전용 청소자(앱 미설치, `fcm_token = NULL`)를 선발 대상에서 완전히 제외**한다.  
`_notify.js` 설계 의도(앱 없어도 SMS로 알림 가능)와 충돌한다.

**`_notify.js` 구현 시 함께 수정**:
```sql
-- 변경 전 (FCM-only)
WHERE tier=$1 AND active=true AND fcm_token IS NOT NULL AND fcm_status='active'

-- 변경 후 (FCM + SMS 듀얼 모드)
-- phone 또는 fcm_token 중 하나라도 있으면 선발, 채널 결정은 _notify.js가 담당
WHERE tier=$1 AND active=true AND (fcm_token IS NOT NULL OR phone IS NOT NULL)
```

`dispatchBulk`의 BULK 조회 쿼리(`FROM cleaners c WHERE c.active = true AND c.tier = 'BULK' ...`)도 동일하게 수정 필요.

---

## 8. 알림 메시지 템플릿

### VIP 발송

**FCM**
```
title: [PROPOS] 청소 요청
body:  {숙소명} {checkout_date} {start_time}
data:  { jobId, token, calendarUrl, hostPhone }
```

**SMS**
```
[PROPOS] 청소 요청 드립니다
📍 {숙소명}
🕐 {checkout_date} {start_time}
수락(예약): {calendarUrl}
거절: proposonline.com/d/{TOKEN}
앱 설치: {worker_app_download_url}
```

### BULK 발송

**FCM**
```
title: [PROPOS] 청소 아르바이트 안내
body:  {숙소명} {checkout_date} {start_time} 선착순
data:  { jobId, token, calendarUrl, hostPhone }
```

**SMS**
```
[PROPOS] 청소 아르바이트 안내
📍 {숙소명}
🕐 {checkout_date} {start_time}
선착순 예약: {calendarUrl}
불가 시: proposonline.com/d/{TOKEN}
```

### 리마인드

**FCM**
```
title: [PROPOS] 재안내
body:  {숙소명} {checkout_date} 청소 아직 미확정입니다. 선착순 예약 가능
data:  { jobId, token, calendarUrl, hostPhone }
```

**SMS**
```
[PROPOS] 재안내 드립니다
{숙소명} {checkout_date} 청소 아직 미확정입니다
예약: {calendarUrl}
거절: proposonline.com/d/{TOKEN}
```

### 배정 완료 (나머지 청소자용)

**FCM**
```
title: [PROPOS] 청소 배정 완료
body:  {숙소명} {date} 건이 배정됐습니다. 감사합니다.
```

**SMS**
```
[PROPOS] {숙소명} {date} 청소가 배정 완료됐습니다. 감사합니다.
```

### 하루 전 알림 (배정된 담당자용, ACT-18)

밤 정기 작업(KST 22:00)이 내일(한국 날짜) 배정된 실제 청소를 담당자에게 알린다. 시작 시각과 무관하게 같은 규칙, 같은 청소·같은 담당자에게 한 번만(보낸 뒤 KV에 3일 표시 — 못 보내면 표시하지 않아 다시 돌리면 다시 시도). 손님 예약이 없어진 청소는 보내지 않는다. 보내지 못하거나 담당자가 활동 중지면 운영자 Slack에 "담당자에게 하루 전 알림을 보내지 못했어요. 직접 연락해 주세요." 2시간 전 알림은 나중에(DEC-13). 코드: `server/cleaning/_dayBeforeReminder.js`

**FCM**
```
title: [PROPOS] 내일 청소 안내
body:  {숙소명} 내일 {HH:MM} 청소가 있습니다
```

**SMS**
```
[PROPOS] 내일({date}) {HH:MM} {숙소명} 청소가 있습니다.
```

---

## 9. 거절 처리 흐름

거절 경로는 채널에 따라 2가지:
- **Worker App 사용자**: 앱 내 거절 버튼 → `GET /api/cleaning/d?token=TOKEN&format=api` → JSON 응답
- **SMS 사용자**: 문자 내 URL 클릭 → `GET /api/cleaning/d?token=TOKEN` → HTML 페이지

양쪽 모두 동일한 핵심 로직 처리:

```
token 유효성 검사
├── 토큰 없음 → 404
├── 이미 응답됨 → "이미 처리된 링크입니다"
└── job이 ASSIGNED/COMPLETED → "이미 배정 완료된 건입니다"
    ↓
cleaning_notifs.response = 'DECLINED', response_at = NOW()
    ↓
cleaning_jobs 상태 확인
├── NOTIFYING_VIP_1 → 즉시 VIP_2 알림 (1시간 대기 스킵)
├── NOTIFYING_VIP_2 → 즉시 VIP_3 알림
├── NOTIFYING_VIP_3 → 즉시 BULK 알림
└── NOTIFYING_BULK / BULK_REMINDED
    ├── 아직 미거절자 있음 → 계속 대기
    └── 전원 거절 → 즉시 ESCALATED 처리
```

---

## 10. 구글 예약 캘린더 슬롯 제어 (블로커 메커니즘)

### 핵심 원리

구글 예약 캘린더(Appointment Schedule)는 호스트 캘린더에 opaque 이벤트가 있으면 슬롯을 차단한다. 단, **"예약 완료"로 표시되려면 `goo.createdByAvailId` 속성이 반드시 필요**하다.

| 이벤트 형태 | Appointment Schedule 표시 |
|------------|-------------------------|
| `transparency: opaque` (속성 없음) | 슬롯 자체는 차단 안 됨 (실제 테스트로 확인) |
| `transparency: opaque` + `goo.createdByAvailId` 포함 | **"이미 예약됨"으로 슬롯 점유** ✅ |

> **중요**: 공식 문서는 "opaque 이벤트면 차단된다"고 설명하지만, 실제 Gmail 계정의 Appointment Schedule은 `goo.createdByAvailId` 속성이 없는 이벤트는 슬롯을 점유하지 않는다. 2026-08-29 실제 테스트로 확인된 동작.

#### `goo.createdByAvailId` 값 출처

이 값은 **Google Appointment Schedule이 예약 이벤트를 생성할 때 자동으로 붙이는 내부 캘린더 식별자**다. Google Calendar API에 직접 조회하는 엔드포인트가 없다 (일반 Gmail 계정에서 `/v3/users/me/appointmentSchedules` 404 반환).

**값을 얻는 방법**: 같은 Google 계정에서 Appointment Schedule을 통해 실제 예약이 한 건이라도 생성되면, 그 이벤트의 `extendedProperties.shared["goo.createdByAvailId"]`에서 추출 가능.

```javascript
// 예: bnb.paju@gmail.com 캘린더의 기존 예약 이벤트에서 확인
// 동패동.아보쉘 청소일정 (최유정) — start: 2026-07-05T12:00:00+09:00
extendedProperties.shared["goo.createdByAvailId"] = "6l42efisiehi77mscb5qoh295f"
```

이 값은 Appointment Schedule 단위가 아닌 **캘린더(Google 계정) 단위 ID**로, 같은 계정의 다른 숙소 Appointment Schedule에도 동일하게 사용된다. (파주201 Appointment Schedule에 동패동 ID를 적용해 정상 동작 실증.)

현재 `bnb.paju@gmail.com` 계정의 `createdByAvailId`: `6l42efisiehi77mscb5qoh295f`
→ `api/cleaning/_calendar.js`의 `AVAIL_ID` 상수에 하드코딩됨.

#### 파주201 Appointment Schedule 식별 정보 (2026-08-29 확정)

| 항목 | 값 |
|------|---|
| 예약 링크 (외부 공유용) | `https://calendar.app.google/tbxyr1XbfZTToEDc7` |
| 전체 Schedule ID | `AcZssZ3D-FLYSg2hqbga2_LD_DwwE9luYHQW8onCGj0BCwUf9vNtG8wuHbFgaHbaRdYk2sVUu_rdulYg` |
| 인라인 삽입 URL | `https://calendar.google.com/calendar/appointments/schedules/{Schedule ID}?gv=true` |
| 호스트 관리 뷰 URL | `https://calendar.app.google/gCuaeHdZUeCDwVUN7` |
| 이전 URL (현재 미사용) | `https://calendar.app.google/Zy9kH7dAaiS5X3RR7` |

> **URL이 두 개인 이유**: 이전 세션에서 설정한 `Zy9kH7dAaiS5X3RR7`와 이번에 공유 옵션에서 확인한 `tbxyr1XbfZTToEDc7`가 다름. Google은 Appointment Schedule마다 고유 URL을 발급하므로, 스케줄을 새로 만들었거나 다른 스케줄이 존재하는 것. 현재 embed 코드로 확인된 `tbxyr1XbfZTToEDc7`가 활성 스케줄.
>
> `gCuaeHdZUeCDwVUN7`는 오너 로그인 상태에서 보이는 관리 뷰 URL (외부 예약자에게는 노출 안 됨).

---

### 숙소당 초기 설정 (수동, 1회)

1. 숙소 담당 구글 캘린더에서 **예약 일정(Appointment Schedule)** 생성
2. 가용 시간: 매일 `checkout_hour:00` ~ `(checkout_hour + cleaning_duration_hours):00`
   - 파주201 예시: 매일 11:00~14:00
3. 예약 단위: `cleaning_duration_hours`시간 → 하루 슬롯 1개
4. 예약 양식 필드: **이름 + 이메일** (이메일로 cleaner DB 매핑)
5. 생성된 예약 URL + 캘린더 ID를 `property_cleaning_config`에 등록

> 슬롯 단위를 청소 시간과 동일하게 설정하면 **하루에 슬롯이 정확히 1개** → 선착순 1명만 예약 가능.

---

### 월간 배치 (매월 15일) — 블로커 + 예약 일괄 처리

```
매월 15일 아침 정기 작업(KST 08:00, `/api/cron/morning`) 안에서 실행 — 월간 배치만의 별도 크론은 없다
    ↓
[1] 다음 달 Airbnb 예약 iCal 폴링 → checkout_at 목록 추출 (피드를 못 받아도 [3]은 한다)
    ↓
[2] 각 checkout_at에 대해 cleaning_jobs INSERT (PENDING, 요청 시각 = 청소 2주 전)
    ↓
[3] 다음 달부터 1년 앞까지(12개월) 날짜 중 청소가 없는 날(취소되지 않은 청소 일정이 없는 날)만 블로커 이벤트 생성
    → 청소가 있는 날은 처음부터 열려 있고, 나머지는 "예약 불가" (2026-11-29 DEC-26 — 예전 DEC-07은 퇴실 날도 막고 요청 날 열었다)
    → 몇 달 뒤 청소 날도 매일 예약 가져오기가 앞으로의 예약 전부에 일정을 미리 만들어 두므로 열린 채로 남는다
    → 이미 막힌 날은 숙소마다 한 번에 확인해 건너뛴다 — 평소엔 15일마다 새 달 하나(숙소당 ~31회 API 호출)만 추가 (DEC-27)
    → 모든 숙소에서 가까운 날부터 막는다. 다음 달은 한도 없이 다 막고(다음 15일엔 이번 달이 돼 범위 밖), 그 뒤 달은 아침 작업 시작부터
      40초를 넘기면 남은 먼 날을 다음 달 15일 작업이 이어서 막는다(Slack 요약에 남은 수) — 처음 연결한 숙소의 1년 치(~365칸)가 아침 정기
      작업의 요청 보내기를 밀어내지 않게. 구글이 거절한 칸은 기록하지 않고 Slack 요약에 실패 수를 남긴다(절차 점검 화면에서 열린 날 확인)
    ↓
[4] dispatch_after 설정 = 청소 2주 전 (같은 날 여러 건 → 10분 간격 순차) — 15일에 바로 보내지 않는다
    (cleaning-scenario-matrix.md S01. 2026-11-12 RF-19: 코드가 "지금"으로 덮어써 15일에 한꺼번에 보내던 것을 바로잡음)
    ↓
슬랙 요약 알림 발송 후 종료
```

---

### 신규 예약 (예약 가져오기: 아침 8시·밤 10시·화면 15분마다·예약 확정 메일)

```
iCal 폴링
    ↓
신규 checkout_at 감지
    ↓
cleaning_jobs INSERT (PENDING — 2주 안이면 SHORT_NOTICE, 그보다 멀면 MONTHLY_BATCH)
    ↓
Calendar API: 해당 날짜 블로커 삭제 (슬롯 즉시 오픈 — 먼 퇴실도, DEC-26. 아직 막지 않은 달이면 할 일 없음)
    ↓
2주 안: 바로 1순위 담당자에게 알림 / 그보다 멀면: dispatch_after(청소 2주 전)에 cleaning-followup 크론이 알림
```

---

### 블로커 이벤트 스펙

```javascript
// api/cleaning/_calendar.js — createBlockerEvent()
// ⚠️ goo.createdByAvailId 없으면 Appointment Schedule 슬롯 점유 안 됨 (2026-08-29 실증)
const AVAIL_ID = "6l42efisiehi77mscb5qoh295f"; // bnb.paju@gmail.com 캘린더의 appointment 내부 ID

await calendar.events.insert({
  calendarId: 'bnb.paju@gmail.com',
  requestBody: {
    summary: '예약됨',
    start: { dateTime: `${date}T${checkoutHour}:00:00+09:00` },
    end:   { dateTime: `${date}T${checkoutHour + duration}:00:00+09:00` },
    transparency: 'opaque',
    visibility: 'private',
    extendedProperties: {
      private: { propos: 'blocker', property_id: propertyId },
      shared: {
        'goo.createdByAvailId': AVAIL_ID,   // 슬롯 "예약 완료" 표시의 핵심
        'goo.createdBySet': 'default_cita',
      }
    }
  }
});
// 반환된 event.id → property_calendar_blockers.event_id에 저장
```

> **신규 Google 계정(숙소) 추가 시**: 해당 계정으로 Appointment Schedule에서 예약이 1건이라도 생기면 그 이벤트의 `extendedProperties.shared["goo.createdByAvailId"]`를 확인 후 `AVAIL_ID`를 업데이트해야 한다. 계정마다 다를 수 있음.

---

### 예약 취소 시

```
Airbnb 예약 취소 감지
  → cleaning_jobs status = 'CANCELLED'
  → Calendar API: 블로커 이벤트 재생성 (슬롯 다시 잠금)
  → cleaning_jobs.google_blocker_event_id 갱신
```

---

### Calendar Webhook 배정 흐름

> **주의**: Google Calendar Webhook은 변경 알림만 전달하고 이벤트 데이터는 포함하지 않음.
> attendee 이메일은 별도로 `calendar.events.list` API를 호출해 조회해야 함.

```
청소자가 구글 예약 캘린더에서 이름 + 이메일 입력 후 예약
    ↓
Google Calendar → Webhook → POST /api/calendar/webhook
    ↓
헤더 파싱: X-Goog-Resource-State, X-Goog-Resource-Uri
└── resourceState = 'sync' → 무시 (초기 등록 ping)
└── resourceState = 'exists' → 처리
    ↓
X-Goog-Resource-Uri에서 calendarId 추출 (URL decode 필요)
    ↓
Calendar API: events.list(calendarId, timeMin=청소일시) → 예약 이벤트 조회
    ↓
이벤트에서 attendees[0].email 추출 (청소자가 입력한 이메일)
    ↓
property WHERE google_calendar_id = calendarId → property_id 확정
    ↓
cleaning_jobs WHERE property_id = :id AND status NOT IN ('ASSIGNED','COMPLETED')
→ 진행 중인 job 1건 조회
    ↓
cleaners WHERE email = 이메일 → cleaner_id 확정
(미등록 이메일 → assigned_cleaner_id = NULL, status = ASSIGNED, 호스트 Slack 알림)
    ↓
조건부 UPDATE (race condition 방지):
UPDATE cleaning_jobs SET status='ASSIGNED', assigned_cleaner_id=:id
WHERE id=:job_id AND status != 'ASSIGNED'
RETURNING id
    ↓
rows 반환 있음 → 정상 배정
  → 나머지 notif 전원에게 "배정 완료됐습니다" notify()
  → 호스트 Slack: "{숙소명} {date} 청소 배정 완료 ({청소자명})"
rows 없음 → 이미 다른 청소자가 선점 (슬롯 1개라 실질적으로 미발생)
```

---

### 멀티 숙소 / 멀티 호스트

- 숙소마다 구글 예약 캘린더 **1개씩** 생성 (수동 초기 설정)
- 블로커 이벤트는 각 캘린더에 별도 관리
- 호스트는 자신의 구글 캘린더 UI에서 담당 숙소 캘린더만 구독 → 필터 뷰 자연스럽게 지원
- 청소자도 예약 시 자신의 구글 캘린더에 자동 등록 → 별도 앱 없이 일정 확인

---

## 11. Gmail API 감지 흐름

```
에어비앤비 → 예약 확정 이메일 발송
    ↓
Gmail Pub/Sub → POST /api/gmail/webhook
    ↓
이메일 Subject 패턴 확인
└── "Reservation confirmed" | "예약 확정" 포함 여부
    ↓
iCal 즉시 재폴링 트리거
    ↓
신규 예약 감지 → checkout_at 계산
    ↓
checkout_at이 오늘부터 14일 이내?
├── YES → SHORT_NOTICE 즉시 플로우 (블로커 삭제 + dispatch_after = NOW())
└── NO  → cleaning_jobs INSERT (PENDING, 월간 배치에 포함)
```

---

## 12. 월간 배치 흐름 요약 (매월 15일)

> 상세 플로우는 섹션 10 참고.

```
15일 아침 정기 작업 안에서 실행 (KST 08:00 = UTC 전날 23:00)
    ↓
[1] iCal 폴링 → [2] 예약마다 청소 일정 생성 → [3] 1년 앞까지 청소 없는 날만 블로커 생성(청소 있는 날은 열려 있다, DEC-26·DEC-27)
    ↓
dispatch_after 스케줄링 (같은 날 여러 건 → 10분 간격)
    ↓
슬랙 알림 발송 후 종료

    ↓ (dispatch_after 도달 시, cleaning-followup 크론)

dispatch_after <= NOW() AND status='PENDING' → notify() 발송 시작
(같은 작업이 청소가 있는데 아직 막힌 앞으로의 날도 연다)
```

> **설계 결정**: Vercel 60s 타임아웃으로 `setTimeout` 불가. `dispatch_after` 컬럼으로 발송 시각을 기록하고 followup 크론이 실제 발송 담당.

---

## 13. Google OAuth 설정 (OAuth2 Refresh Token 방식)

> ⚠️ 설계 초안은 서비스 계정(`GOOGLE_SERVICE_ACCOUNT_JSON`)이었으나 **실제 구현은 OAuth2 refresh token 방식**으로 변경됨.

Calendar API 블로커 이벤트 생성/삭제, Calendar Webhook 등록, Gmail Watch 모두 OAuth 인증 필요.

1. Google Cloud Console → OAuth 2.0 클라이언트 ID 생성 (Desktop 또는 Web 유형)
2. Google Calendar API + Gmail API + Pub/Sub API 활성화
3. OAuth 동의 화면 설정 — 권한: 캘린더 계정 `calendar`, Gmail 계정 `gmail.readonly`(Airbnb 게스트 답장 본문 판별용 — 원문은 저장하지 않음). **게시 상태를 "프로덕션"으로** — "테스트" 상태면 로그인 토큰이 7일마다 만료된다
4. Access Token 최초 발급 후 **Refresh Token** 보관 → 이후 자동 갱신
5. Google Calendar → 공유 설정 → OAuth 계정 이메일에 **편집 권한** 부여
6. 각 값을 Vercel 환경변수로 등록 (`propos-project-v2` 프로젝트)

| 환경변수 | 용도 | 필수 |
|--------|------|------|
| `GOOGLE_CLIENT_ID` | OAuth2 클라이언트 ID | ✅ |
| `GOOGLE_CLIENT_SECRET` | OAuth2 클라이언트 시크릿 | ✅ |
| `GOOGLE_CALENDAR_REFRESH_TOKEN` | **캘린더 계정**(bnb.paju) 로그인 토큰 — 청소 칸(블로커)·배정 읽기·Calendar Watch | ✅ |
| `GOOGLE_REFRESH_TOKEN` | **예약 메일을 받는 Gmail 계정** 로그인 토큰 — Gmail Watch·새 메일 확인 | ✅ |
| `GOOGLE_PUBSUB_TOPIC` | Gmail Watch Pub/Sub 토픽 (`projects/{proj}/topics/{topic}`) | ✅ |
| `GOOGLE_WEBHOOK_SECRET` | Calendar/Gmail webhook 요청 인증 (미설정 시 검증 생략) | 권장 |

### 13-1. 토큰·구독 갱신 정리 (2026-11-19 코드 기준)

두 Google 계정의 로그인 토큰은 사람이 발급하고, 그 토큰으로 7일짜리 알림 구독(Watch)을 서버가 스스로 갱신한다.

| 항목 | 만료·주기 | 누가 갱신 | 실패하면 | 복구 |
| --- | --- | --- | --- | --- |
| 캘린더 로그인 토큰 `GOOGLE_CALENDAR_REFRESH_TOKEN` | 기한 없음. 단 비밀번호 변경·접근 해제·OAuth 앱 "테스트" 상태(7일)면 끊김 | 사람 | 실패 경로가 호출될 때 Slack 알림(끊긴 뒤 **한 번**, 되면 "복구됨" 한 번. 끊긴 동안은 아침 브리핑에 한 줄 — DEC-33, KV `token_health:google_calendar:*`) | `node scripts/get-refresh-token.mjs` → Vercel 값 교체 → 재배포 → "Calendar Watch 재등록" |
| Gmail 로그인 토큰 `GOOGLE_REFRESH_TOKEN` | 위와 같음 | 사람 | 위와 같음(`token_health:google_gmail:*`) | `node scripts/get-refresh-token.mjs --gmail`(다른 기기에서 승인하면 `--url-only`로 주소를 받고 돌아온 주소를 `--code=`로) → `vercel env update GOOGLE_REFRESH_TOKEN production` → 재배포 → "Gmail Watch 재등록" |
| Gmail 알림 구독(Gmail Watch) | 7일 만료 | 아침 정기 작업(08:00 KST)이 **마지막 성공 갱신 뒤 6일이 지나면** 갱신(요일 기준 아님). 실패하면 다음 날부터 매일 다시 | 갱신 실패 알림 한 번(그 뒤는 아침 브리핑 한 줄, DEC-33). 갱신을 시도조차 못 했으면 "6일 넘게 갱신 안 됨" 알림 한 번 | 청소 관리 › 숙소 탭 "Gmail Watch 재등록" |
| 캘린더 알림 구독(Calendar Watch) | 7일 만료(`ttl` 604800초) | 위와 같은 방식(`calendar_watch`). 캘린더가 여러 개면 **하나라도 갱신된 날만** 성공으로 기록한다 — 모두 거절된 날은 기록하지 않아 다음 날 다시 시도하고, 일부 실패는 성공으로 본다(RF-59) | 위와 같음 | "Calendar Watch 재등록" |
| Gmail 처리 시작 번호 `gmail_last_history_id`(KV, RF-39) | 없음. 약 1주 넘게 안 쓰면 Gmail이 404 → 서버가 자동으로 다시 시작하고 한 번 동기화 | 자동 | — | 필요 없음 |

- **상태 보는 곳:** KV `token_health:<이름>:failing_since`·`last_alert_at`·`last_renewed_at`, `gmail_watch_expiration`, `calendar_watch_expiration:<캘린더>` / 화면은 청소 관리 › 숙소 탭의 Watch 상태.
- **주의:** 갱신 성공 기록(`last_renewed_at`)이 아예 없으면 "6일 넘음" 알림은 나가지 않는다 — 로그인 토큰이 먼저 끊기면 실패 경로가 처음 호출될 때 토큰 실패 알림이 한 번 가고, 고칠 때까지 아침 브리핑에 "구글 연결 실패 중" 한 줄이 남는다(DEC-33, [error_observability 10.2](../error_observability.md#err-todo-rules)). 2026-10-30~11-19에 Gmail 로그인이 거절돼 Gmail 알림 경로가 3주 멈췄다(`docs/refactoring.md` RF-40). 그동안 예약은 08:00·22:00 정기 동기화로 들어왔다.
- **구독을 처음 등록하거나 다시 등록할 때는** 청소 관리 › 숙소 탭의 "Gmail Watch 재등록"·"Calendar Watch 재등록" 버튼을 쓴다(각 구독에 맞는 계정 토큰·웹훅 비밀값으로 서버가 등록). 예전 일괄 등록 스크립트 `scripts/setup-google-apis.mjs`는 캘린더 구독을 Gmail 계정 토큰으로 등록하고 TLS 검사를 꺼 두는 등 지금 구조와 맞지 않아 2026-11-19 삭제했다.

---

## 14. 미구현 항목 (다음 단계)

| 항목 | 우선순위 | 비고 |
|------|---------|------|
| ~~Google OAuth 자격증명 Vercel 설정~~ | — | ✅ `GOOGLE_CLIENT_ID` `GOOGLE_CLIENT_SECRET` `GOOGLE_REFRESH_TOKEN` `GOOGLE_PUBSUB_TOPIC` `GOOGLE_WEBHOOK_SECRET` 모두 설정(웹훅 비밀값은 2026-11-19 RF-38) |
| ~~Gmail Watch 실제 등록~~ | — | ✅ 2026-11-19 등록(RF-38·RF-40). 이후 갱신은 아침 정기 작업이 한다(13-1) |
| ~~CRON_SECRET Vercel 환경변수 설정~~ | — | ✅ Production·Preview에 설정돼 있음(2026-11-19 이름 확인) |
| cleaning-followup 크론 주기 | LOW | 현재 아침·저녁 정기 작업 안에서 하루 2회 + 관리자가 청소 일정 목록을 열어 둔 동안 1분마다(2026-11-18 `vercel.json`·코드 확인). 그래서 VIP 1시간·재안내 1시간·에스컬레이션 3시간은 그 시간이 지난 뒤 다음 실행 때 처리된다. Vercel Pro 업그레이드 시 `*/30 * * * *` 변경 권장 |

### 완료된 항목 (2026-08-23)

| 항목 | 완료일 | 비고 |
|------|--------|------|
| `_notify.js` NotificationService 구현 | 2026-08-23 | FCM primary + SMS fallback. SQL 쿼리 동시 수정 완료 |
| `_sms.js` 복원 (android-sms-gateway) | 2026-08-23 | 3-retry, Basic auth |
| `_calendar.js` 블로커 이벤트 생성/삭제 | 2026-08-23 | `createBlockerEvent`, `deleteBlockerEvent`, `getNextMonthDates`, `parseCheckoutsFromIcal` |
| `property_calendar_blockers` 테이블 | 2026-08-23 | `data/schema-cleaning.sql` + `migrate-cleaning-v2.sql` |
| `cleaning_notifs.channel` 컬럼 | 2026-08-23 | `migrate-cleaning-v2.sql` |
| 월간 배치 블로커 일괄 생성 + iCal 폴링 | 2026-08-23 | `handleMonthlyClean` 재구성. `property_cleaning_config.ical_url` 컬럼 추가 |
| `syncJobs` 블로커 자동 삭제 | 2026-08-23 | 예약 확정 시 해당 날짜 블로커 삭제 + 슬롯 오픈 |
| Calendar Webhook 등록 및 수신 | 2026-08-23 | `handleCalendarWebhook` 구현 완료 |
| 거절 API JSON 응답 (`?format=api`) | 2026-08-23 | `handleDecline` — JSON / HTML 이중 응답 |
| 청소자 헬스체크 크론 (30일 미접속 → inactive) | 2026-08-23 | `handleWorkerHealthCheck` 구현 완료 |
| Worker App FCM 등록 + fcm_status 관리 | 2026-08-23 | `worker-app/` 구현 완료 |
| Calendar Webhook `updatedMin` 버그 수정 | 2026-08-23 | `timeMin` → `updatedMin` 변경. `[PROPOS-BLOCK]` 이벤트 건너뜀 추가 |
| Gmail Webhook iCal 재폴링 구현 | 2026-08-23 | 예약 이메일 감지 시 전체 숙소 iCal 폴링 → SHORT_NOTICE 즉시 발동 |
| `CANCELLED` 상태 추가 | 2026-08-23 | schema + migration CHECK 제약 수정 |
| 예약 취소 엔드포인트 | 2026-08-23 | `PATCH /api/cleaning/jobs?id=:id` `{status:"CANCELLED"}` + 블로커 재생성 |
| 부트스트랩 블로커 엔드포인트 | 2026-08-23 | `POST /api/cleaning/bootstrap` — 당월/지정월 블로커 일괄 생성 |
| Gmail Watch 등록 엔드포인트 | 2026-08-23 | `POST /api/gmail/watch` → `handleRegisterGmailWatch` |
| `parseAllFutureCheckouts` 추가 | 2026-08-23 | `_calendar.js` — 월 필터 없이 오늘 이후 전체 체크아웃 추출 |
| `sendCompletionSmsToRest` → `notify()` 교체 | 2026-08-23 | `_dispatch.js` — SMS 미설치 청소자에게도 완료 알림 전달. `sendJobPush` 제거 |
| `handleFcmFailure` → `_notify.js` 이동 | 2026-08-23 | FCM UNREGISTERED/INVALID 시 `fcm_status` DB 업데이트 + Slack 단일 진입점으로 통합 |
| Calendar Webhook job 조회 PENDING 추가 | 2026-08-23 | 블로커 삭제 후 followup 크론 전 PENDING 상태에서 직접 예약하는 경우 처리 |
| BULK 리마인드 FCM data payload 수정 | 2026-08-23 | `api/cron/[...slug].js` — `data: {}` → `{ jobId, token, calendarUrl, hostPhone }` (Worker App 수락/거절 처리 가능하도록) |
| Worker App cold-start 알림 처리 | 2026-08-23 | `NavigationContainerRef` + `onReady` 콜백으로 앱 완전 종료 후 알림 탭 시 JobScreen 이동 |
| Worker App `HomeScreen.tsx` import 버그 수정 | 2026-08-23 | `sendHeartbeat`를 `fcm.ts` 대신 `api.ts`에서 import (fcm.ts에 미존재) |
| Worker App `declineJob` 반환 타입 개선 | 2026-08-23 | `boolean` → `{ ok, message }`, `format=api` 쿼리 추가. `JobScreen.tsx`에서 실패 메시지 표시 |
| 라우터 slug UUID 폴백 (UI 경로 파라미터 호환) | 2026-08-23 | `slug[1]`이 UUID 형식이면 `?id=` 없어도 id로 인식. PATCH/DELETE cleaners 등 UI 호환성 확보 |
| 통합 테스트 — API 라우터 E2E 시뮬레이션 | 2026-08-23 | `tests/integration/s32.cleaning-api-routing.test.js` 43개 테스트 (parseSlug/resolveId/dispatch 분기) |
| Webhook 보안 검증 테스트 | 2026-08-23 | s29에 Gmail/Calendar webhook secret 검증 로직 + Google OAuth env var 목록 테스트 추가 |
| 설계 문서 오류 수정 (섹션 13) | 2026-08-23 | `GOOGLE_SERVICE_ACCOUNT_JSON` → OAuth2 refresh token 방식으로 정정. 실제 구현과 일치시킴 |
| `upsertProperty` ical_url 지원 추가 | 2026-08-23 | 서버 폴링(Gmail Webhook + 월간 배치)에 필요. COALESCE로 미전송 시 기존 값 유지 |
| `PropertyPanel` UI — host_phone + ical_url 필드 추가 | 2026-08-23 | 숙소 설정 폼에서 직접 입력 가능. ical_url은 이미 설정된 경우 "(유지됨)" 표시 |
| `migrate-cleaning-v2.sql` — google_event_id 컬럼 누락 수정 | 2026-08-23 | 기존 DB에서 Calendar Webhook ASSIGNED UPDATE 쿼리 실패 버그 수정 |
| 블로커 이벤트 `goo.createdByAvailId` 추가 | 2026-08-29 | Appointment Schedule 슬롯 점유를 위한 필수 속성 발견 + 적용. 기존 `[PROPOS-BLOCK]` 이벤트 삭제 후 `예약됨` 형식으로 재생성. `AVAIL_ID = 6l42efisiehi77mscb5qoh295f` (bnb.paju@gmail.com 계정, 기존 예약 이벤트 extendedProperties에서 추출) |
| bootstrapBlockers `force` 옵션 추가 | 2026-08-29 | DB 레코드 초기화 후 실제 캘린더에 재생성 가능 |
| Calendar Watch 등록 엔드포인트 | 2026-08-29 | `POST /api/cleaning/calendar-watch` — 지정 캘린더에 webhook 등록. 파주201 등록 완료 (만료: 7일) |
| 숙소 설정 저장 시 기존 값 보존 | 2026-08-29 | upsert COALESCE 전면 적용 (name/checkout_hour/cleaning_duration_hours 포함). handleSave에서 빈 문자열 null 변환 |
| `JobsPanel` — 취소 버튼 추가 | 2026-08-23 | PENDING~ESCALATED 상태 잡에 취소 버튼 UI 추가. `PATCH /api/cleaning/jobs?id=` 호출 |
| followup 크론 타이밍 테스트 | 2026-08-23 | s30에 1시간 리마인드, 3시간 에스컬레이션 타이밍 로직 검증 9개 테스트 추가 |
