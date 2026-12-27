/**
 * s195 — 같은 날 교대: 청소 끝을 버리지 않고, 입실 뒤 웰컴은 지금 기기 상태를 보고 켠다(PREP-07, 2026-12-27 사용자 결정).
 *
 * 전: 청소 일정 끝(15:00)과 다음 손님 입실(15:00)이 겹치면 Pi는 입실을 먼저 처리해 청소 중 → 체류로 가고, "청소 끝"은
 * 체류에서 갈 길이 없어 버렸다. 입실 준비는 입실 시각에야 시작해 조명을 껐다 — 담당자가 아직 안에 있을 수 있는데.
 * 후: 청소 일정 끝이 입실과 겹치거나 더 늦으면 청소 끝을 입실 1분 전으로 기록하고, 입실 시각에 입실과 함께 순서대로 처리한다
 * (기록: 청소 끝 14:59 → 입실 15:00 → 웰컴). 담당자가 나간 게 보였으면 문만 잠근다 — 끄는 제어는 바로 이어지는 웰컴과
 * 부딪힌다(껐다 켜면 냉난방이 짧게 돈다). 입실 시각이 지나 시작한 입실 준비(웰컴)는 조명을 끄지 않고, 지금 상태를 읽어
 * 맞이 밝기(체류 입실 때와 같은 밝기)로 맞춘다 — 이미 그 밝기면 보내지 않는다. 냉난방은 입실 준비가 실내 센서를 보고 맞춘다.
 * 리뷰에서 더한 것: 입실 시각이 지나서야 청소 끝을 처음 본 날(워처가 늦게 봄)도 끄지 않는다(손님이 들어와 있을 수 있다) · 담당자가
 * 나간 것을 이미 봤으면 그 뒤 들어온 사람은 손님(그 판단에 들어온 사람은 다시 들어온 담당자일 수 있어 세지 않는다) · 청소 일정이
 * 입실과 같은 판단에 와도 안에 있던 사람을 잊지 않는다 · 청소 끝만 적용하고 워처가 멈췄다 켜지면 청소 끝 뒤의 일(입실·문제 기록)을
 * 한 번 다시 낸다. 담당자가 나가는 것을 봤으면 조용한지 보는 중이어도 나간 것이다(PREP-Q2 리뷰, s196).
 *
 * 레이어: L1 = 실제 감시기(SuspicionTracker)·상태 표 / L2 = 실제 기기 실행기(가짜 HA 읽기·제어) /
 * L3 = 실제 Pi 워처(HA·서버 호출은 가로챔)로 교대일 15:00.
 */
import { TEST_DATA_DIR } from '../helpers/isolateDataDir.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SuspicionTracker } from '../../src/application/suspicionTracker.js';
import { getNextRoomState, isValidTransition } from '../../src/domain/room-state/roomStateDomain.js';
import { LATE_WELCOME_ACTIONS, STATE_DEVICE_ACTIONS } from '../../src/domain/device-control/stateActions.js';
import { CMD, DEVICE_ROLE } from '../../src/domain/device-control/deviceRoles.js';

// HA 중계는 불러올 때 주소를 읽는다 — 기기 실행기(HA 중계를 부른다)보다 먼저 가짜 주소를 둔다. 실제 HA로는 아무것도 나가지 않는다
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_WS_URL = 'ws://ha.test/api/websocket';
process.env.PROPOS_HA_TOKEN = 'fixture-token';
process.env.PROPOS_PI_SECRET = 'fixture-key';
process.env.PROPOS_EVENT_API_URL = 'https://events.fixture.invalid/api/events/write';
const { executeActionsForCurrentState } = await import('../../server/deviceActionExecutor.js');

const MIN = 60_000, HOUR = 60 * MIN;
const CFG = {
  CHECKOUT_GRACE_MS: 20 * MIN, EARLY_CHECKOUT_QUIET_MS: 20 * MIN, CLEANING_SUSTAINED_MS: 20 * MIN,
  CLEANING_DONE_QUIET_MS: 10 * MIN, NO_SHOW_WINDOW_MS: 60 * MIN, NOISE_QUIET_DB: 40, AC_ON: 50,
};
const iso = ms => new Date(ms).toISOString();
const CHECK_OUT = Date.parse('2026-12-27T02:00:00.000Z'); // 11:00 KST 앞 손님 퇴실
const START = CHECK_OUT + HOUR, END = START + 3 * HOUR;     // 12:00~15:00 청소
const guestA = { uid: 'stay-a', checkIn: new Date(CHECK_OUT - 20 * HOUR), checkOut: new Date(CHECK_OUT) };
const guestB = (checkIn = END) => ({ uid: 'stay-b', checkIn: new Date(checkIn), checkOut: new Date(checkIn + 20 * HOUR) });
const plan = (endMs = END) => ({ jobId: 'job-today', checkoutAt: iso(CHECK_OUT), startAt: iso(START), endAt: iso(endMs), assigned: true });
const OCCUPIED = { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' };
const IN_PROGRESS = { mainStatus: 'CLEANING', subStatus: 'CLEANING_IN_PROGRESS' };
const none = { exit: false, exitAt: null, entry: false, entryAt: null };
const entered = { ...none, entry: true };
const exited = { ...none, exit: true };
const types = events => events.map(e => e.type);
const run = (t, { roomState = IN_PROGRESS, sensorResult = none, motionNow = false, now, cleaning = plan(), res = guestB() }) =>
  t.evaluate({ sensorResult, roomState, reservation: res, motionNow, acPower: null, noiseLevel: null, now, cfg: CFG, cleaning });

/** 앞 손님 퇴실을 처리하고, 12시에 청소 일정이 시작돼 담당자가 들어와 일하는 중인 감시기 */
function cleaningUnderway(cleaning = plan(), res = guestB()) {
  const t = new SuspicionTracker();
  t.evaluate({ sensorResult: exited, roomState: OCCUPIED, reservation: guestA, motionNow: false, acPower: null, noiseLevel: null, now: CHECK_OUT, cfg: CFG, cleaning });
  run(t, { roomState: { mainStatus: 'CLEANING', subStatus: 'CLEANING_PENDING' }, now: START, cleaning, res });
  run(t, { sensorResult: entered, motionNow: true, now: START + 10 * MIN, cleaning, res });
  run(t, { motionNow: true, now: START + 31 * MIN, cleaning, res });
  return t;
}

// ═══ L1: 기록 순서 — 청소 끝 → 입실, 1분 차이 ═══
describe('L1 교대일 — 청소 끝을 입실 1분 전으로 남기고 입실 시각에 입실과 함께 순서대로', () => {
  test('청소 일정 끝 = 입실: 14:59엔 아무것도 없고, 15:00에 청소 끝(14:59) → 입실(15:00) — 담당자일 수 있으니 나가는 것을 본 뒤에 들어온 사람만 손님', () => {
    const t = cleaningUnderway();
    assert.deepEqual(run(t, { motionNow: true, now: END - MIN }), [], '입실 1분 전 — 아직 처리하지 않는다(그 1분 동안 빈방 판정·입실 준비가 끼지 않게)');
    const events = run(t, { motionNow: true, now: END });
    assert.deepEqual(events.map(e => [e.type, e.timestamp]), [['scheduled_cleaning_finished', END - MIN], ['scheduled_checkin_reached', END]]);
    const [finished, checkin] = events;
    assert.equal(finished.data.nextCheckIn, iso(END), '입실과 겹쳐 앞당긴 청소 끝이라는 표시 — 워처는 끄는 제어를 하지 않는다');
    assert.equal(finished.data.endAt, iso(END), '서버가 보낸 일정 시각은 그대로 남긴다');
    assert.equal(finished.data.vacantConfirmed, false);
    assert.equal(checkin.data.entryConfirmed, false, '그 순간 안에서 움직인 사람은 청소 담당자일 수 있다');
    assert.equal(t.checkinWatch.needsExitFirst, true);
    // 워처는 받은 순서대로 상태를 바꾼다: 청소 중 → 공실 → 체류
    assert.ok(isValidTransition(IN_PROGRESS, finished.type));
    const vacant = getNextRoomState(IN_PROGRESS, finished.type);
    assert.ok(isValidTransition(vacant, checkin.type));
    assert.deepEqual(getNextRoomState(vacant, checkin.type), OCCUPIED);
  });

  test('청소 일정 끝이 입실보다 늦어도(15:30) 같다 — 청소 끝은 입실 1분 전', () => {
    const cleaning = plan(END + 30 * MIN);
    const t = cleaningUnderway(cleaning);
    assert.deepEqual(run(t, { motionNow: true, now: END - MIN, cleaning }), []);
    assert.deepEqual(run(t, { motionNow: true, now: END, cleaning }).map(e => [e.type, e.timestamp]),
      [['scheduled_cleaning_finished', END - MIN], ['scheduled_checkin_reached', END]]);
  });

  test('담당자가 나간 것을 본 뒤면 청소 끝에 공실 확인을 담는다 — 워처가 문을 잠근다', () => {
    const t = cleaningUnderway();
    run(t, { sensorResult: exited, now: END - 30 * MIN });
    run(t, { now: END - 15 * MIN });
    const [finished, checkin] = run(t, { now: END });
    assert.deepEqual([finished.type, finished.data.vacantConfirmed, checkin.type], ['scheduled_cleaning_finished', true, 'scheduled_checkin_reached']);
    // 담당자가 나간 것을 이미 봤다 — 이제 들어오는 사람은 손님이다(남은 청소 중 표시 때문에 손님을 담당자로 보지 않는다)
    assert.equal(t.checkinWatch.needsExitFirst, false);
    assert.deepEqual(types(run(t, { roomState: OCCUPIED, sensorResult: entered, now: END + 2 * HOUR })), ['checkin_confirmed']);
  });

  test('담당자가 입실 몇 분 전에 나가 조용한지 보는 중에 입실 시각이 되면 — 나간 것을 본 것이다: 그 뒤 들어온 사람은 손님(공실 확인 전이라 잠그지는 않는다)', () => {
    const t = cleaningUnderway();
    run(t, { sensorResult: exited, now: END - 5 * MIN });
    const [finished, checkin] = run(t, { now: END });
    assert.deepEqual([finished.type, finished.data.vacantConfirmed], ['scheduled_cleaning_finished', false], '나간 뒤 조용한지는 아직 보는 중 — 공실 기기 제어 기준(10분 조용) 전');
    assert.deepEqual([checkin.type, checkin.data.entryConfirmed], ['scheduled_checkin_reached', false]);
    assert.equal(t.checkinWatch.needsExitFirst, false, '나가는 것은 이미 봤다 — 또 나가기를 기다리면 들어와 머무는 손님을 끝내 못 센다');
    assert.deepEqual(types(run(t, { roomState: OCCUPIED, sensorResult: entered, motionNow: true, now: END + 20 * MIN })), ['checkin_confirmed']);
  });

  test('담당자가 나갔다가 입실 그 순간에 다시 들어오면 — 담당자일 수 있다: 손님으로 세지 않고, 청소 끝에 공실 확인도 담지 않는다', () => {
    const t = cleaningUnderway();
    run(t, { sensorResult: exited, now: END - 30 * MIN });
    run(t, { now: END - 15 * MIN });
    const [finished, checkin] = run(t, { sensorResult: entered, motionNow: true, now: END });
    assert.deepEqual([finished.type, finished.data.vacantConfirmed], ['scheduled_cleaning_finished', false], '다시 들어왔다 — 문을 잠그지 않는다');
    assert.deepEqual([checkin.type, checkin.data.entryConfirmed], ['scheduled_checkin_reached', false]);
    assert.equal(t.checkinWatch.needsExitFirst, true, '누가 나가는 것을 본 뒤에 들어온 사람만 손님');
  });

  test('겹치지 않는 날도 같다 — 끝 시각 그 순간에 나갔던 담당자가 다시 들어오면 공실 확인을 담지 않는다', () => {
    const res = guestB(END + 2 * HOUR);
    const t = cleaningUnderway(plan(), res);
    run(t, { sensorResult: exited, now: END - 30 * MIN, res });
    run(t, { now: END - 15 * MIN, res });
    const [finished] = run(t, { sensorResult: entered, motionNow: true, now: END, res });
    assert.deepEqual([finished.type, finished.timestamp, finished.data.vacantConfirmed], ['scheduled_cleaning_finished', END, false]);
  });

  test('청소 일정이 입실과 같은 판단에 늦게 도착해도 — 안에서 움직이던 사람은 담당자일 수 있다', () => {
    // 일정 없이 청소 대기 중 누가 들어와 움직이는 중(청소 시작 감지 진행 중)에 입실 시각에 일정이 도착했다
    const t = new SuspicionTracker();
    t.evaluate({ sensorResult: exited, roomState: OCCUPIED, reservation: guestA, motionNow: false, acPower: null, noiseLevel: null, now: CHECK_OUT, cfg: CFG, cleaning: null });
    const PENDING = { mainStatus: 'CLEANING', subStatus: 'CLEANING_PENDING' };
    run(t, { roomState: PENDING, now: END - 50 * MIN, cleaning: null });
    run(t, { roomState: PENDING, sensorResult: entered, motionNow: true, now: END - 10 * MIN, cleaning: null });
    const events = run(t, { roomState: PENDING, motionNow: true, now: END });
    assert.deepEqual(types(events).filter(type => type.startsWith('scheduled_')),
      ['scheduled_cleaning_started', 'scheduled_cleaning_finished', 'scheduled_checkin_reached']);
    assert.equal(events.find(e => e.type === 'scheduled_checkin_reached').data.entryConfirmed, false);
    assert.equal(t.checkinWatch.needsExitFirst, true, '일정을 받으며 감지를 새로 시작해도, 그 전에 안에 사람이 있던 것을 잊지 않는다');
  });

  test('겹치지 않으면 그대로 — 청소 끝 시각에 혼자, 입실은 입실 시각에', () => {
    const res = guestB(END + 2 * HOUR);
    const t = cleaningUnderway(plan(), res);
    const [finished] = run(t, { motionNow: true, now: END, res });
    assert.deepEqual([finished.type, finished.timestamp, 'nextCheckIn' in finished.data], ['scheduled_cleaning_finished', END, false]);
    assert.deepEqual(types(run(t, { roomState: { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' }, now: END + 2 * HOUR, res }))
      .filter(type => type.startsWith('scheduled_')), ['scheduled_checkin_reached']);
  });

  test('워처가 꺼져 있다 켜져 둘 다 지났으면 시간 순서대로 — 청소 끝(14:00) → 입실(15:00), 청소 끝엔 입실이 이어진다는 표시', () => {
    const res = guestB(END + HOUR);
    const t = cleaningUnderway(plan(), res);
    const events = run(t, { now: END + HOUR + 5 * MIN, res }).filter(e => e.type.startsWith('scheduled_'));
    assert.deepEqual(events.map(e => [e.type, e.timestamp]), [['scheduled_cleaning_finished', END], ['scheduled_checkin_reached', END + HOUR]]);
    assert.equal(events[0].data.nextCheckIn, iso(END + HOUR), '입실 시각이 이미 지났다 — 손님이 들어와 있을 수 있어 워처는 끄는 제어를 하지 않는다');
  });

  test('경계: 청소 끝이 입실 딱 1분 전이면 겹침이 아니다 — 제때 보면 청소 끝(14:59) 혼자, 입실(15:00)은 다음 판단에', () => {
    const res = guestB(END + MIN);
    const t = cleaningUnderway(plan(), res);
    const [finished, ...rest] = run(t, { motionNow: true, now: END, res });
    assert.deepEqual([finished.type, finished.timestamp, 'nextCheckIn' in finished.data, rest.filter(e => e.type.startsWith('scheduled_'))],
      ['scheduled_cleaning_finished', END, false, []]);
    assert.deepEqual(types(run(t, { roomState: { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' }, now: END + MIN, res }))
      .filter(type => type.startsWith('scheduled_')), ['scheduled_checkin_reached']);
  });

  test('경계: 청소 끝(14:59)을 입실 시각이 지나서야 처음 보면 — 같은 판단에 청소 끝(14:59) → 입실(15:00), 청소 끝엔 입실이 이어진다는 표시', () => {
    const res = guestB(END + MIN);
    const t = cleaningUnderway(plan(), res);
    const events = run(t, { now: END + MIN + 10_000, res }).filter(e => e.type.startsWith('scheduled_'));
    assert.deepEqual(events.map(e => [e.type, e.timestamp]), [['scheduled_cleaning_finished', END], ['scheduled_checkin_reached', END + MIN]]);
    assert.equal(events[0].data.nextCheckIn, iso(END + MIN));
  });

  test('청소 끝만 적용되고 입실을 적용하기 전에 워처가 멈췄다 켜지면 — 같은 입실을 다시 낸다(한 번만)', () => {
    const t = cleaningUnderway();
    const [, checkin] = run(t, { motionNow: true, now: END });
    const saved = JSON.parse(JSON.stringify(t.snapshot()));
    const VACANT_DONE = { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' };

    const restarted = new SuspicionTracker();
    restarted.restore(saved);
    const again = run(restarted, { roomState: VACANT_DONE, now: END + 5_000 });
    assert.deepEqual(again.map(e => [e.type, e.timestamp]), [['scheduled_checkin_reached', END]], '청소 끝은 다시 내지 않는다');
    assert.deepEqual(again[0].data, checkin.data);
    assert.equal(restarted.checkinWatch.needsExitFirst, true, '손님 기다림도 그대로 — 담당자일 수 있는 사람은 나간 뒤에야 손님');
    assert.deepEqual(run(restarted, { roomState: OCCUPIED, now: END + 10_000 }), []);
    assert.deepEqual(run(restarted, { roomState: VACANT_DONE, now: END + 15_000 }).filter(e => e.type === 'scheduled_checkin_reached'), [], '한 번만');

    // 둘 다 적용됐으면(다음 판단에 체류) 다시 내지 않는다 — 그 뒤 운영자가 공실로 바꿔도 같은 체류를 두 번 입실로 세지 않는다
    const applied = new SuspicionTracker();
    applied.restore(saved);
    assert.deepEqual(run(applied, { roomState: OCCUPIED, now: END + 5_000 }), []);
    assert.deepEqual(run(applied, { roomState: VACANT_DONE, now: END + 2 * HOUR }).filter(e => e.type === 'scheduled_checkin_reached'), []);

    // 입실과 함께 낸 문제 기록(입실 감지 센서 꺼짐 → 확인 불가)도 함께 다시 낸다 — 운영자에게 가는 알림을 잃지 않게
    const off = cleaningUnderway();
    const offSensors = [{ entityId: 'binary_sensor.entrance_door', roleLabel: '현관문', name: '현관문' }];
    const decided = off.evaluate({ sensorResult: none, roomState: IN_PROGRESS, reservation: guestB(), motionNow: false, acPower: null, noiseLevel: null,
      now: END, cfg: CFG, cleaning: plan(), sensorsOff: offSensors, entrySensorsOff: offSensors });
    const afterFinish = decided.slice(decided.findIndex(e => e.type === 'scheduled_cleaning_finished') + 1);
    assert.deepEqual(types(afterFinish), ['scheduled_checkin_reached', 'detection_unconfirmable']);
    const offRestarted = new SuspicionTracker();
    offRestarted.restore(JSON.parse(JSON.stringify(off.snapshot())));
    const resent = offRestarted.evaluate({ sensorResult: none, roomState: VACANT_DONE, reservation: guestB(), motionNow: false, acPower: null, noiseLevel: null,
      now: END + 5_000, cfg: CFG, cleaning: plan(), sensorsOff: offSensors, entrySensorsOff: offSensors });
    assert.deepEqual(resent.slice(0, 2), afterFinish, '청소 끝 뒤에 낸 일을 그대로 다시');

    // 오래 멈췄다 켜졌으면(10분 넘게) 다시 내되, 그 기다림은 지켜보지 못한 것으로 — 자정에 미감지로 단정하지 않는다
    const late = new SuspicionTracker();
    late.restore(saved);
    assert.deepEqual(types(run(late, { roomState: VACANT_DONE, now: END + 30 * MIN })), ['scheduled_checkin_reached']);
    assert.equal(late.checkinWatch.unobserved, true);

    // 멈춘 채 그 손님의 퇴실 시각이 지나서 켜졌으면 다시 내지 않는다 — 체류 내내 워처가 꺼져 있던 날과 같다
    const over = new SuspicionTracker();
    over.restore(saved);
    const afterStay = guestB().checkOut.getTime() + HOUR;
    assert.deepEqual(run(over, { roomState: VACANT_DONE, now: afterStay }).filter(e => e.type.startsWith('scheduled_')), []);
    assert.deepEqual(run(over, { roomState: VACANT_DONE, now: afterStay + MIN }).filter(e => e.type.startsWith('scheduled_')), []);

    // 그사이 예약이 바뀌었으면(취소 등) 다시 내지 않는다
    const changed = new SuspicionTracker();
    changed.restore(saved);
    assert.deepEqual(run(changed, { roomState: VACANT_DONE, now: END + 5_000, res: { ...guestB(), uid: 'stay-c' } })
      .filter(e => e.type === 'scheduled_checkin_reached' && e.timestamp === END && e.data.reservationUid === 'stay-b'), []);
  });

  test('앞 손님 예약만 들고 있으면(서버 전달 실패) 겹침이 아니다 — 청소 끝 시각에 공실', () => {
    const t = cleaningUnderway(plan(), guestA);
    assert.deepEqual(run(t, { now: END, res: guestA }).map(e => [e.type, e.timestamp]), [['scheduled_cleaning_finished', END]]);
  });
});

// ═══ L2: 웰컴 — 지금 상태를 읽고 바꿔야 할 것만 ═══
describe('L2 늦은 웰컴 — 지금 기기 상태를 읽고 맞춘다', () => {
  test('웰컴은 입구·거실 조명을 체류 입실 때와 같은 밝기로 켜기만 한다 — 끄는 명령은 없다(담당자가 아직 안에 있을 수 있다)', () => {
    const occupiedLight = role => STATE_DEVICE_ACTIONS.OCCUPIED.find(a => a.role === role);
    assert.deepEqual(LATE_WELCOME_ACTIONS, [occupiedLight(DEVICE_ROLE.LIGHT_ENTRANCE), occupiedLight(DEVICE_ROLE.LIGHT_LIVING)]);
    assert.ok(LATE_WELCOME_ACTIONS.every(a => a.cmd.type === CMD.ON));
  });

  const devices = { LIGHT_ENTRANCE: 'light.entrance', LIGHT_LIVING: ['light.living', 'light.floor'] };
  async function welcome(states, { failRead = false } = {}) {
    const calls = [];
    const result = await executeActionsForCurrentState(LATE_WELCOME_ACTIONS, devices, {
      getStates: async ids => { if (failRead) throw new Error('HA down'); return Object.fromEntries(ids.map(id => [id, states[id]])); },
      callService: async (domain, service, data) => { calls.push([domain, service, data]); },
    });
    return { calls, result };
  }

  test('꺼져 있으면 켜고, 이미 그 밝기면 보내지 않고, 다른 밝기면(청소 모드 100%) 맞이 밝기로 맞춘다', async () => {
    const { calls, result } = await welcome({
      'light.entrance': { state: 'on', attributes: { brightness: 255 } },  // 이미 100%
      'light.living': { state: 'on', attributes: { brightness: 255 } },    // 청소 모드 100% → 80%
      'light.floor': { state: 'off', attributes: {} },
    });
    assert.deepEqual(calls, [
      ['light', 'turn_on', { entity_id: 'light.living', brightness_pct: 80 }],
      ['light', 'turn_on', { entity_id: 'light.floor', brightness_pct: 80 }],
    ]);
    assert.deepEqual(result.unchanged.map(u => u.entityId), ['light.entrance']);
  });

  test('상태를 알 수 없는 기기(꺼짐·응답 없음)는 건너뛰고, 상태를 못 읽으면 아무것도 보내지 않는다', async () => {
    const partial = await welcome({ 'light.entrance': { state: 'unavailable' }, 'light.living': { state: 'off' } });
    assert.deepEqual(partial.calls.map(c => c[2].entity_id), ['light.living'], 'light.floor 는 상태가 없다');
    assert.deepEqual(partial.result.skipped.map(s => s.entityId).sort(), ['light.entrance', 'light.floor']);
    const unread = await welcome({}, { failRead: true });
    assert.deepEqual(unread.calls, []);
    assert.equal(unread.result.skipped.length, 3);
  });
});

// ═══ L3: 실제 Pi 워처 — 교대일 15:00 ═══

let sequence = 0;
async function until(predicate, label) {
  for (let n = 0; n < 200; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.ok(predicate(), `Expected watcher condition within 1s: ${label}`);
}

/**
 * 청소 중(담당자가 들어와 일하는 중)인 Pi — 다음 손님 예약과 오늘 청소를 받아 둔 상태에서 시작한다.
 * endOffset: 청소 일정 끝 = 입실 + endOffset. lateFirstLook: 입실 시각이 지난 뒤에 처음 본다(꺼져 있다 켜짐).
 * restartAfterFinish: 같은 판단의 청소 끝만 적용하고 입실을 적용하기 전에 멈췄다 켜진 상태 파일로 시작한다.
 */
async function turnoverWatcher({ cleanerLeft, endOffset = 0, lateFirstLook = false, restartAfterFinish = false }) {
  const previousFetch = global.fetch, previousWs = global.WebSocket, previousDir = process.env.PROPOS_DATA_DIR, realNow = Date.now;
  const folder = mkdtempSync(join(TEST_DATA_DIR, 'turnover-welcome-'));
  process.env.PROPOS_DATA_DIR = folder;
  const base = realNow();
  const checkIn = base + 2 * MIN, start = checkIn - 3 * HOUR, checkOut = start - HOUR, end = checkIn + endOffset;
  let time = lateFirstLook || restartAfterFinish ? checkIn + 1_000 : base;
  Date.now = () => time;
  const states = {
    'binary_sensor.entrance_door': { state: 'off', attributes: { device_class: 'door', friendly_name: '현관문' } },
    'binary_sensor.entrance_motion': { state: 'off', attributes: { device_class: 'motion', friendly_name: '현관 움직임' } },
    'sensor.living_temp': { state: '29', attributes: { device_class: 'temperature', unit_of_measurement: '°C' } },
    'sensor.living_hum': { state: '48', attributes: { device_class: 'humidity', unit_of_measurement: '%' } },
    'climate.living': { state: 'off', attributes: { hvac_modes: ['off', 'cool', 'heat'], temperature_unit: '°C' } },
    'light.entrance': { state: 'off', attributes: { brightness: null } },
    'light.living': { state: 'on', attributes: { brightness: 255 } }, // 청소 모드가 켜 둔 100%
    'lock.entrance': { state: 'unlocked', attributes: {} },
  };
  const services = [];
  global.WebSocket = class { static OPEN = 1; readyState = 1; addEventListener() {} close() {} };
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.endsWith('/api/events/write')) return { ok: false, status: 503, json: async () => ({}) }; // 대기열에 남겨 본다
    if (!href.startsWith('http://ha.test/')) return { ok: false, status: 503, json: async () => ({}), text: async () => '' }; // 날씨 등 — 기본값으로
    if (href.endsWith('/api/template')) return { ok: true, text: async () => JSON.stringify(Object.keys(states)) };
    if (href.endsWith('/api/services')) return { ok: true, json: async () => [{ domain: 'notify', services: { mobile_app_operator: {} } }] };
    if (href.includes('/api/services/')) {
      const body = JSON.parse(options.body ?? '{}');
      services.push({ service: href.split('/api/services/')[1], body });
      return { ok: true, json: async () => ([]) };
    }
    const entity = href.split('/api/states/')[1];
    if (!states[entity]) return { ok: true, json: async () => [] };
    return { ok: true, json: async () => ({ entity_id: entity, ...states[entity], last_reported: iso(time), last_updated: iso(time) }) };
  };
  const jobData = { jobId: 'job-today', checkoutAt: iso(checkOut), startAt: iso(start), endAt: iso(end) };
  const reservation = { uid: 'stay-b', checkIn: iso(checkIn), checkOut: iso(checkIn + 20 * HOUR) };
  let roomState = IN_PROGRESS;
  let monitor = {
    scheduledCheckoutKey: `stay-a|${iso(checkOut)}`, observedAt: base, entrySinceCheckout: true,
    cleaningWatch: { jobId: 'job-today', checkoutAt: iso(checkOut), startMs: start, endMs: end, assigned: true, seen: true,
      sensorOffSeen: false, offSensors: [], unobserved: false, startedEmitted: true, data: jobData },
    actualCleaning: { jobId: 'job-today', phase: cleanerLeft ? 'finished' : 'started', expiresAt: end + HOUR, endMs: end, data: jobData },
  };
  if (restartAfterFinish) {
    // 멈추기 전의 판단: 청소 끝 → 입실을 함께 냈고, 워처는 청소 끝(공실)까지만 저장했다
    const before = new SuspicionTracker();
    before.restore(monitor);
    const decided = before.evaluate({ sensorResult: none, roomState: IN_PROGRESS, motionNow: false, acPower: null, noiseLevel: null, now: checkIn + 500, cfg: CFG,
      reservation: { uid: 'stay-b', checkIn: new Date(checkIn), checkOut: new Date(checkIn + 20 * HOUR) }, cleaning: { ...jobData, assigned: true } });
    assert.deepEqual(types(decided), ['scheduled_cleaning_finished', 'scheduled_checkin_reached']);
    monitor = before.snapshot();
    roomState = { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' };
  }
  writeFileSync(join(folder, 'monitoring-state.json'), JSON.stringify({ roomState, monitor }));
  writeFileSync(join(folder, 'monitoring-config.json'), JSON.stringify({
    areaName: '파주201',
    devices: { AC_MAIN: 'climate.living', LIGHT_ENTRANCE: 'light.entrance', LIGHT_LIVING: 'light.living', LOCK_ENTRANCE: 'lock.entrance' },
    optimization: { operatorNotifyService: 'notify.mobile_app_operator',
      rooms: [{ id: 'living', temperatureEntity: 'sensor.living_temp', humidityEntity: 'sensor.living_hum', climateEntity: 'climate.living' }] },
    reservation,
    cleaning: { ...jobData, assigned: true },
  }));
  const watcher = await import(`../../server/occupancyWatcher.js?turnover-welcome=${++sequence}`);
  const outbox = () => JSON.parse(readFileSync(join(folder, 'monitoring-state.json'), 'utf8')).preparationOutbox ?? [];
  return {
    watcher, services, outbox, checkIn,
    at(ms) { time = ms; watcher.setMonitoringConfig({}); },
    deviceCalls: () => services.filter(call => /^(light|fan|switch|climate|lock)\//.test(call.service)),
    cleanup() { watcher.stopWatcher(); Date.now = realNow; global.fetch = previousFetch; global.WebSocket = previousWs; process.env.PROPOS_DATA_DIR = previousDir; },
  };
}

function assertTurnoverRecords(f, finishAt = f.checkIn - MIN) {
  const schedule = f.outbox().filter(e => ['scheduled_cleaning_finished', 'scheduled_checkin_reached', 'checkin_prep_time_reached'].includes(e.type));
  assert.deepEqual(schedule.map(e => e.type), ['scheduled_cleaning_finished', 'scheduled_checkin_reached', 'checkin_prep_time_reached']);
  const [finished, checkin, welcome] = schedule;
  assert.equal(finished.device_time, finishAt, '청소 끝 = 입실 1분 전(겹칠 때) 또는 일정 끝');
  assert.equal(checkin.device_time, f.checkIn);
  assert.ok(welcome.device_time - finished.device_time >= MIN, '청소 끝과 웰컴은 1분 이상 차이');
  assert.deepEqual([finished.data.prevState.subStatus, finished.data.newState.mainStatus, checkin.data.newState.mainStatus],
    ['CLEANING_IN_PROGRESS', 'VACANT', 'OCCUPIED']);
}
const welcomeLights = [
  { service: 'light/turn_on', body: { entity_id: 'light.entrance', brightness_pct: 100 } },
  { service: 'light/turn_on', body: { entity_id: 'light.living', brightness_pct: 80 } },
];

describe('L3 Pi 워처 — 교대일 15:00', () => {
  test('담당자가 아직 안에 있을 수 있으면: 청소 끝 → 입실 → 웰컴, 잠그지도 끄지도 않고 조명은 지금 상태를 보고 맞이 밝기로', async () => {
    const f = await turnoverWatcher({ cleanerLeft: false });
    try {
      f.watcher.startWatcher();
      await until(() => f.watcher.getMonitoringState().roomState.subStatus === 'CLEANING_IN_PROGRESS', '청소 중으로 시작');
      f.at(f.checkIn - MIN + 1_000);
      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(f.watcher.getMonitoringState().roomState.mainStatus, 'CLEANING', '입실 1분 전엔 아직 청소 중');
      assert.deepEqual(f.deviceCalls(), []);

      f.at(f.checkIn + 1_000);
      await until(() => f.outbox().some(e => e.type === 'checkin_prep_time_reached'), '웰컴 시작');
      await until(() => f.deviceCalls().filter(c => c.service === 'light/turn_on').length === 2, '맞이 조명');
      assert.equal(f.watcher.getMonitoringState().roomState.mainStatus, 'OCCUPIED');
      assertTurnoverRecords(f);
      const calls = f.deviceCalls();
      assert.deepEqual(calls.filter(c => c.service.startsWith('light/')), welcomeLights, '조명을 끄지 않는다 — 지금 상태를 보고 켜거나 맞춘다');
      assert.deepEqual(calls.filter(c => c.service.startsWith('lock/') || c.service.endsWith('/turn_off')), [], '안에 있을 수 있으면 잠그지도 끄지도 않는다(DEC-11)');
      assert.ok(calls.some(c => c.service === 'climate/set_temperature' && c.body.entity_id === 'climate.living'), '냉난방은 입실 준비가 실내 센서를 보고 맞춘다');
    } finally { f.cleanup(); }
  });

  test('담당자가 나간 게 보였으면: 문만 잠그고(끄는 제어 없음) 이어서 웰컴', async () => {
    const f = await turnoverWatcher({ cleanerLeft: true });
    try {
      f.watcher.startWatcher();
      await until(() => f.watcher.getMonitoringState().roomState.subStatus === 'CLEANING_IN_PROGRESS', '청소 중으로 시작');
      f.at(f.checkIn + 1_000);
      await until(() => f.outbox().some(e => e.type === 'checkin_prep_time_reached'), '웰컴 시작');
      await until(() => f.deviceCalls().filter(c => c.service === 'light/turn_on').length === 2, '맞이 조명');
      assertTurnoverRecords(f);
      const calls = f.deviceCalls();
      assert.deepEqual(calls.filter(c => c.service.startsWith('lock/')), [{ service: 'lock/lock', body: { entity_id: 'lock.entrance' } }]);
      assert.ok(calls.findIndex(c => c.service === 'lock/lock') < calls.findIndex(c => c.service === 'light/turn_on'), '잠금(청소 끝) 뒤에 웰컴');
      assert.deepEqual(calls.filter(c => c.service.endsWith('/turn_off')), [], '바로 이어지는 웰컴과 부딪히는 끄기는 하지 않는다');
      assert.deepEqual(calls.filter(c => c.service.startsWith('light/')), welcomeLights);
    } finally { f.cleanup(); }
  });

  test('입실 시각이 지나서야 처음 보면(청소는 14:55에 끝남): 청소 끝(14:55) → 입실 → 웰컴 — 손님이 들어와 있을 수 있어 끄지 않고 문만 잠근다', async () => {
    const f = await turnoverWatcher({ cleanerLeft: true, endOffset: -5 * MIN, lateFirstLook: true });
    try {
      f.watcher.startWatcher();
      await until(() => f.outbox().some(e => e.type === 'checkin_prep_time_reached'), '웰컴 시작');
      await until(() => f.deviceCalls().filter(c => c.service === 'light/turn_on').length === 2, '맞이 조명');
      assertTurnoverRecords(f, f.checkIn - 5 * MIN);
      const calls = f.deviceCalls();
      assert.deepEqual(calls.filter(c => c.service.startsWith('lock/')), [{ service: 'lock/lock', body: { entity_id: 'lock.entrance' } }]);
      assert.deepEqual(calls.filter(c => c.service.endsWith('/turn_off')), [], '입실 시각이 지났다 — 손님이 안에 있을 수 있다');
      assert.deepEqual(calls.filter(c => c.service.startsWith('light/')), welcomeLights);
    } finally { f.cleanup(); }
  });

  test('청소 끝만 적용하고 멈췄다 켜지면: 입실을 다시 내 체류로 — 청소 끝은 다시 내지 않고, 웰컴으로 이어진다', async () => {
    const f = await turnoverWatcher({ cleanerLeft: false, restartAfterFinish: true });
    try {
      f.watcher.startWatcher();
      await until(() => f.outbox().some(e => e.type === 'checkin_prep_time_reached'), '웰컴 시작');
      await until(() => f.deviceCalls().filter(c => c.service === 'light/turn_on').length === 2, '맞이 조명');
      assert.equal(f.watcher.getMonitoringState().roomState.mainStatus, 'OCCUPIED');
      const records = f.outbox().filter(e => e.type.startsWith('scheduled_'));
      assert.deepEqual(records.map(e => [e.type, e.device_time]), [['scheduled_checkin_reached', f.checkIn]]);
      assert.deepEqual([records[0].data.prevState.subStatus, records[0].data.newState.mainStatus], ['CLEANING_FINISHED', 'OCCUPIED']);
      const calls = f.deviceCalls();
      assert.deepEqual(calls.filter(c => c.service.startsWith('lock/') || c.service.endsWith('/turn_off')), []);
      assert.deepEqual(calls.filter(c => c.service.startsWith('light/')), welcomeLights);
    } finally { f.cleanup(); }
  });
});
