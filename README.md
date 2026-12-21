# PROPOS

## Source Of Truth

- `src/` is the single source of truth.
- `dist/` is a generated build output.
- 전체 문서의 시작점은 `design_overview.md`, 지금 앱의 기능 → 코드 → 시험 지도는 `documentation_traceability.md`다. `docs/scenarios.yaml`은 v1 데모 화면(SYS-HA·SYS-CC·S01~S05)만 다룬다.
- Do not edit files inside `dist/` directly.
- 로컬 개발: `npm run dev` — 기본(HYBRID)은 `/api`를 운영(`www.proposonline.com`)으로 넘긴다. 화면을 열면(그리고 15분마다) 운영 DB에 예약 동기화(`/api/cleaning/ical-sync`)와 Pi 워처 설정 쓰기(`/api/monitoring/config`)가 나가고, 청소 시작·완료 같은 버튼은 Pi를 거쳐 실제 기기를 제어한다. 화면만 볼 때는 `PROPOS_DATA_PROFILE=demo npm run dev`(데모 데이터 — HA·iCal·CCTV·모니터링 요청과 숙소·청소 쓰기는 로컬에서 403, 그 밖의 `/api`도 운영으로 넘기지 않는다).
- Use `npm run build` to regenerate `dist/`.

## Current Rules

1. `src`를 단일 소스 오브 트루스로 유지합니다.
2. Vite 엔트리와 `package.json`을 기준으로 앱을 실행합니다.
3. 스타일 기준은 `src/styles/main.css`입니다.
4. `dist/`는 빌드 결과물로만 다룹니다.

## Scenario Registry

- `docs/scenarios.yaml` keeps the v1 demo mapping: system pages → scenarios → component → diagram → service (with `entry_function`) → domain modules → tests. 지금 앱(RoomStateApp)의 지도는 `documentation_traceability.md`다.
- `docs/content-guide.md` keeps the UI wording rules consistent across pages.

## Guard Rails

- 커밋 전 `.githooks/pre-commit`이 `npm run sync:dist`를 실행합니다.
- `dist`는 항상 `src`에서 다시 빌드된 결과만 스테이징됩니다.
- CI는 `npm run verify:scenarios`로 시나리오 레지스트리, 다이어그램, 서비스 엔트리 함수, 테스트의 연결 상태를 검증합니다.
- CI는 `npm run verify:dist`로 `dist`가 `src`와 동기화되어 있는지 검증합니다.
- CI는 Playwright 스모크 테스트로 핵심 화면 진입과 런타임 오류를 확인합니다.

## HA Security Boundary

- 브라우저는 Home Assistant를 직접 호출하지 않습니다.
- 프런트는 `/api/ha/*`만 호출하고, HA 토큰은 서버 측 `src/config/privateConfig.js`에서만 읽습니다.
- 공개 설정은 `src/config/propos.public.json`만 사용합니다.
- 비공개 설정은 `src/config/propos.config.json` 또는 환경변수 `PROPOS_HA_BASE_URL`, `PROPOS_HA_WS_URL`, `PROPOS_HA_TOKEN`으로 주입합니다.
- 실제 배포에서 이 구조를 쓰려면 서버리스/API 실행 환경이 필요합니다. 현재 기준 권장 배포는 Vercel입니다.

## Vercel Deployment

- `vercel.json` 에서 `dist/`를 정적 출력물로 지정하고, SPA 경로는 `index.html`로 rewrite 합니다.
- `/api/ha/*` 응답에는 `Cache-Control: no-store`를 적용해 상태 조회 응답이 캐시되지 않도록 합니다.
- Vercel 프로젝트 환경변수에 `PROPOS_HA_BASE_URL`, `PROPOS_HA_WS_URL`, `PROPOS_HA_TOKEN`을 등록하면 운영 프록시가 바로 같은 경계를 사용합니다.
- 환경변수 템플릿은 `.env.vercel.example`에 정리되어 있습니다.
- 배포 준비 검증은 `npm run verify:deploy`로 실행합니다.

## Useful Commands

- `npm run dev` — 운영 API에 연결(위 Source Of Truth 참고)
- `PROPOS_DATA_PROFILE=demo npm run dev` — 데모 데이터로 화면만
- `npm run build`
- `npm run verify:scenarios`
- `npm run verify:dist`
- `npm run test`
- `npm run test:smoke`
- `npm run verify:pr`
- `npm run verify:full` (same as `npm run verify:all`)
- `npm run verify:tc` — 시험 목록(`tests/tc-registry.yaml`, 시험 파일마다 한 줄)을 실제 시험 파일과 대조
- `npm run verify:trace` / `npm run trace:tests` — `documentation_traceability.md`의 "닿는 시험" 칸 검사 / 다시 계산
- `npm run usecase` — `actor_ui_scenarios.md`의 핵심 유스케이스 표에서 그림(문서 안 Mermaid·`myPlantUML/propos-usecase.uml`)을 다시 그림. 표와 그림이 어긋나면 `npm test`가 실패
- `npm run replacement` — [현장관리자 대체율](field_manager_replacement.md)의 일 표에서 결과를 다시 계산
- `node scripts/check-structure.mjs` — 구조와 규칙이 적힌 자리의 관찰 지표. 옵션과 전후 비교 방법은 [유지보수 계획 4절](docs/maintainability_plan.md#mp-measure)

## Verification Results

- 시험 파일은 그 파일이 하는 가장 무거운 일의 폴더에 있다: `tests/contract`·`unit`·`handler`·`functional`·`integration`·`browser/smoke`·`browser/e2e`·`live` ([refactoring_TC.md 3절](refactoring_TC.md#current-inventory)).
- `npm run verify:pr` runs the fast isolated checks: `npm test` (contract + unit + handler + functional), test registry, traceability, scenario, deploy, dist, smoke.
- `npm run verify:full` adds the integration tests (PGlite) and the browser E2E. Neither runs the live probes in `tests/live`.
- A step fails if it exits non-zero, runs zero tests, or skips a test for any reason other than a missing `RUN_LIVE_*` opt-in.
- Latest results are always written to `artifacts/verification/latest/`.
- Each run is also stored in `artifacts/verification/history/<timestamp>/`.
- Start with `artifacts/verification/latest/summary.md`, then open the matching `*.log` file if a step failed.
