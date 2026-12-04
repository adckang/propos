/**
 * s30 — OccupancyWatcher ↔ Home Assistant 통합 테스트 (가짜 HA 응답)
 *
 * IT-003 / IT-004: 격리된 HA 응답으로 실제 워처·센서 준비 경로 검증
 * 실제 집 HA 를 쓰는 IT-001 / IT-002 는 tests/live/s30.watcher-ha-live.test.js 로 나눴다(TCR-03).
 *
 * 실행: npm run test:integration
 */

import { describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';

import { HA_BASE_URL } from './helpers/setup.js';
import {
  stopWatcher,
  getMonitoringState,
  setMonitoringConfig,
  resetWatcher,
} from './helpers/watcherHelper.js';

import { THRESHOLDS } from '../../src/config/monitoringThresholds.js';
import { PreStayOptimizationController } from '../../src/application/preStayOptimizationController.js';

let fixtureSequence = 0;

// "입실 시각이 지났지만 아직 손님을 기다리는 중"을 만드는 입실 시각.
// 기다림 기한은 max(입실 시각 + NO_SHOW_WINDOW, 입실 날 한국 자정)이다(DEC-16). 예전처럼 "2시간 전"으로 잡으면
// 한국 시각 0~2시에 돌릴 때 입실 시각이 전날이 되어 기한(전날 자정)이 이미 지나 시험이 실패했다 — 시각과 무관하게
// 기한의 절반만큼 전으로 잡는다.
const WAITING_CHECKIN_AGO_MS = THRESHOLDS.NO_SHOW_WINDOW_MIN * 60_000 / 2;

function preparationFixture(t, { temperatureAvailable = true, detectionSensors = false } = {}) {
  const suffix = ++fixtureSequence;
  const temperatureEntity = `sensor.fixture_temperature_${suffix}`;
  const humidityEntity = `sensor.fixture_humidity_${suffix}`;
  const climateEntity = `climate.fixture_${suffix}`;
  const states = {
    [temperatureEntity]: { state: temperatureAvailable ? '29' : 'unavailable', attributes: { unit_of_measurement: '°C' } },
    [humidityEntity]: { state: '48', attributes: { unit_of_measurement: '%' } },
    [climateEntity]: { state: 'off', attributes: { hvac_modes: ['off', 'cool', 'heat'], temperature_unit: '°C' } },
    // 입실을 확인할 수 있는 숙소(문·움직임 센서) — 확인할 수 없으면 입실 시각 뒤 준비 제어를 하지 않는다(DEC-11)
    ...(detectionSensors ? {
      [`binary_sensor.fixture_door_${suffix}`]: { state: 'off', attributes: { device_class: 'door' } },
      [`binary_sensor.fixture_motion_${suffix}`]: { state: 'off', attributes: { device_class: 'motion' } },
    } : {}),
  };
  const calls = [], unexpected = [];
  const fetchMock = mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const target = new URL(url);
    const data = options.body ? JSON.parse(options.body) : null;
    const response = body => ({ ok: true, json: async () => body, text: async () => JSON.stringify(body) });
    if (target.origin === new URL(HA_BASE_URL).origin) {
      const path = target.pathname;
      if (path === '/api/template') return response(Object.keys(states));
      if (path === '/api/services') return response([{ domain: 'notify', services: { mobile_app_fixture: {} } }]);
      if (path.startsWith('/api/states/')) {
        const state = states[path.slice('/api/states/'.length)];
        if (state) return response({ ...state, last_reported: new Date().toISOString() });
      }
      if (['/api/services/climate/set_temperature', '/api/services/climate/turn_off'].includes(path) && data?.entity_id === climateEntity) {
        calls.push({ path, method: options.method, data });
        states[climateEntity].state = path.endsWith('/turn_off') ? 'off' : data.hvac_mode;
        return response({});
      }
      if (['/api/services/persistent_notification/create', '/api/services/notify/mobile_app_fixture'].includes(path)) {
        calls.push({ path, method: options.method, data });
        return response({});
      }
    }
    unexpected.push('Unrecognized fixture request');
    throw new Error('Unrecognized fixture request');
  });
  t.after(async () => {
    try { await resetWatcher(); assert.deepEqual(unexpected, []); }
    finally { stopWatcher(); fetchMock.mock.restore(); }
  });
  return {
    calls,
    climateEntity,
    config: { areaName: 'fixture-property', dataOrigin: 'REAL', optimization: {
      operatorNotifyService: 'notify.mobile_app_fixture',
      rooms: [{ id: 'living', temperatureEntity, humidityEntity, climateEntity }],
    } },
  };
}

function observeReservationTick(t, uid) {
  const { promise, resolve } = Promise.withResolvers();
  const tick = PreStayOptimizationController.prototype.tick;
  t.mock.method(PreStayOptimizationController.prototype, 'tick', async function (input) {
    await tick.call(this, input);
    if (input.config?.reservation?.uid === uid) resolve(getMonitoringState());
  });
  return promise;
}

function climateCalls(fixture) {
  return fixture.calls.filter(call => call.path.startsWith('/api/services/climate/'));
}

function assertCoolingStarted(fixture, state, reservation) {
  const { run } = state.preparation;
  assert.equal(run.reservationKey, JSON.stringify(['fixture-property', reservation.uid, Date.parse(reservation.checkIn)]));
  assert.equal(run.status, 'PREPARING');
  assert.equal(run.preflightPassed, true);
  assert.deepEqual(climateCalls(fixture), [{
    path: '/api/services/climate/set_temperature',
    method: 'POST',
    data: { entity_id: fixture.climateEntity, temperature: 23, hvac_mode: 'cool' },
  }]);
  assert.deepEqual(
    state.eventLog.filter(event => event.data?.optimizationRunId === run.id).map(event => event.type),
    ['checkin_prep_time_reached'],
  );
}

// ────────────────────────────────────────────────────────────────────────────
// IT-003  캘린더 이벤트 — 종료된 예약과 입실 지연 예약 구분
// ────────────────────────────────────────────────────────────────────────────
describe('IT-003 캘린더 이벤트 — 예약 유효기간', () => {
  test('퇴실까지 지난 예약은 준비를 시작하지 않는다', { timeout: 6000 }, async t => {
    const fixture = preparationFixture(t);
    await resetWatcher();
    const processed = observeReservationTick(t, 'expired-reservation');
    setMonitoringConfig({ ...fixture.config, reservation: {
      uid: 'expired-reservation',
      checkIn: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
      checkOut: new Date(Date.now() - 10 * 60_000).toISOString(),
    } });
    const state = await processed;
    assert.deepEqual(state.roomState, { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    assert.equal(state.preparation.run, null);
    assert.deepEqual(climateCalls(fixture), []);
  });

  test('입실 시각이 지나도 퇴실 전·도착 미확인인 예약은 센서 준비를 시작한다 (손님을 기다리는 중일 때)', { timeout: 6000 }, async t => {
    const fixture = preparationFixture(t, { detectionSensors: true });
    await resetWatcher();
    const reservation = {
      uid: 'late-arrival', checkIn: new Date(Date.now() - WAITING_CHECKIN_AGO_MS).toISOString(),
      checkOut: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    };
    const processed = observeReservationTick(t, reservation.uid);
    setMonitoringConfig({ ...fixture.config, reservation });
    const state = await processed;
    // DEC-10: 입실 시각이 지났으니 상태는 체류(스케줄). 손님이 아직 안 왔으므로 입실 준비(냉방)는 한다
    assert.deepEqual(state.roomState, { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' });
    assertCoolingStarted(fixture, state, reservation);
  });

  test('입실 시각이 지났는데 입실을 확인할 수 없는 숙소(감지 센서 없음)는 준비 제어를 하지 않는다 — 안에 사람이 있을 수 있다', { timeout: 6000 }, async t => {
    const fixture = preparationFixture(t);
    await resetWatcher();
    const previousRun = getMonitoringState().preparation.run;
    const processed = observeReservationTick(t, 'late-arrival-unconfirmable');
    setMonitoringConfig({ ...fixture.config, reservation: {
      uid: 'late-arrival-unconfirmable', checkIn: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
      checkOut: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    } });
    const state = await processed;
    assert.deepEqual(state.roomState, { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' });
    assert.deepEqual(state.preparation.run, previousRun);
    assert.deepEqual(climateCalls(fixture), []);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// IT-004  캘린더·센서·장치·알림 사전 검사 → 준비 시작 또는 안전 실패
// ────────────────────────────────────────────────────────────────────────────
describe('IT-004 캘린더 이벤트 — 센서 기반 준비', () => {
  test('입실 45분 전 정상 사전 검사 후 제어하며 실제 목표 미달이면 준비 중이다', { timeout: 6000 }, async t => {
    const fixture = preparationFixture(t);
    await resetWatcher();
    const reservation = {
      uid: 'future-arrival', checkIn: new Date(Date.now() + 45 * 60_000).toISOString(),
      checkOut: new Date(Date.now() + 2 * 24 * 60 * 60_000).toISOString(),
    };
    const processed = observeReservationTick(t, reservation.uid);
    setMonitoringConfig({ ...fixture.config, reservation });
    const state = await processed;
    assert.deepEqual(state.roomState, { mainStatus: 'PRE_STAY_READY', subStatus: 'OPTIMIZING' });
    assertCoolingStarted(fixture, state, reservation);
  });

  test('중요 센서 확인 불가 시 냉방 시작을 차단하고 안전 실패·알림을 기록한다', { timeout: 6000 }, async t => {
    const fixture = preparationFixture(t, { temperatureAvailable: false });
    await resetWatcher();
    const processed = observeReservationTick(t, 'sensor-failure');
    setMonitoringConfig({ ...fixture.config, reservation: {
      uid: 'sensor-failure', checkIn: new Date(Date.now() + 45 * 60_000).toISOString(),
      checkOut: new Date(Date.now() + 2 * 24 * 60 * 60_000).toISOString(),
    } });
    const state = await processed;
    assert.deepEqual(state.roomState, { mainStatus: 'PRE_STAY_READY', subStatus: 'OPTIMIZATION_FAILED' });
    const { run } = state.preparation;
    assert.equal(run.status, 'FAILED');
    assert.equal(run.alerted, true);
    assert.equal(run.reason, 'living:temperature_unavailable_or_stale');
    assert.deepEqual(run.pendingOff, []);
    assert.deepEqual(climateCalls(fixture), [{
      path: '/api/services/climate/turn_off',
      method: 'POST',
      data: { entity_id: fixture.climateEntity },
    }]);
    // 이 숙소 구역엔 문·움직임 센서가 없어 입실을 확인할 수 없다 — 입실 2시간 전 점검이 운영자에게 따로 알린다(DEC-12)
    const notices = fixture.calls.filter(call => call.path.endsWith('/notify/mobile_app_fixture'));
    const precheck = notices.filter(call => /감지 센서 점검/.test(call.data?.title ?? ''));
    assert.equal(precheck.length, 1);
    const safety = notices.filter(call => call.data.title === 'PROPOS fixture-property 입실 준비 안전 중단');
    assert.equal(notices.length, 2);
    assert.equal(safety.length, 1);
    assert.equal(safety[0].method, 'POST');
    assert.match(safety[0].data.message, /원인: living:temperature_unavailable_or_stale$/);
    const history = fixture.calls.filter(call => call.data?.notification_id === `propos_preparation_${run.id}`);
    assert.deepEqual(history, [{
      ...safety[0],
      path: '/api/services/persistent_notification/create',
      data: { ...safety[0].data, notification_id: `propos_preparation_${run.id}` },
    }]);
  });
});
