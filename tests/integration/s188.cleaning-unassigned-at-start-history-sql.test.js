// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s188.cleaning-unassigned-at-start-history-sql.test.js
// 청소 시작 시 담당자 없음(RF-32)은 시작 시각의 배정 이력으로 판단한다(MP-Q1 ②, 2026-12-21 사용자 결정).
// 점검이 아침·저녁에만 돌아도, 시작 뒤에 배정된 청소는 남고 시작 전에 배정된 청소는 남지 않는다.
// 시작 때 상태는 그 청소의 작업 번호가 붙은 기록(배정·취소·의무 잇기)에서 찾는다 — 다른 퇴실 의무로 다시 이어진 청소도 같다.
// 배정은 모두 이력에 남으므로, 이력은 있는데 시작 전 기록이 없으면 그때 미배정이었다.
// 이력이 없는 옛 청소(퇴실 의무 번호 없음)와 이력 수집 전 청소(첫 기록이 시작 뒤 기준선 하나)는 지금 상태로 판단한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { saveReservationIdentity } from '../../server/cleaning/_reservationIdentity.js';
import { recordUnassignedAtStart } from '../../server/cleaning/_problems.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

test('청소 시작 시 담당자 없음은 시작 시각의 배정 이력으로 판단한다 — 시작 뒤 배정·취소는 남고, 시작 전 배정은 남지 않는다', {
  skip: !enabled, timeout: 120_000,
}, async t => {
  const f = await createCleaningSqlFixture();
  t.after(() => f.close());
  const schema = await readFile(new URL('../../data/schema.sql', import.meta.url), 'utf8');
  await f.engine.exec(schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS events')));
  const base = new Date((await f.pool.query('SELECT NOW() AS now')).rows[0].now).getTime();
  const at = offset => new Date(base + offset).toISOString();

  // 청소 하나 = 예약 하나(퇴실 의무가 생기며 이력에 "미배정"이 남는다) + 그 퇴실의 청소 작업
  async function cleaning(name, startOffset, { status = 'NOTIFYING_BULK', withHistory = true } = {}) {
    const id = randomUUID();
    let obligationId = null, uid = null;
    if (withHistory) {
      uid = `s188-${name}`;
      ({ cleaningObligationId: obligationId } = await saveReservationIdentity(f.pool, {
        propertyId: PROPERTY, reservationUid: uid,
        checkIn: at(startOffset - 48 * HOUR), checkOut: at(startOffset), dataOrigin: 'REAL',
      }));
    }
    const assigned = status === 'ASSIGNED' || status === 'COMPLETED';
    await f.pool.query(`INSERT INTO cleaning_jobs(id,property_id,checkout_at,cleaning_start_at,source,data_origin,status,
        assigned_cleaner_id,cleaning_obligation_id,reservation_uid)
      VALUES($1,$2,$3,$3,'SHORT_NOTICE','REAL',$4,$5,$6,$7)`,
    [id, PROPERTY, at(startOffset), status, assigned ? f.cleanerId : null, obligationId, uid]);
    return { id, obligationId };
  }
  const history = (job, state, offset, key) => f.pool.query(`SELECT record_cleaning_assignment_history(
      $1,$2,$3,$4,$5,'ADMIN','S188_FIXTURE',$6,$7,'{}'::jsonb)`,
  [PROPERTY, job.obligationId, job.id, state, state === 'ASSIGNED' ? f.cleanerId : null, `s188-${key}`, at(offset)]);
  // 시작 전에 퇴실 시각이 바뀌어 퇴실 의무가 닫혔고(닫힘 기록엔 작업 번호가 없다), 새 의무가 생긴 뒤 시작 15분 뒤에
  // 예약 가져오기가 작업을 새 의무로 이었다(iCal JOB_REBOUND — 그때 작업 상태를 작업 번호와 함께 남긴다)
  async function reboundAfterStart(job, name, startOffset, { newObligationAt = startOffset + 15 * MINUTE } = {}) {
    await f.pool.query(`SELECT record_cleaning_assignment_history($1,$2,NULL,'TARGET_REMOVED',NULL,'SYSTEM','CHECKOUT_CHANGED',$3,$4,'{}'::jsonb)`,
      [PROPERTY, job.obligationId, `s188-${name}-closed`, at(startOffset - 20 * MINUTE)]);
    const { cleaningObligationId } = await saveReservationIdentity(f.pool, {
      propertyId: PROPERTY, reservationUid: `s188-${name}-new`,
      checkIn: at(startOffset - 48 * HOUR), checkOut: at(startOffset + 30 * MINUTE), dataOrigin: 'REAL',
    });
    await f.pool.query('UPDATE cleaning_assignment_history SET occurred_at=$2 WHERE cleaning_obligation_id=$1',
      [cleaningObligationId, at(newObligationAt)]);  // 새 의무가 생긴 시각
    await f.pool.query('UPDATE cleaning_jobs SET cleaning_obligation_id=$2 WHERE id=$1', [job.id, cleaningObligationId]);
    const rebound = { id: job.id, obligationId: cleaningObligationId };
    const { rows: [current] } = await f.pool.query('SELECT status FROM cleaning_jobs WHERE id=$1', [job.id]);
    await history(rebound, current.status === 'ASSIGNED' ? 'ASSIGNED' : 'UNASSIGNED', startOffset + 15 * MINUTE, `${name}-rebound`);
    return rebound;
  }

  // 시작 1시간 뒤 운영자가 직접 배정 — 지금은 배정돼 있지만 시작 때는 비어 있었다
  const late = await cleaning('late', HOUR, { status: 'ASSIGNED' });
  await history(late, 'ASSIGNED', 2 * HOUR, 'late-assigned');
  // 시작 전에 배정
  const early = await cleaning('early', HOUR + 10 * MINUTE, { status: 'ASSIGNED' });
  await history(early, 'ASSIGNED', 30 * MINUTE, 'early-assigned');
  // 시작 때는 배정돼 있었고, 시작 뒤 담당자가 빠졌다
  const droppedAfterStart = await cleaning('dropped', HOUR + 20 * MINUTE);
  await history(droppedAfterStart, 'ASSIGNED', 30 * MINUTE, 'dropped-assigned');
  await history(droppedAfterStart, 'UNASSIGNED', 2 * HOUR, 'dropped-unassigned');
  // 시작 전에 청소를 취소했다 — 다시 배정해야 하는 상태라 미배정(DEC-14·15)
  const cancelled = await cleaning('cancelled', HOUR + 30 * MINUTE, { status: 'CANCELLED' });
  await history(cancelled, 'UNASSIGNED', 40 * MINUTE, 'cancelled');
  // 시작 전에 배정됐고, 그 뒤 퇴실 시각이 바뀌어 퇴실 의무가 닫혔다(작업은 닫힌 의무에 남음) — 닫힘 기록은 배정 여부를 말하지 않는다
  const obligationClosed = await cleaning('closed', 2 * HOUR + 10 * MINUTE, { status: 'ASSIGNED' });
  await history(obligationClosed, 'ASSIGNED', 30 * MINUTE, 'closed-assigned');
  await history(obligationClosed, 'TARGET_REMOVED', 40 * MINUTE, 'closed-removed');
  // 시작 때 비어 있었고, 시작 뒤 새 퇴실 의무로 이어진 다음 배정됐다 — 새 의무의 이력은 모두 시작 뒤다
  const reboundLate = await reboundAfterStart(await cleaning('rebound-late', HOUR + 55 * MINUTE), 'rebound-late', HOUR + 55 * MINUTE);
  await f.pool.query(`UPDATE cleaning_jobs SET status='ASSIGNED',assigned_cleaner_id=$2 WHERE id=$1`, [reboundLate.id, f.cleanerId]);
  await history(reboundLate, 'ASSIGNED', 3 * HOUR, 'rebound-late-assigned');
  // 시작 전 옛 의무에서 배정됐고, 시작 뒤 새 의무로 이어진 다음 취소됐다 — 시작 때는 배정돼 있었다
  const reboundCancelled = await cleaning('rebound-cancelled', HOUR + 57 * MINUTE, { status: 'ASSIGNED' });
  await history(reboundCancelled, 'ASSIGNED', 30 * MINUTE, 'rebound-cancelled-assigned');
  const reboundCancelledNow = await reboundAfterStart(reboundCancelled, 'rebound-cancelled', HOUR + 57 * MINUTE);
  await f.pool.query(`UPDATE cleaning_jobs SET status='CANCELLED',assigned_cleaner_id=NULL WHERE id=$1`, [reboundCancelledNow.id]);
  await history(reboundCancelledNow, 'UNASSIGNED', 3 * HOUR, 'rebound-cancelled-cancelled');
  // 시작 전 옛 의무에서 배정됐고, 새 의무는 시작 전에 생겼지만 작업은 시작 뒤에야 이어졌다 — 새 의무의 "생김(미배정)" 기록은
  // 이 작업의 배정을 말하지 않는다(작업 번호 없음)
  const reboundLateBind = await cleaning('rebound-late-bind', HOUR + 59 * MINUTE, { status: 'ASSIGNED' });
  await history(reboundLateBind, 'ASSIGNED', 30 * MINUTE, 'rebound-late-bind-assigned');
  await reboundAfterStart(reboundLateBind, 'rebound-late-bind', HOUR + 59 * MINUTE, { newObligationAt: HOUR + 45 * MINUTE });
  // 이력 수집 전에 시작한 청소 — 이력을 처음 모을 때(시작 뒤) 그때 상태를 옮겨 적은 기준선 하나뿐이다. 배정 변경이 아니므로 지금 상태로
  const baselineOnly = await cleaning('baseline-only', HOUR + 58 * MINUTE, { status: 'ASSIGNED' });
  await f.pool.query('DELETE FROM cleaning_assignment_history WHERE cleaning_obligation_id=$1', [baselineOnly.obligationId]);
  await f.pool.query(`SELECT record_cleaning_assignment_history($1,$2,$3,'ASSIGNED',$4,'SYSTEM','MIGRATION_BASELINE',$5,$6,'{}'::jsonb)`,
    [PROPERTY, baselineOnly.obligationId, baselineOnly.id, f.cleanerId, 's188-baseline-only', at(3 * HOUR)]);
  // 이력이 없는 옛 청소는 지금 상태로
  const oldUnassigned = await cleaning('old-unassigned', HOUR + 40 * MINUTE, { withHistory: false });
  await cleaning('old-assigned', HOUR + 50 * MINUTE, { status: 'ASSIGNED', withHistory: false });

  // 점검은 저녁 한 번 — 모든 청소의 시작 시각과 배정 변경이 지난 뒤
  assert.equal(await recordUnassignedAtStart(f.pool, at(4 * HOUR)), 4);
  const { rows } = await f.pool.query(`SELECT device_time,data FROM events
    WHERE property_id=$1 AND type='cleaning_unassigned_at_start' ORDER BY device_time`, [PROPERTY]);
  assert.deepEqual(rows.map(row => row.data.jobId), [late.id, cancelled.id, oldUnassigned.id, reboundLate.id],
    '시작 뒤 배정·취소·이력 없는 미배정·새 의무로 이어진 뒤 배정만 — 시작 전 배정, 시작 뒤 빠진 담당자, 의무가 닫힌 배정, '
    + '이력 없는 배정, 옛 의무에서 배정된 뒤 이어지고 취소된 청소, 새 의무가 시작 전에 생기고 시작 뒤 이어진 배정, 기준선만 있는 배정은 남지 않는다');
  assert.equal(new Date(rows[0].device_time).toISOString(), at(HOUR), '발생 시각은 청소 시작 예정 시각');
  assert.equal(rows[0].data.status, 'ASSIGNED', '점검 때 상태를 함께 남긴다 — 화면 문구는 "청소 미배정"');
  assert.equal(await recordUnassignedAtStart(f.pool, at(5 * HOUR)), 0, '같은 청소는 다시 기록하지 않는다');
});
