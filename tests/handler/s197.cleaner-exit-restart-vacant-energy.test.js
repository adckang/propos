/**
 * s197 — 워처가 다시 켜져도 하던 감지를 이어 가고, 담당자가 나간 것을 확인하기 전엔 빈방 절전으로 끄지 않는다(PREP-07, 2026-12-27 사용자 지시).
 *
 * 전 ①: 문이 닫힌 것("나감" 후보), 나간 것, 나간 뒤 조용한지 세던 시각, 퇴실 시각 전에 나간 손님은 워처 메모리에만 있었다. 담당자가 나가는
 * 사이(문 닫힘 → 5분 조용 → 나감 → 10분 조용)에 워처가 다시 켜지면 그 "나감"을 잊고 아직 안에 있다고 봤다 — 조명을 켜 둔 채 1시간 뒤
 * 운영자에게 넘기고, 그 채 입실 시각이 되면 들어와 머무는 손님을 끝내 못 세 자정에 틀린 "입실 미감지"를 남길 수 있었다. 퇴실 전에 나간
 * 손님도 잊어 퇴실 시각에 틀린 "퇴실 지연"을 남길 수 있었다.
 * 후 ①: 하던 감지를 상태 파일에 저장하고(문이 열리고 닫힐 때·나감을 볼 때 바로), 10분 안에 다시 켜지면 그대로 이어 간다. 그보다 오래
 * 꺼져 있었으면 그동안의 일을 모른다(워처는 시작할 때 HA 기록을 다시 읽지 않는다) — 담당자 넘김은 "감시가 멈춰 확인할 수 없음"으로,
 * 담당자가 안에 있을 수 있던 채 맞은 입실도 자정에 "입실 미감지"가 아니라 "확인 불가"로 남긴다. 이미 본 일(나감, 퇴실 전 나간 손님)은
 * 꺼져 있던 시간과 상관없이 이어 쓴다 — 퇴실 기다림이 "퇴실 전에 나감"을 되살려 쓰는 것과 같다.
 * 전 ②: 청소 끝 시각이 지나 공실이 됐는데 담당자가 아직 안에서 일하면(청소 모드 조명이 켜짐) 30분 뒤 "빈방 에너지 낭비"가 잡혀
 * 전부 끄고 문을 잠갔다 — 나갔는지 모른 채. 상태가 공실/에너지낭비로 바뀌어 그 뒤 1시간 넘김도 없어졌다.
 * 후 ②: 담당자가 나가기를 기다리는 동안은 빈방 에너지 낭비를 보지 않는다(정비·청소 중과 같다 — 일하는 중이다). 끝내 못 봐 운영자에게
 * 넘긴 뒤에도 다음 일정(입실 준비·입실·청소·정비)까지는 보지 않는다 — 넘긴 뒤엔 자동으로 끄지 않는다(PREP-Q2). 나간 것을 확인하면
 * 그때부터 처음부터 30분을 센다.
 *
 * 레이어: L1 = 실제 감지기·감시기 묶음(OccupancyMonitor — SensorEventGenerator·SuspicionTracker·빈방 에너지 감지기) /
 *         L3 = 실제 Pi 워처를 껐다 다시 켠다(HA·서버 호출은 가로챔).
 */
import { TEST_DATA_DIR } from '../helpers/isolateDataDir.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { OccupancyMonitor } from '../../src/application/occupancyMonitor.js';
import { SensorEventGenerator } from '../../src/application/sensorEventGenerator.js';

// HA 중계는 불러올 때 주소를 읽는다 — 워처보다 먼저 가짜 주소를 둔다. 실제 HA로는 아무것도 나가지 않는다
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_WS_URL = 'ws://ha.test/api/websocket';
process.env.PROPOS_HA_TOKEN = 'fixture-token';
process.env.PROPOS_PI_SECRET = 'fixture-key';
process.env.PROPOS_EVENT_API_URL = 'https://events.fixture.invalid/api/events/write';

const MIN = 60_000, HOUR = 60 * MIN;
const iso = ms => new Date(ms).toISOString();
const CHECK_OUT = Date.parse('2026-12-28T02:00:00.000Z'); // 11:00 KST 앞 손님 퇴실
const START = CHECK_OUT + HOUR, END = START + 2.5 * HOUR;   // 12:00~14:30 청소
const KST_MIDNIGHT = Date.parse('2026-12-28T15:00:00.000Z'); // 12-29 0시(KST) — 그날 입실을 기다리는 끝
const guestA = { uid: 'stay-a', checkIn: new Date(CHECK_OUT - 20 * HOUR), checkOut: new Date(CHECK_OUT) };
const guestB = { uid: 'stay-b', checkIn: new Date(END + 30 * MIN), checkOut: new Date(END + 30 * MIN + 20 * HOUR) }; // 15:00 입실
const lateGuest = { uid: 'stay-b', checkIn: new Date(END + 6 * HOUR), checkOut: new Date(END + 26 * HOUR) };        // 20:30 입실 — 그 전엔 공실
const jobData = { jobId: 'job-today', checkoutAt: iso(CHECK_OUT), startAt: iso(START), endAt: iso(END) };
const plan = { ...jobData, assigned: true };
const OCCUPIED = { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' };
const VACANT = { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' };
const PREPARING = { mainStatus: 'PRE_STAY_READY', subStatus: 'OPTIMIZING' };
const LIGHTS_ON = ['거실 조명', '현관 조명']; // 청소 모드가 켜 둔 조명
const types = events => events.map(e => e.type);
const vacantEnergy = events => types(events).filter(type => type.startsWith('vacant_energy'));

function snap({ door = false, motion = false } = {}) {
  return {
    acMode: null, acPower: null, acTemp: null, acHumidity: null, smokeDetected: false,
    outdoorTemp: null, outdoorHumidity: null, indoorTemps: [], indoorHumidities: [],
    doorOpen: door, motionDetected: motion, noiseLevel: null, presenceEvidence: null,
  };
}
/** 실제 감지기·감시기 묶음에 한 번 판단하게 한다(워처가 30초마다·센서가 바뀔 때 하는 일) */
const tick = (m, now, { door = false, motion = false, room = VACANT, res = lateGuest, sources = null } = {}) =>
  m.process({ snap: snap({ door, motion }), roomState: room, reservation: res, now, cleaning: plan, vacantEnergySources: sources });
/** 워처를 다시 켠 것처럼 — 저장한 판정 상태(JSON)로 새 묶음을 되살린다 */
function restart(m) {
  const back = new OccupancyMonitor();
  back.restore(JSON.parse(JSON.stringify(m.snapshot())));
  return back;
}
/** 14:30 청소 일정이 끝나 공실이 된 Pi. phase 'started' = 담당자가 들어와 일하는 것을 봤고 아직 나가는 것을 못 봤다 */
function afterCleaningEnd({ phase = 'started' } = {}) {
  const m = new OccupancyMonitor();
  m.restore({
    scheduledCheckoutKey: `stay-a|${iso(CHECK_OUT)}`, processedCleaningKey: 'job-today', observedAt: END,
    actualCleaning: { jobId: 'job-today', phase, expiresAt: END + HOUR, endMs: END, data: jobData },
  });
  return m;
}
/** 담당자가 움직이다(at) 문을 열고(at+1분) 닫고 나간다(at+2분) — 문이 닫힌 뒤 5분 조용하면 "나감", 그 뒤 10분 더 조용하면 실제 청소 끝 */
function leave(m, at, opts = {}) {
  tick(m, at, { ...opts, motion: true });
  tick(m, at + MIN, { ...opts, door: true, motion: true });
  return tick(m, at + 2 * MIN, opts);
}

describe('L1 감지기 — 하던 감지를 저장했다 되살린다', () => {
  test('문이 닫힌 뒤 "나감"을 확인하기 전에 되살려도 — 5분 조용하면 나감', () => {
    const cfg = { EXIT_LOOKBACK_MS: 10 * MIN, EXIT_NO_MOTION_MS: 5 * MIN, ENTRY_SUSTAINED_MS: 3 * MIN };
    const g = new SensorEventGenerator();
    g.update({ doorOpen: false, motionDetected: true }, 0, cfg);
    g.update({ doorOpen: true, motionDetected: true }, MIN, cfg);
    g.update({ doorOpen: false, motionDetected: false }, 2 * MIN, cfg);
    const back = new SensorEventGenerator();
    back.restore(JSON.parse(JSON.stringify(g.snapshot())));
    assert.equal(back.update({ doorOpen: false, motionDetected: false }, 4 * MIN, cfg).exit, false);
    assert.equal(back.update({ doorOpen: false, motionDetected: false }, 7 * MIN, cfg).exit, true);
    const fresh = new SensorEventGenerator();
    assert.equal(fresh.update({ doorOpen: false, motionDetected: false }, 7 * MIN, cfg).exit, false, '되살리지 않으면 문이 닫힌 것을 모른다');
  });

  test('깨진 저장 값은 버린다 — 감시가 멈추지 않는다', () => {
    const g = new SensorEventGenerator();
    g.restore({ prevDoorOpen: 'yes', exitPendingAt: 'later', lastMotionAt: Number.NaN });
    g.restore(null);
    assert.deepEqual(g.snapshot(), new SensorEventGenerator().snapshot());
  });
});

describe('L1 워처 재시작 — 담당자가 나가는 사이에 다시 켜져도 이어 간다', () => {
  test('문이 닫힌 직후(나감 확인 전) 1분 만에 다시 켜짐 — 나감을 이어 보고, 조용하면 공실 기기 제어', () => {
    const m = afterCleaningEnd();
    leave(m, END + MIN);
    const back = restart(m);
    assert.deepEqual(tick(back, END + 4 * MIN), []);
    assert.deepEqual(tick(back, END + 9 * MIN), [], '나감 확인 — 아직 조용한지 보는 중');
    assert.deepEqual(types(tick(back, END + 19 * MIN)), ['cleaning_activity_finished', 'cleaning_vacant_confirmed']);
  });

  test('나감을 본 뒤(조용한지 보는 중) 다시 켜짐 — 세던 조용함을 이어 간다', () => {
    const m = afterCleaningEnd();
    leave(m, END + MIN);
    assert.deepEqual(tick(m, END + 9 * MIN), [], '나감 확인');
    const back = restart(m);
    assert.deepEqual(tick(back, END + 10 * MIN), []);
    assert.deepEqual(types(tick(back, END + 19 * MIN)), ['cleaning_activity_finished', 'cleaning_vacant_confirmed']);
  });

  test('10분 넘게 꺼져 있었으면 그동안의 일을 모른다 — 끄지 않은 채, 1시간 뒤 "감시가 멈춰 확인할 수 없음"으로 운영자에게', () => {
    const m = afterCleaningEnd();
    leave(m, END + MIN);
    const back = restart(m);
    assert.deepEqual(tick(back, END + 40 * MIN), []);
    assert.deepEqual(tick(back, END + 50 * MIN), [], '문이 닫힌 것을 이어 쓰지 않는다 — 꺼져 있던 사이 다시 들어왔을 수 있다');
    const [problem, ...rest] = tick(back, END + HOUR);
    assert.deepEqual(rest, []);
    assert.deepEqual([problem.type, problem.data.phase, problem.data.cause, problem.timestamp],
      ['detection_unconfirmable', 'cleaning', 'not_observed', END + HOUR]);
  });

  test('나감을 본 뒤라도 10분 넘게 꺼져 있었으면 — 다시 들어왔을 수 있다: 끄고 잠그지 않고 감시 멈춤으로 넘긴다', () => {
    const m = afterCleaningEnd();
    leave(m, END + MIN);
    tick(m, END + 9 * MIN); // 나감 확인 — 조용한지 보는 중에 꺼진다
    const back = restart(m);
    assert.deepEqual(tick(back, END + 30 * MIN), []);
    assert.deepEqual(tick(back, END + 45 * MIN), []);
    assert.deepEqual(tick(back, END + HOUR).map(e => [e.type, e.data.cause]), [['detection_unconfirmable', 'not_observed']]);
  });

  test('일정 없이 감지로 보는 청소도 — 오래 꺼져 있던 뒤 남은 "나감"으로 청소 끝(끄기·잠금)을 내지 않는다, 짧으면 이어 간다', () => {
    const IN_PROGRESS = { mainStatus: 'CLEANING', subStatus: 'CLEANING_IN_PROGRESS' };
    const legacyTick = (m, now, opts = {}) => m.process({ snap: snap(opts), roomState: IN_PROGRESS, reservation: lateGuest, now, cleaning: null });
    const exitedLegacy = () => {
      const m = new OccupancyMonitor();
      legacyTick(m, START, { motion: true });
      legacyTick(m, START + MIN, { door: true, motion: true });
      legacyTick(m, START + 2 * MIN);
      assert.deepEqual(legacyTick(m, START + 8 * MIN), [], '나감 확인 — 조용한지 보는 중');
      return m;
    };
    assert.deepEqual(types(legacyTick(restart(exitedLegacy()), START + 9 * MIN)), [], '1분 만에 다시 켜짐');
    const short = restart(exitedLegacy());
    legacyTick(short, START + 9 * MIN);
    assert.deepEqual(types(legacyTick(short, START + 18 * MIN)), ['cleaning_finished']);
    const long = restart(exitedLegacy());
    assert.deepEqual(types(legacyTick(long, START + 30 * MIN)), [], '오래 꺼져 있었다 — 남은 나감을 쓰지 않는다');
    assert.deepEqual(types(legacyTick(long, START + 50 * MIN)), []);
  });

  test('되살린 "퇴실 전에 나감"이 지금 체류보다 앞선 것이면 쓰지 않는다', () => {
    const m = new OccupancyMonitor();
    m.restore({ observedAt: CHECK_OUT - 25 * HOUR, checkoutSuspectedAt: guestA.checkIn.getTime() - HOUR });
    const [checkout] = tick(m, CHECK_OUT, { room: OCCUPIED, res: guestA });
    assert.deepEqual([checkout.type, checkout.data.exitConfirmed], ['scheduled_checkout_reached', false]);
  });

  test('오래 꺼져 있었던 채 입실 시각이 되면 — 손님을 끝내 못 세도 자정에 "입실 미감지"가 아니라 "확인 불가"', () => {
    const m = afterCleaningEnd();
    tick(m, END + MIN, { motion: true, res: guestB });
    const back = restart(m);
    tick(back, END + 25 * MIN, { res: guestB }); // 24분 만에 다시 켜짐
    const [checkin] = tick(back, END + 30 * MIN, { res: guestB });
    assert.deepEqual([checkin.type, checkin.data.entryConfirmed], ['scheduled_checkin_reached', false]);
    const atMidnight = tick(back, KST_MIDNIGHT, { room: OCCUPIED, res: guestB }).filter(e => e.data?.phase === 'checkin' || e.type === 'checkin_not_detected');
    assert.deepEqual(atMidnight.map(e => [e.type, e.data.cause]), [['detection_unconfirmable', 'not_observed']]);
  });

  test('조금 꺼졌다 켜졌으면 지금과 같다 — 담당자가 안에 있던 채 맞은 입실은 자정에 "입실 미감지"', () => {
    const m = afterCleaningEnd();
    tick(m, END + MIN, { motion: true, res: guestB });
    const back = restart(m);
    tick(back, END + 3 * MIN, { motion: true, res: guestB });
    tick(back, END + 30 * MIN, { motion: true, res: guestB });
    assert.deepEqual(types(tick(back, KST_MIDNIGHT, { room: OCCUPIED, res: guestB })).filter(type => /checkin|unconfirmable/.test(type)), ['checkin_not_detected']);
  });

  test('퇴실 시각 전에 나간 손님 — 그 사이 워처가 다시 켜져도(오래 꺼져 있었어도) 퇴실 시각에 퇴실 확인, 틀린 "퇴실 지연" 없음', () => {
    const m = new OccupancyMonitor();
    leave(m, CHECK_OUT - 62 * MIN, { room: OCCUPIED, res: guestA });
    tick(m, CHECK_OUT - 55 * MIN, { room: OCCUPIED, res: guestA }); // 나감 확인 — 퇴실 시각 전에 나갔다
    const back = restart(m);
    tick(back, CHECK_OUT - 30 * MIN, { room: OCCUPIED, res: guestA });
    const [checkout] = tick(back, CHECK_OUT, { room: OCCUPIED, res: guestA });
    assert.deepEqual([checkout.type, checkout.data.exitConfirmed], ['scheduled_checkout_reached', true]);
    const later = tick(back, CHECK_OUT + 21 * MIN, { room: { mainStatus: 'CLEANING', subStatus: 'CLEANING_PENDING' }, res: guestA });
    assert.deepEqual(types(later).filter(type => /checkout|unconfirmable/.test(type)), []);
  });
});

describe('L1 빈방 에너지 — 담당자가 나간 것을 확인하기 전엔 보지 않는다', () => {
  test('끝 시각 뒤 담당자가 30분 넘게 일해도(조명 켜짐) 빈방 에너지 낭비가 아니다 — 나간 것을 확인하면 그때부터 30분을 센다', () => {
    const m = afterCleaningEnd();
    for (let at = END + MIN; at <= END + 35 * MIN; at += 2 * MIN) {
      assert.deepEqual(vacantEnergy(tick(m, at, { motion: true, sources: LIGHTS_ON })), [], `끝 + ${(at - END) / MIN}분 — 담당자가 일하는 중`);
    }
    leave(m, END + 36 * MIN, { sources: LIGHTS_ON });
    tick(m, END + 44 * MIN, { sources: LIGHTS_ON });
    assert.deepEqual(types(tick(m, END + 54 * MIN, { sources: LIGHTS_ON })), ['cleaning_activity_finished', 'cleaning_vacant_confirmed']);
    assert.deepEqual(vacantEnergy(tick(m, END + 80 * MIN, { sources: LIGHTS_ON })), [], '나간 뒤 아직 30분이 안 됐다');
    const [waste] = tick(m, END + 85 * MIN, { sources: LIGHTS_ON });
    assert.deepEqual([waste.type, waste.timestamp], ['vacant_energy_waste_detected', END + 84 * MIN]);
  });

  test('담당자가 끝 시각 뒤에 늦게 와 일하면 — 오기 전에 세던 빈방 시간은 버린다: 나간 뒤 처음부터 30분', () => {
    const m = afterCleaningEnd({ phase: 'waiting' }); // 끝 시각까지 담당자가 오지 않았다
    tick(m, END + MIN, { sources: LIGHTS_ON });           // 빈방 — 30분을 세기 시작한다
    tick(m, END + 2 * MIN, { door: true, sources: LIGHTS_ON });
    for (let at = END + 3 * MIN; at < END + 27 * MIN; at += 2 * MIN) tick(m, at, { motion: true, sources: LIGHTS_ON });
    assert.deepEqual(types(tick(m, END + 27 * MIN, { motion: true, sources: LIGHTS_ON })), ['cleaning_activity_started'], '늦게 온 담당자가 일한다');
    for (let at = END + 29 * MIN; at < END + 40 * MIN; at += 2 * MIN) {
      assert.deepEqual(vacantEnergy(tick(m, at, { motion: true, sources: LIGHTS_ON })), [], `끝 + ${(at - END) / MIN}분 — 담당자가 일하는 중`);
    }
    leave(m, END + 40 * MIN, { sources: LIGHTS_ON });
    tick(m, END + 48 * MIN, { sources: LIGHTS_ON });
    assert.deepEqual(types(tick(m, END + 58 * MIN, { sources: LIGHTS_ON })), ['cleaning_activity_finished', 'cleaning_vacant_confirmed'],
      '오기 전 26분을 이어 세면 나가자마자 낭비로 잡힌다');
    assert.deepEqual(vacantEnergy(tick(m, END + 87 * MIN, { sources: LIGHTS_ON })), []);
    assert.deepEqual(vacantEnergy(tick(m, END + 89 * MIN, { sources: LIGHTS_ON })), ['vacant_energy_waste_detected']);
  });

  test('끝내 못 봐 운영자에게 넘긴 뒤에도 — 다음 일정까지 빈방 에너지 낭비로 끄지 않는다(넘긴 뒤엔 자동으로 하지 않는다)', () => {
    const m = afterCleaningEnd();
    for (let at = END + MIN; at < END + HOUR; at += 5 * MIN) {
      assert.deepEqual(vacantEnergy(tick(m, at, { motion: true, sources: LIGHTS_ON })), [], `끝 + ${(at - END) / MIN}분 — 담당자가 일하는 중`);
    }
    const [problem] = tick(m, END + HOUR, { sources: LIGHTS_ON });
    assert.deepEqual([problem.type, problem.data.cause], ['detection_unconfirmable', 'exit_not_seen']);
    for (let at = END + HOUR + 10 * MIN; at <= END + 4 * HOUR; at += 10 * MIN) {
      assert.deepEqual(vacantEnergy(tick(m, at, { sources: LIGHTS_ON })), [], `끝 + ${(at - END) / MIN}분`);
    }
    // 입실 준비가 시작됐다 취소돼 공실로 돌아와도 그대로 — 그 방을 빈방으로 확인한 적이 없다
    tick(m, END + 4 * HOUR + 5 * MIN, { room: PREPARING, sources: LIGHTS_ON });
    assert.deepEqual(vacantEnergy(tick(m, END + 5 * HOUR, { sources: LIGHTS_ON })), []);
  });

  test('다음 일정(체류)이 지나면 다시 보통 공실 규칙 — 30분 켜져 있으면 빈방 에너지 낭비', () => {
    const m = afterCleaningEnd();
    for (let at = END + MIN; at < END + HOUR; at += 5 * MIN) tick(m, at, { motion: true, sources: LIGHTS_ON });
    tick(m, END + HOUR, { sources: LIGHTS_ON });
    tick(m, END + 2 * HOUR, { room: OCCUPIED, res: null, sources: LIGHTS_ON });
    const later = END + 30 * HOUR;
    tick(m, later, { res: null, sources: LIGHTS_ON });
    assert.deepEqual(types(tick(m, later + 31 * MIN, { res: null, sources: LIGHTS_ON })), ['vacant_energy_waste_detected']);
  });

  test('담당자가 끝 시각 전에 나갔으면 그대로 — 공실에서 30분 켜져 있으면 빈방 에너지 낭비', () => {
    const m = afterCleaningEnd({ phase: 'finished' });
    tick(m, END + MIN, { sources: LIGHTS_ON });
    assert.deepEqual(types(tick(m, END + 31 * MIN, { sources: LIGHTS_ON })), ['vacant_energy_waste_detected']);
  });
});

let sequence = 0;
async function until(predicate, label) {
  for (let n = 0; n < 200; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.ok(predicate(), `Expected watcher condition within 1s: ${label}`);
}

/**
 * 14:30에 청소 일정이 끝나 공실(청소 끝)이 된 Pi — 담당자가 아직 안에서 움직이고 청소 모드 조명이 켜져 있다. 다음 손님은 저녁이라
 * 입실 준비가 시작하지 않는다. restart() = 워처를 멈추고(저장하지 않는다) 새로 불러 다시 켠다 — 상태 파일만 이어진다.
 */
async function cleanerWatcher() {
  const previousFetch = global.fetch, previousWs = global.WebSocket, previousDir = process.env.PROPOS_DATA_DIR, realNow = Date.now;
  const folder = mkdtempSync(join(TEST_DATA_DIR, 'cleaner-exit-restart-'));
  process.env.PROPOS_DATA_DIR = folder;
  const base = realNow();
  const end = base - MIN, checkIn = base + 6 * HOUR, start = end - 2.5 * HOUR, checkOut = start - HOUR;
  let time = base;
  Date.now = () => time;
  const states = {
    'binary_sensor.entrance_door': { state: 'off', attributes: { device_class: 'door', friendly_name: '현관문' } },
    'binary_sensor.entrance_motion': { state: 'on', attributes: { device_class: 'motion', friendly_name: '현관 움직임' } },
    'light.entrance': { state: 'on', attributes: { brightness: 255, friendly_name: '현관 조명' } }, // 청소 모드가 켜 둔 100%
    'light.living': { state: 'on', attributes: { brightness: 255, friendly_name: '거실 조명' } },
    'lock.entrance': { state: 'unlocked', attributes: {} },
  };
  // 상태가 마지막으로 바뀐 시각 — 사람이 기기를 만진 흔적(입실 판단)으로 읽힌다. 바꾼 것만 그 시각으로
  const changedAt = Object.fromEntries(Object.keys(states).map(entity => [entity, base - HOUR]));
  const services = [];
  global.WebSocket = class { static OPEN = 1; readyState = 1; addEventListener() {} close() {} };
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.endsWith('/api/events/write')) return { ok: false, status: 503, json: async () => ({}) }; // 대기열에 남겨 본다
    if (!href.startsWith('http://ha.test/')) return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
    if (href.endsWith('/api/template')) return { ok: true, text: async () => JSON.stringify(Object.keys(states)) };
    if (href.endsWith('/api/services')) return { ok: true, json: async () => [] };
    if (href.includes('/api/services/')) {
      services.push({ service: href.split('/api/services/')[1], body: JSON.parse(options.body ?? '{}') });
      return { ok: true, json: async () => ([]) };
    }
    const entity = href.split('/api/states/')[1];
    if (!states[entity]) return { ok: true, json: async () => [] };
    return { ok: true, json: async () => ({ entity_id: entity, ...states[entity], last_reported: iso(time),
      last_changed: iso(changedAt[entity]), last_updated: iso(changedAt[entity]) }) };
  };
  const job = { jobId: 'job-today', checkoutAt: iso(checkOut), startAt: iso(start), endAt: iso(end) };
  writeFileSync(join(folder, 'monitoring-state.json'), JSON.stringify({
    roomState: VACANT,
    monitor: {
      scheduledCheckoutKey: `stay-a|${iso(checkOut)}`, processedCleaningKey: 'job-today', observedAt: base,
      actualCleaning: { jobId: 'job-today', phase: 'started', expiresAt: end + HOUR, endMs: end, data: job },
    },
  }));
  writeFileSync(join(folder, 'monitoring-config.json'), JSON.stringify({
    areaName: '파주201',
    devices: { LIGHT_ENTRANCE: 'light.entrance', LIGHT_LIVING: 'light.living', LOCK_ENTRANCE: 'lock.entrance' },
    reservation: { uid: 'stay-b', checkIn: iso(checkIn), checkOut: iso(checkIn + 20 * HOUR) },
    cleaning: { ...job, assigned: true },
  }));
  let watcher = await import(`../../server/occupancyWatcher.js?cleaner-exit-restart=${++sequence}`);
  const outbox = () => JSON.parse(readFileSync(join(folder, 'monitoring-state.json'), 'utf8')).preparationOutbox ?? [];
  return {
    services, outbox, base, end,
    start() { watcher.startWatcher(); },
    state: () => watcher.getMonitoringState(),
    /** 센서 값을 바꾸고 그 시각으로 한 번 판단하게 한다(워처가 HA 상태를 다시 읽는다) */
    async at(ms, sensors = {}) {
      for (const [entity, state] of Object.entries(sensors)) { states[entity] = { ...states[entity], state }; changedAt[entity] = ms; }
      time = ms;
      watcher.setMonitoringConfig({});
      await new Promise(resolve => setTimeout(resolve, 40));
    },
    /** 워처를 멈추고 ms 시각에 새로 불러 다시 켠다 — 멈출 때 저장하지 않는다(전원이 나간 것과 같다) */
    async restart(ms) {
      watcher.stopWatcher();
      time = ms;
      watcher = await import(`../../server/occupancyWatcher.js?cleaner-exit-restart=${++sequence}`);
      watcher.startWatcher();
      await new Promise(resolve => setTimeout(resolve, 60));
    },
    deviceCalls: () => services.filter(call => /^(light|switch|climate|lock)\//.test(call.service)),
    cleanup() { watcher.stopWatcher(); Date.now = realNow; global.fetch = previousFetch; global.WebSocket = previousWs; process.env.PROPOS_DATA_DIR = previousDir; },
  };
}
const offOrLock = calls => calls.filter(c => c.service.startsWith('lock/') || c.service.endsWith('/turn_off'));
const DOOR = 'binary_sensor.entrance_door', MOTION = 'binary_sensor.entrance_motion';

describe('L3 Pi 워처 — 담당자가 끝 시각을 넘겨 일하는 공실', () => {
  test('담당자가 문을 닫고 나간 직후 워처가 다시 켜져도 — 조용하면 그때 끄고 잠근다', async () => {
    const f = await cleanerWatcher();
    try {
      f.start();
      await f.at(f.base); // 담당자가 안에서 움직이는 것을 본다(이때 저장 — 2분마다 저장은 다음이 2분 뒤)
      // 2분 안에 문을 열고 닫고 나간 뒤 곧바로 꺼진다 — 문이 닫힐 때 바로 저장하지 않으면 다시 켜진 워처는 문이 닫힌 것을 모른다
      await f.at(f.base + 30_000, { [DOOR]: 'on' });
      await f.at(f.base + MIN, { [DOOR]: 'off', [MOTION]: 'off' });
      await f.restart(f.base + 90_000);
      await f.at(f.base + 7 * MIN);
      assert.deepEqual(offOrLock(f.deviceCalls()), [], '나감 확인 — 아직 조용한지 보는 중');
      await f.at(f.base + 17 * MIN);
      await until(() => offOrLock(f.deviceCalls()).length === 3, '담당자 퇴장 확인 — 공실 기기 제어');
      assert.deepEqual(offOrLock(f.deviceCalls()), [
        { service: 'light/turn_off', body: { entity_id: 'light.living' } },
        { service: 'light/turn_off', body: { entity_id: 'light.entrance' } },
        { service: 'lock/lock', body: { entity_id: 'lock.entrance' } },
      ]);
    } finally { f.cleanup(); }
  });

  test('담당자가 일하는 동안 1분 꺼졌다 켜져도 "감시가 멈춤"으로 보지 않는다 — 기다리는 동안 2분마다 저장해 꺼져 있던 시간을 안다', async () => {
    const f = await cleanerWatcher();
    try {
      f.start();
      for (const after of [0, 5, 10, 15]) await f.at(f.base + after * MIN); // 담당자가 안에서 움직인다 — 문·나감은 바뀌지 않는다
      await f.restart(f.base + 16 * MIN);
      await f.at(f.end + HOUR + 1_000);
      await until(() => f.outbox().some(e => e.type === 'detection_unconfirmable'), '넘김 기록');
      const problem = f.outbox().find(e => e.type === 'detection_unconfirmable');
      assert.deepEqual([problem.data.phase, problem.data.cause], ['cleaning', 'exit_not_seen'], '1분 꺼졌을 뿐이다 — 나가는 것을 못 봤다');
    } finally { f.cleanup(); }
  });

  test('담당자가 30분 넘게 일해도 빈방 에너지 낭비로 끄지 않는다 — 1시간 안에 못 보면 끄지 않은 채 넘김 기록이 남는다', async () => {
    const f = await cleanerWatcher();
    try {
      f.start();
      for (const after of [10, 20, 32, 45]) await f.at(f.base + after * MIN);
      assert.deepEqual(f.outbox().filter(e => e.type.startsWith('vacant_energy')), []);
      assert.deepEqual(f.state().roomState, VACANT);
      await f.at(f.end + HOUR + 1_000);
      await until(() => f.outbox().some(e => e.type === 'detection_unconfirmable'), '넘김 기록');
      const problem = f.outbox().find(e => e.type === 'detection_unconfirmable');
      assert.deepEqual([problem.data.phase, problem.data.cause], ['cleaning', 'exit_not_seen']);
      await f.at(f.end + 2 * HOUR, { [MOTION]: 'off' });
      await f.at(f.end + 3 * HOUR);
      assert.deepEqual(f.outbox().filter(e => e.type.startsWith('vacant_energy')), [], '넘긴 뒤에도 자동으로 끄지 않는다');
      assert.deepEqual(offOrLock(f.deviceCalls()), []);
    } finally { f.cleanup(); }
  });
});
