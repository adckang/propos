# 문서 신뢰성 정리 작업 목록 (DP-13 · 임시)

> 이 파일은 [doc_plan.md](doc_plan.md) DP-13 작업 중에만 둔다. 끝나면 지우고 경위는 커밋 메시지에 남긴다(DP-08의 `sync_md.md`와 같은 방식).
> **여기 적힌 "틀린 내용"은 2026-12-10 리뷰의 지적이지 정답이 아니다.** 고치기 전에 코드·git으로 다시 확인하고, 지적이 틀렸으면 "철회"로 남긴다.
> 목적: 다음 LLM이 낡은 문서를 믿고 엉뚱한 방향으로 코드를 고치지 않게 한다.

## 처리 원칙

- 작은 사실 정정은 바로 고친다. 삭제·구조 변경·사용자 결정 항목은 그 차례에 확인받는다([doc_plan.md 3절](doc_plan.md#boundary)).
- 순서: A(매 세션 자동으로 읽히는 지시 파일) → B(따라 하면 사고가 나는 명령·절차) → C(사실 정정) → D(삭제 후보) → E(사용자 결정) → V(검증).
- 상태: `대기` · `완료 <커밋>` · `철회` · `확인 대기` · `결정 대기`.
- 확실한 정도: **확인** = 코드·git으로 직접 확인 / **판단** = 참조 검색·추론 / **미검토** = 아직 안 봄.

## A. 자동으로 읽히는 지시 파일

| ID | 위치 | LLM이 믿으면 생기는 일 | 근거 | 처리 | 상태 |
| --- | --- | --- | --- | --- | --- |
| DC-01 | 상위 폴더 `CLAUDE.md`(저장소 밖) | 단일 HTML·Babel CDN·빌드 없음·CSP 제거를 "변경 금지"로 따른다 | 확인 — D-001·002·003·008로 폐기 | 사용자 결정(지우기/옮기기 — git 밖이라 지우면 복구 불가) | 완료 · `Downloads/CLAUDE.v1-archive.md`로 이름 바꿔 보관(자동으로 안 읽힘. ProposWorker·RentLedger·propos-ui-work에도 잘못 적용되고 있었다) |
| DC-02 | `CLAUDE.md` 머리말·작업 방식, `docs/refactoring.md` 기록 규칙, `design_overview.md` 1·6절, `doc_plan.md` 3·5·7절 | 새 할 일·결정을 닫힌 `docs/refactoring.md`에 다시 쌓는다 | 확인 — 2026-12-05·12-06 사용자 지시(새 일은 주제 문서에: 기기 → `docs/device_maintenance.md` 12절, 오류·관측 → `error_observability.md` 10절) | 바로 정정 | 완료 |
| DC-03 | `CLAUDE.md` 머리말 날짜·API catch-all 목록 | 없는 경로로 판단하거나 새 함수 파일을 만든다 | 확인 — events에 write·device-health·device-registry·device-maintenance, monitoring에 event, workers에 requests 누락 | 바로 정정 | 완료 |
| DC-04 | `.claude/rules/decisions.md` D-019~029 | 지운 `SelectedPropertyReport.jsx`, 없어진 `vite.config.mjs` 개발 스텁을 고치려 한다 | 확인 — `eda0f13`(11-04)에서 `PeriodReport.jsx`로 대체, 스텁은 DEMO(`src/application/demoReportingService.js`)로 이동 | 사실 정정은 바로, 구현·검증 기록 덜어내기는 확인 | 완료 · 구현·검증·코드 리뷰 기록 덜어냄(155KB → 85KB). 결정을 바꾼 후속 수정은 "현재 규칙"·"보완" 줄로(D-020·026·027·032), 끝난 재검토 표시(D-025·029). 원문 `git show 50b2ee8:.claude/rules/decisions.md` |
| DC-05 | `CLAUDE.md` 명령어 표, `README.md`, `docs/ui-test-guide.md`("데모 환경에서"라면서 `npm run dev`), 로컬 스킬 `dev-tunnel`(git 밖, 사본 2개 동일) | `npm run dev`로 띄운 화면이 운영 API·DB·HA에 붙는 줄 모르고 연다 | 확인 — 기본 프로필 HYBRID → `/api`를 운영 주소로 프록시. `PROPOS_DATA_PROFILE=demo`면 HA·모니터링·쓰기를 로컬에서 403으로 막는다(`vite.config.mjs`) | 바로 정정(스킬은 로컬만) | 완료(스킬은 로컬만) |
| DC-07 | `CLAUDE.md` 코드 규칙 "`innerHTML` 금지 → `textContent` 또는 `escapeHtml()`" | 없는 `escapeHtml()`을 찾거나 새로 만든다 | 확인 — 코드 어디에도 없음(시험 s166 주석에만) | 바로 정정 | 완료 |
| DC-06 | `CLAUDE.md` | 기기 제어 금지가 메모리에만 있어 다른 도구·세션은 모른다 | 확인 — 2026-12-05 지시(손님 체류 중 조건부) | 사용자 결정(상시 규칙으로 넣을지) | 완료 · `CLAUDE.md` 작업 방식에 상시 규칙으로 |

## B. 따라 하면 사고가 나는 명령·절차

| ID | 위치 | LLM이 믿으면 생기는 일 | 근거 | 처리 | 상태 |
| --- | --- | --- | --- | --- | --- |
| DC-10 | `docs/cleaning-automation-design.md` 7절 "⚠️ 반드시 함께 수정" | 이미 끝난 쿼리 수정을 다시 하고, 문자 담당자 쪽으로 넓힌다 | 확인 — `server/cleaning/_dispatch.js`에 이미 적용, 경로는 `server/cleaning/`, 방향이 ACT-11(문자 안 씀)과 반대 | 바로 정정 | 완료 |
| DC-11 | `docs/reporting-feature-design.md` 14절 "수정 금지 파일(구현 중)" | 필요한 수정(`App.jsx`·상태 문서 등)을 거부한다 | 확인 — 8월 구현 중 임시 규칙 | 바로 정정 | 완료 |
| DC-12 | `docs/data-storage-design.md` 머리말 "구현 기준"·5·6·10~13절 | Pi 전송을 `POST /api/events`·파일 큐 3회 후 deadLetter로 고치고 `@vercel/postgres`·`@vercel/blob`을 설치한다 | 확인 — 실제는 `/api/events/write`, 워처 상태 파일의 `preparationOutbox`, 400·422만 `eventDeliveryRejected`, `pg`, Blob 없음 | 정정(범위가 크면 확인) | 완료 |
| DC-13 | `docs/event-detection-design.md` 머리말 "구현 기준"·6·8절 | 움직임 기준 5분, 30초 폴링 한계를 전제로 고친다 | 확인 — `src/config/monitoringThresholds.js`는 10분, 감시는 WebSocket | 바로 정정 | 완료 |
| DC-14 | `docs/ha-integration-test-setup.md` E2E-003 | 운영 Pi의 감시 영역을 경고 없이 바꾼다 | 확인 — `RUN_LIVE_HA=1 LIVE_WRITE_CONFIRM=yes` 절차 | 경고 추가 | 완료 |
| DC-15 | 문서 전체의 "반드시·금지·절대·하지 말 것" 문장과 명령어 블록 | 위와 같은 종류가 더 있을 수 있다 | V-1에서 검사 — 결과는 DC-05·07·16·17·47 | — | 완료 |
| DC-16 | `docs/reporting-feature-design.md` 레포트 규칙 | "청소 소요시간은 레포트에 넣지 않는다"를 따라 청소시간 지표를 지운다. "v1 수정 금지 — D-013", "외부 테스트 라이브러리 금지"로 필요한 수정·Playwright 시험을 거부한다 | 확인 — `operationalMetricsDomain.js`의 `cleaning_time`(D-026), `PENDING_URGENT` 등 세 상태 이름은 이미 "코드에 없다" 주석이 있어 철회, D-013은 수정 금지를 정하지 않음, 화면 시험은 Playwright | 바로 정정 | 완료 |
| DC-17 | `docs/cleaning-automation-design.md` "`notify()`에 `smsText`를 반드시 함께 전달" | — | 코드(`server/cleaning/_dispatch.js`)가 모든 호출에 넘기고, 문서 머리말이 폴백 코드를 남긴다고 밝힘 — 지금과 맞음 | — | 철회 |

## C. 사실 정정

| ID | 위치 | 틀린 내용 | 근거 | 상태 |
| --- | --- | --- | --- | --- |
| DC-20 | `runtime_interfaces_and_collaboration.md` | API 계약에 `POST /api/events/device-health`, `GET /api/events/device-registry`, `GET·POST /api/events/device-maintenance`, `GET /api/workers/requests`, `/api/cleaning/anomaly-policy` 없음 | 확인 | 완료 |
| DC-21 | `actor_ui_scenarios.md` 4.1, `design_overview.md` 4.1 그림 | 화면 트리에 `devices → DeviceMaintenanceView` 없음 | 확인 — `RoomStateApp.jsx`의 `view === 'devices'` | 완료 |
| DC-22 | `design_overview.md` 6절·5.0절 | 기기 유지보수 "1단계만 완료" (실제 1~4단계 로컬 완료), 요약 ERD 그림이 10-15판(그 뒤 표 14개 없음) | 확인 | 완료 · 그림 링크는 `.uml`로 돌리고 PNG에 판 표시(다시 그리려면 PlantUML 필요 — 확인 대기) |
| DC-23 | `docs/data-architecture-and-simulator.md` | 표 21개 중 7개만, "로컬이 같은 API 코드를 실행"(11-06 `e638e65`부터 운영 주소로 프록시, DEMO만 로컬), 숙박·청소 의무 단계(DEC-22) 없음 | 확인 | 완료 · 시뮬레이터·seed가 숙박·청소 의무 표를 안 다루는 것은 문서에 적음(코드 보완은 별도 확인) |
| DC-24 | `docs/room-state-machine.md` 3·9절 | 입실 준비 시작이 "1시간 고정·메시지로 재설정", "센서 폴링 30초" | 확인 — `preparationLeadMs`(60/90/120분), `docs/pre-stay-optimization.md`가 맞음 | 완료 · 9절 에너지 3분/5분·처리 시점, 8절 Stale 검사는 코드에 없음 표시 |
| DC-25 | `docs/cleaning-automation-design.md` | 머리말 "구현 진행 중(08-29)", 경로 `api/cleaning/` → `server/cleaning/`, 14절 완료 이력(MD-R22), s32 시험 경로 | 확인 | 완료 |
| DC-26 | `docs/reporting-feature-design.md` | 5절 `api/events.js`·`outbox.mjs`, 8절 "Pi 수신 = `POST /api/events`", 10절 체크리스트 대부분 `[ ]` | 확인 | 완료 |
| DC-27 | `README.md` | `scenarios.yaml`을 전체 정본 지도로 소개(실제는 v1 데모만, 지금 지도는 `documentation_traceability.md`), GLOBAL_CSS 규칙 | 확인 | 완료 |
| DC-28 | `docs/report-architecture.md` 12-3절 | `api/stats/drilldown.js` (지금은 `api/stats.js` + rewrite) | 확인 | 완료 |
| DC-29 | `refactoring_TC.md` 12.3~12.79절 | 진행 기록(MD-R22 → git) | 판단 | 완료 · 12.3~12.122 묶음별 기록을 결과 요약(12.3)으로, 두 곳이 링크하는 도어 판정은 12.4로 남김(239KB → 84KB). 원문 `git show 50b2ee8:refactoring_TC.md` |

## D. 삭제 후보 (확인 후 삭제)

| ID | 파일 | 이유 | 주의 | 상태 |
| --- | --- | --- | --- | --- |
| DC-40 | `docs/current-task.md`, `docs/handoff-to-codex.md` | 11-04·09-29 스냅샷이 현재 상태처럼 읽힘 | git에 남음 | 완료(삭제) |
| DC-41 | `docs/ha-websocket-migration.md` | 7월 전환 설계, 구현 끝남. 시간으로 준비 완료를 넘기는 부분이 지금 규칙과 반대 | `tests/handler/s20.occupancy-watcher.test.js` 주석이 "검증 대상"으로 가리킴 — 지우면 주석도 고쳐야 함 | 완료(삭제, s20 머리 주석 고침) |
| DC-42 | `docs/room-state-machine.html` | 7월판, 참조 없음 | 판단 — 사람이 직접 여는지 모름 | 완료(삭제) |
| DC-43 | `docs/image.png`, `myPlantUML/propos-usecase.uml` | 4월 유스케이스 그림, 참조 없음 | 판단 | 완료(삭제) |
| DC-44 | `public/images/README.txt` | 끝난 이미지 저장 안내 | 판단 | 완료(삭제 — `.jpg`로 저장하라는 옛 안내, 실제 그림은 `.png`) |
| DC-45 | git 밖: `docs/UI_Tree_*.txt` 2개, `docs/handoff-to-claude.md`, `etc_files/trace-versions/` | 옛 화면 트리·스냅샷·옛 지도 판 | 지우면 복구 불가 | 그대로 둠 — git 밖이라 지우면 되살릴 수 없어 사용자 몫 |
| DC-46 | `scripts/outbox.mjs`(코드) | 시험 s22만 쓰는 옛 큐 | 코드 삭제는 이 계획 범위 밖 — 따로 확인 | 확인 대기 |
| DC-47 | `api/events/[...slug].js`의 기본 주소 `POST /api/events` 분기와 머리 주석 "Pi watcher → 이벤트 수신"(코드) | 운영에서 이 주소는 함수에 닿지 않는다(2026-12-10 GET 확인: `/api/events` 404 `NOT_FOUND`, `/api/events/history` 401). 워처는 `/api/events/write`만 쓴다. 그래서 이 분기만 부르는 `src/application/eventService.js`(Postgres → KV → Slack)와 KV `state:` 쓰기도 운영에서 돌지 않는다 | 코드 정리는 범위 밖 — 따로 확인 | 확인 대기 |

## E. 사용자 결정

| ID | 질문 | 걸린 문서 | 상태 |
| --- | --- | --- | --- |
| DE-1 | v1 데모 화면을 계속 두나(D-013 미결) | `docs/scenarios.yaml`, myPlantUML 시나리오 그림, `docs/ui-test-guide.md` 수동 절차, `docs/content-guide.md` v1 줄, `verify:scenarios` | 결정 미룸 · `scenarios.yaml`·시나리오 그림 5개·`content-guide.md`·`CLAUDE.md` 명령어 줄에 "v1 데모 전용" 표시 |
| DE-2 | `docs/analytics-strategy.md` 보류 표시 또는 삭제 | 랜딩 분석 이벤트가 지금 운영 화면에서 나갈 길이 없음(판단) | 완료 · 보류 표시(맞춤 이벤트는 안 나가고 Clarity·Vercel 페이지뷰는 동작) |
| DE-3 | git 밖 `docs/*.docx` 4개 | Pi워처·Cloudflared 가이드는 낡음, CCTV·신규숙소는 현장 절차 | 그대로 둠 — git 밖, 사용자 몫 |
| DE-4 | DC-01·DC-06 | 위 A표 | 완료 · DC-01·DC-06 |

## V. 검증

| ID | 내용 | 상태 |
| --- | --- | --- |
| V-1 | 명령문·절차 전수 검사(읽기만) — 결과를 B표에 추가 | 완료 · 2026-12-10 |
| V-2 | 각 행을 고치기 직전 코드로 다시 확인 | 각 행에서 |
| V-3 | 정리 후 기억 없는 새 세션에 실제 작업 요청을 주고 어느 문서를 따라가는지 시험(실행 전 확인) | 대기 |
| V-4 | 마무리 — `design_overview.md` 1.2·6·7·10절 대조, 링크·`verify:trace`, 이 파일 삭제, DP-13 완료 | 대기 |
