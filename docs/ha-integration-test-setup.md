# HA 통합·E2E 테스트 설정 가이드

> IT-001, IT-002, E2E-003 실행 전 HA에서 한 번만 수동 설정.

---

## 1. 환경변수 설정

```bash
export PROPOS_HA_BASE_URL=http://192.168.45.76:8123   # 라즈베리파이 HA 주소
export PROPOS_HA_TOKEN=<Long-Lived Access Token>
```

Tailscale 외부 접속 시 HA IP 대신 Tailscale IP 사용.

---

## 2. HA 설정 (관리자 UI or configuration.yaml)

### 2-1. Helper — input_boolean 3개 생성

HA 관리자 → **설정 > 기기 및 서비스 > 헬퍼 > 추가 > 토글**

| 헬퍼 이름 (Entity ID)               | 역할        |
|--------------------------------------|-------------|
| `input_boolean.propos_test_door`     | 도어 센서   |
| `input_boolean.propos_test_motion`   | 모션 센서   |
| `input_boolean.propos_test_smoke`    | 연기 센서   |

### 2-2. Area — 테스트룸 생성

HA 관리자 → **설정 > 영역 > 영역 추가**  
이름: `테스트룸`

생성 후 input_boolean 3개를 테스트룸 영역에 할당.

### 2-3. Template Binary Sensor 3개 (device_class 매핑용)

> PROPOS `buildSnapshotFromStates`가 `binary_sensor` domain + `device_class`만 인식하기 때문에 필요.

`configuration.yaml` 또는 `template.yaml`에 추가:

```yaml
template:
  - binary_sensor:
      - name: "PROPOS Test Door"
        unique_id: propos_test_door
        device_class: door
        state: "{{ is_state('input_boolean.propos_test_door', 'on') }}"

      - name: "PROPOS Test Motion"
        unique_id: propos_test_motion
        device_class: motion
        state: "{{ is_state('input_boolean.propos_test_motion', 'on') }}"

      - name: "PROPOS Test Smoke"
        unique_id: propos_test_smoke
        device_class: smoke
        state: "{{ is_state('input_boolean.propos_test_smoke', 'on') }}"
```

HA 재시작 후 `binary_sensor.propos_test_door` 등 3개의 엔티티가 생성됨.

**테스트룸 영역에 binary_sensor 3개도 추가할 것.**

---

## 3. 테스트 실행

> **실행 전 사람 확인.** IT-002와 E2E-003은 실제 집 HA의 시험 스위치(`input_boolean`)를 켜고 끈다. E2E-003은 운영 Pi 워처의 감시 영역도 테스트룸으로 바꾼다 — 복원될 때까지 실제 숙소의 상태 변화는 처리되지 않는다. 손님이 머무는 동안에는 실행하지 않고, LLM은 사용자의 명시적 허락 없이 실행하지 않는다. `npm run test:integration`·`npm run test:e2e`는 운영에 닿지 않는다.

E2E-003에서만 사용할 관리자 비밀번호는 로컬 `.env.local`의 `PROPOS_E2E_ADMIN_PASSWORD`에 설정한다. 운영 API와 Pi 워처 양쪽에 관리자 전용 도어 관측 기능이 배포돼 있어야 한다. 시험은 운영 Pi의 감시 영역을 테스트룸으로 잠시 바꾸고, HA가 반환한 도어 센서 ID·상태·변경 시각을 워처가 처리한 값과 비교한다. 감시 영역과 시험 스위치·도어 상태를 복원한 뒤 다시 읽어서 확인한다.

```bash
# 통합 테스트 (가짜 HA 응답으로 도는 IT-003/004 포함 — 운영 주소는 막힘)
npm run test:integration

# IT-001/002 (실제 HA — tests/live 에 있음. RUN_LIVE_HA=1 없으면 건너뜀. 연결값은 환경변수, 없으면 로컬 propos.config.json.
#  HA 주소가 집 HA 가 아닌 운영 쪽 주소면 건너뜀. 시험 스위치를 바꾸는 IT-002 는 LIVE_WRITE_CONFIRM=yes 까지 필요)
RUN_LIVE_HA=1 LIVE_WRITE_CONFIRM=yes node --test tests/live/s30.watcher-ha-live.test.js

# E2E 테스트 (데모 데이터 전용 dev 서버를 5174에 자동 기동, tests/browser/e2e 의 *.spec.js 만 실행 — 운영 API에 연결하지 않음)
npm run test:e2e

# E2E-003만 실행. 위에서 설정한 HA 주소·토큰과 로컬 관리자 시험 비밀번호를 사용한다.
ha_report_dir="artifacts/verification/live-ha/$(TZ=Asia/Seoul date +%Y-%m-%d_%H-%M-%S)"
mkdir -p "$ha_report_dir"
RUN_LIVE_HA=1 LIVE_WRITE_CONFIRM=yes PROPOS_DATA_PROFILE=real NODE_OPTIONS=--use-system-ca \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$ha_report_dir/e2e-003.json" \
  node --env-file=.env.local node_modules/@playwright/test/cli.js test \
  --config playwright.e2e.config.mjs --grep TC-UI-DASHBOARD-003 --reporter=list,json
# 기존 격리 검증 요약에 최근 실연동 결과를 갱신한다.
node scripts/run-verification.mjs --refresh-summary

# 외부 서비스 연결 확인 s37 — 읽기(운영 DB 읽기 전용·Google·SMS·FCM·운영 API GET, 허락 없으면 전부 건너뜀)
RUN_LIVE_CONNECTIVITY=1 node --env-file=.env.local --test tests/live/s37.live-read.test.js

# s37 쓰기(운영 캐시 시험 키 쓰고 지움·Slack 시험 메시지 1건·운영 웹훅 2곳 — 운영에 흔적이 남음, 확인 값까지 넣어야 실행)
RUN_LIVE_CONNECTIVITY=1 LIVE_WRITE_CONFIRM=yes node --env-file=.env.local --test tests/live/s37.live-write.test.js
```

---

## 4. 테스트 범위 요약

| ID      | 설명                              | HA 필요 |
|---------|-----------------------------------|---------|
| IT-001  | WebSocket 연결 확인               | ✅       |
| IT-002  | input_boolean 토글 → processNow  | ✅       |
| IT-003  | 과거 checkIn → 상태 변화 없음     | ❌       |
| IT-004  | checkIn 45분 후 → OPTIMIZING 전환 | ❌       |
| E2E-001 | 대시보드 페이지 로드              | ❌       |
| E2E-002 | 상태 카드 클릭 → 리스트 뷰 전환  | ❌       |
| E2E-003 | 도어 토글 → 운영 워처가 동일한 센서 변경을 판정에 사용했는지 확인, 감시 영역과 스위치·도어 상태 복원 | ✅ |
