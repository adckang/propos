# PROPOS 데이터 저장 설계
> 버전: v1.0 | 작성: 2026-08-04
> 이벤트 저장 설계 문서(2026-08 최초 설계). 2026-12-10에 지금 코드와 대조해 5·6·8~13절을 고쳤다 — 이 문서와 코드가 다르면 코드가 맞다.
> 이벤트 타입 정의는 `event-detection-design.md`가 정본. 이 파일은 저장 방식만 다룬다.
>
> **현재 상태(2026-12-14 대조):** 운영에서 Pi 이벤트는 `POST /api/events/write`(공유키 `x-pi-secret`)로만 들어온다 — 검증 → Postgres 저장 → 이상 기록 → 운영자 알림이 필요한 것만 처음 저장될 때 한 번 Slack(5절). 이 경로는 KV를 쓰지 않는다. 옛 기본 주소 `POST /api/events`의 수신 경로(Postgres → KV → Slack, `eventService.js`)는 운영에서 닿지 않아(2026-12-10 확인: 404 `NOT_FOUND`) 2026-12-14에 지웠다. Blob 계층은 구현되지 않았다 — 1·2장의 Blob과 `blob_url`은 최초 설계다. CCTV 사진은 HA의 `/config/www/snapshots`에 있고 Pi 워처와 `/api/camera/snapshot`이 중계한다(D-035). DB 접속 라이브러리는 `@vercel/postgres`가 아니라 `pg`.

---

## 1. 설계 원칙

**Postgres = 단일 진실 원천 (Single Source of Truth)**

- KV는 Postgres에서 언제든 재건 가능한 캐시다.
- Blob은 Postgres 이벤트 레코드가 URL을 소유하는 첨부다.
- Pi 워처의 대기열(상태 파일 안)은 Vercel 전송 전 임시 버퍼다. 영구 저장 위치가 아니다.

**쓰기 순서를 고정한다**

Postgres 저장이 성공해야 나머지 단계로 진행한다.
Postgres 저장 후 어느 단계가 실패해도 재처리 가능하다.

---

## 2. 저장소 역할

| 저장소 | 역할 | 실패 시 영향 |
|--------|------|-------------|
| Vercel Postgres | 이벤트 로그, 월별 집계 — 영구 저장 | 심각. 최우선 보호. |
| Vercel KV | 현재 상태 캐시 (TTL 5분) | 경미. 자동 복구. |
| Vercel Blob | 입퇴실 시점 CCTV 스냅샷 아카이브 | 경미. 이벤트 기록은 유지. |
| Pi 워처 대기열 | 미전송 이벤트 임시 큐 (`data/monitoring-state.json`의 `preparationOutbox`) | 경미. Vercel 전송 완료 후 제거. |

---

## 3. Postgres 스키마

### 3-1. events 테이블 (핵심)

```sql
CREATE TABLE events (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id   TEXT        NOT NULL,  -- 숙소 표시 이름 (D-016)
  type          TEXT        NOT NULL,
  is_soft       BOOLEAN     NOT NULL DEFAULT false,
  device_time   TIMESTAMPTZ NOT NULL,
  server_time   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data          JSONB,
  blob_url      TEXT,
  notified_at   TIMESTAMPTZ,
  status        TEXT        NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'complete', 'failed')),
  UNIQUE (property_id, type, device_time)
);

CREATE INDEX idx_events_property_time ON events (property_id, device_time DESC);
CREATE INDEX idx_events_pending       ON events (status) WHERE status = 'pending';
```

**컬럼 설명**

| 컬럼 | 설명 |
|------|------|
| `id` | 모든 저장소의 연결 키. Blob 파일명(`{id}.jpg`), Slack 링크(`/events/{id}`)에 사용. |
| `type` | `event-detection-design.md` 섹션 5의 이벤트명 그대로 사용. |
| `is_soft` | true = 상태 변경 없는 soft 이벤트 (checkout_confirmation_needed 등). |
| `device_time` | Pi 발생 시각. **표시·비즈니스 로직 기준.** |
| `server_time` | Vercel 수신 시각. 삽입 순서 보장용. Pi 재시도 지연으로 왜곡 가능하므로 기준으로 쓰지 않는다. |
| `data` | 이벤트별 추가 정보. 예: `{"noise_db": 72, "duration_min": 15}` |
| `blob_url` | check_in_detected / check_out_detected 시점 스냅샷 URL. 나머지는 null. |
| `notified_at` | Slack 발송 시각. null이면 미발송. |
| `status` | pending → complete / failed. Pi가 200을 받으면 큐에서 제거. |

**UNIQUE 제약 해설**

`(property_id, type, device_time)` 조합으로 중복을 두 겹 차단한다.
- UUID 충돌 방지: `id` PRIMARY KEY
- 의미 기반 중복 방지: Pi 크래시 후 재시도 시 같은 실제 이벤트가 새 UUID로 들어오는 경우를 차단.

### 3-2. ~~monthly_summaries 테이블~~ — 폐기 (2026-10-15)

구현되지 않은 채(코드가 읽고 쓴 적 없음, 운영 DB 0행) 삭제했다. 일/주/월 리포트는 `events`·`cleaning_jobs` 원본에서 요청 시 계산한다. 90일 이후 압축 보관이 실제로 필요해지면 읽기 경로와 함께 새로 설계한다 (`data/migrate-drop-monthly-summaries.sql`, D-032).

---

## 4. 이벤트 타입

`event-detection-design.md` 섹션 5를 정본으로 한다. 여기서 재정의하지 않는다.

저장 시 규칙:
- 상태 기계 이벤트 → `is_soft = false`
- Soft 이벤트 → `is_soft = true`, 상태 변경 없이 알림만 발송

공유 상수 파일 위치: `src/config/eventTypes.js`
Pi(`scripts/`)와 Vercel API(`api/`)가 동일 파일을 import한다.

```js
// src/config/eventTypes.js
// Pi(scripts/)와 Vercel(api/) 양쪽에서 공유. 위치·이름 변경 금지.
export const EVENT_TYPES = Object.freeze({
  // 상태 기계 이벤트 (is_soft: false)
  CHECK_IN_DETECTED:             'check_in_detected',
  CHECK_OUT_DETECTED:            'check_out_detected',
  CLEANING_STARTED:              'cleaning_started',
  CLEANING_FINISHED:             'cleaning_finished',
  ENERGY_WASTE_DETECTED:         'energy_waste_detected',
  ENERGY_WASTE_RESOLVED:         'energy_waste_resolved',
  COMPLAINT_DETECTED:            'complaint_detected',
  COMPLAINT_RESOLVED:            'complaint_resolved',

  // Soft 이벤트 (is_soft: true, 상태 변경 없음)
  CHECKOUT_CONFIRMATION_NEEDED:  'checkout_confirmation_needed',
  EARLY_CHECKIN_SUSPECTED:       'early_checkin_suspected',
  NO_SHOW_SUSPECTED:             'no_show_suspected',
});

export const SOFT_EVENT_TYPES = new Set([
  'checkout_confirmation_needed',
  'early_checkin_suspected',
  'no_show_suspected',
]);
```

---

## 5. 쓰기 파이프라인

### 5-1. 수신 주소

`POST /api/events/write` — Pi 워처가 호출한다(공유키 `x-pi-secret`). 요청·응답 계약의 정본은 [runtime_interfaces_and_collaboration.md](../runtime_interfaces_and_collaboration.md)다.

### 5-2. 처리 순서 (`api/events/[...slug].js`의 `write`)

```
1. 공유키 확인 — 서버 값이 없거나 틀리면 401 (워처: 대기열에 남겨 다시 보낸다)
2. 검증 (validateWriteEvent, zod) — 실패 400 (워처: eventDeliveryRejected로 옮겨 보관, 다시 보내지 않는다)
3. Postgres INSERT … ON CONFLICT (property_id, type, device_time) DO NOTHING
   └─ 실패 → 5xx (워처: 다시 보낸다 — 같은 발생 시각이라 중복은 UNIQUE가 막는다)
4. 이상 신호(소음·공실 에너지·기기 꺼짐·손님 불만 센서)면 이상 기록을 열거나 갱신
5. 운영자 알림이 필요한 문제면 처음 저장될 때만 Slack 링크 (재전송은 중복이라 다시 보내지 않는다 — RF-28)
   └─ Slack 실패는 로그만 남기고 응답은 그대로 200
6. 200 반환 → 워처가 응답을 확인하고 대기열에서 그 이벤트를 뺀다(6절)
```

### 5-3. 검증 규칙

정본은 `src/domain/eventValidation.js`의 `validateWriteEvent`다.

---

<a id="6-pi-outbox-ndjson"></a>

## 6. Pi 워처의 보낼 이벤트 대기열

워처(`server/occupancyWatcher.js`의 `flushPreparationOutbox`)는 보낼 이벤트를 상태 파일 `data/monitoring-state.json`의 `preparationOutbox`에 먼저 저장하고(저장이 안 되면 보내지 않는다), 한 번에 하나씩 순서대로 보낸다. 상태 파일은 임시 파일에 쓴 뒤 이름을 바꿔 통째로 교체한다.

- 200 → 응답에 `inserted`(참·거짓)가 있으면 뺀다. 이상 신호 다섯 종류(`noise_threshold_normal`·`vacant_energy_waste_detected`·`vacant_energy_waste_normal`·`device_online_normal`·`environment_sensor_normal`)는 응답의 `anomaly` 모양까지 맞아야 빼고, 그 결과를 워처의 이상 감시에 넘긴다. 모양이 안 맞으면 200이어도 아래 "그 밖"처럼 남긴다
- 400·422 → `eventDeliveryRejected`로 옮겨 보관한다(사람이 확인). 다음 이벤트로 넘어간다
- 그 밖(401·5xx·네트워크 오류·시간 초과) → 대기열 맨 앞에 그대로 두고 이번 보내기를 멈춘다 — **뒤 이벤트도 그동안 기다린다**(보낸 순서 유지). 워처의 다음 처리(새 이벤트·30초 주기)에 다시 보낸다. 횟수 제한은 없다
- 보내는 주소는 Pi 비공개 환경파일의 `PROPOS_EVENT_API_URL`이고 `/api/events/write` 경로만 받아들인다

2026-08 설계의 NDJSON 파일 큐(`scripts/outbox.mjs`, 3회 실패 시 deadLetter)는 쓰는 곳이 없어 2026-12-14에 지웠다.

---

## 7. KV 전략

### 7-1. 키 구조

지금 KV는 숙소 상태 캐시가 아니라 구글 연동(Watch 만료·토큰 상태)과 같은 알림을 한 번만 보내기 위한 표시에만 쓴다 — 키는 `api/cleaning`·`api/cron`·`server/cleaning/`의 `kv.` 호출에서 찾는다. 최초 설계의 `state:{property_id}`(5분)·`report:daily:{property_id}:{YYYY-MM-DD}`(1시간) 키는 쓰는 코드가 운영에서 닿지 않아, 2026-12-14에 그 코드(`eventService.js`·`kvStore.js`)와 숙소 이름 변경 때의 키 정리를 함께 지웠다.

층별 확인(`GET /api/events/health`, [기기 13절 12번](device_maintenance.md#dm-q4))은 Pi마다 지난번 판정 하나를 둔다 — `propos:liveness:<워처 주소 sha256 앞 16자>`(7일, `server/watcherLiveness.js`). 5분마다 오는 확인이 결과가 같으면 Postgres를 깨우지 않게 하는 표시일 뿐이다. 지워지면 다음 확인이 한 번 더 기록하고, 같은 멈춤은 정비 항목 이력이 다시 알리지 않는다. 주소 원문은 KV에 남기지 않는다.

### 7-2. 읽기 전략

**현재 상태 레포트(`now` / `today`)는 KV를 읽지 않는다.** Postgres 이벤트 기록에서 직접 계산한다.

```
숙소마다 "마지막 큰 상태 변화"(체크인·체크아웃·청소 시작·청소 완료)를 찾고,
그 뒤의 세부 이벤트(민원·에너지 낭비·입실 준비)를 상태 규칙(room-state-machine)에 순서대로 적용
→ 숙소 여러 곳도 한 번의 질의 (getLastKnownStatesFromDB / roomStateFromEventsDomain)
```

이유: KV `state:{property_id}`는 TTL 5분이라 그 뒤 숙소가 결과에서 통째로 빠졌고(전체 조회는 KV에 남은 키만 셌다),
민원·에너지 낭비 이벤트는 캐시를 삭제만 해서 "이상 N건"이 항상 0이었으며, 입실 준비는 저장 자체가 안 됐다.
아침 브리핑(Slack)·현재 상태 화면이 모두 이 계산을 쓴다. 300숙소 × 6만 이벤트 기준 약 50ms(실제 Postgres 엔진 검증).


### 7-3. 상태 재건 규칙

기록만 있으면 언제든 현재 상태를 다시 계산할 수 있다 (KV 초기화 여부와 무관):

```sql
-- 숙소별 마지막 큰 상태 변화 + 그 이후 세부 이벤트 (요약)
SELECT DISTINCT ON (property_id) property_id, type, device_time
  FROM events WHERE type IN ('check_in_detected','check_out_detected','cleaning_started','cleaning_finished')
 ORDER BY property_id, device_time DESC;
```

주의: 기록이 하나도 없는 숙소(새로 등록해 이벤트가 아직 없음)는 "상태를 알 수 없어" 현재 상태 집계에 잡히지 않는다.
체크아웃 이벤트가 오지 않으면(센서·Pi 오프라인) 마지막 상태가 그대로 유지된다.

---

## 8. Blob 전략 — 미구현

구현하지 않았다(D-014 현재 상태). 최초 설계는 체크인·체크아웃 사진을 Vercel Blob에 영구 보관하는 것이었다. 지금 CCTV 사진은 HA의 `/config/www/snapshots`에 있고 `/api/camera/snapshot`이 중계한다.

---

## 9. 데이터 보존 정책

### 9-1. 보존 기간

| 데이터 | 보존 | 처리 |
|--------|------|------|
| events (원본) | 현재 무기한 | 90일 압축 보관(아카이브)은 미구현·미정 — §3-2 참고 |

### 9-2. 월별 압축 Cron

미구현·미정. 압축 보관 표 `monthly_summaries`는 D-032에서 폐기했다. 필요해지면 90일 이전 리포트의 읽기 경로와 함께 새로 설계한다.

### 9-3. 무료 한도 예상

숙소 10개, 일 30건 기준 연간 약 25MB.
Postgres 256MB 무료 한도에서 수년간 운영 가능.

---

## 10. 무결성·추적성 보장 원칙

| 리스크 | 예방책 |
|--------|--------|
| UUID 충돌 | PRIMARY KEY |
| 의미 중복 (Pi 재시도) | UNIQUE(property_id, type, device_time) |
| 이벤트 누락 | 워처 상태 파일의 대기열 + 성공할 때까지 재전송(6절) |
| 파일 손상 | 상태 파일을 임시 파일에 쓴 뒤 이름 바꾸기 |
| 형식 오염 | Zod 검증 (진입점) |
| 타임스탬프 왜곡 | device_time 기준, server_time 순서용 |
| 상태 기계 오염 | `event-detection-design.md`의 전이 규칙만 사용 |
| 부분 실패 추적 | status 컬럼 (pending/complete/failed) |
| 저장소 간 연결 | event id가 Slack 링크(`/events/{id}`)의 키 |
| DB 연결 | `pg` — 이벤트 API는 요청마다 연결 풀을 만들고 끝에 닫는다 |

---

## 11. 환경변수

Vercel 스토리지 연결 시 자동 주입 (수동 입력 불필요):

| 변수 | 출처 | 용도 |
|------|------|------|
| `POSTGRES_URL` | Vercel Postgres 연결 시 자동 | DB 연결 |
| `KV_REST_API_URL` | Vercel KV 연결 시 자동 | KV 읽기/쓰기 |
| `KV_REST_API_TOKEN` | Vercel KV 연결 시 자동 | KV 인증 |

수동 추가 필요:

| 변수 | 저장 위치 | 용도 |
|------|----------|------|
| `PROPOS_SLACK_WEBHOOK` | Vercel 환경변수 | Slack 알림 발송 URL |
| `PROPOS_PI_SECRET` | Vercel 환경변수 + Pi 비공개 환경파일 | Pi 이벤트 수신 공유키(`x-pi-secret`) |
| `PROPOS_HEALTH_KEY` | Vercel 환경변수 + 외부 감시 서비스(UptimeRobot)에 넣은 주소 끝 | 층별 확인(`GET /api/events/health?key=…`). 없으면 그 경로는 꺼져 있다(503). 값과 주소는 저장소·대화에 남기지 않는다 — [기기 13절 12번](device_maintenance.md#dm-q4) |
| `PROPOS_CF_WEBHOOK_SECRET` | Vercel 환경변수 + Cloudflare 알림 웹훅의 Secret | Cloudflare 터널 알림 수신(`cf-webhook-auth`, `POST /api/events/tunnel-alert`). 없으면 그 경로는 꺼져 있다(503) — [기기 13절 11번](device_maintenance.md#dm-q3) |

**모두 Vercel 환경변수만. 소스코드·git 커밋 절대 금지.**

---

## 12. 패키지

지금 쓰는 저장 관련 패키지는 `zod`, `pg`, `@vercel/kv`다(정본은 `package.json`). `@vercel/postgres`·`@vercel/blob`은 쓰지 않는다.

`pg`·`@vercel/kv`는 서버 코드(`api/`·`server/`·`scripts/`)에서만 import한다 — `src/` 브라우저 코드에서 import하면 Vite 번들링 오류가 난다(`CLAUDE.md` 코드 규칙).

---

## 13. 구현 체크리스트

2026-08 최초 설계 때의 체크리스트는 끝났거나 다른 방식으로 바뀌어 지웠다 — `git show 2373f4f:docs/data-storage-design.md`의 13절.
