// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s194.watcher-reservation-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·워처·Slack은 쓰지 않는다(워처 목록·보내기는 가짜).
//
// s194 — Pi에 보낼 예약·청소 일정을 실제 SQL로 고른다(PREP-07, 2026-12-26).
// 같은 날 교대(11시 퇴실 → 15시 입실)에서 퇴실 기록을 받은 서버가 곧바로 다음 예약을 보낼 때, 청소는 "지난 퇴실의 청소가
// 아직 끝나지 않았으면 그것"이다. 그래서 청소를 지난 퇴실과 보내는 예약의 퇴실 두 시각으로 읽는다
// (`checkout_at = ANY($2::timestamptz[])`) — 가짜 DB 시험(s125·s193)은 이 SQL이 실제로 도는지 보지 못한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { pushCurrentReservationsToWatchers } from '../../server/watcherReservationSync.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property'; // 시험 틀이 만드는 실제(REAL) 숙소

async function scenario(t) {
  const f = await createCleaningSqlFixture();
  t.after(() => f.close());
  await f.pool.query(`UPDATE property_cleaning_config SET cleaning_duration_hours=3 WHERE property_id=$1`, [PROPERTY]);
  const reservation = (uid, checkIn, checkOut, status = 'ACTIVE') => f.pool.query(
    `INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,status,source_system) VALUES($1,$2,$3,$4,$5,'ICAL')`,
    [PROPERTY, uid, checkIn, checkOut, status]);
  await reservation('a@airbnb', '2099-12-26T06:00:00Z', '2099-12-27T02:00:00Z');              // 12-27 11:00 KST 퇴실
  await reservation('b@airbnb', '2099-12-27T06:00:00Z', '2099-12-28T02:00:00Z');              // 같은 날 15:00 입실
  await reservation('gone@airbnb', '2099-12-27T06:00:00Z', '2099-12-27T08:00:00Z', 'CANCELLED'); // 취소 예약 — 고르지도, 퇴실로 세지도 않는다
  const job = (id, checkoutAt, startAt, endAt, status) => f.pool.query(
    `INSERT INTO cleaning_jobs(id,property_id,checkout_at,cleaning_start_at,cleaning_end_at,source,data_origin,status)
     VALUES($1,$2,$3,$4,$5,'SHORT_NOTICE','REAL',$6)`, [id, PROPERTY, checkoutAt, startAt, endAt, status]);
  const today = randomUUID(), tomorrow = randomUUID(), other = randomUUID();
  await job(today, '2099-12-27T02:00:00Z', '2099-12-27T03:00:00Z', '2099-12-27T06:00:00Z', 'ASSIGNED');
  await job(tomorrow, '2099-12-28T02:00:00Z', '2099-12-28T03:00:00Z', null, 'PENDING');
  await job(other, '2099-12-27T08:00:00Z', '2099-12-27T08:30:00Z', '2099-12-27T09:00:00Z', 'ASSIGNED'); // 다른 퇴실 — 읽지 않는다
  const push = async now => {
    const sent = [];
    const results = await pushCurrentReservationsToWatchers(f.pool, {
      lookup: async () => [{ id: PROPERTY, watcherId: 'watcher1', sourceUrl: 'https://watcher.test' }],
      fetchImpl: async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; },
      now: new Date(now), env: {}, log: () => {}, propertyId: PROPERTY,
    });
    assert.deepEqual(results.map(r => [r.sent, r.result]), [[true, '보냄']]);
    return sent[0];
  };
  return { today, tomorrow, push };
}

test('퇴실 직후 — 다음 손님 예약과, 지난 퇴실의 끝나지 않은 오늘 청소(배정됨)', { skip: !enabled }, async t => {
  const { today, push } = await scenario(t);
  const body = await push('2099-12-27T02:00:30Z');
  assert.deepEqual(body.reservation, { uid: 'b@airbnb', checkIn: '2099-12-27T06:00:00.000Z', checkOut: '2099-12-28T02:00:00.000Z' });
  assert.deepEqual(body.cleaning, {
    jobId: today, checkoutAt: '2099-12-27T02:00:00.000Z', startAt: '2099-12-27T03:00:00.000Z', endAt: '2099-12-27T06:00:00.000Z', assigned: true,
  });
});

test('오늘 청소가 끝난 뒤 — 진행 중 예약과 그 퇴실의 청소(끝 시각이 비면 숙소 청소 소요 시간 3시간)', { skip: !enabled }, async t => {
  const { tomorrow, push } = await scenario(t);
  const body = await push('2099-12-27T06:30:00Z');
  assert.equal(body.reservation.uid, 'b@airbnb');
  assert.deepEqual(body.cleaning, {
    jobId: tomorrow, checkoutAt: '2099-12-28T02:00:00.000Z', startAt: '2099-12-28T03:00:00.000Z', endAt: '2099-12-28T06:00:00.000Z', assigned: false,
  });
});

test('앞 손님이 머무는 아침 — 그 예약과 오늘 청소(지난 퇴실이 없을 때도 같은 SQL)', { skip: !enabled }, async t => {
  const { today, push } = await scenario(t);
  const body = await push('2099-12-26T23:26:00Z');
  assert.equal(body.reservation.uid, 'a@airbnb');
  assert.equal(body.cleaning.jobId, today);
});
