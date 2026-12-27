/**
 * s196 — 담당자가 안에 있을 수 있는 동안 입실 준비는 냉난방만 한다(PREP-07 PREP-Q2, 2026-12-27 사용자 승인).
 *
 * 전: 청소가 입실 준비 시작 시각보다 늦게 끝나고(예: 끝 14:30, 준비 시작 예정 13:30, 입실 15:00) 담당자가 나가는 것을 못 봤으면,
 * 14:30에 공실이 되자마자 입실 준비가 시작해 거실·침실·욕실 조명과 환풍기를 껐다 — 담당자가 아직 안에 있을 수 있는데.
 * 게다가 준비가 시작되면(입실 준비 상태) 담당자가 나가는 것을 더는 보지 않아, 문을 잠그는 공실 기기 제어도 1시간 뒤 넘김도 없었다.
 * 후: 준비는 제때 시작해 냉난방만 하고, 조명·환풍기 끄기는 담당자가 나간 것을 본 뒤로 미룬다. 나가는 것을 보면 그때 청소 끝에
 * 못 한 공실 기기 제어(끄기·잠금)를 한다 — 냉난방은 입실 준비가 맡으니 건드리지 않는다. 끝 시각 뒤 1시간 안에 끝내 못 보면
 * 끄지 않은 채 운영자에게 넘긴다(지금과 같은 "확인 불가"). 손님이 들어오면 체류 제어가 맞춘다.
 * 같은 사실로 입실도 본다: 담당자가 아직 안에 있는 채 입실 시각이 되면(청소 끝 14:30, 입실 15:00) 누가 나가는 것을 본 뒤에 들어온
 * 사람만 손님이다 — 청소 끝이 입실과 겹치는 날(교대, s195)에만 그랬고, 2분만 일찍 끝나도 담당자를 손님으로 셀 수 있었다. 담당자가
 * 나가는 것을 이미 봤으면(조용한지 보는 중이어도) 그 뒤 들어온 사람은 바로 손님이다 — 교대일에도 같다.
 *
 * 레이어: L1 = 실제 감시기(SuspicionTracker) / L3 = 실제 Pi 워처(HA·서버 호출은 가로챔).
 */
import { TEST_DATA_DIR } from '../helpers/isolateDataDir.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SuspicionTracker } from '../../src/application/suspicionTracker.js';

// HA 중계는 불러올 때 주소를 읽는다 — 워처보다 먼저 가짜 주소를 둔다. 실제 HA로는 아무것도 나가지 않는다
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_WS_URL = 'ws://ha.test/api/websocket';
process.env.PROPOS_HA_TOKEN = 'fixture-token';
process.env.PROPOS_PI_SECRET = 'fixture-key';
process.env.PROPOS_EVENT_API_URL = 'https://events.fixture.invalid/api/events/write';

const MIN = 60_000, HOUR = 60 * MIN;
const CFG = {
  CHECKOUT_GRACE_MS: 20 * MIN, EARLY_CHECKOUT_QUIET_MS: 20 * MIN, CLEANING_SUSTAINED_MS: 20 * MIN,
  CLEANING_DONE_QUIET_MS: 10 * MIN, NO_SHOW_WINDOW_MS: 60 * MIN, NOISE_QUIET_DB: 40, AC_ON: 50,
};
const iso = ms => new Date(ms).toISOString();
const CHECK_OUT = Date.parse('2026-12-28T02:00:00.000Z'); // 11:00 KST 앞 손님 퇴실
const START = CHECK_OUT + HOUR, END = START + 2.5 * HOUR;   // 12:00~14:30 청소
const CHECK_IN = END + 30 * MIN;                              // 15:00 다음 손님 입실 — 준비 시작 예정(13:30)보다 청소가 늦게 끝난다
const guestA = { uid: 'stay-a', checkIn: new Date(CHECK_OUT - 20 * HOUR), checkOut: new Date(CHECK_OUT) };
const guestB = { uid: 'stay-b', checkIn: new Date(CHECK_IN), checkOut: new Date(CHECK_IN + 20 * HOUR) };
// 입실이 늦은 날(15:50) — 끝 시각 뒤 1시간(15:30)이 입실보다 먼저 온다
const lateGuest = { uid: 'stay-b', checkIn: new Date(END + 80 * MIN), checkOut: new Date(END + 80 * MIN + 20 * HOUR) };
const plan = { jobId: 'job-today', checkoutAt: iso(CHECK_OUT), startAt: iso(START), endAt: iso(END), assigned: true };
const OCCUPIED = { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' };
const IN_PROGRESS = { mainStatus: 'CLEANING', subStatus: 'CLEANING_IN_PROGRESS' };
const VACANT = { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' };
const PREPARING = { mainStatus: 'PRE_STAY_READY', subStatus: 'OPTIMIZING' };
const none = { exit: false, exitAt: null, entry: false, entryAt: null };
const entered = { ...none, entry: true };
const exited = { ...none, exit: true };
const types = events => events.map(e => e.type);
const run = (t, { roomState, sensorResult = none, motionNow = false, now, res = guestB }) =>
  t.evaluate({ sensorResult, roomState, reservation: res, motionNow, acPower: null, noiseLevel: null, now, cfg: CFG, cleaning: plan });

/** 앞 손님 퇴실 → 12:00 청소 일정 시작 → 담당자가 들어와 일한다. leaveAt 이 있으면 그때 나가 10분 조용하다(실제 청소 끝) */
function cleaningDay({ leaveAt = null } = {}) {
  const t = new SuspicionTracker();
  run(t, { roomState: OCCUPIED, sensorResult: exited, now: CHECK_OUT, res: guestA });
  run(t, { roomState: { mainStatus: 'CLEANING', subStatus: 'CLEANING_PENDING' }, now: START });
  run(t, { roomState: IN_PROGRESS, sensorResult: entered, motionNow: true, now: START + 10 * MIN });
  run(t, { roomState: IN_PROGRESS, motionNow: true, now: START + 31 * MIN });
  if (leaveAt != null) {
    run(t, { roomState: IN_PROGRESS, sensorResult: exited, now: leaveAt });
    assert.deepEqual(types(run(t, { roomState: IN_PROGRESS, now: leaveAt + 10 * MIN })), ['cleaning_activity_finished']);
  }
  const [finished] = run(t, { roomState: IN_PROGRESS, motionNow: leaveAt == null, now: END });
  assert.equal(finished.type, 'scheduled_cleaning_finished');
  assert.equal(finished.data.vacantConfirmed, leaveAt != null);
  return t;
}

describe('L1 감시기 — 담당자가 나가기를 기다리는 동안', () => {
  test('끝 시각에 담당자가 아직 안에 있으면 "나가기를 기다리는 중" — 입실 준비가 시작돼도 계속 보고, 나가면 그때 공실 기기 제어', () => {
    const t = cleaningDay();
    assert.equal(t.awaitingCleanerExit, true, '공실(청소 끝)인데 안에서 일하던 담당자가 나가는 것을 못 봤다');
    assert.deepEqual(run(t, { roomState: PREPARING, motionNow: true, now: END + MIN }), [], '입실 준비가 시작됐다 — 담당자 감시는 이어진다');
    assert.equal(t.awaitingCleanerExit, true);
    run(t, { roomState: PREPARING, sensorResult: exited, now: END + 10 * MIN });
    assert.deepEqual(run(t, { roomState: PREPARING, now: END + 20 * MIN }).map(e => [e.type, e.timestamp, e.data.jobId]), [
      ['cleaning_activity_finished', END + 20 * MIN, 'job-today'],
      ['cleaning_vacant_confirmed', END + 20 * MIN, 'job-today'],
    ]);
    assert.equal(t.awaitingCleanerExit, false);
    assert.deepEqual(run(t, { roomState: PREPARING, now: END + HOUR, res: lateGuest }), [], '1시간이 지나도 넘길 일이 없다 — 나가는 것을 봤다');
  });

  test('입실 준비 중에도 끝 시각 뒤 1시간 안에 나가는 것을 못 보면 — 끄지 않은 채 운영자에게 넘긴다(확인 불가, 지금과 같은 기록)', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN, res: lateGuest });
    assert.deepEqual(run(t, { roomState: PREPARING, motionNow: true, now: END + 59 * MIN, res: lateGuest }), []);
    const [problem, ...rest] = run(t, { roomState: { mainStatus: 'PRE_STAY_READY', subStatus: 'OPTIMIZED' }, now: END + HOUR, res: lateGuest });
    assert.deepEqual(rest, []);
    assert.deepEqual([problem.type, problem.data.phase, problem.data.cause, problem.timestamp, problem.data.jobId],
      ['detection_unconfirmable', 'cleaning', 'exit_not_seen', END + HOUR, 'job-today']);
    assert.equal(t.awaitingCleanerExit, false, '넘긴 뒤엔 기다리지 않는다');
    run(t, { roomState: PREPARING, sensorResult: exited, now: END + HOUR + 5 * MIN, res: lateGuest });
    assert.deepEqual(run(t, { roomState: PREPARING, now: END + HOUR + 15 * MIN, res: lateGuest }), [], '넘긴 뒤엔 자동으로 하지 않는다');
  });

  test('담당자가 끝 시각 전에 나갔으면 기다릴 것이 없다 — 입실 준비는 지금처럼 조명·환풍기를 끈다', () => {
    const t = cleaningDay({ leaveAt: END - 40 * MIN });
    assert.equal(t.awaitingCleanerExit, false);
    assert.deepEqual(run(t, { roomState: PREPARING, now: END + MIN }), []);
    assert.equal(t.awaitingCleanerExit, false);
  });

  test('담당자가 들어온 것을 끝내 못 봤으면(청소 미감지로 이미 넘김) 기다리지 않는다 — 입실 준비가 시작되면 지금처럼 감시를 끝낸다', () => {
    const t = new SuspicionTracker();
    run(t, { roomState: OCCUPIED, sensorResult: exited, now: CHECK_OUT, res: guestA });
    run(t, { roomState: { mainStatus: 'CLEANING', subStatus: 'CLEANING_PENDING' }, now: START });
    assert.deepEqual(types(run(t, { roomState: IN_PROGRESS, now: END })), ['scheduled_cleaning_finished', 'cleaning_not_detected']);
    assert.equal(t.awaitingCleanerExit, false);
    assert.deepEqual(run(t, { roomState: PREPARING, now: END + MIN }), []);
    assert.equal(t.snapshot().actualCleaning, null);
    assert.deepEqual(run(t, { roomState: PREPARING, now: END + HOUR, res: lateGuest }), [], '넘길 것도 없다');
  });

  test('기다리는 중에 입실 시각이 되면(체류) 기다림을 끝낸다 — 그 뒤는 체류 제어가 맞춘다, 넘김 기록도 없다', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN });
    assert.equal(run(t, { roomState: PREPARING, motionNow: true, now: CHECK_IN })[0].type, 'scheduled_checkin_reached');
    run(t, { roomState: OCCUPIED, motionNow: true, now: CHECK_IN + MIN });
    assert.equal(t.awaitingCleanerExit, false);
    assert.deepEqual(types(run(t, { roomState: OCCUPIED, now: END + HOUR })).filter(type => type === 'detection_unconfirmable'), []);
  });

  test('입실 준비가 취소돼 공실(청소 끝)로 돌아와도 계속 기다린다 — 나가면 공실 기기 제어', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN });
    run(t, { roomState: VACANT, sensorResult: exited, now: END + 5 * MIN });
    assert.deepEqual(types(run(t, { roomState: VACANT, now: END + 15 * MIN })), ['cleaning_activity_finished', 'cleaning_vacant_confirmed']);
  });

  test('워처가 다시 켜져도 이어서 기다린다 — 저장했다 되살린 감시기', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN });
    const back = new SuspicionTracker();
    back.restore(JSON.parse(JSON.stringify(t.snapshot())));
    assert.equal(back.awaitingCleanerExit, true);
    run(back, { roomState: PREPARING, sensorResult: exited, now: END + 2 * MIN });
    assert.deepEqual(types(run(back, { roomState: PREPARING, now: END + 12 * MIN })), ['cleaning_activity_finished', 'cleaning_vacant_confirmed']);
  });
});

describe('L1 입실 — 담당자가 아직 안에 있을 수 있으면 나간 뒤에 들어온 사람만 손님', () => {
  test('청소 끝(14:30) 뒤 담당자가 안에 있는 채 입실 시각(15:00)이 되면 — 누가 나가는 것을 본 뒤에 들어온 사람만 손님', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN });
    const [checkin] = run(t, { roomState: PREPARING, motionNow: true, now: CHECK_IN });
    assert.deepEqual([checkin.type, checkin.data.entryConfirmed], ['scheduled_checkin_reached', false]);
    assert.deepEqual(run(t, { roomState: OCCUPIED, sensorResult: entered, motionNow: true, now: CHECK_IN + 10 * MIN }), [],
      '나가는 것을 보기 전에 들어온 사람은 담당자일 수 있다');
    run(t, { roomState: OCCUPIED, sensorResult: exited, now: CHECK_IN + 20 * MIN });
    assert.deepEqual(types(run(t, { roomState: OCCUPIED, sensorResult: entered, motionNow: true, now: CHECK_IN + 40 * MIN })), ['checkin_confirmed']);
  });

  test('입실 준비 중에 담당자가 드나들어도(들어옴) 일찍 온 손님으로 확정하지 않는다 — 입실 시각에 입실 미확인, 나간 뒤 들어오기를 기다린다', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN });
    assert.deepEqual(types(run(t, { roomState: PREPARING, sensorResult: entered, motionNow: true, now: END + 10 * MIN })), ['early_checkin_suspected']);
    const [checkin] = run(t, { roomState: PREPARING, motionNow: true, now: CHECK_IN });
    assert.equal(checkin.data.entryConfirmed, false);
    assert.equal(t.snapshot().checkinWatch.needsExitFirst, true);
  });

  test('담당자가 나가는 것을 이미 봤으면(조용한지 보는 중이어도) — 그 뒤 들어온 사람은 바로 손님', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN });
    run(t, { roomState: PREPARING, sensorResult: exited, now: CHECK_IN - 5 * MIN });
    const [checkin] = run(t, { roomState: PREPARING, now: CHECK_IN });
    assert.deepEqual([checkin.type, checkin.data.entryConfirmed], ['scheduled_checkin_reached', false]);
    assert.equal(t.snapshot().checkinWatch.needsExitFirst, false);
    assert.deepEqual(types(run(t, { roomState: OCCUPIED, sensorResult: entered, motionNow: true, now: CHECK_IN + 20 * MIN })), ['checkin_confirmed']);
  });

  test('나간 담당자가 바로 입실 그 판단에 다시 들어오면 — 담당자일 수 있다: 손님으로 세지 않는다', () => {
    const t = cleaningDay();
    run(t, { roomState: PREPARING, motionNow: true, now: END + MIN });
    run(t, { roomState: PREPARING, sensorResult: exited, now: CHECK_IN - 5 * MIN });
    const [checkin] = run(t, { roomState: PREPARING, sensorResult: entered, motionNow: true, now: CHECK_IN });
    assert.equal(checkin.data.entryConfirmed, false);
    assert.equal(t.snapshot().checkinWatch.needsExitFirst, true);
  });

  test('일정 없이 감지로 본 청소에서 남은 "나감"으로 다음 청소의 사람을 놓치지 않는다 — 감지할 청소가 없으면 감지를 처음부터', () => {
    const t = new SuspicionTracker();
    const PENDING = { mainStatus: 'CLEANING', subStatus: 'CLEANING_PENDING' };
    const legacy = ({ roomState, sensorResult = none, motionNow = false, now, res }) =>
      t.evaluate({ sensorResult, roomState, reservation: res, motionNow, acPower: null, noiseLevel: null, now, cfg: CFG, cleaning: null });
    // 첫 청소: 담당자가 들어와 일하다 나간 직후(조용한지 보는 중) 손님 B 입실 시각이 된다 — 나간 것을 봤으니 B는 들어오면 손님
    legacy({ roomState: OCCUPIED, sensorResult: exited, now: CHECK_OUT, res: guestA });
    legacy({ roomState: PENDING, sensorResult: entered, motionNow: true, now: START, res: guestB });
    assert.deepEqual(types(legacy({ roomState: PENDING, motionNow: true, now: START + 21 * MIN, res: guestB })), ['cleaning_started']);
    legacy({ roomState: IN_PROGRESS, sensorResult: exited, now: CHECK_IN - 5 * MIN, res: guestB });
    assert.equal(legacy({ roomState: IN_PROGRESS, now: CHECK_IN, res: guestB })[0].type, 'scheduled_checkin_reached');
    legacy({ roomState: OCCUPIED, now: CHECK_IN + HOUR, res: guestB });
    // B 퇴실 → 두 번째 청소: 누가 들어와 움직이는 중에 손님 C 입실 시각 — 안에 있는 사람은 담당자일 수 있다
    const checkOutB = guestB.checkOut.getTime();
    const guestC = { uid: 'stay-c', checkIn: new Date(checkOutB + 15 * MIN), checkOut: new Date(checkOutB + 20 * HOUR) };
    assert.equal(legacy({ roomState: OCCUPIED, sensorResult: exited, now: checkOutB, res: guestB })[0].type, 'scheduled_checkout_reached');
    legacy({ roomState: PENDING, sensorResult: entered, motionNow: true, now: checkOutB + 10 * MIN, res: guestC });
    const [checkin] = legacy({ roomState: PENDING, motionNow: true, now: checkOutB + 15 * MIN, res: guestC });
    assert.deepEqual([checkin.type, checkin.data.entryConfirmed], ['scheduled_checkin_reached', false]);
    assert.equal(t.snapshot().checkinWatch.needsExitFirst, true, '첫 청소의 "나감"은 끝난 일 — 지금 안에 있는 사람을 손님으로 세지 않는다');
  });

  test('담당자가 끝 시각 전에 나갔으면 그대로 — 입실 시각에 들어온 사람은 손님', () => {
    const t = cleaningDay({ leaveAt: END - 40 * MIN });
    run(t, { roomState: PREPARING, now: END + MIN });
    const [checkin] = run(t, { roomState: PREPARING, sensorResult: entered, motionNow: true, now: CHECK_IN });
    assert.equal(checkin.data.entryConfirmed, true);
  });
});

let sequence = 0;
async function until(predicate, label) {
  for (let n = 0; n < 200; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.ok(predicate(), `Expected watcher condition within 1s: ${label}`);
}

/**
 * 14:30에 청소 일정이 끝나 공실(청소 끝)이 된 Pi — 다음 손님 입실 40분 전. 냉난방이 필요하니(실내 29°C) 입실 준비가 곧바로 시작한다.
 * cleanerInside: 끝 시각에 담당자가 아직 안에서 움직이고 있다(나가는 것을 못 봄). 아니면 끝 시각 전에 나간 것을 봤다.
 */
async function prepWatcher({ cleanerInside, checkInAfter = 40 * MIN }) {
  const previousFetch = global.fetch, previousWs = global.WebSocket, previousDir = process.env.PROPOS_DATA_DIR, realNow = Date.now;
  const folder = mkdtempSync(join(TEST_DATA_DIR, 'prep-cleaner-exit-'));
  process.env.PROPOS_DATA_DIR = folder;
  const base = realNow();
  const end = base - MIN, checkIn = base + checkInAfter, start = end - 2.5 * HOUR, checkOut = start - HOUR;
  let time = base;
  Date.now = () => time;
  const states = {
    'binary_sensor.entrance_door': { state: 'off', attributes: { device_class: 'door', friendly_name: '현관문' } },
    'binary_sensor.entrance_motion': { state: cleanerInside ? 'on' : 'off', attributes: { device_class: 'motion', friendly_name: '현관 움직임' } },
    'sensor.living_temp': { state: '29', attributes: { device_class: 'temperature', unit_of_measurement: '°C' } },
    'sensor.living_hum': { state: '48', attributes: { device_class: 'humidity', unit_of_measurement: '%' } },
    'climate.living': { state: 'off', attributes: { hvac_modes: ['off', 'cool', 'heat'], temperature_unit: '°C' } },
    'light.entrance': { state: 'on', attributes: { brightness: 255 } }, // 청소 모드가 켜 둔 100%
    'light.living': { state: 'on', attributes: { brightness: 255 } },
    'switch.ventilation_fan': { state: 'on', attributes: {} },
    'lock.entrance': { state: 'unlocked', attributes: {} },
  };
  // 상태가 마지막으로 바뀐 시각 — 사람이 기기를 만진 흔적(입실 판단)으로 읽힌다. 바꾼 것만 그 시각으로
  const changedAt = Object.fromEntries(Object.keys(states).map(entity => [entity, base - HOUR]));
  const services = [];
  global.WebSocket = class { static OPEN = 1; readyState = 1; addEventListener() {} close() {} };
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.endsWith('/api/events/write')) return { ok: false, status: 503, json: async () => ({}) }; // 대기열에 남겨 본다
    if (!href.startsWith('http://ha.test/')) return { ok: false, status: 503, json: async () => ({}), text: async () => '' }; // 날씨·Slack — 닿지 않음
    if (href.endsWith('/api/template')) return { ok: true, text: async () => JSON.stringify(Object.keys(states)) };
    if (href.endsWith('/api/services')) return { ok: true, json: async () => [{ domain: 'notify', services: { mobile_app_operator: {} } }] };
    if (href.includes('/api/services/')) {
      services.push({ service: href.split('/api/services/')[1], body: JSON.parse(options.body ?? '{}') });
      return { ok: true, json: async () => ([]) };
    }
    const entity = href.split('/api/states/')[1];
    if (!states[entity]) return { ok: true, json: async () => [] };
    return { ok: true, json: async () => ({ entity_id: entity, ...states[entity], last_reported: iso(time),
      last_changed: iso(changedAt[entity]), last_updated: iso(changedAt[entity]) }) };
  };
  const jobData = { jobId: 'job-today', checkoutAt: iso(checkOut), startAt: iso(start), endAt: iso(end) };
  writeFileSync(join(folder, 'monitoring-state.json'), JSON.stringify({
    roomState: VACANT,
    monitor: {
      scheduledCheckoutKey: `stay-a|${iso(checkOut)}`, processedCleaningKey: 'job-today', observedAt: base,
      actualCleaning: { jobId: 'job-today', phase: cleanerInside ? 'started' : 'finished', expiresAt: end + HOUR, endMs: end, data: jobData },
    },
  }));
  writeFileSync(join(folder, 'monitoring-config.json'), JSON.stringify({
    areaName: '파주201',
    devices: { AC_MAIN: 'climate.living', LIGHT_ENTRANCE: 'light.entrance', LIGHT_LIVING: 'light.living',
      FAN_VENTILATION: 'switch.ventilation_fan', LOCK_ENTRANCE: 'lock.entrance' },
    optimization: { operatorNotifyService: 'notify.mobile_app_operator',
      rooms: [{ id: 'living', temperatureEntity: 'sensor.living_temp', humidityEntity: 'sensor.living_hum', climateEntity: 'climate.living' }] },
    reservation: { uid: 'stay-b', checkIn: iso(checkIn), checkOut: iso(checkIn + 20 * HOUR) },
    cleaning: { ...jobData, assigned: true },
  }));
  const watcher = await import(`../../server/occupancyWatcher.js?prep-cleaner-exit=${++sequence}`);
  const outbox = () => JSON.parse(readFileSync(join(folder, 'monitoring-state.json'), 'utf8')).preparationOutbox ?? [];
  return {
    watcher, services, outbox, states, base, end,
    /** 센서 값을 바꾸고 그 시각으로 한 번 판단하게 한다(워처가 HA 상태를 다시 읽는다) */
    async at(ms, sensors = {}) {
      for (const [entity, state] of Object.entries(sensors)) { states[entity] = { ...states[entity], state }; changedAt[entity] = ms; }
      time = ms;
      watcher.setMonitoringConfig({});
      await new Promise(resolve => setTimeout(resolve, 40));
    },
    deviceCalls: () => services.filter(call => /^(light|fan|switch|climate|lock)\//.test(call.service)),
    cleanup() { watcher.stopWatcher(); Date.now = realNow; global.fetch = previousFetch; global.WebSocket = previousWs; process.env.PROPOS_DATA_DIR = previousDir; },
  };
}
const offOrLock = calls => calls.filter(c => c.service.startsWith('lock/') || (c.service.endsWith('/turn_off') && !c.service.startsWith('climate/')));
const DOOR = 'binary_sensor.entrance_door', MOTION = 'binary_sensor.entrance_motion';

describe('L3 Pi 워처 — 청소가 14:30에 끝나고 입실 준비가 곧바로 시작', () => {
  test('담당자가 안에 있을 수 있으면: 냉난방만 하고 조명·환풍기는 끄지 않는다 — 나가는 것을 보면 그때 끄고 잠근다(냉난방은 그대로)', async () => {
    const f = await prepWatcher({ cleanerInside: true });
    try {
      f.watcher.startWatcher();
      await until(() => f.outbox().some(e => e.type === 'checkin_prep_time_reached'), '입실 준비 시작');
      await until(() => f.deviceCalls().some(c => c.service.startsWith('climate/') && c.service !== 'climate/turn_off'), '냉난방 시작');
      await new Promise(resolve => setTimeout(resolve, 40));
      assert.equal(f.watcher.getMonitoringState().roomState.mainStatus, 'PRE_STAY_READY');
      assert.deepEqual(offOrLock(f.deviceCalls()), [], '담당자가 안에 있을 수 있다 — 조명·환풍기를 끄지 않고 잠그지도 않는다');

      // 담당자가 나간다: 움직이다 문을 열고 닫은 뒤 조용 — 5분 뒤 나감 확인, 10분 더 조용하면 실제 청소 끝
      await f.at(f.base + MIN, { [DOOR]: 'on' });
      await f.at(f.base + 2 * MIN, { [DOOR]: 'off', [MOTION]: 'off' });
      await f.at(f.base + 8 * MIN);
      assert.deepEqual(offOrLock(f.deviceCalls()), [], '나간 뒤 조용한지 아직 보는 중');
      await f.at(f.base + 18 * MIN);
      await until(() => offOrLock(f.deviceCalls()).length === 4, '담당자 퇴장 확인 — 공실 기기 제어');
      assert.deepEqual(offOrLock(f.deviceCalls()), [
        { service: 'light/turn_off', body: { entity_id: 'light.living' } },
        { service: 'light/turn_off', body: { entity_id: 'light.entrance' } },
        { service: 'switch/turn_off', body: { entity_id: 'switch.ventilation_fan' } },
        { service: 'lock/lock', body: { entity_id: 'lock.entrance' } },
      ]);
      assert.deepEqual(f.deviceCalls().filter(c => c.service === 'climate/turn_off'), [], '냉난방은 입실 준비가 맡는다 — 공실 제어가 끄지 않는다');
      assert.equal(f.watcher.getMonitoringState().roomState.mainStatus, 'PRE_STAY_READY', '상태는 스케줄대로 입실 준비');
    } finally { f.cleanup(); }
  });

  test('담당자가 끝 시각 전에 나간 것을 봤으면: 지금처럼 입실 준비가 조명·환풍기를 끈다', async () => {
    const f = await prepWatcher({ cleanerInside: false });
    try {
      f.watcher.startWatcher();
      await until(() => f.outbox().some(e => e.type === 'checkin_prep_time_reached'), '입실 준비 시작');
      await until(() => offOrLock(f.deviceCalls()).length === 2, '준비 시작 때 끄기');
      assert.deepEqual(offOrLock(f.deviceCalls()), [
        { service: 'switch/turn_off', body: { entity_id: 'switch.ventilation_fan' } },
        { service: 'light/turn_off', body: { entity_id: 'light.living' } },
      ]);
    } finally { f.cleanup(); }
  });

  test('끝 시각 뒤 1시간 안에 나가는 것을 끝내 못 보면: 끄지 않은 채 운영자에게 넘긴다(확인 불가 기록) — 입실이 늦은 날', async () => {
    const f = await prepWatcher({ cleanerInside: true, checkInAfter: 80 * MIN });
    try {
      f.watcher.startWatcher();
      await until(() => f.outbox().some(e => e.type === 'checkin_prep_time_reached'), '입실 준비 시작');
      await f.at(f.end + HOUR + 1_000);
      await until(() => f.outbox().some(e => e.type === 'detection_unconfirmable'), '넘김 기록');
      const problem = f.outbox().find(e => e.type === 'detection_unconfirmable');
      assert.deepEqual([problem.data.phase, problem.data.cause, problem.device_time], ['cleaning', 'exit_not_seen', f.end + HOUR]);
      assert.deepEqual(offOrLock(f.deviceCalls()), [], '끝내 못 봤다 — 끄지도 잠그지도 않는다');
    } finally { f.cleanup(); }
  });
});
