// 입실 준비를 할지·멈출지 — 상태봇(STA.6)의 규칙과, 기기봇(DEV.5)이 준비 구간만 받아 일하는지(봇 지도 BND-02, PREP-07).
// 상태봇 규칙은 순수 함수라 시계·HA 없이 값만 넣어 본다. 기기봇은 예약·숙소 이름·가상 숙소 표시를 읽으면 실패하는 설정으로 돌린다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PREPARATION_MAX_LEAD_MS, PREPARATION_STOP_EVENTS, planPreparation, preparationOnLifecycle, preparationReservationKey,
} from '../../src/domain/preStayPreparationWindow.js';
import { PREPARATION_POLICY } from '../../src/domain/preStayOptimizationDomain.js';
import { PreStayDeviceController } from '../../src/application/preStayDeviceController.js';

const MIN = 60_000;
const now = Date.parse('2026-11-05T05:00:00Z');
const vacant = { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' };
const config = ({ checkIn = now + 60 * MIN, checkOut, uid = 'booking-1', ...rest } = {}) => ({
  areaName: 'test-property',
  reservation: { uid, checkIn: new Date(checkIn).toISOString(), ...(checkOut != null ? { checkOut: new Date(checkOut).toISOString() } : {}) },
  ...rest,
});
const keyOf = cfg => preparationReservationKey(cfg);
const plan = (cfg, run = null, { roomState = vacant, arrivalPending = false, at = now } = {}) =>
  planPreparation({ config: cfg, roomState, arrivalPending, now: at }, run);

describe('입실 준비 — 상태봇 규칙(STA.6)', () => {
  test('준비 구간은 입실 120분 전부터 열린다 — 기기봇이 정하는 시작 시각도 이 값을 넘지 않는다', () => {
    assert.equal(PREPARATION_MAX_LEAD_MS, 120 * MIN);
    assert.equal(PREPARATION_POLICY.maxLeadMs, PREPARATION_MAX_LEAD_MS);
    const at120 = config({ checkIn: now + 120 * MIN });
    assert.deepEqual(plan(at120), { stopReason: null, action: 'open', window: { reservationKey: keyOf(at120), propertyId: 'test-property', checkIn: now + 120 * MIN } });
    assert.deepEqual(plan(config({ checkIn: now + 121 * MIN })), { stopReason: null, action: null, window: null });
  });

  test('방이 준비 가능할 때만 연다 — 공실·정비 아님, 또는 입실 시각이 지나도 손님을 기다리는 중(DEC-10)', () => {
    const cfg = config({ checkIn: now - 60 * MIN, checkOut: now + 20 * 60 * MIN });
    const cases = [
      [vacant, false, 'open'],
      [{ mainStatus: 'VACANT', subStatus: 'MAINTENANCE' }, false, null],
      [{ mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' }, true, 'open'],
      [{ mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' }, false, null],
      [{ mainStatus: 'CLEANING', subStatus: 'CLEANING_IN_PROGRESS' }, true, null],
    ];
    for (const [roomState, arrivalPending, action] of cases) {
      assert.equal(plan(cfg, null, { roomState, arrivalPending }).action, action, JSON.stringify({ roomState, arrivalPending }));
    }
  });

  test('입실 시각이 지났으면 퇴실 전까지만 — 퇴실 시각이 없거나 지났으면 열지 않는다', () => {
    assert.equal(plan(config({ checkIn: now - MIN, checkOut: now + MIN })).action, 'open');
    assert.equal(plan(config({ checkIn: now - MIN, checkOut: now })).action, null);
    assert.equal(plan(config({ checkIn: now - MIN })).action, null);
  });

  test('예약이 없거나 취소됐거나 가상 숙소면 열지 않는다', () => {
    assert.equal(plan({ areaName: 'test-property' }).action, null);
    assert.equal(plan({ ...config(), reservation: { ...config().reservation, status: 'CANCELLED' } }).action, null);
    assert.equal(plan({ ...config(), dataOrigin: 'SIMULATED' }).action, null);
  });

  test('같은 예약 — 준비 중이면 이어 가고, 이미 끝났거나 건너뛰었으면 다시 열지 않는다', () => {
    const cfg = config();
    const run = status => ({ reservationKey: keyOf(cfg), status, checkIn: now + 60 * MIN, arrivedAt: null });
    assert.deepEqual(plan(cfg, run('PREPARING')), { stopReason: null, action: 'continue', window: null });
    for (const status of ['COMPLETED', 'SKIPPED', 'FAILED', 'CANCELLED']) assert.equal(plan(cfg, run(status)).action, null, status);
  });

  test('묶인 예약이 바뀌거나 취소되면 멈추고, 바뀐 예약은 같은 판단에서 새로 열 수 있다', () => {
    const old = config({ uid: 'booking-old' });
    const preparing = { reservationKey: keyOf(old), status: 'PREPARING', checkIn: now + 60 * MIN, arrivedAt: null };
    const moved = config({ uid: 'booking-new' });
    assert.deepEqual(plan(moved, preparing), { stopReason: 'reservation_rescheduled', action: 'open', window: { reservationKey: keyOf(moved), propertyId: 'test-property', checkIn: now + 60 * MIN } });
    assert.deepEqual(plan({ areaName: 'test-property' }, preparing), { stopReason: 'reservation_cancelled', action: null, window: null });
    assert.equal(plan({ ...old, dataOrigin: 'SIMULATED' }, preparing).stopReason, 'reservation_rescheduled');
    assert.equal(plan({ ...old, dataOrigin: 'SIMULATED' }, preparing).action, null);
  });

  test('끝난 준비도 손님이 오기 전·입실 전이면 그 예약에 묶여 있다 — 바뀌면 멈춘다', () => {
    const old = config({ uid: 'booking-old' });
    const moved = config({ uid: 'booking-new' });
    const completed = extra => ({ reservationKey: keyOf(old), status: 'COMPLETED', checkIn: now + 60 * MIN, arrivedAt: null, ...extra });
    assert.equal(plan(moved, completed()).stopReason, 'reservation_rescheduled');
    assert.equal(plan(moved, completed({ arrivedAt: now - MIN })).stopReason, null);
    assert.equal(plan(moved, completed({ checkIn: now })).stopReason, null);
    for (const status of ['SKIPPED', 'FAILED', 'CANCELLED']) assert.equal(plan(moved, completed({ status })).stopReason, null, status);
  });

  test('입장·퇴실·청소·정비가 준비에 뜻하는 것', () => {
    const cfg = config();
    const preparing = { reservationKey: keyOf(cfg), status: 'PREPARING', checkIn: now + 60 * MIN, arrivedAt: null };
    const other = { ...preparing, reservationKey: keyOf(config({ uid: 'booking-old' })) };
    const window = { reservationKey: keyOf(cfg), propertyId: 'test-property' };
    assert.deepEqual(preparationOnLifecycle('check_in_detected', cfg, preparing), { action: 'arrived', stopReason: null });
    assert.deepEqual(preparationOnLifecycle('check_in_detected', cfg, other),
      { action: 'skip', stopReason: 'next_guest_arrived', window, reason: 'guest_arrived_before_preparation' });
    assert.deepEqual(preparationOnLifecycle('check_in_detected', cfg, { ...other, status: 'COMPLETED' }),
      { action: 'skip', stopReason: null, window, reason: 'guest_arrived_before_preparation' });
    assert.deepEqual(preparationOnLifecycle('check_in_detected', cfg, null),
      { action: 'skip', stopReason: null, window, reason: 'guest_arrived_before_preparation' });
    assert.equal(preparationOnLifecycle('check_in_detected', { areaName: 'test-property' }, preparing), null);
    assert.deepEqual(PREPARATION_STOP_EVENTS, ['check_out_detected', 'scheduled_checkout_reached', 'cleaning_started', 'scheduled_cleaning_started', 'maintenance_required', 'maintenance_started']);
    for (const type of PREPARATION_STOP_EVENTS) {
      assert.deepEqual(preparationOnLifecycle(type, cfg, preparing), { action: 'stop', stopReason: 'room_no_longer_available_for_preparation' }, type);
      assert.equal(preparationOnLifecycle(type, cfg, { ...preparing, status: 'COMPLETED' }), null, type);
    }
    assert.equal(preparationOnLifecycle('cleaning_finished', cfg, preparing), null);
  });
});

describe('입실 준비 — 기기봇(DEV.5)은 준비 구간만 받는다', () => {
  test('예약·숙소 이름·가상 숙소 표시를 읽지 않고 구간 안에서 준비를 시작해 끝낸다', async () => {
    const room = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity', climateEntity: 'climate.living' };
    let time = now;
    const states = {}, calls = [], events = [];
    const put = (id, state, attributes) => { states[id] = { entity_id: id, state: String(state), attributes, last_reported: new Date(time).toISOString() }; };
    const refresh = temp => {
      put(room.temperatureEntity, temp, { unit_of_measurement: '°C' });
      put(room.humidityEntity, 48, { unit_of_measurement: '%' });
      if (!states[room.climateEntity]) put(room.climateEntity, 'off', { hvac_modes: ['off', 'cool', 'heat'], min_temp: 16, max_temp: 30, temperature_unit: '°C' });
      else states[room.climateEntity].last_reported = new Date(time).toISOString();
    };
    refresh(29);
    const device = new PreStayDeviceController({
      getStates: async ids => Object.fromEntries(ids.map(id => [id, states[id] ?? null])),
      callService: async (domain, service, data) => {
        calls.push({ domain, service, data });
        if (service === 'turn_off') states[data.entity_id].state = 'off';
        if (service === 'set_temperature') states[data.entity_id].state = data.hvac_mode;
      },
      getWeather: async () => ({ temp: 28, humidity: 70, source: 'fixture', observedAt: new Date(time).toISOString() }),
      emit: async (type, data) => events.push({ type, data }),
      alert: async () => {},
      save: () => {},
      createId: () => 'run-1',
    });
    // 기기봇이 보는 설정 — 기기 설정만 있고, 예약 해석에 쓰는 칸은 읽으면 실패한다
    const deviceConfig = { optimization: { rooms: [room], operatorNotifyService: 'notify.mobile_app_operator' } };
    for (const field of ['reservation', 'areaName', 'dataOrigin']) {
      Object.defineProperty(deviceConfig, field, { get() { throw new Error(`기기봇이 ${field}를 읽었다`); } });
    }
    const window = { reservationKey: 'window-key', propertyId: 'window-property', checkIn: now + 60 * MIN };
    device.begin(now);
    await device.start(window, deviceConfig, now);
    assert.deepEqual(device.preparation(), { reservationKey: 'window-key', status: 'PREPARING', checkIn: now + 60 * MIN, arrivedAt: null });
    assert.deepEqual(calls, [{ domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.living', temperature: 25, hvac_mode: 'cool' } }]);
    for (let minute = 1; minute <= 6; minute++) {
      time = now + minute * MIN;
      refresh(25);
      device.begin(time);
      assert.equal(await device.settle(), true);
      await device.advance(deviceConfig, time);
    }
    assert.equal(device.preparation().status, 'COMPLETED');
    assert.deepEqual(events.map(event => [event.type, event.data.reservationKey, event.data.propertyId]),
      [['checkin_prep_time_reached', 'window-key', 'window-property'], ['optimization_finished', 'window-key', 'window-property']]);
  });

  test('구간 밖의 일은 상태봇이 정한다 — 기기봇은 받은 이유로 멈추고, 받은 구간으로 건너뜀을 기록한다', async () => {
    const events = [];
    const device = new PreStayDeviceController({
      getStates: async () => ({}), callService: async () => {}, emit: async (type, data) => events.push({ type, data }),
      alert: async () => {}, save: () => {}, createId: () => 'run-2',
    });
    const deviceConfig = { optimization: { rooms: [{ id: 'living' }] } };
    for (const field of ['reservation', 'areaName', 'dataOrigin']) {
      Object.defineProperty(deviceConfig, field, { get() { throw new Error(`기기봇이 ${field}를 읽었다`); } });
    }
    device.begin(now);
    await device.recordSkipped({ reservationKey: 'window-key', propertyId: 'window-property' }, 'guest_arrived_before_preparation', deviceConfig, now);
    assert.deepEqual(device.preparation(), { reservationKey: 'window-key', status: 'SKIPPED', checkIn: null, arrivedAt: now });
    device.markArrived(now + MIN);
    assert.equal(device.preparation().arrivedAt, now + MIN);
    assert.deepEqual(events.map(event => [event.type, event.data.reservationKey, event.data.propertyId, event.data.reason]),
      [['optimization_skipped', 'window-key', 'window-property', 'guest_arrived_before_preparation']]);
    // 방 연결이 없으면(준비 꺼짐) 건너뜀도 기록하지 않는다 — 꺼짐은 기기봇이 본다(PREP-07)
    const off = new PreStayDeviceController({ emit: async (type) => events.push({ type }), save: () => {}, createId: () => 'run-3' });
    await off.recordSkipped({ reservationKey: 'k', propertyId: 'p' }, 'guest_arrived_before_preparation', { optimization: { rooms: [] } }, now);
    assert.equal(off.preparation(), null);
    assert.equal(events.length, 1);
  });
});
