import '../helpers/isolateDataDir.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { PreStayOptimizationController } from '../../src/application/preStayOptimizationController.js';
import { useGlobal } from '../helpers/sandbox.js';
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_TOKEN = 'test-token';
process.env.PROPOS_PI_SECRET = 'fixture-pi-secret';
process.env.PROPOS_EVENT_API_URL = 'https://events.fixture.invalid/api/events/write';
const { setRoomState, setMonitoringConfig, getMonitoringState, stopWatcher } = await import('../../server/occupancyWatcher.js');

function completedTick(t, uid) {
  const { promise, resolve } = Promise.withResolvers();
  const tick = PreStayOptimizationController.prototype.tick;
  t.mock.method(PreStayOptimizationController.prototype, 'tick', async function (input) {
    await tick.call(this, input);
    if (input.config?.reservation?.uid === uid) resolve();
  });
  return promise;
}

// 방 하나 — 센서는 HA 영역에서 확인되지 않는다(가짜 HA가 빈 영역을 돌려준다)
const unverifiableRooms = { rooms: [{ id: 'living', temperatureEntity: 'sensor.fixture_living_temp', humidityEntity: 'sensor.fixture_living_hum' }] };

// PREP-07: 방 연결이 없는 숙소(입실 준비 꺼짐)는 준비를 시작하지 않는다 — 실제 워처에서도 기록·상태 전환·제어가 없다
test('preparation that is switched off (no room) starts nothing in the actual watcher', { timeout: 6000 }, async t => {
  const previous = global.fetch;
  const control = [];
  global.fetch = async (url, options) => {
    if (/\/api\/services\//.test(url)) control.push({ url, method: options.method });
    return { ok: true, text: async () => '[]', json: async () => ({ inserted: true }) };
  };
  try {
    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    const reservation = { uid: 'switched-off-preparation', checkIn: new Date(Date.now() + 20 * 60_000).toISOString() };
    const key = JSON.stringify(['test-property', reservation.uid, Date.parse(reservation.checkIn)]);
    const completed = completedTick(t, reservation.uid);
    setMonitoringConfig({ areaName: 'test-property', reservation });
    await completed;
    const state = getMonitoringState();
    assert.notEqual(state.preparation.run?.reservationKey, key);
    assert.deepEqual(state.roomState, { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    assert.deepEqual(state.eventLog.filter(event => event.data?.reservationKey === key), []);
    assert.deepEqual(control, []);
  } finally { stopWatcher(); global.fetch = previous; }
});

test('DEC-01 regression: reaching T−20 minutes with no sensor/configuration cannot emit completion', { timeout: 6000 }, async t => {
  const previous = global.fetch;
  const control = [];
  global.fetch = async (url, options) => {
    if (/\/api\/services\/(?:climate|scene|homeassistant)\//.test(url)) control.push({ url, method: options.method });
    return { ok: true, text: async () => '[]', json: async () => ({ inserted: true }) };
  };
  try {
    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    const reservation = { uid: 'unconfigured-preparation', checkIn: new Date(Date.now() + 20 * 60_000).toISOString() };
    const completed = completedTick(t, reservation.uid);
    setMonitoringConfig({ areaName: 'test-property', reservation, optimization: unverifiableRooms });
    await completed;
    const state = getMonitoringState();
    const { run } = state.preparation;
    assert.equal(run.reservationKey, JSON.stringify(['test-property', reservation.uid, Date.parse(reservation.checkIn)]));
    assert.equal(run.status, 'FAILED');
    assert.equal(run.reason, 'property_area_cannot_be_verified');
    assert.deepEqual(state.roomState, { mainStatus: 'PRE_STAY_READY', subStatus: 'OPTIMIZATION_FAILED' });
    assert.deepEqual(state.eventLog.filter(event => event.data?.optimizationRunId === run.id).map(event => event.type),
      ['checkin_prep_time_reached', 'optimization_failed']);
    assert.deepEqual(control, []);
  } finally { stopWatcher(); global.fetch = previous; }
});

test('actual watcher wiring: fresh sensor samples finish preparation after arrival and never replay fixed cooling', async () => {
  const previous = global.fetch, previousNow = Date.now;
  const base = Date.now(); let time = base, temperature = 29, climateState = 'off', doorOpen = false, motion = false;
  const calls = [];
  const ids = ['sensor.fixture_temp', 'sensor.fixture_hum', 'climate.fixture', 'binary_sensor.fixture_door', 'binary_sensor.fixture_motion'];
  Date.now = () => time;
  global.fetch = async (url, options = {}) => {
    const data = options.body ? JSON.parse(options.body) : null;
    if (url.includes('/api/template')) return { ok: true, text: async () => JSON.stringify(ids) };
    if (url.endsWith('/api/services')) return { ok: true, json: async () => [{ domain: 'notify', services: { mobile_app_operator: {} } }] };
    if (url.includes('/api/states/')) {
      const entity = url.split('/api/states/')[1];
      const result = entity === ids[0]
        ? { state: String(temperature), attributes: { device_class: 'temperature', unit_of_measurement: '°C' } }
        : entity === ids[1] ? { state: '48', attributes: { device_class: 'humidity', unit_of_measurement: '%' } }
          : entity === ids[3] ? { state: doorOpen ? 'on' : 'off', attributes: { device_class: 'door' } }
            : entity === ids[4] ? { state: motion ? 'on' : 'off', attributes: { device_class: 'motion' } }
              : { state: climateState, attributes: { hvac_modes: ['off', 'cool', 'heat'], temperature_unit: '°C' } };
      return { ok: true, json: async () => ({ ...result, last_reported: new Date(time).toISOString() }) };
    }
    if (url.includes('/api/services/')) {
      calls.push({ url, data });
      if (url.endsWith('/climate/set_temperature')) climateState = data.hvac_mode;
      if (url.endsWith('/climate/turn_off')) climateState = 'off';
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    const cfg = { areaName: 'fixture-healthy-property', devices: { AC_MAIN: 'climate.fixture' },
      reservation: { uid: 'fixture-reservation', checkIn: new Date(base + 3 * 60_000).toISOString(), checkOut: new Date(base + 25 * 60 * 60_000).toISOString() },
      optimization: { operatorNotifyService: 'notify.mobile_app_operator', rooms: [{ id: 'living', temperatureEntity: ids[0], humidityEntity: ids[1], climateEntity: ids[2] }] } };
    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    setMonitoringConfig(cfg);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(getMonitoringState().preparation.run.status, 'PREPARING');
    const starts = calls.filter(c => c.url.endsWith('/climate/set_temperature'));
    assert.deepEqual(starts, [{
      url: 'http://ha.test/api/services/climate/set_temperature',
      data: { entity_id: 'climate.fixture', temperature: 23, hvac_mode: 'cool' },
    }]);
    // Arrival changes occupancy; it must not send the old fixed 24°C command.
    temperature = 23;
    for (let minute = 1; minute <= 6; minute++) {
      time = base + minute * 60_000;
      doorOpen = minute === 1; motion = minute >= 3;
      setMonitoringConfig(cfg);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const state = getMonitoringState();
    assert.equal(state.preparation.run.status, 'COMPLETED');
    assert.equal(state.roomState.mainStatus, 'OCCUPIED');
    // DEC-10: 입실 시각에 체류로 바뀌고, 문+모션으로 입실이 확인된다 (전환 때 이미 확인됐거나 그 뒤 확인)
    const checkin = state.eventLog.find(e => e.type === 'scheduled_checkin_reached');
    assert.ok(checkin);
    assert.ok(checkin.data.entryConfirmed || state.eventLog.some(e => e.type === 'checkin_confirmed'), '입실 확인');
    assert.equal(state.eventLog.filter(e => e.type === 'optimization_finished' && e.data.optimizationRunId === state.preparation.run.id).length, 1);
    assert.deepEqual(calls.filter(c => c.url.includes('/api/services/climate/')), [
      ...starts, { url: 'http://ha.test/api/services/climate/turn_off', data: { entity_id: 'climate.fixture' } },
    ]);
    assert.ok(!calls.some(c => c.url.endsWith('/homeassistant/turn_on')));
    assert.equal(climateState, 'off');
  } finally { stopWatcher(); Date.now = previousNow; global.fetch = previous; }
});

test('sensor preparation delivery retries preserve occurrence timestamps and provenance', { timeout: 6000 }, async t => {
  const previous = global.fetch;
  const firstAt = Date.parse('2026-11-05T04:00:00.000Z');
  let now = firstAt;
  useGlobal(t, Date, 'now', () => now);
  const requests = [];
  let acceptsWrites = false;
  const retrySeen = Promise.withResolvers();
  const lastAcknowledged = Promise.withResolvers();
  const deliveryWatcher = await import('../../server/occupancyWatcher.js?preparation-delivery');
  global.fetch = async (url, options = {}) => {
    if (url === 'https://events.fixture.invalid/api/events/write') {
      const data = JSON.parse(options.body);
      requests.push({ url, method: options.method, secret: options.headers['x-pi-secret'], data });
      if (!acceptsWrites) return { ok: false, status: 503 };
      if (data.type === 'checkin_prep_time_reached') retrySeen.resolve();
      return { ok: true, json: async () => {
        if (data.type === 'optimization_failed') lastAcknowledged.resolve();
        return { inserted: true };
      } };
    }
    return { ok: true, text: async () => '[]', json: async () => ({}) };
  };
  try {
    const cfg = { areaName: 'fixture-delivery-property', optimization: unverifiableRooms, reservation: {
      uid: 'delivery-reservation', checkIn: new Date(firstAt + 20 * 60_000).toISOString(),
    } };
    deliveryWatcher.setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    const completed = completedTick(t, cfg.reservation.uid);
    deliveryWatcher.setMonitoringConfig(cfg);
    await completed;
    await setImmediate();
    const state = deliveryWatcher.getMonitoringState();
    assert.equal(state.preparationDeliveryPending, 2);
    const first = requests.find(call => call.data.type === 'checkin_prep_time_reached');
    assert.ok(first);
    assert.equal(first.method, 'POST');
    assert.equal(first.secret, 'fixture-pi-secret');
    assert.equal(first.data.device_time, firstAt);
    assert.equal(first.data.property_id, 'fixture-delivery-property');
    assert.equal(first.data.source_system, 'HA_WATCHER');
    assert.equal(first.data.data.preparationPolicy, 'sensor-v1');
    assert.equal(first.data.data.optimizationRunId, state.preparation.run.id);
    assert.equal(first.data.source_ref, `optimization:${state.preparation.run.id}:checkin_prep_time_reached`);
    const beforeRetry = requests.length;
    now = firstAt + 60_000;
    acceptsWrites = true;
    deliveryWatcher.setMonitoringConfig(cfg);
    await Promise.all([retrySeen.promise, lastAcknowledged.promise]);
    await setImmediate();
    assert.equal(deliveryWatcher.getMonitoringState().preparationDeliveryPending, 0);
    assert.deepEqual(requests.slice(beforeRetry).filter(call => call.data.type === 'checkin_prep_time_reached'), [first]);
  } finally { deliveryWatcher.stopWatcher(); global.fetch = previous; }
});
