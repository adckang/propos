# PROPOS Worker App — 기획 명세

> 호스트가 현장 직원(청소·수리·기타)과 소통하는 채널
> 작성일: 2026-08-18 | 상태: 앱 소스·서버 API 구현됨. 새 등록 방식(`4ea6801`)의 설치용 앱은 아직 빌드 전([refactoring.md 3절](refactoring.md)). 1절은 기획 당시의 배경이다.

---

## 1. 배경 및 목적

기획 당시(2026-08) PROPOS의 청소 자동화는 SMS 링크 방식이었다. 지금은 앱 푸시(FCM)가 기준이다(ACT-11). 앱 연결이 없는 담당자는 청소 요청 대상에서 건너뛰고 운영자에게 Slack으로 알린다(RF-56, 2026-11-26).
- 직원이 링크를 클릭해 수락/거절 처리
- 간단한 조정(시작 시간 변경 등)이 필요할 때 소통 수단 없음
- SMS 게이트웨이(sms-gate.app) 의존 — 별도 기기 필요

**Worker App**은 이를 대체한다.
- 직원 폰에 설치 한 번으로 이후 모든 소통 처리
- 푸시 알림으로 즉시 수신, 앱 안에서 수락/거절
- 조정이 필요하면 기본 문자앱으로 직접 연결
- SMS 폴백은 의도적으로 제거 (앱 미설치 직원은 대시보드에서 별도 파악)

---

## 2. 사용자

| 구분 | 설명 |
|------|------|
| **호스트** | PROPOS 웹 대시보드 사용 (기존) |
| **현장 직원** | Worker App 설치. 청소·수리·기타 작업 담당자 |

직원 유형은 청소에 국한하지 않는다 — 수리, 설비, 기타 작업자 모두 동일 앱 사용.

---

## 3. 핵심 기능

### 3-1. 알림 수신
- 작업 요청 시 푸시 알림 (잠금화면 포함)
- 알림 내용: 숙소명 / 날짜·시간 / 작업 유형

### 3-2. 수락 / 거절
- **수락 흐름**: 수락 버튼은 PROPOS API를 부르지 않는다. 앱 안 WebView로 Google Calendar 예약 페이지를 연다.
  - 직원이 시간을 골라 예약하면 구글 캘린더에 일정이 생긴다 — 이 순간은 아직 배정 확정이 아니다
  - Google Calendar Webhook(또는 운영자의 수동 스캔)이 그 일정의 참석자 이메일로 담당자를 찾은 뒤 `status: ASSIGNED`로 확정한다. 단계 구분: [SEQ-03](../runtime_interfaces_and_collaboration.md#seq-03)
- **거절 흐름**: 거절 버튼만 PROPOS API를 바로 부른다 — `GET /api/cleaning/d?token=TOKEN`. 다음 순위 직원에게 넘어가고, 마지막 단계까지 모두 거절하면 운영자에게 넘어간다(청소 작업 상태 머신)
  - 브라우저 링크로 열면 HTML 페이지, 앱은 `?format=api`를 붙여 JSON(`{ ok, message }`)을 받는다(구현됨, s13 시험)

### 3-3. 협의 필요
- "협의 필요" 버튼 탭
- 기본 문자앱이 호스트 번호로 자동 열림 (`sms:` 딥링크)
- 별도 채팅 인프라 없음 — 일반 SMS로 직접 소통

### 3-4. 로그인 / 최초 등록
- 관리자가 PROPOS에 미리 저장한 전화번호와 이메일을 앱에 직접 입력
- 서버에서 두 값이 모두 같은 기존 담당자를 확인한 뒤 앱 알림 기기를 연결
  - 이유: Calendar Webhook → attendee email → `cleaners.email` 매핑으로 배정 감지
- 전화번호와 이메일 = 관리자가 미리 등록한 담당자 확인값 / 이메일 = 배정 매핑 키

---

## 4. 기술 스택

| 항목 | 선택 | 이유 |
|------|------|------|
| 프레임워크 | React Native (Android 우선) | 기존 PROPOS React 스택과 동일 |
| 푸시 알림 | Firebase Cloud Messaging (FCM) | 무료, Google 표준 |
| 최초 연결 확인 | 기존 담당자의 전화번호 + 이메일 일치 | 문자·메일 발송과 연락처 권한 없이 단순하게 확인 |
| 채팅 | 없음 (기본 SMS 앱 딥링크) | 인프라 불필요, 친숙한 UX |
| API | 기존 PROPOS Vercel API 재사용 + `/api/workers/*` 신규 추가 | 아래 섹션 참고 |

---

## 5. 아키텍처

```
작업 발생 (체크아웃 감지 등)
        ↓
PROPOS 서버 (Vercel)
        ↓  sendPush()  [현재 sendSms() 대체]
Firebase FCM
        ↓
직원 폰 잠금화면 알림  { jobId, token, calendarUrl, hostPhone }
        ↓
Worker App 오픈
    ├── [수락] → 앱 내 WebView로 calendarUrl 직접 오픈
    │              (calendarUrl = property_cleaning_config.google_calendar_booking_url)
    │              → 직원이 예약 완료 (아직 배정 확정 아님)
    │              → Google Calendar Webhook 또는 수동 스캔 → PROPOS → ASSIGNED
    ├── [거절] → GET /api/cleaning/d?token=TOKEN&format=api (JSON 응답)
    └── [협의 필요] → sms:01XXXXXXXXX (hostPhone)
```

호스트(PROPOS 웹)에서도 직원 번호 탭 → 문자앱 오픈 (`tel:` 링크).

---

## 6. 신규 API 엔드포인트 (`api/workers/[...slug].js`)

| 메서드 | 경로 | 설명 |
|--------|------|------|
| POST | `/api/workers/register` | 앱 설치 시 FCM 토큰 + 전화번호 등록 |
| POST | `/api/workers/heartbeat` | 앱 실행마다 `last_seen_at` 갱신 |
| POST | `/api/workers/token` | FCM 토큰 갱신 시 업데이트 |
| GET | `/api/workers/token` | 기존 토큰을 Authorization 헤더로 확인해 담당자 ID만 반환. 캐시 금지. 앱 갱신 복구용이며 운영 반영 완료 |
| GET·PATCH | `/api/workers/profile` | 앱의 FCM 토큰으로 내 정보 조회(GET `?fcm_token=`)·이름 수정(PATCH). 번호·이메일은 관리자 화면에서만 바꾸고, 다른 값이 오면 403(ACT-11, 2026-11-26) |

**2026-11-09 승인 수정·11월 10일 지정폰 수신 확인:** 토큰 갱신 전 `GET /api/workers/token`에 `Authorization: Bearer <기존 토큰>`을 보내 담당자 ID를 확인한다. 앱은 그 ID와 기존/새 토큰을 먼저 보관하고 POST에 선택 항목 `worker_id`를 추가한다. 서버 저장 확인 후 로컬 토큰을 확정하며, 응답 유실 시 같은 담당자의 같은 저장인지 재확인한다. 기존 두 토큰만 보내는 POST와 정상 `{ok:true}` 응답은 유지한다. 토큰 API·앱 1.0.1은 반영됐고 지정폰 1대에서 FCM 접수·OS 알림·탭 후 앱 표시를 확인했다. 실제 기기 토큰 강제 회전·장애 주입까지 검증한 것은 아니다. [구현·회귀·한계](cleaning-notification-reliability-audit.md#act11-fcm-recovery), [실기 결과](cleaning-notification-reliability-audit.md#act11-phone-receipt)

```javascript
// POST /api/workers/register 요청 바디
{ phone: '010-1234-5678', email: 'worker@gmail.com', fcm_token: 'eXXX...' }
// email은 필수 — Google Calendar 예약 시 입력하는 이메일과 동일해야 배정 감지 가능
// → 관리자가 미리 만든 cleaners 행의 phone + email이 모두 일치할 때만 앱 기기 연결
//   신규 담당자 행은 만들지 않음
//   기존 담당자의 name, phone, email, tier, active는 바꾸지 않음

// POST /api/workers/heartbeat 요청 바디
{ fcm_token: 'eXXX...' }
// → last_seen_at = NOW(), fcm_status = 'active' (inactive였어도 복구)
```

> **직원 등록 흐름**:
> - 호스트가 먼저 PROPOS 대시보드에서 담당자의 이름·전화번호·이메일·등급·활성 여부를 저장
> - 담당자가 앱에 같은 전화번호와 이메일을 입력하면 FCM 알림 기기만 연결
> - 두 값 중 하나라도 다르거나 사전 등록된 담당자가 없으면 연결하지 않음

---

## 7. 서버 변경 사항

청소 작업 상태 머신([cleaning-automation-design.md 4절](cleaning-automation-design.md#cleaning-job-states))은 그대로 유지.
아래 두 함수를 `sendSms()` → `sendPush()` 로 교체:

| 교체 대상 | 위치 | 비고 |
|-----------|------|------|
| `advanceJob()` 내 VIP/BULK 발송 | `server/cleaning/_dispatch.js` | 요청 알림 발송 |
| `sendCompletionSmsToRest()` | `server/cleaning/_dispatch.js` | 배정 완료 시 나머지 직원 통보 |

```javascript
// 현재
await sendSms(phone, message)

// 변경 후 (요청 발송)
await sendPush(fcmToken, {
  title: '[PROPOS] 청소 요청',
  body: `${propertyName} ${date}`,
  data: {
    jobId,
    token,           // 거절 처리용 토큰 (cleaning_notifs.token)
    calendarUrl,     // google_calendar_booking_url (직접 URL, 단축 redirect 아님)
    hostPhone,       // 협의 필요 시 문자앱에 입력될 번호
  }
})

// 변경 후 (배정 완료 통보)
await sendPush(fcmToken, {
  title: '[PROPOS] 청소 배정 완료',
  body: `${propertyName} ${date} 건이 배정됐습니다. 감사합니다.`,
  data: {}
})
```

---

## 8. 직원 등록 플로우

```
Worker App 최초 실행
    ↓
관리자가 미리 저장한 전화번호 + 이메일 입력
    ↓
FCM 토큰 자동 발급
    ↓
POST /api/workers/register  { phone, email, fcm_token }
→ cleaners 테이블: phone + email이 같은 기존 담당자만 확인
  신규 행은 만들지 않음
  기존 → 쓸 수 있는 토큰이 없을 때만 fcm_token·fcm_token_at·fcm_status='active' 갱신
         (토큰 없음 · 옛 토큰이 unregistered · 같은 토큰 재시도).
         살아 있어 보이면 등록 때 알림 서버에 시험 발송(validate only)으로 확인 — 없어졌으면 unregistered 표시 후 갱신,
         살아 있거나 확인 불가면 409, 아무것도 안 바꿈. 번호는 010-0000-0000 형식만, 다른 번호에 붙은 기기 토큰이면 409
         email은 바꾸지 않는다(배정 매핑 키 — 변경은 대시보드에서). D-033·DEC-08·DEC-09
    ↓
기존 담당자 정보와 승인 상태는 그대로 유지
```

---

## 9. 앱 상태 추적 (Lifecycle Management)

### 9-1. DB 스키마 추가 (`cleaners` 테이블)

```sql
ALTER TABLE cleaners ADD COLUMN fcm_token        TEXT;
ALTER TABLE cleaners ADD COLUMN fcm_token_at     TIMESTAMPTZ;  -- 토큰 등록/갱신 시각
ALTER TABLE cleaners ADD COLUMN app_installed_at TIMESTAMPTZ;  -- 최초 설치 시각
ALTER TABLE cleaners ADD COLUMN last_seen_at     TIMESTAMPTZ;  -- 마지막 앱 실행 시각
ALTER TABLE cleaners ADD COLUMN fcm_status       TEXT DEFAULT 'uninstalled';
-- fcm_status 허용값: 'uninstalled' | 'active' | 'inactive' | 'invalid' | 'unregistered'
```

### 9-2. 상태 전환 규칙

| 이벤트 | fcm_status 변화 |
|--------|----------------|
| 앱 최초 설치 + 토큰 등록 | `uninstalled` → `active` |
| 앱 실행 시 heartbeat | `last_seen_at` 갱신, `inactive`이면 `active`로 복구 |
| FCM 토큰 갱신 | `fcm_token` + `fcm_token_at` 업데이트 |
| 푸시 발송 실패 (`UNREGISTERED`) | `active` → `unregistered` + Slack 알림 |
| 토큰 형식 오류 (`INVALID_ARGUMENT`) | → `invalid` + Slack 알림 |
| 30일 미접속 (크론) | `active` → `inactive` |
| 앱 재설치 후 토큰 재등록 | 옛 토큰이 알림 서버에서 없어졌을 때만 → `active` 복구(등록 때 시험 발송으로 바로 확인. 살아 있거나 확인 불가면 409) |

### 9-3. 푸시 발송 시 FCM 응답 처리

FCM HTTP v1 API 기준 에러 코드:

```javascript
// sendPush() 내부
const fcmResponse = await sendFcmMessage(token, payload)

if (fcmResponse.errorCode === 'UNREGISTERED') {
  // 앱 삭제 또는 토큰 만료
  await db.query(`UPDATE cleaners SET fcm_status='unregistered' WHERE id=$1`, [cleanerId])
  await postSlack(`[PROPOS] ⚠️ ${cleanerName} 앱 삭제 감지 — 푸시 전달 실패`)
}
if (fcmResponse.errorCode === 'INVALID_ARGUMENT') {
  // 잘못된 토큰
  await db.query(`UPDATE cleaners SET fcm_status='invalid' WHERE id=$1`, [cleanerId])
  await postSlack(`[PROPOS] ⚠️ ${cleanerName} FCM 토큰 오류 — 재설치 필요`)
}
```

### 9-4. 정기 헬스체크 크론

매일 1회 (`api/cron/[...slug].js`에 추가):

```sql
-- 30일 미접속 active 직원 → inactive 전환
UPDATE cleaners
SET fcm_status = 'inactive'
WHERE fcm_status = 'active'
  AND last_seen_at < NOW() - INTERVAL '30 days';
```

- `last_seen_at` 7일 초과 `active` 직원 → Slack 경고 한 번(다시 접속했다가 또 7일을 넘으면 새로 한 번, DEC-32)

### 9-5. 호스트 대시보드 직원 상태 표시

| 상태 | 표시 | 의미 |
|------|------|------|
| 🟢 활성 | `active` + 7일 이내 접속 | 정상 |
| 🟡 장기 미접속 | `active` + 7일 이상 | 확인 필요 |
| 🟠 비활성 | `inactive` (30일 이상) | 앱 열지 않음 |
| 🔴 앱 삭제 | `unregistered` | 재설치 요청 필요 |
| ⚫ 미설치 | `uninstalled` | 아직 앱 미설치 |

---

## 10. 미결 사항

- [ ] iOS 지원 여부 (Android 우선, 이후 검토)
- [ ] Play Store 배포 vs 직접 APK 배포
- [x] 거절 API — 앱용 JSON 응답: `GET /api/cleaning/d?token=…&format=api`로 구현됨(별도 `POST /api/workers/decline`은 만들지 않음)
- [x] 앱 최초 연결 — 호스트가 미리 저장한 phone + email이 모두 같은 기존 담당자만 FCM 기기 연결
- [ ] FCM 미전달 시 재발송 정책 (FCM은 전달 보장 안 함 — 최대 4주 보관 후 폐기)

---

## 11. 구현 순서 (제안)

1. DB 마이그레이션 — `cleaners` 테이블에 FCM 컬럼 추가 (섹션 9-1 SQL 참고)
2. `api/workers/[...slug].js` 신규 엔드포인트 구현 (register / heartbeat / token)
3. Firebase 프로젝트 생성 + FCM 설정
4. React Native 프로젝트 초기화
5. FCM 토큰 발급 + `/api/workers/register` 연동
6. 수락(Calendar WebView) / 거절 / 협의 필요 버튼 구현
7. Heartbeat 구현 (`/api/workers/heartbeat`)
8. `sendSms()` → `sendPush()` 교체 — `advanceJob()` + `sendCompletionSmsToRest()` 동시 교체 (`server/cleaning/_dispatch.js`)
9. 크론 헬스체크 추가 (`api/cron/[...slug].js`)
10. 테스트 — 실제 푸시 수신, 수락/거절 상태 전환, 앱 삭제 감지
