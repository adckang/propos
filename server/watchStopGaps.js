/**
 * 감시가 멈춘 동안의 빈칸을 확인 불가로 남긴다 — 기기 DM-Q2(2027-01-01 사용자 결정, docs/device_maintenance.md 13절 15번).
 * 무엇을 남길지는 src/domain/watchStopGapDomain.js, 여기서는 읽고 쓴다.
 *
 * 정기 작업(아침·밤)이 부른다. 워처 응답(DM-23) 항목이 닫히고(워처가 돌아옴) WATCH_GAP_SETTLE_MS 가 지난 것마다 한 번 —
 * 남긴 뒤 그 항목 이력에 watch_gap_recorded 를 붙여 다시 하지 않는다(이 기능 전에 닫힌 항목도 한 번 채운다 = 지난 날짜).
 * 멈춘 구간은 그 숙소의 마지막 Pi 기록(받은 시각, 멈춤을 처음 확인하기 전) ~ 워처가 돌아온 때. 바로 앞 멈춤이 닫힌 뒤부터만 본다
 * (그사이 워처는 응답했다). Pi 기록이 아예 없으면 멈춤을 처음 확인한 때부터.
 * 기록은 events 의 (숙소·종류·시각) 중복 방지를 그대로 쓴다 — 다시 돌아도, Pi가 같은 시각에 이미 남겼어도 두 번 세지 않는다.
 * 알림은 보내지 않는다 — 멈춤과 다시 정상은 이미 알렸고, 이것은 레포트에 남기는 기록이다. 실패는 던진다(정기 작업이 로그를 남긴다).
 */
import { randomUUID } from 'node:crypto';
import { insertEvent } from '../src/infrastructure/eventRepository.js';
import { WATCH_GAP_EVENT, WATCH_GAP_SETTLE_MS, planWatchStopGaps } from '../src/domain/watchStopGapDomain.js';

export const WATCH_GAP_SOURCE = 'PROPOS_WATCH_STOP'; // 서버가 쓴 기록 — Pi 기록(HA_WATCHER)과 구분된다
export const WATCH_GAP_MARK = 'watch_gap_recorded';
const PI_SOURCE = 'HA_WATCHER';
const WATCH_CHECK_ID = 'DM-23';

/**
 * @param {{ query: Function }} db
 * @param {{ now?: Date }} [options]
 * @returns {Promise<{ items: number, recorded: number, covered: number }>} 채운 멈춤 수 · 새로 남긴 확인 불가 · Pi 기록이 있어 건너뛴 시점
 */
export async function recordWatchStopGaps(db, { now = new Date() } = {}) {
  const { rows: items } = await db.query(
    `SELECT i.id, i.property_id, i.opened_at, i.closed_at, c.cleaning_duration_hours,
            (SELECT MAX(e.server_time) FROM events e
              WHERE e.property_id = i.property_id AND e.source_system = $2 AND e.server_time <= i.opened_at) AS last_pi_at,
            (SELECT MAX(p.closed_at) FROM device_maintenance_items p
              WHERE p.property_id = i.property_id AND p.check_id = i.check_id AND p.id <> i.id AND p.closed_at < i.opened_at) AS previous_closed_at
       FROM device_maintenance_items i
       JOIN property_cleaning_config c ON c.property_id = i.property_id AND c.data_origin = 'REAL'
      WHERE i.check_id = $3 AND i.closed_at IS NOT NULL AND i.closed_at <= $1::timestamptz
        AND NOT i.history @> $4::jsonb
      ORDER BY i.closed_at, i.id`,
    [new Date(new Date(now).getTime() - WATCH_GAP_SETTLE_MS).toISOString(), PI_SOURCE, WATCH_CHECK_ID,
      JSON.stringify([{ event: WATCH_GAP_MARK }])],
  );

  let recorded = 0, covered = 0;
  for (const item of items) {
    const startCandidates = [item.last_pi_at ?? item.opened_at, item.previous_closed_at].filter(Boolean).map(v => new Date(v).getTime());
    const from = new Date(Math.max(...startCandidates));
    const to = new Date(item.closed_at);
    const [{ rows: reservationRows }, { rows: cleaningRows }, { rows: piRows }] = await Promise.all([
      db.query(
        `SELECT reservation_uid AS uid, check_in AS "checkIn", check_out AS "checkOut", status FROM property_reservations
          WHERE property_id = $1 AND data_origin = 'REAL' AND check_out > $2::timestamptz AND check_in < $3::timestamptz + INTERVAL '2 days'`,
        [item.property_id, from.toISOString(), to.toISOString()]),
      db.query(
        `SELECT id, checkout_at, cleaning_start_at, cleaning_end_at, status FROM cleaning_jobs
          WHERE property_id = $1 AND data_origin = 'REAL' AND checkout_at < $3::timestamptz AND checkout_at > $2::timestamptz - INTERVAL '2 days'`,
        [item.property_id, from.toISOString(), to.toISOString()]),
      db.query(
        `SELECT type, device_time AS "deviceTime", data->>'jobId' AS "jobId" FROM events
          WHERE property_id = $1 AND source_system = $4
            AND device_time > $2::timestamptz - INTERVAL '2 days' AND device_time < $3::timestamptz + INTERVAL '2 days'`,
        [item.property_id, from.toISOString(), to.toISOString(), PI_SOURCE]),
    ]);
    const plan = planWatchStopGaps({ from, to }, {
      reservationRows, cleaningRows, piRecords: piRows, durationHours: Number(item.cleaning_duration_hours ?? 2.5),
    });
    let written = 0;
    for (const event of plan.events) {
      const result = await insertEvent(db, {
        id: randomUUID(), property_id: item.property_id, type: WATCH_GAP_EVENT, device_time: new Date(event.deviceTime), data: event.data,
        source_system: WATCH_GAP_SOURCE, source_ref: `device_item:${item.id}:${event.phase}:${event.deviceTime}`,
      }, false);
      if (result.inserted) written += 1;
    }
    // 채운 표시 — 이력에 남겨 다시 하지 않고, 어느 구간을 어떻게 채웠는지 정비 항목에서 볼 수 있게
    await db.query(
      'UPDATE device_maintenance_items SET history = history || $2::jsonb, updated_at = NOW() WHERE id = $1',
      [item.id, JSON.stringify([{
        at: new Date(now).toISOString(), event: WATCH_GAP_MARK, from: from.toISOString(), to: to.toISOString(),
        recorded: written, points: plan.events.length, covered: plan.covered,
      }])],
    );
    recorded += written;
    covered += plan.covered;
  }
  return { items: items.length, recorded, covered };
}
