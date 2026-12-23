import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveOptimizationTargets } from '../../src/domain/preStayOptimizationDomain.js';
import { measuredPreparationState, preparationReservationKey } from '../../src/domain/preStayPreparationWindow.js';
import { PreStayOptimizationController } from '../../src/application/preStayOptimizationController.js';

const MIN = 60_000;
const start = Date.parse('2026-11-05T05:00:00Z');
const room = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity', climateEntity: 'climate.living' };
const config = () => ({ areaName: 'test-property', district: 'test-district', reservation: { uid: 'booking-1', checkIn: new Date(start + 60 * MIN).toISOString() }, optimization: { rooms: [room], operatorNotifyService: 'notify.mobile_app_operator' } });

function fixture({ temperature = 29, humidity = 48, outdoor = 28, rooms = [room], restored } = {}) {
  let time = start;
  const states = {}, calls = [], events = [], alerts = [], saved = [];
  const put = (id, state, attributes = {}) => { states[id] = { entity_id: id, state: String(state), attributes, last_reported: new Date(time).toISOString() }; };
  const refresh = (temp = temperature, hum = humidity) => {
    for (const r of rooms) {
      put(r.temperatureEntity, temp, { unit_of_measurement: '°C' });
      put(r.humidityEntity, hum, { unit_of_measurement: '%' });
      if (r.climateEntity) put(r.climateEntity, 'off', { hvac_modes: ['off', 'cool', 'heat'], min_temp: 16, max_temp: 30, temperature_unit: '°C' });
      if (r.coolingToggleEntity) put(r.coolingToggleEntity, 'unknown');
      if (r.dehumidifierEntity) put(r.dehumidifierEntity, 'off', { device_class: 'dehumidifier' });
    }
  };
  refresh();
  const controller = new PreStayOptimizationController({
    getStates: async ids => Object.fromEntries(ids.map(id => [id, states[id] ?? null])),
    callService: async (domain, service, data) => {
      calls.push({ domain, service, data });
      if (service === 'turn_off' && states[data.entity_id]) states[data.entity_id].state = 'off';
    },
    getWeather: async () => ({ temp: outdoor, humidity: 70, source: 'fixture', observedAt: new Date(time).toISOString() }),
    emit: async (type, data) => events.push({ type, data, at: time }),
    alert: async data => alerts.push(data),
    save: state => saved.push(structuredClone(state)),
    createId: () => 'run-1',
  });
  if (restored) controller.restore(restored);
  let cfg = config(); cfg.optimization.rooms = rooms;
  let roomState = { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' };
  const tick = async (minutes = 0, temp, hum) => {
    time = start + minutes * MIN;
    if (temp !== undefined) refresh(temp, hum ?? humidity);
    return controller.tick({ config: cfg, roomState, now: time });
  };
  return { controller, states, calls, events, alerts, saved, put, refresh, tick, get cfg() { return cfg; }, set cfg(v) { cfg = v; }, set state(v) { roomState = v; } };
}

const bookingKey = JSON.stringify(['test-property', 'booking-1', start + 60 * MIN]);
const cooling = { domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.living', temperature: 25, hvac_mode: 'cool' } };
const stopLiving = { domain: 'climate', service: 'turn_off', data: { entity_id: 'climate.living' } };
const toggleLiving = { domain: 'scene', service: 'turn_on', data: { entity_id: 'scene.ac_power_toggle' } };

function assertEvent(event, type, status, reason = null, reservationKey = bookingKey) {
  assert.equal(event.type, type);
  const { preparationPolicy, optimizationRunId, propertyId, reservationKey: key, status: observedStatus, reason: observedReason } = event.data;
  assert.deepEqual(
    { preparationPolicy, optimizationRunId, propertyId, key, status: observedStatus, reason: observedReason },
    { preparationPolicy: 'sensor-v1', optimizationRunId: 'run-1', propertyId: 'test-property', key: reservationKey, status, reason },
  );
}

function assertFailure(f, reason) {
  const run = f.controller.snapshot().run;
  assert.equal(run.status, 'FAILED');
  assert.equal(run.reason, reason);
  assertEvent(f.events.at(-1), 'optimization_failed', 'FAILED', reason);
  assert.equal(f.events.filter(event => event.type === 'optimization_finished').length, 0);
}

function assertOperatorAlert(alert, reason, stopUnconfirmed = false) {
  assert.deepEqual(alert, {
    runId: 'run-1', reason, stopUnconfirmed, propertyId: 'test-property', operatorNotifyService: 'notify.mobile_app_operator',
  });
}

describe('Sensor preparation — actual controller, no external device writes', () => {
  test('outdoor conditions select bounded winter, mild and summer targets including zero', () => {
    assert.deepEqual(deriveOptimizationTargets({ temp: 0 }), {
      temperature: { min: 20, max: 22, target: 21 },
      humidity: { min: 35, max: 50, target: 50 },
      weather: { temp: 0, humidity: null, source: 'unavailable', observedAt: null },
    });
    assert.deepEqual(deriveOptimizationTargets({ temp: 17 }).temperature, { min: 22, max: 24, target: 23 });
    assert.deepEqual(deriveOptimizationTargets({ temp: 35, humidity: 90 }), {
      temperature: { min: 24, max: 26, target: 25 },
      humidity: { min: 40, max: 55, target: 45 },
      weather: { temp: 35, humidity: 90, source: 'unavailable', observedAt: null },
    });
  });

  test('입실 시각이 지나 체류(스케줄)여도 손님이 아직 안 왔으면 준비한다 — 들어온 것이 확인된 체류에선 시작하지 않는다 (DEC-10)', async () => {
    for (const [arrivalPending, starts] of [[true, true], [false, false]]) {
      const f = fixture();
      f.cfg.reservation.checkIn = new Date(start - 60 * MIN).toISOString();
      f.cfg.reservation.checkOut = new Date(start + 20 * 60 * MIN).toISOString();
      await f.controller.tick({ config: f.cfg, roomState: { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' }, now: start, arrivalPending });
      const run = f.controller.snapshot().run;
      if (starts) {
        assert.equal(run.checkIn, start - 60 * MIN);
        assert.deepEqual(f.calls, [cooling]);
      } else {
        assert.equal(run, null);
        assert.deepEqual(f.calls, []);
      }
    }
  });

  test('20 minutes before check-in and successful command acknowledgements do not prove completion', async () => {
    const f = fixture();
    f.cfg.reservation.checkIn = new Date(start + 20 * MIN).toISOString();
    await f.tick();
    assert.deepEqual(f.calls, [cooling]);
    assert.equal(f.controller.snapshot().run.status, 'PREPARING');
    assert.deepEqual(f.events.map(e => e.type), ['checkin_prep_time_reached']);
    assertEvent(f.events[0], 'checkin_prep_time_reached', 'PREPARING', null, JSON.stringify(['test-property', 'booking-1', start + 20 * MIN]));
  });

  test('every selected living room and bedroom must stay within target for five continuous minutes', async () => {
    const bedroom = { ...room, id: 'bedroom', temperatureEntity: 'sensor.bed_temperature', humidityEntity: 'sensor.bed_humidity', climateEntity: 'climate.bed' };
    const f = fixture({ rooms: [room, bedroom] });
    await f.tick();
    for (let minute = 1; minute <= 5; minute++) {
      f.refresh(25, 48);
      f.put(bedroom.temperatureEntity, 29, { unit_of_measurement: '°C' });
      await f.tick(minute);
    }
    assert.ok(!f.events.some(e => e.type === 'optimization_finished'), 'a good average cannot conceal a hot bedroom');
    for (let minute = 6; minute <= 11; minute++) await f.tick(minute, 25, 48);
    assert.equal(f.events.filter(e => e.type === 'optimization_finished').length, 1);
    assert.equal(f.controller.snapshot().run.status, 'COMPLETED');
    const finished = f.events.at(-1);
    assertEvent(finished, 'optimization_finished', 'COMPLETED');
    assert.equal(finished.at, start + 11 * MIN);
    assert.deepEqual(finished.data.readings, ['living', 'bedroom'].map(roomId => ({
      roomId, temperature: 25, humidity: 48, temperatureAt: start + 11 * MIN, humidityAt: start + 11 * MIN,
    })));
  });

  test('an excursion resets the continuous hold and repeated ticks emit completion only once', async () => {
    const f = fixture({ temperature: 25 });
    await f.tick(0, 25);
    await f.tick(1, 25);
    await f.tick(2, 29);
    for (let minute = 3; minute <= 7; minute++) await f.tick(minute, 25);
    assert.equal(f.events.filter(e => e.type === 'optimization_finished').length, 0);
    await f.tick(8, 25);
    await f.tick(9, 25);
    assert.equal(f.events.filter(e => e.type === 'optimization_finished').length, 1);
    assert.equal(f.events.at(-1).at, start + 8 * MIN);
  });

  test('already suitable conditions need no climate start command but still need sustained measurement', async () => {
    const f = fixture({ temperature: 25 });
    for (let minute = 0; minute <= 5; minute++) await f.tick(minute, 25);
    assert.deepEqual(f.calls, []);
    assert.equal(f.controller.snapshot().run.status, 'COMPLETED');
    assertEvent(f.events.at(-1), 'optimization_finished', 'COMPLETED');
    assert.equal(f.events.at(-1).data.noControlNeeded, true);
  });

  test('missing critical sensor fails preflight before any climate start and alerts the operator', async () => {
    const f = fixture();
    delete f.states[room.humidityEntity];
    await f.tick();
    assertFailure(f, 'living:humidity_unavailable_or_stale');
    assert.deepEqual(f.calls, [stopLiving]);
    assert.equal(f.alerts.length, 1);
    assertOperatorAlert(f.alerts[0], 'living:humidity_unavailable_or_stale');
  });

  test('optional lighting or power telemetry being absent does not invalidate environmental measurements', async () => {
    const f = fixture({ temperature: 25 });
    f.cfg.devices = { LIGHT_LIVING: 'light.unavailable' };
    for (let minute = 0; minute <= 5; minute++) await f.tick(minute, 25);
    assert.equal(f.controller.snapshot().run.status, 'COMPLETED');
    assertEvent(f.events.at(-1), 'optimization_finished', 'COMPLETED');
    assert.deepEqual(f.calls, []);
  });

  test('critical sensor loss while running stops environmental actuators and never reports success', async () => {
    const f = fixture();
    await f.tick();
    f.put(room.temperatureEntity, 'unavailable');
    await f.tick(1);
    await f.tick(2);
    assertFailure(f, 'living:temperature_unavailable_or_stale');
    assert.deepEqual(f.calls, [cooling, stopLiving]);
    assert.equal(f.alerts.length, 1);
    assertOperatorAlert(f.alerts[0], 'living:temperature_unavailable_or_stale');
  });

  test('stale, malformed and wrong-unit critical measurements are rejected', async () => {
    for (const bad of [
      { state: '25', attributes: { unit_of_measurement: '°C' }, last_reported: new Date(start - 6 * MIN).toISOString() },
      { state: '25junk', attributes: { unit_of_measurement: '°C' }, last_reported: new Date(start).toISOString() },
      { state: '25', attributes: { unit_of_measurement: 'W' }, last_reported: new Date(start).toISOString() },
    ]) {
      const f = fixture(); f.states[room.temperatureEntity] = bad;
      await f.tick();
      assertFailure(f, 'living:temperature_unavailable_or_stale');
      assert.deepEqual(f.calls, [stopLiving]);
    }
  });

  test('lack of humidity equipment does not silently turn a humidity failure into success', async () => {
    const f = fixture({ humidity: 80 });
    await f.tick();
    assertFailure(f, 'living:dehumidifier_unavailable');
    assert.deepEqual(f.calls, [stopLiving]);
  });

  test('unsupported heating capability fails preflight instead of forcing cooling in winter', async () => {
    const f = fixture({ temperature: 16, outdoor: 0 });
    f.states[room.climateEntity].attributes.hvac_modes = ['off', 'cool'];
    await f.tick();
    assertFailure(f, 'living:heat_device_unavailable_or_unsupported');
    assert.deepEqual(f.calls, [stopLiving]);
  });

  test('early arrival does not stop an active preparation run', async () => {
    const f = fixture();
    await f.tick();
    f.state = { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' };
    await f.controller.onLifecycleEvent('check_in_detected', { config: f.cfg, now: start + MIN });
    for (let minute = 1; minute <= 6; minute++) await f.tick(minute, 25);
    assert.equal(f.controller.snapshot().run.status, 'COMPLETED');
    assert.equal(f.events.filter(e => e.type === 'optimization_finished').length, 1);
    assert.equal(f.events.filter(e => e.type === 'optimization_skipped').length, 0);
    assert.equal(f.events.at(-1).data.arrivedAt, start + MIN);
  });

  test('arrival immediately after cleaning without an attempt is skipped, not failed or successful', async () => {
    const f = fixture();
    await f.controller.onLifecycleEvent('check_in_detected', { config: f.cfg, now: start });
    assert.equal(f.controller.snapshot().run.status, 'SKIPPED');
    assert.equal(f.events.length, 1);
    assertEvent(f.events[0], 'optimization_skipped', 'SKIPPED', 'guest_arrived_before_preparation');
    assert.deepEqual(f.calls, []);
  });

  test('cancellation stops control and records exclusion instead of failure', async () => {
    const f = fixture(); await f.tick();
    f.cfg.reservation = null;
    await f.tick(1);
    assert.equal(f.controller.snapshot().run.status, 'CANCELLED');
    assert.deepEqual(f.calls, [cooling, stopLiving]);
    assertEvent(f.events.at(-1), 'optimization_cancelled', 'CANCELLED', 'reservation_cancelled');
    assert.deepEqual(f.alerts, []);
  });

  test('an unobserved five-minute gap cannot be used as a stable hold', async () => {
    const f = fixture({ temperature: 25 }); await f.tick(0, 25);
    await f.tick(6, 25);
    assert.equal(f.controller.snapshot().run.status, 'PREPARING');
    assert.equal(f.controller.snapshot().run.holdSince, start + 6 * MIN);
    assert.deepEqual(f.events.map(event => event.type), ['checkin_prep_time_reached']);
  });

  test('restarting with an active run fails safe and attempts shutdown before any restart', async () => {
    const first = fixture(); await first.tick();
    const f = fixture({ restored: first.controller.snapshot() });
    await f.tick(1);
    assertFailure(f, 'watcher_restarted_during_preparation');
    assert.deepEqual(f.calls, [stopLiving]);
  });

  test('control command failure stops every environmental device and records failure', async () => {
    const bedroom = { ...room, id: 'bedroom', temperatureEntity: 'sensor.bed_temp', humidityEntity: 'sensor.bed_humidity', climateEntity: 'climate.bed' };
    const f = fixture({ rooms: [room, bedroom] });
    const call = f.controller.deps.callService;
    f.controller.deps.callService = async (...args) => { if (args[1] === 'set_temperature') throw new Error('fixture communication failure'); return call(...args); };
    await f.tick();
    assertFailure(f, 'environment_control_command_failed');
    assert.deepEqual(f.calls, [stopLiving, { domain: 'climate', service: 'turn_off', data: { entity_id: 'climate.bed' } }]);
    assert.equal(f.alerts.length, 1);
    assertOperatorAlert(f.alerts[0], 'environment_control_command_failed');
  });

  test('failed stop remains uncertain, retries and cannot automatically restart the failed run', async () => {
    const f = fixture(); await f.tick();
    f.controller.deps.callService = async () => { throw new Error('fixture network disconnected'); };
    f.put(room.climateEntity, 'cool'); f.put(room.temperatureEntity, 'unavailable');
    await f.tick(1);
    assert.deepEqual(f.controller.snapshot().run.pendingOff, [room.climateEntity]);
    assertOperatorAlert(f.alerts[0], 'living:temperature_unavailable_or_stale:shutdown_unconfirmed', true);
    await f.tick(2);
    f.put(room.climateEntity, 'off'); await f.tick(3);
    assert.deepEqual(f.controller.snapshot().run.pendingOff, []);
    assert.equal(f.controller.snapshot().run.status, 'FAILED');
    assert.equal(f.controller.snapshot().lastStoppedAt['climate.living'], start + 3 * MIN);
  });

  test('failed operator notification is retried; missing channel blocks preflight', async () => {
    const f = fixture();
    const channels = [], attempts = [];
    f.controller.deps.alert = async data => {
      attempts.push(data);
      if (attempts.length === 1) throw new Error('fixture push failure');
    };
    f.controller.deps.checkOperatorChannel = async service => { channels.push(service); return false; };
    await f.tick(); await f.tick(1);
    assertFailure(f, 'operator_notification_channel_unavailable');
    assert.deepEqual(channels, ['notify.mobile_app_operator']);
    assert.equal(attempts.length, 2);
    assertOperatorAlert(attempts[0], 'operator_notification_channel_unavailable');
    assert.deepEqual(attempts[1], attempts[0]);
    assert.equal(f.controller.snapshot().run.alerted, true);
    assert.deepEqual(f.calls, [stopLiving]);
  });

  // PREP-07 ②: Pi가 직접 보내는 실패 알림은 실행 하나에 3번까지만 — 30초마다 끝없이 다시 보내지 않는다.
  // 확실한 알림은 서버가 optimization_failed 기록을 처음 저장할 때 보내는 Slack 한 번이다(③).
  test('operator alert delivery is attempted at most 3 times per run, also across a restart', async () => {
    const f = fixture();
    const attempts = [];
    f.controller.deps.alert = async data => { attempts.push(data); throw new Error('fixture push failure'); };
    f.controller.deps.checkOperatorChannel = async () => false;
    for (let minute = 0; minute < 6; minute++) await f.tick(minute);
    assertFailure(f, 'operator_notification_channel_unavailable');
    assert.equal(attempts.length, 3);
    assert.equal(f.controller.snapshot().run.alerted, false);
    const restarted = fixture({ restored: f.controller.snapshot() });
    restarted.controller.deps.alert = async data => { attempts.push(data); throw new Error('fixture push failure'); };
    await restarted.tick(7); await restarted.tick(8);
    assert.equal(attempts.length, 3);
  });

  // PREP-07 ①: 방이 하나도 연결돼 있지 않으면 입실 준비는 꺼져 있다(겨울엔 켜지 않는다, DEC-19).
  // 시작 기록·실패 기록·알림·기기 호출이 하나도 없다. 방이 있는데 잘못 적힌 설정은 켠 것으로 보고 실패를 알린다.
  test('preparation stays off when no room is configured; a wrong room mapping still fails loudly', async () => {
    for (const optimization of [undefined, null, {}, { rooms: [] }, { operatorNotifyService: 'notify.mobile_app_operator' }]) {
      const f = fixture();
      const cfg = config();
      if (optimization === undefined) delete cfg.optimization; else cfg.optimization = optimization;
      f.cfg = cfg;
      await f.tick(); await f.tick(1);
      // 꺼진 준비는 "준비 전에 손님이 왔다"(optimization_skipped)도 남기지 않는다 — 준비할 일이 없었다
      await f.controller.onLifecycleEvent('check_in_detected', { config: cfg, now: start + 60 * MIN });
      const label = JSON.stringify(optimization);
      assert.deepEqual(f.events, [], label);
      assert.deepEqual(f.alerts, [], label);
      assert.deepEqual(f.calls, [], label);
      assert.equal(f.controller.snapshot().run, null, label);
    }
    const wrong = fixture();
    wrong.cfg.optimization.rooms = [{ id: 'living' }];
    await wrong.tick();
    assertFailure(wrong, 'room_sensor_mapping_missing_or_invalid');
    assert.equal(wrong.alerts.length, 1);
  });

  test('a device already on is stopped if preflight discovers a broken critical sensor', async () => {
    const f = fixture();
    f.put(room.climateEntity, 'heat', { hvac_modes: ['off', 'heat'] });
    delete f.states[room.temperatureEntity];
    await f.tick();
    assertFailure(f, 'living:temperature_unavailable_or_stale');
    assert.deepEqual(f.calls, [stopLiving]);
    assert.equal(f.states['climate.living'].state, 'off');
  });

  test('no environmental improvement and maximum runtime both have independent safety stops', async () => {
    for (const minutes of [20, 120]) {
      const f = fixture(); await f.tick();
      await f.tick(minutes, 29, 48);
      assertFailure(f, minutes === 20 ? 'environment_not_improving' : 'maximum_runtime_exceeded');
      assert.deepEqual(f.calls, [cooling, stopLiving]);
    }
  });

  test('clock moving backwards stops the run rather than extending its runtime', async () => {
    const f = fixture(); await f.tick(); await f.tick(-1, 29);
    assertFailure(f, 'clock_moved_backwards');
    assert.deepEqual(f.calls, [cooling, stopLiving]);
  });

  test('late cleaning can still start preparation for an unarrived guest during the booked stay', async () => {
    const f = fixture();
    f.cfg.reservation.checkIn = new Date(start - MIN).toISOString();
    f.cfg.reservation.checkOut = new Date(start + 24 * 60 * MIN).toISOString();
    await f.tick();
    assert.equal(f.controller.snapshot().run.status, 'PREPARING');
    assert.equal(f.controller.snapshot().run.checkIn, start - MIN);
    assert.deepEqual(f.calls, [cooling]);
  });

  test('reservation rescheduling stops the old run and reevaluates a later preparation window', async () => {
    const f = fixture(); await f.tick();
    f.cfg.reservation.checkIn = new Date(start + 5 * 60 * MIN).toISOString();
    await f.tick(1);
    assert.equal(f.controller.snapshot().run.status, 'CANCELLED');
    assertEvent(f.events.at(-1), 'optimization_cancelled', 'CANCELLED', 'reservation_rescheduled');
    assert.deepEqual(f.calls, [cooling, stopLiving]);
  });

  test('SIMULATED property input never activates physical equipment', async () => {
    const f = fixture(); f.cfg.dataOrigin = 'SIMULATED'; await f.tick();
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.saved, []);
    assert.deepEqual(f.alerts, []);
    assert.equal(f.controller.snapshot().run, null);
  });

  test('normal shutdown stops active equipment before the process exits', async () => {
    const f = fixture(); await f.tick(); await f.controller.shutdown();
    assertFailure(f, 'watcher_stopped_during_preparation');
    assert.deepEqual(f.calls, [cooling, stopLiving]);
  });

  test('the current UI uses only the matching real measured run, never another reservation or simulated property', () => {
    const cfg = config(), property = { reservation: cfg.reservation, dataOrigin: 'REAL' };
    const actual = { mainStatus: 'PRE_STAY_READY', subStatus: 'OPTIMIZATION_FAILED' };
    assert.equal(preparationReservationKey(cfg), bookingKey);
    const prep = { run: { reservationKey: bookingKey } };
    assert.deepEqual(measuredPreparationState(property, cfg.areaName, prep, actual), actual);
    assert.equal(measuredPreparationState(property, 'other-property', prep, actual), null);
    assert.equal(measuredPreparationState({ ...property, dataOrigin: 'SIMULATED' }, cfg.areaName, prep, actual), null);
    assert.equal(measuredPreparationState({ ...property, reservation: { ...cfg.reservation, uid: 'other-booking' } }, cfg.areaName, prep, actual), null);
  });

  test('another property climate device must never receive even a shutdown command during failed preflight', async () => {
    const f = fixture();
    f.controller.deps.getAllowedEntities = async () => [room.temperatureEntity, room.humidityEntity];
    await f.tick();
    assertFailure(f, 'environment_mapping_outside_property');
    assert.equal(f.calls.length, 0, 'foreign equipment must not be started or stopped');
  });

  test('new guest arrival cannot erase an older unconfirmed safety shutdown', async () => {
    const f = fixture(); await f.tick();
    f.put(room.climateEntity, 'cool'); f.put(room.temperatureEntity, 'unavailable');
    f.controller.deps.callService = async () => { throw new Error('fixture stop failed'); };
    await f.tick(1);
    f.cfg.reservation.uid = 'new-booking';
    await f.controller.onLifecycleEvent('check_in_detected', { config: f.cfg, now: start + 2 * MIN });
    assertFailure(f, 'living:temperature_unavailable_or_stale:shutdown_unconfirmed');
    assert.deepEqual(f.controller.snapshot().run.pendingOff, ['climate.living']);
    assert.equal(f.controller.snapshot().run.reservationKey, bookingKey);
  });

  test('verified AC dry mode may reduce humidity but cannot keep cooling below the temperature band', async () => {
    const f = fixture({ temperature: 25, humidity: 75 });
    f.states[room.climateEntity].attributes.hvac_modes.push('dry');
    await f.tick();
    const dry = { domain: 'climate', service: 'set_hvac_mode', data: { entity_id: 'climate.living', hvac_mode: 'dry' } };
    assert.deepEqual(f.calls, [dry]);
    f.put(room.temperatureEntity, 24.2, { unit_of_measurement: '°C' });
    await f.tick(1);
    assertFailure(f, 'living:dehumidifier_unavailable');
    assert.deepEqual(f.calls, [dry, stopLiving]);
  });

  test('a cancelled booking is excluded even if preparation had finished before its guests arrived', async () => {
    const f = fixture({ temperature: 25 });
    for (let minute = 0; minute <= 5; minute++) await f.tick(minute, 25);
    assert.equal(f.controller.snapshot().run.status, 'COMPLETED');
    f.cfg.reservation = null; await f.tick(6);
    assert.equal(f.controller.snapshot().run.status, 'CANCELLED');
    assertEvent(f.events.at(-1), 'optimization_cancelled', 'CANCELLED', 'reservation_cancelled');
    assert.deepEqual(f.calls, []);
  });

  test('failed persistent state storage prevents environmental start and alerts instead of losing safety state', async () => {
    const f = fixture(); f.controller.deps.save = () => false;
    await f.tick();
    assertFailure(f, 'state_persistence_failed');
    assert.deepEqual(f.calls, [stopLiving]);
    assert.equal(f.alerts.length, 1);
    assertOperatorAlert(f.alerts[0], 'state_persistence_failed');
  });

  test('small fluctuations do not rapidly restart a stopped climate device', async () => {
    const f = fixture(); await f.tick(0, 29); await f.tick(1, 25);
    assert.deepEqual(f.calls, [cooling, stopLiving]);
    await f.tick(2, 27);
    assert.deepEqual(f.calls, [cooling, stopLiving]);
    await f.tick(6, 27);
    assert.deepEqual(f.calls, [cooling, stopLiving, cooling]);
  });

  test('IR power toggle is inferred on from living-room temperature, then toggled once to stop before completion', async () => {
    const toggleRoom = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity',
      coolingToggleEntity: 'scene.ac_power_toggle', coolingFeedback: { observationMs: 5 * MIN, minimumDropC: 0.3 } };
    const f = fixture({ rooms: [toggleRoom] });
    await f.tick(0, 29);
    await f.tick(5, 29);
    assert.deepEqual(f.calls, [toggleLiving], 'no cooling trend starts one toggle probe');
    assert.equal(f.controller.snapshot().run.status, 'PREPARING');
    await f.tick(10, 28.5);
    await f.tick(11, 25);
    assert.deepEqual(f.calls, [toggleLiving, toggleLiving], 'confirmed-on AC gets one stop toggle');
    for (let minute = 12; minute <= 16; minute++) await f.tick(minute, 25);
    assert.equal(f.controller.snapshot().run.status, 'COMPLETED');
    assert.equal(f.events.filter(e => e.type === 'optimization_finished').length, 1);
    assertEvent(f.events.at(-1), 'optimization_finished', 'COMPLETED');
    assert.deepEqual(f.calls, [toggleLiving, toggleLiving]);
  });

  test('a toggle that stops an existing cooling trend is restored once and confirmed by a new drop', async () => {
    const toggleRoom = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity',
      coolingToggleEntity: 'scene.ac_power_toggle', coolingFeedback: { observationMs: 5 * MIN, minimumDropC: 0.3 } };
    const f = fixture({ rooms: [toggleRoom] });
    await f.tick(0, 29);
    await f.tick(5, 28.5);
    assert.deepEqual(f.calls, [toggleLiving], 'compare the temperature trend after the first toggle');
    await f.tick(10, 28.5);
    assert.deepEqual(f.calls, [toggleLiving, toggleLiving], 'only evidence that cooling stopped permits one recovery toggle');
    await f.tick(15, 28);
    assert.equal(f.controller.snapshot().run.status, 'PREPARING');
    await f.tick(16, 25);
    assert.deepEqual(f.calls, [toggleLiving, toggleLiving, toggleLiving], 'confirmed-on AC gets one stop toggle');
    for (let minute = 17; minute <= 21; minute++) await f.tick(minute, 25);
    assert.equal(f.controller.snapshot().run.status, 'COMPLETED');
    assertEvent(f.events.at(-1), 'optimization_finished', 'COMPLETED');
  });

  test('IR toggle with no measured cooling response fails without blind repeated toggles', async () => {
    const toggleRoom = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity',
      coolingToggleEntity: 'scene.ac_power_toggle', coolingFeedback: { observationMs: 5 * MIN, minimumDropC: 0.3 } };
    const f = fixture({ rooms: [toggleRoom] });
    await f.tick(0, 29);
    await f.tick(5, 29);
    assert.equal(f.controller.snapshot().run.status, 'PREPARING');
    await f.tick(10, 29);
    assertFailure(f, 'toggle_cooling_response_unconfirmed:shutdown_unconfirmed');
    assert.deepEqual(f.calls, [toggleLiving]);
    assert.equal(f.alerts.length, 1);
    assertOperatorAlert(f.alerts[0], 'toggle_cooling_response_unconfirmed:shutdown_unconfirmed', true);
  });

  test('IR toggle configuration is bounded and invalid settings fail before a scene command', async () => {
    const toggleRoom = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity',
      coolingToggleEntity: 'scene.ac_power_toggle', coolingFeedback: { observationMs: MIN, minimumDropC: 0.3 } };
    const f = fixture({ rooms: [toggleRoom] });
    await f.tick(0, 29);
    assertFailure(f, 'living:cooling_toggle_configuration_invalid');
    assert.deepEqual(f.calls, []);
  });

  test('restart after an IR toggle never repeats the ambiguous power command', async () => {
    const toggleRoom = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity',
      coolingToggleEntity: 'scene.ac_power_toggle', coolingFeedback: { observationMs: 5 * MIN, minimumDropC: 0.3 } };
    const first = fixture({ rooms: [toggleRoom] });
    await first.tick(0, 29); await first.tick(5, 29);
    assert.deepEqual(first.calls, [toggleLiving]);
    const restored = fixture({ rooms: [toggleRoom], restored: first.controller.snapshot() });
    await restored.tick(6, 29);
    assertFailure(restored, 'watcher_restarted_during_preparation:shutdown_unconfirmed');
    assert.deepEqual(restored.calls, []);
    assertOperatorAlert(restored.alerts[0], 'watcher_restarted_during_preparation:shutdown_unconfirmed', true);
  });

  test('continued cooling after a stop toggle is not reported as completed or toggled again', async () => {
    const toggleRoom = { id: 'living', temperatureEntity: 'sensor.living_temperature', humidityEntity: 'sensor.living_humidity',
      coolingToggleEntity: 'scene.ac_power_toggle', coolingFeedback: { observationMs: 5 * MIN, minimumDropC: 0.3 } };
    const f = fixture({ rooms: [toggleRoom] });
    await f.tick(0, 29); await f.tick(5, 29); await f.tick(10, 28.5); await f.tick(11, 25);
    assert.deepEqual(f.calls, [toggleLiving, toggleLiving]);
    await f.tick(16, 24.5);
    assertFailure(f, 'toggle_shutdown_unconfirmed:shutdown_unconfirmed');
    assert.deepEqual(f.calls, [toggleLiving, toggleLiving]);
    assertOperatorAlert(f.alerts[0], 'toggle_shutdown_unconfirmed:shutdown_unconfirmed', true);
  });
});
