---
paths:
  - "api/events/**"
  - "api/cleaning/**"
  - "api/cron/**"
  - "src/domain/eventValidation.js"
  - "src/infrastructure/eventRepository.js"
  - "src/domain/propertyIdentityDomain.js"
  - "src/domain/propertyNameDomain.js"
  - "src/infrastructure/propertyRenameRepository.js"
  - "src/config/**"
  - "src/data/dataSimulator.js"
  - "scripts/data-simulator.mjs"
  - "scripts/seed-simulated-data.mjs"
  - "api/properties.js"
  - "server/propertiesStore.js"
  - "server/configApiHandlers.js"
  - "server/cleaning/_icalSync.js"
  - "server/icalProxy.js"
  - "server/icalApiHandlers.js"
  - "api/ical.js"
  - "src/domain/room-state/icalParser.js"
  - "server/cleaning/_gmailHistory.js"
  - "src/application/calendarSyncService.js"
  - "data/**"
  - "scripts/migrate-property-id-to-name.sql"
  - "scripts/generate-erd.mjs"
  - "scripts/erd.config.json"
  - "src/components/v2/RoomStateApp.jsx"
  - "src/components/v2/CleaningManager.jsx"
  - "docs/data-architecture-and-simulator.md"
  - "docs/data-storage-design.md"
---

# 결정 — 기록 (REC, 공통 기반)

> 목차와 나머지 결정: [decisions.md](decisions.md). 범위: 봇 지도 [4.6 REC 기록](../../documentation_traceability.md#rec) — REC.1~REC.4와 [SCH.1](../../documentation_traceability.md#sch-1)(숙소 이름 = ID)의 근거 규칙. D-011은 REC.4의 비공개 설정.
> 이 파일은 위 `paths:`의 파일을 읽거나 고칠 때 읽힌다(2026-12-23 MP-6). 경로는 봇 지도에서 이 결정들을 근거로 적은 줄의 코드 칸과, 5절에서 그 줄의 키로 가는 진입점 파일(예: `api/cleaning/*`)에서 가져오고, 결정 본문이 직접 가리키는 화면·스키마·설계 문서를 더했다 — 봇 지도 코드 칸이나 진입점이 바뀌어 경로가 모자라면 [s191](../../tests/contract/s191.decision-rules.test.js)이 알린다.
> 각 결정의 구현·검증 기록은 2026-12-10(DP-13)에 덜어냈다 — 원문 `git show 50b2ee8:.claude/rules/decisions.md`. 남은 "한계/후속"·"현재 상태"는 적은 날 기준이다. 나누기 전 한 파일은 `git show ef558d6:.claude/rules/decisions.md`.

## [D-032] 숙소 이름 변경이 FK에 막히던 결함 — ON UPDATE CASCADE + 레거시 고아 uid 정리 (2026-10-15 확정)
- **결정**: D-031 후속 정합성 점검에서, 최근(커밋 65266fb) 추가된 FK 5개(`events_property_fk`, `cleaning_jobs_property_fk`, `cleaning_jobs_reservation_fk`, `property_calendar_blockers_property_fk`, `property_reservations_property_fk`)가 기본값(NO ACTION)이라 D-016의 "이름 변경 = 한 트랜잭션 이전"을 어떤 순서로도 불가능하게 만든다는 걸 확인했다(의도가 아니라 누락 — 문서·코드 어디에도 rename을 막으려는 흔적 없음, FK의 원래 목적은 "신규 입력 시 숙소 존재 보장"). 아래로 고쳤다.
  1. 5개 FK 모두 `ON UPDATE CASCADE`(`ON DELETE`는 그대로 — 삭제 방어 유지). `renamePropertyId`는 레지스트리(부모)를 먼저 UPDATE하고 하위는 CASCADE에 맡기며, 보고하는 `moved` 행 수는 사전 집계값 기준.
  2. `renamePropertyId`의 이전 대상에 `property_reservations` 추가(예약 이력이 옛 이름에 남던 누락).
  3. 복합 FK `cleaning_jobs_reservation_fk`는 `DEFERRABLE INITIALLY DEFERRED` — CASCADE가 cleaning_jobs를 property_reservations보다 먼저 옮기기 때문에 검사를 트랜잭션 끝으로 미뤄야 한다(운영 DB 리허설에서 확인).
  4. 레거시 청소 작업 15건(파주201, 가리키는 예약이 `property_reservations`에 없음 — iCal이 지난 예약을 더 이상 주지 않아 복원 불가)은 이름 변경 시 키가 바뀌며 복합 FK에 걸려 변경 전체를 막는다. `reservation_uid`를 NULL로 비움.
  5. 운영 DB 적용 후 숙소 FK 4개 + 복합 FK 모두 `VALIDATE`(고아 행 0건 확인).
- **이유**: 사용자 요청 — 숙소 데이터 저장 구조의 정합성 개선(D-031 연장). 운영 DB 리허설(적용→파주201 임시 이름 변경→건수 비교→롤백)로 예약 16/청소 31/차단 75/이벤트 2건이 전부 따라옴을 확인한 뒤 실제 적용.
- **버린 대안**: 복합 FK 제거(방안 X) — 데이터를 안 건드리지만 "청소 작업은 존재하는 예약을 가리킨다"는 DB 보장이 사라짐 / DEFERRABLE만 적용 — 레거시 15건이 여전히 걸려 rename 실패(리허설 확인) / 레거시 행을 가짜 예약으로 채움 — 없는 데이터를 지어내는 것.
- **⚠️ 사고 기록**: 레거시 청소 작업 15건의 원래 `reservation_uid`를 보존하지 못하고 운영 DB에서 잃었다(복구는 Neon PITR만 가능, 청소 상태·날짜는 그대로라 사용자 수용). 교훈: 데이터를 옮기는 마이그레이션 리허설은 "동작"뿐 아니라 "보존된 값"까지 단언할 것.
- **후속 — `monthly_summaries` 폐기 (같은 날)**: ERD 점검 중 "월별 요약만 있고 주/일은 왜 없나"를 계기로 확인 — 이 테이블은 리포트용 집계가 아니라 "90일 지난 events 압축 보관" 용도였고 아카이브 크론이 끝내 구현되지 않았다. 운영 DB 0행·변경 이력 0·FK/뷰/함수/트리거 의존 0·코드 읽기/쓰기 0(이름 변경 목록에만 있었음)을 확인하고 `DROP`(`data/migrate-drop-monthly-summaries.sql`, 행이 있으면 중단·CASCADE 없음). 일/주/월 리포트는 원래도 events·cleaning_jobs 원본에서 직접 계산. 재도입 시 읽기 경로(90일 이전은 이 테이블에서 읽기)까지 함께 설계할 것 — 아카이브만 먼저 만들면 과거 리포트가 비어 보인다.
- **후속 — 데이터 점검 정정과 검사 규칙 추가 (같은 날)**: 감사에서 "문제"로 보고했던 두 항목을 다시 따져 정정했다.
  1. `ASSIGNED`인데 담당자 없는 105건 — 문제가 아니었다. 데이터 계약(`dataSimulator.js` 검사)이 이미 "담당자 **또는** Google 이벤트 추적키 중 하나면 충분"이라고 정의하고 있고 시뮬레이터 작업은 후자를 채운다(둘 다 없을 때만 경고). 화면도 "담당자 미정"으로 폴백한다. REAL 작업 중 ASSIGNED는 0건. 고치지 않음 — 처음 "문제"로 부른 건 과잉 판단.
     - **2026-11-14 보완 (RF-05.4, 사용자 선택 "실제 데이터 검사만 강화")**: 실제 숙소(REAL)의 배정 완료는 담당자가 있어야 한다 — 구글 일정 번호만 있고 담당자가 없으면 검사가 경고(`REAL_ASSIGNED_CLEANER_MISSING`). 가상 숙소는 위 결론 그대로. **버린 안**: 가상 배정에 가상 담당자를 실제 담당자 목록에 넣어 연결(RF-05.2 후속안) — 가상 인물이 실제 담당자 목록·관리자 담당자 화면에 섞이고 운영 반영에 seed 실행이 필요하며 이 결론을 뒤집는다.
     - **2026-11-17 (RF-22, 사용자 위임)**: 같은 규칙을 저장 입구에도 적용 — 관리자 수동 배정 API(`PATCH /api/cleaning/jobs/:id` `ASSIGNED`)는 실제 숙소에 활동 중인 담당자가 없으면 400(비움·없는 번호·활동 중지). 화면·앱에서 부르는 곳은 없다. **버린 안**: 그대로 두기(문제가 생긴 뒤에야 검사가 경고) / 입구 제거(관리자 비상 수단까지 사라짐).
  2. 활성 예약 겹침 8쌍 — 시드가 쌓인 게 아니라(시드 1회, 2026-10-12) 목업 fixture의 "현재 숙박"과 "미래 예약 목록"이 겹치지 않게 보장되지 않아서 생김(SIMULATED 8개 숙소 한정). **처리하지 않기로 결정**: 예약 중복 방지는 Airbnb 책임이고 PROPOS는 iCal로 받아올 뿐이며(실숙소 파주201은 Airbnb 한 곳), 겹침 검사(`RESERVATION_OVERLAP`)를 만들었다가 목업 경고 8건이 진짜 경고를 가린다는 이유로 되돌렸다. 재검토 시점: iCal 동기화가 날짜 변경된 예약의 옛 행을 안 지우는 등 동기화 버그 정황이 생기면 그때 "동기화 버그 감지용"으로 재도입.
  3. `cleaning_jobs_status_check` 제약 VALIDATE 완료(허용 목록 밖 행 0건 재확인 후, `data/migrate-validate-status-check.sql`). 공개 스키마에 미검증 제약이 더 이상 없다.
- **ERD 자동 생성 (같은 날)**: `scripts/generate-erd.mjs`(`npm run erd`, `erd:check`)가 운영 DB 카탈로그에서 PlantUML(요약/전체)·draw.io(드래그 배치)를 생성. 구조·카디널리티는 규칙 도출, 설명·색·배치만 `scripts/erd.config.json`. `erd:check`가 DB와 달라지면 실패해 이번처럼 스키마 변경을 바로 잡는다.
- **재검토 시점**: `data:check:db`의 "reservation_uid 없음" 경고 15건은 의도된 상태. 실제 청소 데이터를 가져오게 되면(예약 백필) 그때 재정리. D-031에서 보류했던 `api/cleaning/*` 미인증 노출은 D-033/D-034에서 해결했다.

## [D-031] 숙소 정보 저장 구조 — 정본/슬레이브 하이어라키 정리 + DB 무결성 보강 (2026-09-29 확정)
- **결정**: propos.com에서 실제 운영 숙소(파주201)가 안 보이고 재동기화하면 "이미 있다" 에러가 뜨던 사고를 계기로, 숙소 정보가 거치는 저장 구조 전체(브라우저 localStorage / 라즈베리파이 로컬 파일 / Postgres `property_cleaning_config`)를 중복·하이어라키·무결성·유니크·권한 관점에서 점검하고 아래 4가지를 고쳤다.
  1. **화면에 아예 안 보이던 문제**: `RoomStateApp.jsx` 마운트 시 숙소 설정 로드가 라즈베리파이(Cloudflare 터널 경유) → 이 브라우저 localStorage 순서로만 시도해서, 둘 다 없으면(새 브라우저/기기) 숙소를 알 방법이 없었다. `fetchCloudProperty()`(신규) — Postgres 청소 DB(`GET /api/cleaning/properties`, 파이/터널과 무관하게 항상 접속 가능)를 최후 폴백으로 추가.
  2. **DB에 유니크 제약이 없었다(근본 원인)**: `property_cleaning_config.name`에 애플리케이션 코드(저장 전 SELECT, check-then-act)만 있고 DB 레벨 제약이 없어 동시 요청 경쟁이나 그 코드를 거치지 않는 실수엔 무방비였다 — 실제로 "파주201"이라는 이름이 서로 다른 3개 property_id로 중복 등록돼 있던 사고(정리 완료, 별도 진행)가 정확히 이 결함의 산물. `ALTER TABLE property_cleaning_config ADD CONSTRAINT property_cleaning_config_name_unique UNIQUE (name)` 프로덕션에 적용 완료(`data/migrate-property-name-unique.sql`, `data/schema-cleaning.sql`도 신규 설치 기준으로 갱신). `api/cleaning/[...slug].js`의 `upsertProperty`가 이 제약 위반(23505)을 친절한 409(`NAME_TAKEN`)로 변환 — 기존 SELECT 검사는 그대로 두고(1차 방어), DB 제약을 최후 방어선(2차)으로 추가.
  3. **하이어라키 위반 — 이름을 바꿀 수 있는 화면이 몰래 하나 더 있었다**: 대시보드 ⚙설정 모달 말고 청소 관리 → "숙소" 탭(`CleaningManager.jsx`의 `PropertyPanel`)에도 이름 입력칸이 있었는데, 이쪽은 저장할 때 D-016의 이전(rename) 절차(`planPropertyIdentity`/`previous_property_id`)를 전혀 타지 않아 `property_id`와 `name`이 서로 어긋날 수 있었다. 이름 칸을 읽기 전용으로 바꾸고 "변경은 대시보드 ⚙설정에서" 안내 추가 — 식별자 변경은 이제 한 화면에서만 가능.
  4. **하이어라키 위반 — 정본을 슬레이브가 덮어씀**: D-014상 Postgres가 정본인데, 마운트 시 이 브라우저의 캐시값(체크아웃시각/청소시간/iCal)을 매번 무조건 Postgres에 다시 써넣고 있었다 — 청소 관리 화면에서 방금 바꾼 값이 다음 접속(특히 다른 기기 새로고침) 때 조용히 되돌아갈 수 있는 구조. 이미 이 이름으로 정규 등록돼 있고(`cloudRow.property_id === plan.config.id`) 옮길 이력도 없으면(`!plan.previousId`) 아무것도 쓰지 않고 대신 Postgres 값을 읽어 로컬 `cfg`를 갱신하도록 방향을 바로잡았다. 레거시 id 자동 이전(D-016)과 첫 등록(백필)은 기존대로 그대로 동작.
- **결정 당시 보류했던 것 — 현재는 D-033/D-034로 해결**: 당시 `api/cleaning/*` 전체가 인증 없이 공개돼 있었고 `GET /api/cleaning/properties`가 `host_phone`·Airbnb `ical_url`까지 반환했다. D-033이 로그인을, D-034가 운영자별 숙소 범위와 민감 필드 제한을 도입했다. 아래 이유·대안은 이 후속 작업 전의 사고 기록이다.
- **이유**: 사용자 요청 — "무결성, 유니크값, 여러시스템을 거치며 틀어지지 않을지, 원본 값은 한 곳에 있고 나머지는 슬레이브로써 값 수정 없이 레퍼런스만 하는지, 엄격한 하이어라키 관점에서 검토"
- **버린 대안**: 청소 관리 "숙소" 탭 자체를 없애거나 대시보드 설정과 완전히 통합 — 그 탭은 이름 외에 체크아웃시각/청소시간/host_phone/구글캘린더 등 대시보드 설정에 없는 고유 필드도 다루므로 화면 자체는 유지하고 이름만 읽기전용으로 좁힘 / 마운트 효과가 매번 Postgres에서 전체를 다시 받아오도록 완전히 재구성 — 레거시 id 자동 이전(백필) 경로까지 건드리면 위험이 커져, "이미 정규 등록+ 이전 불필요"일 때만 쓰기를 건너뛰는 최소 변경으로 좁힘.
- **재검토 시점**: 인증 계층은 D-033/D-034에서 반영 완료. 남은 노출은 D-033의 현재 상태와 `docs/refactoring.md` 사용자 결정 표를 따른다.

## [D-016] 숙소 식별자 = ListView에 표시되는 숙소 이름 (2026-09-19 확정)
- **결정**: `property_id`는 숙소 리스트에 표시되는 이름(예: `파주 201`). 화면(`liveProperty.id`), 청소 DB(`property_cleaning_config`·`cleaning_jobs`·`property_calendar_blockers`), 이벤트(Pi 워처 `areaName`)가 같은 이름을 키로 쓴다.
  - 이름을 바꾸면 키가 바뀌므로 서버가 이력을 새 이름으로 **한 트랜잭션**에서 이전한다 (`POST /api/cleaning/properties`의 `previous_property_id` → `renamePropertyId`). 대상 이름이 이미 다른 숙소로 등록돼 있으면 409, 아무것도 옮기지 않는다.
  - 레거시 `prop_<시각>` id는 앱 첫 로드 때 같은 경로로 자동 이전 (재실행 안전). 수동 확인·실행용 SQL: `scripts/migrate-property-id-to-name.sql`.
  - 이름 규칙: 쉼표 불가(`property_ids` 구분자와 충돌), 제어문자 불가, 60자 이하, 중복 불가. D-035 이후 새 이름·변경 이름에는 따옴표·역슬래시·중괄호도 금지한다(규칙 도입 전 저장된 이름을 그대로 두고 다른 설정만 저장하는 경우는 허용).
- **이유**: 이벤트가 이미 `areaName`(=이름)으로 쌓이고 HA 영역 조회도 같은 이름을 쓴다. 화면 `LIVE_001` / 청소 DB `prop_<시각>` / 이벤트 이름이 제각각이라 숙소를 선택하면 서버가 0을 돌려주던 문제(R10)를 없앤다.
- **버린 대안**: 바뀌지 않는 별도 ID(`prop_<시각>`) 유지 + 이름은 표시용 — 이름 변경에는 안전하지만 이벤트 키(areaName)·HA 연동까지 바꿔야 해서 채택하지 않음 (사용자 결정).
- **주의**: 이름 = HA 영역 이름이므로 이름을 바꾸면 HA 영역도 같은 이름이어야 한다 (기존과 동일). 목업 숙소 ID(`P001`…)는 서버에 데이터가 없어 유지.
- **재검토 시점**: 실숙소가 여러 개가 되어 이름 변경·중복이 잦아질 때.

## [D-009] Config 공개/비공개 분리
- **결정**: 브라우저 공개 설정(`src/config/publicConfig.js`)과 Node 비공개 설정(`src/config/privateConfig.js`)을 분리
- **이유**: 정적 프런트 번들에 HA 토큰을 포함하면 민감정보가 그대로 노출됨
- **버린 대안**: 단일 config 파일에 토큰 포함 → 번들 노출 위험

## [D-011] HA 토큰 git 제외
- **결정**: `src/config/propos.config.json`을 `.gitignore`에 추가, git untrack
- **이유**: HA Long-Lived Access Token이 평문으로 포함됨 — git 히스토리에 남으면 안 됨
- **운영**: 로컬 파일(`src/config/propos.config.json`) 또는 환경변수(`PROPOS_HA_BASE_URL`, `PROPOS_HA_WS_URL`, `PROPOS_HA_TOKEN`)로 주입, 브라우저는 `src/config/propos.public.json`만 번들에 포함
- **재검토**: Vercel 환경변수로 전환 시 이 파일 구조 전면 교체

## [D-014] 데이터 저장 계층 분리 (2026-08-04 확정)
- **결정**: Vercel Postgres(진실 원천) + KV(캐시) + Blob(스냅샷 첨부) 3계층 분리
- **이유**: 히스토리 추적성·무결성 확보. 각 저장소를 특성에 맞게 사용.
- **설계 정본**: `docs/data-storage-design.md`
- **핵심 규칙**:
  - 쓰기 순서 고정: Postgres → KV → Blob → Slack
  - `@vercel/*` 패키지는 `api/` 폴더에서만 import (`src/` 금지 — Vite 빌드 오류)
  - `PROPOS_SLACK_WEBHOOK` 포함 모든 저장소 자격증명은 Vercel 환경변수만
  - 이벤트 타입 정본: `src/config/eventTypes.js` (Pi + Vercel 공유)
  - device_time = 표시·비즈니스 기준 / server_time = 삽입 순서 보장용
- **버린 대안**: Supabase 별도 도입 → Vercel 내장 스토리지로 충분
- **버린 대안**: Pi JSON 파일만 → Pi 장애 시 히스토리 접근 불가
- **현재 상태(2026-11-19, 결정 기록은 보존)**: Blob 계층은 구현되지 않았다(2026-11-19 확인: 의존성·`blob_url`을 쓰는 코드 없음). 운영의 Pi 이벤트 수신(`POST /api/events/write`)은 Postgres → 이상 기록 → 필요한 것만 Slack이고 KV를 쓰지 않는다. Postgres → KV → Slack 순서로 처리하던 옛 기본 주소 `POST /api/events`(`eventService.js`)는 운영에서 닿지 않아(2026-12-10 확인) 2026-12-14에 지웠다. CCTV 사진은 HA의 `/config/www/snapshots`에 있고 Pi 워처와 `/api/camera/snapshot`이 중계한다(D-035). DB 접속 라이브러리는 `@vercel/postgres`가 아니라 `pg`. 저장소 SDK인 `@vercel/kv`는 `api/`에서만 import하지만, 브라우저용 `@vercel/analytics/react`는 `src/main.jsx`에서 쓴다. 위 "핵심 규칙"의 Blob 단계와 포괄적인 `@vercel/*` 문구는 이 상태로 읽는다 — 서버 전용 규칙은 `CLAUDE.md` 코드 규칙이 정본.
