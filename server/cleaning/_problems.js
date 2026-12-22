/**
 * 청소 운영 문제 기록 (RF-32, DEC-08) — 상태를 되돌리지 않고 문제 이벤트로 남긴다.
 *
 * - cleaning_unassigned_at_start: 청소 시작 예정 시각이 됐는데 담당자가 없음 (청소 1건에 1번). 취소된 청소도 여기에 든다(DEC-14)
 *
 * events 표의 (숙소, 종류, 발생 시각) 중복 방지를 그대로 쓴다. 기록 실패는 로그만 — 이 기록 때문에 원래 처리가 실패하지 않게.
 */
import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { randomUUID } from "node:crypto";
import { insertEvent } from "../../src/infrastructure/eventRepository.js";
import { isCheckoutCancelled } from "./_reservationSync.js";
import { SERVER_PROBLEM_EVENT_TYPES } from "../../src/config/eventTypes.js";
import { ASSIGNED_STATUSES_SQL } from "../../src/domain/cleaningAssignedStatus.js";

const { CLEANING_UNASSIGNED_AT_START } = SERVER_PROBLEM_EVENT_TYPES;
export { CLEANING_UNASSIGNED_AT_START };

export const CLEANING_PROBLEM_SOURCE = "PROPOS_CLEANING";

/** @returns {Promise<{ inserted: boolean, id: string|null }>} 실패하면 { inserted: false, id: null } */
export async function recordCleaningProblem(db, { propertyId, type, deviceTime, data, sourceRef }) {
  try {
    return await insertEvent(db, {
      id: randomUUID(),
      property_id: propertyId,
      type,
      device_time: new Date(deviceTime),
      data,
      source_system: CLEANING_PROBLEM_SOURCE,
      source_ref: sourceRef,
    }, false);
  } catch (e) {
    console.error(`[cleaning-problem] ${type} 기록 실패 (${propertyId}):`, e?.message ?? e);
    return { inserted: false, id: null };
  }
}

// 정기 작업(아침·저녁, 청소 목록을 열어 두면 1분마다)이 놓치지 않도록 이틀 안의 시작만 본다
const UNASSIGNED_LOOKBACK = "2 days";

/**
 * 청소 시작 예정 시각에 담당자가 없던(배정완료·완료가 아닌) 실제 청소를 청소 1건에 1번 기록한다.
 * 발생 시각 = 청소 시작 예정 시각 + (같은 숙소·같은 시작 시각 청소 중 순번)ms — 퇴실 없는 청소처럼 시작 시각이 같은 두 청소가
 * DB 중복 방지(숙소·종류·발생 시각)에 걸리지 않게. 같은 청소는 시작 시각이 바뀌어도 다시 기록하지 않는다(출처 번호로 확인).
 * 손님 예약이 취소돼 퇴실이 없어진 청소는 뺀다. 청소 취소(CANCELLED)는 다시 배정해야 하는 상태라(D-017) 담당자 없음으로 센다 —
 * 손님 예약 취소로 청소를 먼저 취소했는데 예약 동기화 전에 시작 시각이 지나면 기록된다(달력의 지금 상태 항목도 같다).
 * 시작 시각의 상태는 배정 이력(RF-25)에서 시작 시각까지의 마지막 기록으로 본다(MP-Q1 ②, 2026-12-21 사용자 결정) —
 * 점검(아침·저녁, 청소 목록을 열어 두면 1분마다)이 늦게 돌아도 시작 뒤에 배정된 청소는 기록되고, 시작 때 배정돼 있던 청소는
 * 뒤에 담당자가 빠져도 기록되지 않는다. 배정(캘린더·관리자)·취소·의무 잇기는 모두 작업 번호와 함께 이력에 남는다 — 그래서
 * 시작 시각까지의 마지막 기록은 이 작업 번호의 기록에서 찾는다. 퇴실 시각이 바뀌어 새 의무로 이어진 청소도 옛 의무에서의 배정·취소를
 * 보고, 작업 번호가 없는 의무 기록(의무 생김 = 미배정, 의무 닫힘)은 이 작업의 배정을 말하지 않는다. 이 작업 번호의 시작 전 기록이
 * 없고 이 청소에 이력(지금 의무 또는 작업 번호)이 있으면 그때 미배정이었다. 이력 수집 전 청소 — 이력이 아예 없거나(퇴실 의무 번호
 * 없음) 이력을 처음 모을 때 옮겨 적은 기준선(MIGRATION_BASELINE)뿐인 청소 — 는 점검할 때의 상태로 본다. 기준선은 배정 변경이 아니다.
 * 한계: 퇴실 의무가 없는 동안의 배정은 이력에 남지 않는다(이력은 의무별) — 그동안 배정되고 시작 뒤에야 의무가 이어지면 시작 때
 * 미배정으로 남는다(docs/maintainability_plan.md 3.2절).
 * @returns {Promise<number>} 새로 기록한 건수
 */
export async function recordUnassignedAtStart(db, now = new Date()) {
  const { rows } = await db.query(
    `SELECT j.id, j.property_id, j.status, j.checkout_at, j.cleaning_start_at, j.reservation_uid,
            (SELECT COUNT(*) FROM cleaning_jobs k
              WHERE k.property_id = j.property_id AND k.cleaning_start_at = j.cleaning_start_at AND k.id < j.id) AS start_rank
       FROM cleaning_jobs j
       LEFT JOIN LATERAL (
         SELECT h.assignment_state FROM cleaning_assignment_history h
          WHERE h.cleaning_job_id = j.id AND h.occurred_at <= j.cleaning_start_at AND h.assignment_state <> 'TARGET_REMOVED'
          ORDER BY h.occurred_at DESC, h.recorded_at DESC, h.id DESC LIMIT 1
       ) at_start ON TRUE
      WHERE j.data_origin = 'REAL'
        AND CASE WHEN at_start.assignment_state IS NOT NULL THEN at_start.assignment_state <> 'ASSIGNED'
                 WHEN EXISTS (SELECT 1 FROM cleaning_assignment_history h
                               WHERE (h.cleaning_obligation_id = j.cleaning_obligation_id OR h.cleaning_job_id = j.id)
                                 AND h.change_reason <> 'MIGRATION_BASELINE') THEN TRUE
                 ELSE j.status NOT IN ${ASSIGNED_STATUSES_SQL} END
        AND j.cleaning_start_at <= $1::timestamptz
        AND j.cleaning_start_at > $1::timestamptz - INTERVAL '${UNASSIGNED_LOOKBACK}'
        AND NOT EXISTS (SELECT 1 FROM events e
                         WHERE e.property_id = j.property_id AND e.type = '${CLEANING_UNASSIGNED_AT_START}'
                           AND e.source_ref = 'cleaning_job:' || j.id || ':unassigned_at_start')
      ORDER BY j.cleaning_start_at ASC`,
    [new Date(now).toISOString()],
  );
  let recorded = 0;
  for (const job of rows) {
    if (await isCheckoutCancelled(db, job)) continue;
    const result = await recordCleaningProblem(db, {
      propertyId: job.property_id, type: CLEANING_UNASSIGNED_AT_START,
      deviceTime: new Date(job.cleaning_start_at).getTime() + (Number(job.start_rank) || 0),
      data: { jobId: job.id, status: job.status, checkoutAt: job.checkout_at ? new Date(job.checkout_at).toISOString() : null },
      sourceRef: `cleaning_job:${job.id}:unassigned_at_start`,
    });
    if (result.inserted) recorded++;
  }
  return recorded;
}
