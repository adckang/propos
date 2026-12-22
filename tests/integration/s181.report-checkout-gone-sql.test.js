// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s181.report-checkout-gone-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB는 쓰지 않는다.
//
// s181 — 예약이 사라져 퇴실이 없어진 날의 청소는 레포트에 세지 않는다 (DEC-39, 2026-12-15).
//
// 사용자 상황: 손님이 예약을 취소해 그날 퇴실이 없어졌다. 운영자가 그날 청소를 취소하든 그대로 두든, 날짜가 지나면
// 월간 캘린더에 "청소 미배정(취소)"·"청소 미배정" 문제로 남고 청소 담당자 배정률에도 들어갔다. 그날은 청소할 일이 없었다 —
// 문제도, 배정 대상도 아니다(상태 = 스케줄). 판단은 서버의 발송 확인·운영자 알림과 같은 규칙(checkoutGoneSql)이고,
// 예약 기록이 아예 없는 날은 판단 근거가 없어 지금처럼 센다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { queryCleaningIssueItems, queryCleaningJobCounts, queryCleaningJobCountsByProperty } from '../../src/infrastructure/cleaningJobRepository.js';
import { toKstDateKey } from '../../src/domain/monthlyCalendarDomain.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property';
const DAY = 86_400_000;
/** 오늘(한국 날짜)부터 days 일 뒤 'YYYY-MM-DD' */
const kstDate = days => new Date(Date.now() + 9 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
const at11 = day => new Date(`${day}T11:00:00+09:00`).toISOString();

function rows(pool) {
  return {
    async reservation(uid, checkoutDay, status) {
      await pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,status,source_system,data_origin)
        VALUES($1,$2,$3,$4,$5,'AIRBNB_ICAL','REAL')`,
      [PROPERTY, uid, new Date(Date.parse(at11(checkoutDay)) - 2 * DAY).toISOString(), at11(checkoutDay), status]);
    },
    async job(day, status, uid = null) {
      await pool.query(`INSERT INTO cleaning_jobs(property_id,reservation_uid,checkout_at,cleaning_start_at,source,data_origin,status)
        VALUES($1,$2,$3,$3,'MONTHLY_BATCH','REAL',$4)`, [PROPERTY, uid, at11(day), status]);
    },
  };
}

test('지난 청소 문제·배정률 — 퇴실이 없어진 날의 청소는 취소했든 그대로 뒀든 세지 않는다', { skip: !enabled }, async () => {
  const f = await createCleaningSqlFixture();
  try {
    await f.pool.query('DELETE FROM cleaning_jobs WHERE id=$1', [f.jobId]); // 도구가 만든 작업은 이 시나리오와 무관
    const db = rows(f.pool);
    const [pendingReal, cancelledReal, pendingGone, cancelledGone, assignedGone, assignedReal, noRecord, moved, movedTo] =
      [-10, -9, -8, -7, -6, -5, -4, -3, -2].map(kstDate);
    const completedReal = kstDate(-11);
    const withReservation = async (day, status, reservationStatus) => {
      await db.reservation(`uid-${day}`, day, reservationStatus);
      await db.job(day, status, `uid-${day}`);
    };
    await withReservation(pendingReal, 'PENDING', 'ACTIVE');          // 퇴실이 있는데 아무도 안 왔다 — 문제
    await withReservation(cancelledReal, 'CANCELLED', 'ACTIVE');      // 퇴실이 있는데 청소를 취소했다 — 문제(DEC-14·15)
    await withReservation(pendingGone, 'PENDING', 'CANCELLED');       // 손님이 취소, 운영자는 그대로 둠 — 청소할 일이 없었다
    await withReservation(cancelledGone, 'CANCELLED', 'CANCELLED');   // 손님이 취소, 운영자가 청소도 취소 — 청소할 일이 없었다
    await withReservation(assignedGone, 'ASSIGNED', 'CANCELLED');     // 손님이 취소, 배정된 채 남음 — 배정률에 넣지 않는다
    await withReservation(assignedReal, 'ASSIGNED', 'ACTIVE');        // 정상 배정
    await withReservation(completedReal, 'COMPLETED', 'ACTIVE');      // 청소를 마쳤다 — 배정으로 센다, 문제 아님
    await db.job(noRecord, 'PENDING');                                // 예약 기록이 없는 날 — 판단 근거가 없어 지금처럼 문제
    await db.reservation(`uid-${moved}`, movedTo, 'ACTIVE');          // 같은 예약이 다른 날로 옮겨짐 — 옛 날짜의 청소는 할 일이 없었다
    await db.job(moved, 'PENDING', `uid-${moved}`);
    await db.job(movedTo, 'ASSIGNED', `uid-${moved}`);                // 옮겨진 날의 청소는 정상

    const now = new Date();
    const range = { from: new Date(`${kstDate(-12)}T00:00:00+09:00`), to: now };
    const items = await queryCleaningIssueItems(f.pool, range, [PROPERTY], now);
    assert.deepEqual(items.map(item => [toKstDateKey(item.occurred_at), item.label]), [
      [pendingReal, '청소 미배정'],
      [cancelledReal, '청소 미배정(취소)'],
      [noRecord, '청소 미배정'],
    ]);
    // 배정률: 분모 = 퇴실이 있는(또는 판단 근거가 없는) 날의 청소 — 퇴실이 남은 날 취소한 청소도 미배정으로 센다
    // (MP-Q1 ④, 2026-12-21 사용자 결정 — 캘린더의 "청소 미배정(취소)"·미래 레포트의 "수동배정 필요"와 같다). 분자 = 그중 배정·완료
    assert.deepEqual(await queryCleaningJobCounts(f.pool, range, [PROPERTY]), { created: 6, assigned: 3 });
    assert.deepEqual(await queryCleaningJobCounts(f.pool, range, null), { created: 6, assigned: 3 }, '전체 숙소도 같은 규칙');
    assert.deepEqual(await queryCleaningJobCountsByProperty(f.pool, range, [PROPERTY]), [{ property_id: PROPERTY, created: 6, assigned: 3 }]);
  } finally { await f.close(); }
});
