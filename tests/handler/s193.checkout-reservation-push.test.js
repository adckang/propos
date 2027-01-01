/**
 * s193 — 같은 날 교대(11시 퇴실 → 15시 입실)에서 Pi가 다음 손님을 밤에야 알던 것(PREP-07, 2026-12-26 사용자 결정 "퇴실 때 바로 보내기").
 *
 * 운영 기록(12-11·12-13·12-19): 서버는 Pi에 예약을 하루 두 번(08:26·22:44) 하나씩 보낸다. 아침엔 앞 손님이 머무는 중이라
 * 그 예약이 가고, 다음 손님 예약은 밤 22:44에야 간다 — 그 사이 Pi는 손님이 든 방을 빈방으로 보고, 다음 손님의 입실 전환·
 * 입실 준비가 22:44에 시작했다. 이제 Pi가 퇴실 기록(`scheduled_checkout_reached`)을 보내면 서버가 곧바로 그 숙소의 워처에
 * 다음 예약과, 아직 끝나지 않은 그날 청소 일정을 보낸다(같은 전달 함수, s125). Pi 파일·DB·새 API 파일은 바뀌지 않는다.
 *
 * 레이어: L2 = 실제 이벤트 수신 처리 함수(가짜 DB, 전달 함수는 가짜) / L2 = 실제 전달 함수(가짜 DB·워처 목록·fetch) /
 * L3 = 실제 Pi 워처를 돌려(HA·서버 호출은 가로챔) 서버가 만든 값을 그대로 넣는다.
 */
import { TEST_DATA_DIR } from '../helpers/isolateDataDir.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { request } from '../helpers/eventApiFixture.js';
import {
  CHECKOUT_CLOCK_SLACK_MS, CHECKOUT_PUSH_TIMEOUT_MS, CHECKOUT_REPLY_BUDGET_MS, RECOVERY_PUSH_BUDGET_MS, RECOVERY_PUSH_TIMEOUT_MS,
  pushReservationAfterCheckout, pushReservationAfterRecovery,
} from '../../server/watcherReservationSync.js';
import { PREPARATION_POLICY } from '../../src/domain/preStayOptimizationDomain.js';

const MIN = 60_000, HOUR = 60 * MIN;
const quiet = () => {};

const checkoutRecord = (overrides = {}) => ({
  type: 'scheduled_checkout_reached', property_id: '파주201', device_time: 1_798_340_400_000, is_soft: false,
  data: { reservationUid: 'a@airbnb', checkOut: new Date(1_798_340_400_000).toISOString(), exitConfirmed: false },
  source_system: 'HA_WATCHER', source_ref: 'watcher:event:fixture-checkout', ...overrides,
});

// ═══ L2: 이벤트 수신 — 퇴실 기록을 저장한 뒤 그 숙소 워처에 예약을 보낸다 ═══
describe('L2 /api/events/write — 퇴실 기록을 받으면 다음 예약을 보낸다', () => {
  test('퇴실 기록을 저장한 뒤 그 숙소로 한 번 보내고, 응답은 그대로다', async () => {
    const plain = await request('write', checkoutRecord({ type: 'scheduled_cleaning_started' }));
    const { res, checkoutPushes } = await request('write', checkoutRecord());
    assert.equal(res.code ?? res.statusCode, 200);
    assert.equal(res.body.inserted, true);
    assert.deepEqual(Object.keys(res.body).sort(), Object.keys(plain.res.body).sort(), '응답 모양은 다른 기록과 같다 — Pi는 inserted 만 본다');
    assert.equal(checkoutPushes.length, 1);
    assert.equal(checkoutPushes[0].args[1], '파주201');
    assert.equal(checkoutPushes[0].afterInsert, true, '저장한 뒤에 보낸다');
  });

  test('기록의 퇴실 시각과 요청을 받은 시각을 넘긴다 — Pi 시계 차이와 응답 마감에 쓴다', async () => {
    const before = Date.now();
    const { checkoutPushes } = await request('write', checkoutRecord());
    const { checkoutAt, requestStartedAt } = checkoutPushes[0].args[2] ?? {};
    assert.equal(checkoutAt instanceof Date ? checkoutAt.getTime() : checkoutAt, 1_798_340_400_000, '퇴실 기록의 시각 = 예정 퇴실 시각');
    assert.equal(typeof requestStartedAt, 'number');
    assert.ok(requestStartedAt >= before && requestStartedAt <= Date.now(), '이 요청을 받은 때');
  });

  test('다시 보낸 같은 퇴실 기록(DB 중복)에도 보낸다 — 첫 보내기가 실패했어도 Pi의 재전송이 다시 기회가 된다', async () => {
    const { res, checkoutPushes } = await request('write', checkoutRecord(), { duplicate: true });
    assert.equal(res.body.inserted, false);
    assert.equal(checkoutPushes.length, 1);
  });

  test('보내기가 던져도 저장 응답은 200 — 500이면 Pi가 같은 기록을 대기열 맨 앞에서 계속 다시 보낸다', async () => {
    const { res, checkoutPushes } = await request('write', checkoutRecord(), { checkoutPushFails: true });
    assert.equal(res.code ?? res.statusCode, 200);
    assert.equal(res.body.inserted, true);
    assert.equal(checkoutPushes.length, 1);
  });

  test('다른 기록에는 보내지 않는다 — 입실·청소 일정·퇴실 지연', async () => {
    for (const type of ['scheduled_checkin_reached', 'scheduled_cleaning_started', 'scheduled_cleaning_finished', 'late_checkout_detected', 'check_out_detected']) {
      const { res, checkoutPushes } = await request('write', checkoutRecord({ type }));
      assert.equal(res.code ?? res.statusCode, 200, type);
      assert.equal(checkoutPushes.length, 0, type);
    }
  });
});

// ═══ L2: 전달 — 그 숙소를 맡은 워처에만, Pi가 기다리는 시간 안에 ═══
function fakeDb({ reservations = [], jobs = [] } = {}) {
  return {
    async query(text) {
      if (/FROM property_cleaning_config/.test(text)) return { rows: [{ property_id: '파주201', cleaning_duration_hours: 3 }] };
      if (/FROM property_reservations/.test(text)) return { rows: reservations };
      if (/FROM cleaning_jobs/.test(text)) return { rows: jobs };
      throw new Error(`예상하지 못한 쿼리: ${text}`);
    },
  };
}
const GUEST_B = { uid: 'b@airbnb', checkIn: '2026-12-27T06:00:00.000Z', checkOut: '2026-12-28T02:00:00.000Z', status: 'ACTIVE' };
const twoWatchers = async () => [
  { id: '파주201', watcherId: 'watcher1', sourceUrl: 'https://paju.watcher.test' },
  { id: '다른숙소', watcherId: 'watcher2', sourceUrl: 'https://other.watcher.test' },
];

describe('L2 pushReservationAfterCheckout — 그 숙소의 워처에만, 짧게', () => {
  test('응답 마감(요청을 받은 때부터)에 함수 시작·응답 여유 3초를 더해도 Pi가 저장 응답을 기다리는 시간보다 짧다', () => {
    assert.ok(CHECKOUT_REPLY_BUDGET_MS + 3_000 <= PREPARATION_POLICY.requestTimeoutMs,
      `마감 ${CHECKOUT_REPLY_BUDGET_MS}ms + 여유 3초 ≤ Pi ${PREPARATION_POLICY.requestTimeoutMs}ms`);
    assert.ok(CHECKOUT_PUSH_TIMEOUT_MS < CHECKOUT_REPLY_BUDGET_MS, '한 번 부르는 제한 시간은 마감보다 짧다');
  });

  test('퇴실한 숙소를 맡은 워처에만 보낸다 — 다른 숙소의 워처는 건드리지 않는다', async () => {
    const sent = [];
    const results = await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: twoWatchers, now: new Date('2026-12-27T02:00:30.000Z'), env: {}, log: quiet,
      fetchImpl: async (url, init) => { sent.push({ url, body: JSON.parse(init.body), signal: init.signal }); return { ok: true, status: 200 }; },
    });
    assert.deepEqual(sent.map(s => s.url), ['https://paju.watcher.test/api/monitoring/config']);
    assert.equal(sent[0].body.reservation.uid, 'b@airbnb');
    assert.ok(sent[0].signal, '응답 없는 워처에 대비한 제한 시간');
    assert.deepEqual(results.map(r => [r.propertyId, r.sent, r.result]), [['파주201', true, '보냄']]);
  });

  test('그 숙소를 맡은 워처가 없으면 아무 데도 보내지 않는다', async () => {
    let calls = 0;
    const results = await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_B] }), '없는숙소', {
      lookup: twoWatchers, now: new Date('2026-12-27T02:00:30.000Z'), env: {}, log: quiet, fetchImpl: async () => { calls++; return { ok: true, status: 200 }; },
    });
    assert.equal(calls, 0);
    assert.deepEqual(results.map(r => [r.propertyId, r.sent, r.result]), [['없는숙소', false, '그 숙소를 맡은 워처 없음 — 보내지 않음']]);
  });

  test('응답 없는 워처는 제한 시간에 끊고 던지지 않는다', async () => {
    const startedAt = performance.now();
    const results = await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: twoWatchers, now: new Date('2026-12-27T02:00:30.000Z'), env: {}, log: quiet, timeoutMs: 20,
      fetchImpl: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
    });
    assert.deepEqual(results.map(r => [r.propertyId, r.sent, r.result]), [['파주201', false, '전달 실패']]);
    assert.ok(performance.now() - startedAt < 1_000, '받은 제한 시간(20ms)으로 끊는다 — 정기 작업의 5초가 아니라');
  });

  test('응답 없는 워처 목록·제한 시간을 무시하는 워처도 응답 마감에 끊는다 — Pi가 저장 응답을 놓쳐 같은 기록을 다시 보내지 않게', async () => {
    const nearDeadline = () => Date.now() - (CHECKOUT_REPLY_BUDGET_MS - 50); // 마감까지 50ms 남은 요청
    const hangingLookup = performance.now();
    const a = await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: () => new Promise(() => {}), now: new Date('2026-12-27T02:00:30.000Z'), env: {}, log: quiet, requestStartedAt: nearDeadline(),
    });
    assert.ok(performance.now() - hangingLookup < 1_000);
    assert.deepEqual(a.map(r => [r.propertyId, r.sent]), [['파주201', false]]);
    assert.match(a[0].result, /마감/);

    const hangingFetch = performance.now();
    const b = await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: twoWatchers, now: new Date('2026-12-27T02:00:30.000Z'), env: {}, log: quiet, requestStartedAt: nearDeadline(),
      fetchImpl: () => new Promise(() => {}), // 끊기 신호도 듣지 않는다
    });
    assert.ok(performance.now() - hangingFetch < 1_000);
    assert.match(b[0].result, /마감/);
  });

  test('응답 마감이 이미 지났으면 워처에 묻지도 보내지도 않는다', async () => {
    let looked = 0;
    const results = await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: async () => { looked++; return twoWatchers(); }, now: new Date('2026-12-27T02:00:30.000Z'), env: {}, log: quiet,
      requestStartedAt: Date.now() - CHECKOUT_REPLY_BUDGET_MS - 1, fetchImpl: async () => ({ ok: true, status: 200 }),
    });
    assert.equal(looked, 0);
    assert.deepEqual(results.map(r => [r.propertyId, r.sent]), [['파주201', false]]);
    assert.match(results[0].result, /마감/);
  });

  test('Pi 시계가 조금 빠르면(기록이 퇴실 시각 1초 전에 닿음) 기록의 퇴실 시각으로 본다 — 앞 손님 예약을 다시 보내지 않는다', async () => {
    const GUEST_A = { uid: 'a@airbnb', checkIn: '2026-12-26T06:00:00.000Z', checkOut: '2026-12-27T02:00:00.000Z', status: 'ACTIVE' };
    const GUEST_C = { uid: 'c@airbnb', checkIn: '2026-12-29T06:00:00.000Z', checkOut: '2026-12-30T02:00:00.000Z', status: 'ACTIVE' };
    const jobs = [{ id: 'job-today', checkout_at: GUEST_A.checkOut, cleaning_start_at: '2026-12-27T03:00:00.000Z', cleaning_end_at: '2026-12-27T06:00:00.000Z', status: 'ASSIGNED' }];
    const send = async (serverNow) => {
      const sent = [];
      await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_A, GUEST_B, GUEST_C], jobs }), '파주201', {
        lookup: twoWatchers, now: new Date(serverNow), env: {}, log: quiet, checkoutAt: new Date(GUEST_A.checkOut),
        fetchImpl: async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; },
      });
      return sent[0];
    };
    const early = await send(Date.parse(GUEST_A.checkOut) - 1_000);
    assert.deepEqual([early.reservation.uid, early.cleaning?.jobId], ['b@airbnb', 'job-today']);
    // 차이가 너무 크면(5분 넘게) 기록의 시각을 믿지 않는다 — 서버 시각대로 앞 손님(정기 작업과 같은 값)
    const tooEarly = await send(Date.parse(GUEST_A.checkOut) - CHECKOUT_CLOCK_SLACK_MS - 1_000);
    assert.equal(tooEarly.reservation.uid, 'a@airbnb');
    // 늦게 닿은 기록(대기열에 며칠 남았다가 재전송 등)은 서버 시각대로 — 그 사이 다음 손님까지 지났으면 그다음 손님
    const late = await send(Date.parse(GUEST_B.checkOut) + 60_000);
    assert.equal(late.reservation.uid, 'c@airbnb');
  });

  test('워처 목록 조회가 던져도 던지지 않고, 기록에는 숙소·결과·HTTP 상태만 남긴다(워처 주소 없음)', async () => {
    const lines = [];
    const failed = await pushReservationAfterCheckout(fakeDb(), '파주201', {
      lookup: async () => { throw new Error('tunnel down'); }, env: {}, log: (...args) => lines.push(args.join(' ')),
    });
    assert.equal(failed[0].sent, false);
    const ok = await pushReservationAfterCheckout(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: twoWatchers, now: new Date('2026-12-27T02:00:30.000Z'), env: {}, log: (...args) => lines.push(args.join(' ')),
      fetchImpl: async () => ({ ok: true, status: 200 }),
    });
    assert.equal(ok[0].sent, true);
    assert.ok(lines.some(line => /파주201/.test(line) && /보냄/.test(line)), lines.join('\n'));
    assert.ok(lines.every(line => !/watcher\.test/.test(line)), '워처 주소는 남기지 않는다');
  });
});

// ═══ L3: 실제 Pi 워처 — 서버가 만든 값을 그대로 넣으면 다음 손님 입실 시각에 체류로 바뀐다 ═══
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_WS_URL = 'ws://ha.test/api/websocket';
process.env.PROPOS_HA_TOKEN = 'fixture-token';
process.env.PROPOS_PI_SECRET = 'fixture-key';
process.env.PROPOS_EVENT_API_URL = 'https://events.fixture.invalid/api/events/write';

const OCCUPIED = { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' };
let sequence = 0;
async function until(predicate) {
  for (let n = 0; n < 100; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.ok(predicate(), 'Expected watcher condition within 500ms');
}
async function watcherFixture() {
  const previousFetch = global.fetch, previousWs = global.WebSocket, previousDir = process.env.PROPOS_DATA_DIR;
  const folder = mkdtempSync(join(TEST_DATA_DIR, 'turnover-'));
  const services = [];
  process.env.PROPOS_DATA_DIR = folder;
  global.WebSocket = class { static OPEN = 1; readyState = 1; addEventListener() {} close() {} };
  global.fetch = async (url, options = {}) => {
    // 서버 저장은 실패로 돌려 대기열에 남긴다 — 무엇을 보내려 했는지 대기열에서 본다
    if (String(url).endsWith('/api/events/write')) return { ok: false, status: 503, json: async () => ({}) };
    assert.ok(String(url).startsWith('http://ha.test/'), 'Tests must never call external services');
    if (String(url).includes('/api/services/')) services.push({ service: String(url).split('/api/services/')[1], body: JSON.parse(options.body) });
    return { ok: true, text: async () => '[]', json: async () => ({}) };
  };
  const watcher = await import(`../../server/occupancyWatcher.js?turnover=${++sequence}`);
  return {
    watcher, services,
    config: () => JSON.parse(readFileSync(join(folder, 'monitoring-config.json'), 'utf8')),
    outbox: () => JSON.parse(readFileSync(join(folder, 'monitoring-state.json'), 'utf8')).preparationOutbox ?? [],
    cleanup() { watcher.stopWatcher(); global.fetch = previousFetch; global.WebSocket = previousWs; process.env.PROPOS_DATA_DIR = previousDir; },
  };
}

function turnoverDay(base) {
  const checkOutA = base - 2 * MIN;                       // 11:00 앞 손님 퇴실(방금 지남)
  const startToday = checkOutA + HOUR, checkInB = checkOutA + 4 * HOUR; // 12:00 청소 시작, 15:00 청소 끝 = 다음 손님 입실
  const iso = ms => new Date(ms).toISOString();
  const guestA = { uid: 'stay-a', checkIn: iso(checkOutA - 20 * HOUR), checkOut: iso(checkOutA), status: 'ACTIVE' };
  const guestB = { uid: 'stay-b', checkIn: iso(checkInB), checkOut: iso(checkInB + 20 * HOUR), status: 'ACTIVE' };
  const jobs = [
    { id: 'job-today', checkout_at: guestA.checkOut, cleaning_start_at: iso(startToday), cleaning_end_at: iso(checkInB), status: 'ASSIGNED' },
    { id: 'job-tomorrow', checkout_at: guestB.checkOut, cleaning_start_at: iso(checkInB + 21 * HOUR), cleaning_end_at: iso(checkInB + 24 * HOUR), status: 'PENDING' },
  ];
  // 아침 정기 작업이 보낸 것 — 앞 손님 예약과 오늘 청소
  const morning = {
    areaName: '파주201', dataOrigin: 'SIMULATED', // 입실 준비(기기 제어)는 이 시험 밖 — 예약·상태 전환만 본다
    reservation: { uid: guestA.uid, checkIn: guestA.checkIn, checkOut: guestA.checkOut },
    cleaning: { jobId: 'job-today', checkoutAt: guestA.checkOut, startAt: iso(startToday), endAt: iso(checkInB), assigned: true },
  };
  return { checkOutA, startToday, checkInB, guestA, guestB, jobs, morning };
}

describe('L3 Pi 워처 — 같은 날 교대', () => {
  test('퇴실 때 서버가 보낸 다음 예약·오늘 청소로: 12시 청소 시작은 오늘 일정대로, 15시에 다음 손님 체류로 바뀐다', async () => {
    const f = await watcherFixture();
    const realNow = Date.now;
    try {
      const day = turnoverDay(realNow());
      f.watcher.setRoomState(OCCUPIED);
      f.watcher.setMonitoringConfig(day.morning);
      await until(() => f.watcher.getMonitoringState().roomState.mainStatus === 'CLEANING');
      assert.ok(f.outbox().some(e => e.type === 'scheduled_checkout_reached'), 'Pi가 퇴실 기록을 보낸다');

      // 서버: 그 퇴실 기록을 받고 그 숙소 워처에 보낸다 — 실제 전달 함수가 만든 본문을 그대로 워처에 넣는다
      const sent = [];
      await pushReservationAfterCheckout(fakeDb({ reservations: [day.guestA, day.guestB], jobs: day.jobs }), '파주201', {
        lookup: twoWatchers, now: new Date(realNow()), env: {}, log: quiet,
        fetchImpl: async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; },
      });
      assert.equal(sent.length, 1);
      assert.equal(sent[0].reservation.uid, 'stay-b');
      assert.equal(sent[0].cleaning.jobId, 'job-today', '오늘 청소 일정을 잃지 않는다');
      f.watcher.setMonitoringConfig(sent[0]);
      await until(() => f.config().reservation?.uid === 'stay-b');
      assert.equal(Object.hasOwn(f.config(), 'pendingReservation'), false, '청소 대기라 지난 예약을 붙잡지 않는다(RF-29 대기 아님)');

      Date.now = () => realNow() + HOUR;          // 12:00 지남
      f.watcher.setMonitoringConfig({});
      await until(() => f.outbox().some(e => e.type === 'scheduled_cleaning_started'));
      assert.equal(f.outbox().find(e => e.type === 'scheduled_cleaning_started').data.jobId, 'job-today');

      Date.now = () => realNow() + 4 * HOUR;      // 15:00 지남
      f.watcher.setMonitoringConfig({});
      await until(() => f.watcher.getMonitoringState().roomState.mainStatus === 'OCCUPIED');
      const checkin = f.outbox().find(e => e.type === 'scheduled_checkin_reached');
      assert.ok(checkin, '다음 손님 입실 전환');
      assert.deepEqual([checkin.device_time, checkin.data.reservationUid], [day.checkInB, 'stay-b'], '발생 시각 = 다음 손님 입실 시각');
      // 입실 시각 = 청소 끝이면 입실로 간다 — 손님이 들어올 방에 공실 기기 제어(잠금)를 하지 않는다
      assert.deepEqual(f.services.filter(call => call.service.startsWith('lock/')), []);
    } finally { Date.now = realNow; f.cleanup(); }
  });

  test('(고치기 전 모습) 서버가 보내지 않으면 15시에 공실로 바뀌고 다음 손님 입실 전환이 없다 — 밤 정기 작업까지', async () => {
    const f = await watcherFixture();
    const realNow = Date.now;
    try {
      const day = turnoverDay(realNow());
      f.watcher.setRoomState(OCCUPIED);
      f.watcher.setMonitoringConfig(day.morning);
      await until(() => f.watcher.getMonitoringState().roomState.mainStatus === 'CLEANING');
      Date.now = () => realNow() + 4 * HOUR;
      f.watcher.setMonitoringConfig({});
      await until(() => f.watcher.getMonitoringState().roomState.mainStatus === 'VACANT');
      assert.equal(f.outbox().some(e => e.type === 'scheduled_checkin_reached'), false);
    } finally { Date.now = realNow; f.cleanup(); }
  });
});

// ═══ L2: 워처가 돌아온 순간(기기 DM-Q8, 2027-01-01 사용자 결정) — 같은 전달 함수, 그 숙소 하나에 ═══
describe('L2 pushReservationAfterRecovery — 워처가 돌아오면 그 숙소의 지금 예약을 곧바로', () => {
  test('돌아온 숙소를 맡은 워처에만 지금 예약을 보낸다', async () => {
    const sent = [];
    const logs = [];
    const results = await pushReservationAfterRecovery(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: twoWatchers, now: new Date('2026-12-27T08:30:00.000Z'), env: {}, log: line => logs.push(line),
      fetchImpl: async (url, init) => { sent.push({ url, body: JSON.parse(init.body), signal: init.signal }); return { ok: true, status: 200 }; },
    });
    assert.deepEqual(sent.map(s => s.url), ['https://paju.watcher.test/api/monitoring/config']);
    assert.equal(sent[0].body.reservation.uid, 'b@airbnb', '멈춘 동안 바뀐 지금 예약(체류 중인 손님)');
    assert.ok(sent[0].signal);
    assert.deepEqual(results.map(r => [r.propertyId, r.sent, r.result]), [['파주201', true, '보냄']]);
    assert.deepEqual(logs, ['[watcher-reservation] 워처가 돌아온 뒤 예약 전달 — 파주201: 보냄 (HTTP 200)'], '기록에 워처 주소는 남기지 않는다');
  });

  test('워처 목록을 주지 않으면 받은 env 의 워처 주소·fetch 로 묻는다 — 층별 확인이 쓴 것과 같은 길', async () => {
    const calls = [];
    const env = { PROPOS_WATCHER_URLS: JSON.stringify({ 파주201: 'https://paju.watcher.test' }) };
    const results = await pushReservationAfterRecovery(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      now: new Date('2026-12-27T08:30:00.000Z'), env, log: quiet,
      fetchImpl: async (url, init) => {
        calls.push(url);
        if (url.endsWith('/api/properties')) return { ok: true, status: 200, json: async () => [{ id: '파주201' }] };
        return { ok: true, status: 200 };
      },
    });
    assert.deepEqual(calls, ['https://paju.watcher.test/api/properties', 'https://paju.watcher.test/api/monitoring/config']);
    assert.deepEqual(results.map(r => [r.propertyId, r.sent]), [['파주201', true]]);
  });

  test('응답 없는 워처는 제한 시간에 끊고 던지지 않는다 — 한 번 부르는 제한 시간은 전체 마감보다 짧다', async () => {
    assert.ok(RECOVERY_PUSH_TIMEOUT_MS < RECOVERY_PUSH_BUDGET_MS);
    const startedAt = performance.now();
    const results = await pushReservationAfterRecovery(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: twoWatchers, now: new Date('2026-12-27T08:30:00.000Z'), env: {}, log: quiet, timeoutMs: 20,
      fetchImpl: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
    });
    assert.deepEqual(results.map(r => [r.propertyId, r.sent, r.result]), [['파주201', false, '전달 실패']]);
    assert.ok(performance.now() - startedAt < 1_000);
  });

  test('목록이 제한 시간을 무시하고 멈춰도 전체 마감(RECOVERY_PUSH_BUDGET_MS)에 끊는다 — 워처 확인(정기 작업·층별 확인)을 붙잡지 않는다', { timeout: 5_000 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2027-01-01T08:27:00.000Z') });
    const pending = pushReservationAfterRecovery(fakeDb({ reservations: [GUEST_B] }), '파주201', {
      lookup: () => new Promise(() => {}), now: new Date('2027-01-01T08:27:00.000Z'), env: {}, log: quiet,
    });
    t.mock.timers.tick(RECOVERY_PUSH_BUDGET_MS);
    const results = await pending;
    assert.deepEqual(results.map(r => [r.propertyId, r.sent, r.result]), [['파주201', false, '마감 안에 끝나지 않음 — 보내는 중일 수 있음']]);
  });
});
