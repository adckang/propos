// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s204.watch-stop-gap-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·Pi·Slack 은 쓰지 않는다.
/**
 * s204 — 감시가 멈춘 동안의 빈칸을 실제 SQL 로 (기기 DM-Q2, 2027-01-01 사용자 결정 — docs/device_maintenance.md 13절 15번).
 *
 * 실제 사고(2026-12-20 15:00 ~ 2027-01-01 17:27 한국 시각): Pi가 통째로 멈춰 그사이 입실·퇴실·청소가 레포트에 아무 일 없던 날처럼 보였다.
 * 워처가 돌아와 워처 응답(DM-23) 항목이 닫히고 한 시간이 지나면, 정기 작업이 멈춘 구간(그 숙소의 마지막 Pi 기록 ~ 돌아온 때)의
 * 일정 시점 가운데 Pi 기록이 없는 것만 확인 불가(감시 멈춤)로 남기고, 항목 이력에 표시해 다시 하지 않는다.
 * 실제 recordWatchStopGaps → 연습용 DB, 레포트가 세는 것은 실제 queryEvents → countPeriodEvents.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { insertEvent, queryEvents } from '../../src/infrastructure/eventRepository.js';
import { countPeriodEvents } from '../../src/domain/reportingDomain.js';
import { WATCH_GAP_MARK, WATCH_GAP_SOURCE, recordWatchStopGaps } from '../../server/watchStopGaps.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const eventSchema = readFileSync(new URL('../../data/schema.sql', import.meta.url), 'utf8');
const PROPERTY = 'fixture-property';
const kst = text => new Date(`${text}+09:00`);
const iso = text => kst(text).toISOString();
const STOPPED_AT = '2026-12-20T15:00:00';   // Pi의 마지막 기록(받은 시각)
const OPENED_AT = '2026-12-29T22:44:00';    // 서버가 멈춤을 처음 확인
const CLOSED_AT = '2027-01-01T17:27:00';    // 워처가 돌아옴

async function setup(t) {
  const f = await createCleaningSqlFixture();
  t.after(() => f.close());
  const db = f.pool;
  await f.engine.exec(eventSchema.slice(eventSchema.indexOf('CREATE TABLE IF NOT EXISTS events')));
  await db.query(`INSERT INTO property_cleaning_config(property_id,name,data_origin)
    VALUES('quiet-property','Quiet Property','REAL'),('simulated-property','Simulated Property','SIMULATED')`);

  const store = async (propertyId, type, deviceTime, receivedAt, { source = 'HA_WATCHER', data = null } = {}) => {
    const id = randomUUID();
    await insertEvent(db, { id, property_id: propertyId, type, device_time: kst(deviceTime), data, source_system: source, source_ref: `fixture:${id}` }, false);
    await db.query('UPDATE events SET server_time=$2 WHERE id=$1', [id, kst(receivedAt)]);
  };
  const stay = (propertyId, uid, checkIn, checkOut, status = 'ACTIVE') => db.query(
    `INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,status,source_system) VALUES($1,$2,$3,$4,$5,'ICAL')`,
    [propertyId, uid, kst(checkIn), kst(checkOut), status]);
  const job = (propertyId, checkout, start, end, status) => db.query(
    `INSERT INTO cleaning_jobs(id,property_id,checkout_at,cleaning_start_at,cleaning_end_at,status,source) VALUES($1,$2,$3,$4,$5,$6,'MONTHLY_BATCH') RETURNING id`,
    [randomUUID(), propertyId, kst(checkout), kst(start), end ? kst(end) : null, status]).then(r => r.rows[0].id);
  const watchItem = (propertyId, openedAt, closedAt, history = []) => db.query(
    `INSERT INTO device_maintenance_items(property_id,target_ref,check_id,status,verdict,reason,opened_at,last_seen_at,closed_at,history)
     VALUES($1,'hub:watcher','DM-23',$2,'action','Pi가 응답하지 않아요',$3,$4,$5,$6::jsonb) RETURNING id`,
    [propertyId, closedAt ? 'auto_recovered' : 'open', kst(openedAt), kst(closedAt ?? openedAt), closedAt ? kst(closedAt) : null, JSON.stringify(history)])
    .then(r => r.rows[0].id);
  const history = async id => (await db.query('SELECT history FROM device_maintenance_items WHERE id=$1', [id])).rows[0].history;
  const gapEvents = async (propertyId = PROPERTY) => (await db.query(
    `SELECT type, device_time, data, source_system, source_ref, data_origin FROM events
      WHERE property_id=$1 AND source_system=$2 ORDER BY device_time`, [propertyId, WATCH_GAP_SOURCE])).rows;
  return { db, store, stay, job, watchItem, history, gapEvents };
}

test('돌아온 지 한 시간이 지난 멈춤 — Pi 기록이 없는 퇴실·입실·배정된 청소만 확인 불가로, 이력에 표시하고 다시 돌아도 그대로', { skip: !enabled, timeout: 120_000 }, async t => {
  const { db, store, stay, job, watchItem, history, gapEvents } = await setup(t);
  // Pi의 마지막 기록 12-20 15:00(받은 시각). 그 뒤 서버가 쓴 청소 미배정 기록은 Pi 기록이 아니다
  await store(PROPERTY, 'scheduled_cleaning_finished', STOPPED_AT, STOPPED_AT);
  await store(PROPERTY, 'cleaning_unassigned_at_start', '2026-12-28T12:00:00', '2026-12-28T12:00:00', { source: 'PROPOS_CLEANING' });
  await stay(PROPERTY, 'r-24', '2026-12-24T15:00:00', '2026-12-25T11:00:00');
  await stay(PROPERTY, 'r-cancel', '2026-12-27T15:00:00', '2026-12-28T11:00:00', 'CANCELLED');
  await stay(PROPERTY, 'r-31', '2026-12-31T15:00:00', '2027-01-01T11:00:00');
  await stay(PROPERTY, 'r-now', '2027-01-01T15:00:00', '2027-01-02T11:00:00');
  const assigned = await job(PROPERTY, '2026-12-25T11:00:00', '2026-12-25T12:00:00', '2026-12-25T14:30:00', 'ASSIGNED');
  await job(PROPERTY, '2027-01-01T11:00:00', '2027-01-01T12:00:00', null, 'PENDING');  // 배정 안 됨 — 청소 미배정이 맡는다
  // 돌아온 뒤 Pi가 쌓아 둔 기록을 보냈다 — 01-01 15:00 입실은 Pi가 남겼다(밤 22:44에 받음)
  await store(PROPERTY, 'scheduled_checkin_reached', '2027-01-01T15:00:00', '2027-01-01T22:44:00');

  const recovered = await watchItem(PROPERTY, OPENED_AT, CLOSED_AT);
  const tooFresh = await watchItem('quiet-property', '2027-01-01T18:00:00', '2027-01-01T18:10:00');  // 돌아온 지 한 시간 안
  const stillOpen = await watchItem(PROPERTY, '2027-01-01T18:30:00', null);  // 돌아온 뒤 다시 멈춤 — 아직 열려 있다
  await watchItem('simulated-property', OPENED_AT, CLOSED_AT);              // 가상 숙소는 Pi가 없다
  await stay('simulated-property', 'sim-1', '2026-12-24T15:00:00', '2026-12-25T11:00:00');

  const now = kst('2027-01-01T19:00:00');
  const result = await recordWatchStopGaps(db, { now });
  assert.deepEqual(result, { items: 1, recorded: 5, covered: 1 });

  const rows = await gapEvents();
  assert.deepEqual(rows.map(r => [r.type, r.device_time.toISOString(), r.data.phase]), [
    ['detection_unconfirmable', iso('2026-12-24T15:00:00'), 'checkin'],
    ['detection_unconfirmable', iso('2026-12-25T11:00:00'), 'checkout'],
    ['detection_unconfirmable', iso('2026-12-25T14:30:00'), 'cleaning'],
    ['detection_unconfirmable', iso('2026-12-31T15:00:00'), 'checkin'],
    ['detection_unconfirmable', iso('2027-01-01T11:00:00'), 'checkout'],
  ]);
  const cleaning = rows[2];
  assert.equal(cleaning.data.jobId, assigned);
  assert.equal(cleaning.data.cause, 'not_observed');
  assert.equal(cleaning.data.reason, '청소 시각 전후에 감시가 멈춰 있어 확인할 수 없음');
  assert.deepEqual(cleaning.data.watchStop, { from: iso(STOPPED_AT), to: iso(CLOSED_AT) }, '멈춘 구간은 마지막 Pi 기록부터 — 서버가 쓴 기록(12-28)이 아니다');
  assert.equal(cleaning.source_ref, `device_item:${recovered}:cleaning:${iso('2026-12-25T14:30:00')}`);
  assert.ok(rows.every(r => r.data_origin === 'REAL'));

  const marks = (await history(recovered)).filter(h => h.event === WATCH_GAP_MARK);
  assert.equal(marks.length, 1);
  assert.deepEqual({ ...marks[0], at: undefined }, {
    at: undefined, event: WATCH_GAP_MARK, from: iso(STOPPED_AT), to: iso(CLOSED_AT), recorded: 5, points: 5, covered: 1,
  });
  for (const id of [tooFresh, stillOpen]) assert.deepEqual((await history(id)).map(h => h.event), [], '한 시간 안·아직 멈춤은 건드리지 않는다');
  assert.deepEqual(await gapEvents('simulated-property'), []);
  assert.deepEqual(await gapEvents('quiet-property'), []);

  // 레포트가 그대로 센다 — 12-24 ~ 01-01 기간의 확인 불가(Pi가 남긴 입실은 정상 입실)
  const counted = countPeriodEvents(await queryEvents(db, { from: kst('2026-12-24T00:00:00'), to: kst('2027-01-01T23:59:59') }, [PROPERTY]));
  assert.equal(counted.detectionUnconfirmable, 5);
  assert.ok(counted.anomalies >= 5);

  // 다시 돌아도(다음 정기 작업) 같은 멈춤은 다시 하지 않는다
  assert.deepEqual(await recordWatchStopGaps(db, { now: kst('2027-01-02T08:00:00') }), { items: 1, recorded: 0, covered: 0 },
    '이번에는 한 시간이 지난 quiet-property 차례 — 그 숙소엔 일정이 없다');
  assert.equal((await gapEvents()).length, 5);
  assert.deepEqual(await recordWatchStopGaps(db, { now: kst('2027-01-03T08:00:00') }), { items: 0, recorded: 0, covered: 0 });
});

test('바로 앞 멈춤이 닫힌 뒤부터만 보고, Pi 기록이 아예 없으면 처음 확인한 때부터 — Pi가 같은 시각에 남긴 확인 불가는 두 번 세지 않는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { db, store, stay, watchItem, gapEvents } = await setup(t);
  await store(PROPERTY, 'scheduled_cleaning_finished', STOPPED_AT, STOPPED_AT);
  await stay(PROPERTY, 'r-31', '2026-12-31T15:00:00', '2027-01-01T11:00:00');
  await stay(PROPERTY, 'r-03', '2027-01-03T15:00:00', '2027-01-04T11:00:00');
  await stay(PROPERTY, 'r-05', '2027-01-05T15:00:00', '2027-01-06T11:00:00');
  // 앞 멈춤은 이미 채웠다(표시만 있고 그 구간의 일은 이 시험 밖)
  await watchItem(PROPERTY, OPENED_AT, CLOSED_AT, [{ event: WATCH_GAP_MARK }]);
  // 그 뒤 Pi가 아무것도 보내지 않은 채 다시 멈췄다 — 마지막 Pi 기록은 여전히 12-20이지만 그사이 워처는 응답했다
  const again = await watchItem(PROPERTY, '2027-01-02T09:00:00', '2027-01-05T09:00:00');
  // Pi가 돌아와 01-04 퇴실을 스스로 확인 불가로 남겼다(Pi 출처)
  await store(PROPERTY, 'detection_unconfirmable', '2027-01-04T11:00:00', '2027-01-05T09:05:00',
    { data: { phase: 'checkout', cause: 'not_observed' } });

  // Pi 기록이 한 번도 없는 숙소 — 멈춤을 처음 확인한 때부터
  await stay('quiet-property', 'q-1', '2027-01-02T15:00:00', '2027-01-03T11:00:00');
  await watchItem('quiet-property', '2027-01-02T20:00:00', '2027-01-04T09:00:00');

  const result = await recordWatchStopGaps(db, { now: kst('2027-01-05T12:00:00') });
  assert.deepEqual(result, { items: 2, recorded: 2, covered: 1 });
  assert.deepEqual((await gapEvents()).map(r => [r.device_time.toISOString(), r.data.phase, r.data.watchStop.from]), [
    [iso('2027-01-03T15:00:00'), 'checkin', iso(CLOSED_AT)],  // 12-31·01-01 은 앞 멈춤의 구간
  ]);
  assert.deepEqual((await gapEvents('quiet-property')).map(r => [r.device_time.toISOString(), r.data.phase]), [
    [iso('2027-01-03T11:00:00'), 'checkout'],  // 01-02 15:00 입실은 처음 확인(20:00) 전
  ]);
  const same = (await db.query(`SELECT source_system FROM events WHERE property_id=$1 AND device_time=$2`, [PROPERTY, kst('2027-01-04T11:00:00')])).rows;
  assert.deepEqual(same, [{ source_system: 'HA_WATCHER' }], 'Pi가 남긴 시점은 그대로');
  const [mark] = (await db.query('SELECT history FROM device_maintenance_items WHERE id=$1', [again])).rows[0].history.filter(h => h.event === WATCH_GAP_MARK);
  assert.deepEqual([mark.from, mark.to, mark.recorded, mark.covered], [iso(CLOSED_AT), iso('2027-01-05T09:00:00'), 1, 1]);
});
