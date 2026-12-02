/**
 * s30 (실연동) — OccupancyWatcher ↔ 실제 집 Home Assistant
 *
 * IT-001 / IT-002: RUN_LIVE_HA=1 + HA 연결 설정으로 선택하는 실장치 시험. 집 HA 의 시험 스위치를 한 번 바꿨다가 되돌린다.
 * 가짜 HA 응답으로 도는 IT-003 / IT-004 는 tests/integration/s30.watcher-ha.test.js (TCR-03 에서 나눔).
 *
 * HA 설정 전제 (사용자가 직접 HA에 생성):
 *   - area: "테스트룸"
 *   - input_boolean.propos_test_door  (area: 테스트룸)
 *   - input_boolean.propos_test_motion (area: 테스트룸)
 *
 * 실행: RUN_LIVE_HA=1 node --test tests/live/s30.watcher-ha-live.test.js           (IT-001 연결 확인만)
 *       RUN_LIVE_HA=1 LIVE_WRITE_CONFIRM=yes node --test tests/live/s30.watcher-ha-live.test.js   (IT-002 스위치 시험 포함)
 *       (연결값은 PROPOS_HA_BASE_URL·PROPOS_HA_TOKEN, 없으면 로컬 src/config/propos.config.json)
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { HA_AVAILABLE, HA_UNSAFE_TARGET, wait } from '../integration/helpers/setup.js';
import {
  startWatcher,
  stopWatcher,
  getMonitoringState,
  resetWatcher,
  waitForWatcherState,
} from '../integration/helpers/watcherHelper.js';
import { getEntityState, setInputBoolean, waitForEntityState } from '../integration/helpers/haHelper.js';
import { OccupancyMonitor } from '../../src/application/occupancyMonitor.js';

// 허락이 없으면 묶음 대신 이유를 단 건너뜀 시험 하나를 등록한다 — "0개 실행 · 통과"로 보이지 않게(tests/live/liveGate.js 와 같은 원칙).
// 연결 확인(IT-001)은 RUN_LIVE_HA=1 만, 집 HA 시험 스위치를 바꾸는 IT-002 는 s37 쓰기 시험처럼 LIVE_WRITE_CONFIRM=yes 까지 있어야 돈다.
const READ_SKIP = HA_UNSAFE_TARGET
  ? `HA 주소가 집 HA 가 아닌 운영 쪽 주소(${HA_UNSAFE_TARGET})라 실제 HA 시험을 하지 않음`
  : (HA_AVAILABLE ? null : 'RUN_LIVE_HA=1 및 HA 설정 필요');
const WRITE_SKIP = READ_SKIP
  ?? (process.env.LIVE_WRITE_CONFIRM === 'yes' ? null : 'LIVE_WRITE_CONFIRM=yes 미설정 — 집 HA 시험 스위치를 바꾸는 시험을 건너뜀');
function liveDescribe(name, reason, body) {
  if (reason) { test(name, { skip: reason }, () => {}); return; }
  describe(name, body);
}

// HA가 필요한 테스트용 기본 config
const TEST_AREA = 'test room';
const TEST_CONFIG = { areaName: TEST_AREA };

// ────────────────────────────────────────────────────────────────────────────
// IT-001  WebSocket 연결 확인
// ────────────────────────────────────────────────────────────────────────────
liveDescribe('IT-001 WebSocket 연결', READ_SKIP, () => {
  before(async () => {
    await resetWatcher(TEST_CONFIG);
  });

  after(() => stopWatcher());

  test('startWatcher() 후 5초 내 wsConnected: true', async () => {
    startWatcher();

    const state = await waitForWatcherState(
      s => s.wsConnected === true,
      5000,
    );

    assert.equal(state.wsConnected, true, 'HA WebSocket 연결 성공');
    assert.equal(state.lastError, null, '연결 오류 없음');
    assert.ok(Object.keys(getMonitoringState()).includes('roomState'), 'roomState 존재');
  });
});

// ────────────────────────────────────────────────────────────────────────────
// IT-002  HA 이벤트 수신 → processNow 실행
// ────────────────────────────────────────────────────────────────────────────
liveDescribe('IT-002 HA 이벤트 수신 → 처리', WRITE_SKIP, () => {
  before(async () => {
    await resetWatcher(TEST_CONFIG);
    startWatcher();
    // 연결될 때까지 대기
    await waitForWatcherState(s => s.wsConnected === true, 5000);
    // 초기 debounce 정착
    await wait(600);
  });

  after(() => stopWatcher());

  test('input_boolean 토글 → lastEventAt 갱신', async t => {
    const entity = 'input_boolean.propos_test_door';
    const door = 'binary_sensor.propos_test_door';
    const original = await getEntityState(entity);
    assert.ok(['on', 'off'].includes(original?.state), '시험 전 스위치 상태 확인');
    assert.equal((await getEntityState(door)).state, original.state, '시험 도어 센서의 초기 상태 확인');
    const doorOpen = original.state !== 'on';
    const processing = t.mock.method(OccupancyMonitor.prototype, 'process');
    try {
      const before = getMonitoringState().lastEventAt;
      await setInputBoolean(entity, doorOpen);
      await waitForEntityState(door, doorOpen ? 'on' : 'off');
      const after = await waitForWatcherState(s => s.lastEventAt > before &&
        processing.mock.calls.some(call => call.arguments[0].snap.doorOpen === doorOpen), 3000);
      assert.equal(after.lastError, null, '처리 오류 없음');
    } finally {
      await setInputBoolean(entity, original.state === 'on');
      await waitForEntityState(entity, original.state);
      await waitForEntityState(door, original.state);
    }
  });
});
