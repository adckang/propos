# PROPOS
> Airbnb 숙소 관리 시스템. Vite + React 18. Vercel + 라즈베리파이 + Tailscale.
> 업데이트: 2026-12-21
> 할 일·정할 것·끝난 일은 그 일을 다루는 주제 문서에 둔다 — 기기는 `docs/device_maintenance.md` 12절, 오류·관측은 `error_observability.md` 10절, 입실 준비는 `docs/pre-stay-optimization.md` PREP-07, 구조 개선·효과 측정은 `docs/maintainability_plan.md`, 문서 정리는 `doc_plan.md`. 변경 후 문서 동기화는 [doc_plan.md 5·6절](doc_plan.md#maintenance-flow). 진행 경위는 커밋 메시지에.
> `docs/refactoring.md`는 닫힌 문서다(2026-12-05·12-06 사용자 지시) — 이미 있는 항목·정해진 규칙(DEC)·ID 다음 번호 줄만 두고 새 일을 올리지 않는다. 맞는 주제 문서가 없으면 어디에 둘지 먼저 묻는다.

## 코드 규칙 (절대)
- `innerHTML`(같은 일을 하는 `outerHTML`·`insertAdjacentHTML`·`dangerouslySetInnerHTML` 포함) 금지 → React 텍스트 렌더링 또는 `textContent` (`escapeHtml()` 같은 함수는 코드에 없다)
- `alert()` / `confirm()` 금지 → `Toast.show()`
- `dist/` 직접 수정 금지 → `npm run build`
- HA 토큰 브라우저 번들 포함 금지 → `/api/ha/*` 프록시만
- entity ID 하드코딩 금지 → `src/config/publicConfig.js`
- iCal URL 소스코드 커밋 금지 → 운영 DB(`property_cleaning_config.ical_url`, 서버 예약 동기화용)와 브라우저 localStorage(`propos_calendar_sync`)에만
- 다크 색상 재사용 금지: `#02080d` `#030f18` `#00d4ff` `#00ff88`
- DB/KV/Slack 자격증명 브라우저 번들 포함 금지 → `api/*` 프록시만
- DB(`pg`)·KV(`@vercel/kv`) 라이브러리는 서버 코드(`api/`·`server/`·`scripts/`)에서만 import — 브라우저 코드(`src/`) 금지
- `PROPOS_SLACK_WEBHOOK` 소스코드·git 커밋 금지 → Vercel 환경변수만

## 운영 원칙 (절대 — 모든 영역 공통, 2026-11-22 사용자 지시)
- **상태 = 스케줄, 문제 = 그 스케줄 안에서 기대한 일을 감지·처리했는가.** 체류중·청소대기·청소중·공실 같은 타임라인 상태는 예약·청소 일정이 정한 스케줄이다. 센서 감지가 상태를 정하지 않는다 — 그 스케줄 구간에서 기대한 일(입실·퇴실·청소 배정 등)이 감지·처리됐는지를 보고, 안 됐으면 레포트에 문제로 남긴다. 정본: `docs/room-state-machine.md` 0절.
- **예외는 기록하고 제어·판정을 사람에게 빨리 넘긴다.** 기기를 제어하거나 값을 바꿔야 하는데 예상하지 못한 상황(감지 실패·센서 꺼짐·외부 실패 등)이면 자동으로 밀어붙이지 않는다. 무엇이 왜 안 됐는지 기록하고, 운영자가 직접 판단·제어할 수 있게 바로 알린다. 시스템이 모든 경우를 완벽히 처리할 수는 없다.
- **알림은 필요할 때 보낸다 — 시간 간격 반복 알림이 아니다.** 그 기능이 필요해지기 전에 미리 점검해 알리고(사전 알림), 필요한 순간에 안 되면 문제로 남긴다. 알림 시점은 단순하게 — 시각과 무관하게 같은 규칙(하루 전·2시간 전).
- **담당자 앱은 알림을 받는 보조 수단(문자 대신)이다.** 청소 배정의 근본은 예약 캘린더 주소다.
- 단순하게: 사람이 기억할 수 있는 규칙으로. 과하게 해석해 새 개념(예: "뒤처리")을 만들지 않는다.

## 작업 방식
- **작은 수정은 발견 즉시 고친다** (2026-11-18 사용자 지시). 감사·테스트 정리 중 찾은 운영 결함이라도 ① 작고(한 함수 안 몇 줄) ② 이미 정해진 규칙·결정과 같은 방향으로 맞추며(새 정책 없음) ③ DB 스키마·운영 데이터·환경변수·외부 발송·장치 제어·화면 문구를 바꾸지 않으면, 기록만 하지 말고 바로 고친다 — 실패 시험 먼저 → 최소 수정 → 테스트·리뷰 → 푸시. 할 일 표에 올리지 않고 경위는 커밋 메시지에 쓴다(2026-11-26 사용자 지시). 하나라도 벗어나면(정책 결정·큰 변경·DB·외부 영향) 그 주제 문서의 정할 것에 시나리오로 적고 확인받는다.
- **작업 중 기기 제어 금지** (2026-12-05 사용자 지시). HA 기기를 켜고 끄거나 값을 바꾸지 않는다 — `/api/ha/service`·장면·스크립트 호출, 실제 HA를 바꾸는 live 시험(`RUN_LIVE_HA=1 LIVE_WRITE_CONFIRM=yes`) 모두. HA 조회는 읽기만. 기본 `npm run dev` 화면은 운영에 붙는다 — 화면을 열면(그리고 15분마다) 운영 DB에 예약 동기화(`/api/cleaning/ical-sync`)와 Pi 워처 설정 쓰기(`/api/monitoring/config`)가 나가고, 청소 시작·완료 같은 버튼은 Pi를 거쳐 실제 기기를 제어한다. 그래서 화면 확인은 `PROPOS_DATA_PROFILE=demo`나 가짜 API(smoke)로만 한다. 손님이 없더라도 제어가 필요하면 먼저 사용자에게 묻는다. Pi 워처 재시작·파일 교체도 사람 몫이다.

## UI 원칙
- 라이트 테마. 한 화면에 최소 정보, 점진적 공개.
- 버튼 = 배경색 + 테두리 + 레이블 반드시 3가지 명시
- 실시간 센싱값은 시각적으로 "살아있는" 느낌
- UI 레이블: 한국어 / 변수·함수명: 영어

## HA 환경
- IP: `192.168.45.76:8123` (mDNS 불안정 → IP 직접 사용)
- 조명: `light.rgbcct_8002` / TV 플러그: `switch.tv_smart_plug_socket_1`
- 브라우저 → `/api/ha/*` → `server/haProxy.js` → HA (브라우저 직접 호출 금지)
- 운영 환경변수: `PROPOS_HA_BASE_URL` `PROPOS_HA_WS_URL` `PROPOS_HA_TOKEN`

## 명령어
```
npm run dev          개발 서버 (port 5173) — 기본(HYBRID)은 /api 를 운영(www.proposonline.com)으로 넘긴다.
                     화면을 열면(15분마다) 운영 DB 예약 동기화·Pi 워처 설정 쓰기가 나가고, 버튼은 Pi를 거쳐 실제 기기를 제어한다
PROPOS_DATA_PROFILE=demo npm run dev   화면만 볼 때 — 데모 데이터. HA·iCal·CCTV·모니터링과 숙소·청소 쓰기는 로컬 403, 나머지 /api도 운영으로 안 넘긴다
npm test             정적 계약·유닛·핸들러·기능 테스트 (폴더별: test:contract·test:unit·test:handler·test:functional)
npm run test:integration  통합 테스트 (PGlite 연습 DB, 운영 주소 차단)
npm run build        빌드 (dist/ 생성)
npm run verify:pr    빠른 격리 검증 (유닛·기능·시나리오·배포·dist·smoke) + 로그
npm run verify:full  전체 격리 검증 (pr + 통합 + 화면 E2E) + 로그 — verify:all 과 같음
npm run verify:scenarios  시나리오 드리프트 확인 (v1 데모 S01~S05만 — 지금 운영 화면 지도는 documentation_traceability.md)
npm run verify:tc    시험 목록 검사 — 새 시험 파일은 tests/tc-registry.yaml 에 한 줄 추가
                     (시험 안에서 fetch·환경변수를 바꿀 때는 tests/helpers/sandbox.js — 안 되돌리면 npm test 가 실패)
npm run trace:tests  봇 지도(documentation_traceability.md)의 "닿는 시험" 다시 계산 — 시험이 불러오는 코드가 바뀌면
npm run usecase      유스케이스 그림 다시 그림 — actor_ui_scenarios.md 의 핵심 유스케이스 표·액터 목록·시나리오 절을 고치면
npm run replacement  가상 현장관리자 대체율 다시 계산 — field_manager_replacement.md 의 일 표를 고치거나 봇 이름을 바꾸면
```

## Vercel 배포 현황 (2026-08-06 확정)
- **프로덕션 프로젝트**: `propos-project-v2` (커스텀 도메인 구매, GitHub 자동배포 연결됨)
- **프로덕션 URL**: `www.proposonline.com`
- **중복 프로젝트 `propos` (propos-henna.vercel.app)는 2026-11-16 삭제함** — 로그인 없이 운영 DB·HA에 연결된 채 공개돼 있었다(`docs/refactoring.md` RF-24). Vercel 프로젝트는 `propos-project-v2` 하나만 둔다
- **API 함수: 12개 — Hobby 한도(12)에 꽉 참** (2026-11-19 확인). 새 Vercel API 진입점(`api/` 아래 `_`로 시작하지 않는 파일)을 하나라도 추가하면 배포가 실패한다 → 기존 catch-all에 경로를 붙인다
- **API catch-all 구조**:
  - `api/ha/[...slug].js` — state/states/all-states/service/history/template
  - `api/cron/[...slug].js` — morning/evening(정기 작업 2개) + daily-plan/daily-result/monthly-cleaning/cleaning-followup/worker-health-check
  - `api/monitoring/[...slug].js` — config/state/event(청소·정비 전환을 Pi로)
  - `api/events/[...slug].js` — write(Pi 이벤트 수신)/device-health/device-registry(Pi 기기 점검)/device-maintenance(기기 관리 화면)/history/:uuid
  - `api/cleaning/[...slug].js` — 청소 일정·숙소·담당자·통계·웹훅·거절 링크 등
  - `api/workers/[...slug].js` — 담당자 앱 register/heartbeat/token/profile/requests
- **환경변수** (`propos-project-v2`에 모두 설정 완료):
  - `POSTGRES_URL` — Neon Postgres (`neon-violet-park`)
  - `KV_REST_API_URL` + `KV_REST_API_TOKEN` — Upstash KV (`upstash-kv-coral-ridge`)
  - `PROPOS_SLACK_WEBHOOK` — Slack 인커밍 웹훅 (설정 완료)
  - `CRON_SECRET` — 크론 외부 호출 차단 (Production·Preview 설정 확인, 2026-11-19)
- **크론 스케줄**: 매일 UTC 23:00 (KST 08:00) 브리핑 / UTC 13:00 (KST 22:00) 결산
- **Slack 알림**: 정상 작동 확인 (2026-08-06)
