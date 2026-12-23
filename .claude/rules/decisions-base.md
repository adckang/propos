---
paths:
  - "package.json"
  - "vite.config.mjs"
  - "vercel.json"
  - "index.html"
  - "scripts/sync-dist.mjs"
  - "src/main.jsx"
  - "src/components/App.jsx"
  - "src/utils/toast.js"
  - "src/styles/**"
  - "src/components/v1/**"
  - "src/components/v2/CommandCenter.jsx"
  - "src/components/v2/HomeAssistant.jsx"
  - "src/components/v2/OperationsPortal.jsx"
  - "tests/helpers/**"
  - "docs/scenarios.yaml"
  - "scripts/verify-scenarios-sync.mjs"
---

# 결정 — 기반 (봇 지도 밖)

> 목차와 나머지 결정: [decisions.md](decisions.md). 범위: 봇 지도 [7절 지도 밖](../../documentation_traceability.md#outside-map)의 빌드·배포·시험 기반·공통 화면·v1 데모. `CLAUDE.md` 코드 규칙과 겹치는 결정은 그쪽이 상시 규칙이다.
> 이 파일은 위 `paths:`의 파일을 읽거나 고칠 때 읽힌다(2026-12-23 MP-6). 경로는 봇 지도 7절 지도 밖 가운데 이 결정들이 닿는 파일(빌드·배포 설정, 공통 화면 진입·Toast·스타일, 시험 도우미, v1 데모)을 골랐다 — 없는 파일을 가리키면 [s191](../../tests/contract/s191.decision-rules.test.js)이 알린다.
> 각 결정의 구현·검증 기록은 2026-12-10(DP-13)에 덜어냈다 — 원문 `git show 50b2ee8:.claude/rules/decisions.md`. 남은 "한계/후속"·"현재 상태"는 적은 날 기준이다. 나누기 전 한 파일은 `git show ef558d6:.claude/rules/decisions.md`.

## [D-004] alert() → Toast 교체
- **결정**: `window.Toast` 전역 객체로 모든 alert 대체
- **이유**: 보안 감사 지적 + UX 개선. textContent로 XSS 차단.
- **구현 위치**: `src/utils/toast.js`

## [D-005] 라이트 테마 전환
- **결정**: 전체 색상 CSS 토큰 기반 라이트 테마 (`src/styles/main.css`)
- **이유**: 사용자 요청 — "가시성과 직관성이 부족해보임"
- **폰트**: Nunito + DM Sans + DM Mono
- **다크 색상 절대 재사용 금지**: `#02080d`, `#030f18`, `#0a1f2e`, `#00d4ff`, `#00ff88`

## [D-006] Node.js 내장 테스트 러너
- **결정**: Jest/Vitest 대신 `node:test` 사용. 현재 실행 엔진은 `package.json` 기준 Node.js 24.x.
- **이유**: 의존성 없음. CI에서 `npm test`로 바로 실행.
- **실행**: `npm test` → 운영 주소 요청 차단용 `tests/helpers/productionFetchTrap.js`를 먼저 불러온 뒤 `node --test tests/contract/*.test.js tests/unit/*.test.js tests/handler/*.test.js tests/functional/*.test.js`(2026-11-30 TCR-03에서 수준별 폴더로 나눔 — 경위는 `refactoring_TC.md`)
- **저장 폴더 격리 (2026-09-19)**: 감시 프로그램(`server/occupancyWatcher.js`)·숙소 저장소(`server/propertiesStore.js`)는 `PROPOS_DATA_DIR`로 저장 폴더를 바꾼다. 이 모듈을 쓰는 테스트는 `tests/helpers/isolateDataDir.js`를 **가장 먼저** import 한다 — 안 그러면 테스트가 실제 `data/monitoring-*.json`(운영 중 감시 기록)을 덮어쓴다. `tests/handler/s50.test-data-isolation.test.js`가 강제한다.

## [D-008] Vite + src 단일 소스 오브 트루스
- **결정**: Vite 빌드 시스템 채택. `src/`가 정본. `dist/`는 빌드 산출물.
- **이유**: ESM import/export, HMR, 정상적인 빌드 파이프라인 필요.
- **배포 흐름**: `src/` 수정 → `npm run build` → `dist/` 자동 생성
- **버린 대안**: 단일 HTML 수동 편집 → 규모 커지면서 유지 불가

## [D-010] 시나리오 레지스트리 경량화
- **결정**: `docs/scenarios.yaml`에 `entry_function` 추가, `content_keys` 제거
- **이유**: content_keys는 다이어그램/소스와 3중 중복이었고 기계 검증 없음. entry_function은 verify:scenarios가 source + diagram 양쪽 검증.
- **버린 대안**: s0X-interface-definitions / s0X-module-boundary 10개 파일 → 삭제
- **버린 대안**: docs/scenario-index.md + generate-scenario-index.mjs → 삭제

## 역사 섹션 (폐기된 결정 — 재제안 금지)

## [D-001] ~~단일 HTML 배포~~ → 폐기 (D-008로 대체)
- **당시 결정**: 빌드 없이 `index.html` 1개로 배포 (Netlify Drop)
- **폐기 이유**: Vite + src 구조(D-008)로 전환하면서 더 이상 유효하지 않음
- **현재**: `npm run build`로 `dist/` 생성, Netlify/Vercel에 배포

## [D-002] ~~Babel standalone CDN~~ → 폐기 (D-008로 대체)
- **당시 결정**: `<script type="text/babel">` 방식으로 브라우저 내 트랜스파일
- **폐기 이유**: Vite + @vitejs/plugin-react 채택으로 빌드 타임 트랜스파일로 전환
- **현재**: 표준 JSX, ESM import/export 사용 가능

## [D-003] ~~CSP 메타태그 제거~~ → 역사 기록
- **당시 결정**: Netlify Drop에서 CDN 차단으로 CSP 메타태그 삭제
- **현재(2026-11-21)**: Report-Only 운영 확인과 차단 smoke를 거쳐 `vercel.json`이 모든 응답에 `Content-Security-Policy`를 붙인다(같은 사이트·Clarity·구글 폰트만 허용, 스타일만 인라인 허용). 같은 정책의 화면 위반 0과 허용 목록 밖 출처 차단을 `tests/browser/smoke/app.smoke.spec.js`, `tests/unit/s133`이 확인한다.
- **재검토**: 새 외부 스크립트·폰트·이미지·연결 출처를 추가할 때 정책을 넓히기 전에 smoke와 운영 화면에서 필요한 출처인지 확인.

## [D-007] ~~개발/배포 분리 수동 구조~~ → 폐기 (D-008로 대체)
- **당시 결정**: `src/` 편집 후 `dist/index.html`에 수동 인라인 반영
- **폐기 이유**: Vite 도입으로 빌드가 자동화됨

## [D-013] 뷰 페르소나 구분 (2026-07-11 확정)
- **결정**: Admin 뷰(구 v1)와 PropertyManager 뷰(구 v2/rsm)를 별도 페르소나로 분리
- **Admin 뷰**: 시스템 장애 모니터링. CommandCenter, HomeAssistant, OperationsPortal. **유지 여부 미결정.**
- **PropertyManager 뷰**: 개별 숙소 상태 파악. RoomStateApp → Dashboard/List/Detail. **현재 활성 개발.**
- **버린 대안**: v1/v2 UI 버전 토글로 같은 앱에서 전환 → 페르소나가 다른 것이라 구분이 맞음

---

## 새 결정 추가 템플릿
```
## [D-XXX] 제목
- **결정**:
- **이유**:
- **버린 대안**:
- **재검토 시점**:
```
