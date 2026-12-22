/**
 * cleaning_jobs 집계 저장소 — 청소 스케줄 할당 성공률(지표 7)용.
 * db는 인자로 주입 ({ query }) — eventRepository와 동일 방식.
 */

import { cleaningAssignmentIssueLabel } from "../domain/monthlyCalendarDomain.js";
import { checkoutGoneSql } from "./checkoutGoneSql.js";
import { ASSIGNED_STATUSES_SQL } from "../domain/cleaningAssignedStatus.js";

// 예약이 사라져 퇴실이 없어진 날의 청소는 세지 않는다 — 그날은 청소할 일이 없었다(상태 = 스케줄, DEC-39). 취소했든 그대로 뒀든
// 배정률·지난 청소 문제에 들어가지 않는다. 판단은 서버의 발송 확인·운영자 알림과 같은 규칙. 예약 기록이 없는 날은 그대로 센다
const CHECKOUT_STILL_THERE = `NOT (${checkoutGoneSql({ property: "j.property_id", checkout: "j.checkout_at", uid: "j.reservation_uid" })})`;

/**
 * 기간 내 체크아웃(checkout_at) 기준 청소 잡 수.
 *   created  = 퇴실이 남은 날의 청소 잡 수 (지표 7 분모). 취소(CANCELLED)한 청소도 센다 — 다시 배정해야 하는 미배정이다
 *              (MP-Q1 ④, 2026-12-21 사용자 결정. 지난 캘린더의 "청소 미배정(취소)"처럼 작업마다 센다 — 같은 숙소·같은 날
 *              작업이 둘 이상인 드문 날도 작업마다다. 미래 레포트는 그날 하나를 고른다(DEC-05, classifyDayCleaningItems))
 *   assigned = 그 중 ASSIGNED + COMPLETED (지표 7 분자)
 *
 * @param {object} db
 * @param {{ from: Date, to: Date }} range - to 포함
 * @param {string[]|null} propertyIds - null=전체, []=DB 호출 없이 0, [...]=ANY 필터
 * @returns {Promise<{ created: number, assigned: number }>}
 */
export async function queryCleaningJobCounts(db, range, propertyIds = null) {
  if (Array.isArray(propertyIds) && propertyIds.length === 0) {
    return { created: 0, assigned: 0 };
  }

  const params = [range.from, range.to];
  let where = `j.checkout_at >= $1 AND j.checkout_at <= $2 AND ${CHECKOUT_STILL_THERE}`;
  if (Array.isArray(propertyIds)) {
    where += " AND j.property_id = ANY($3::text[])";
    params.push(propertyIds);
  }

  const { rows } = await db.query(
    `SELECT
       COUNT(*)                                                       AS created,
       COUNT(*) FILTER (WHERE j.status IN ${ASSIGNED_STATUSES_SQL})  AS assigned
     FROM cleaning_jobs j
     WHERE ${where}`,
    params
  );

  return {
    created:  Number(rows[0]?.created)  || 0,
    assigned: Number(rows[0]?.assigned) || 0,
  };
}

/**
 * queryCleaningJobCounts과 같은 집계를 숙소별로 나눠서 반환한다(월간 인사이트 REPEAT/CONCENTRATION,
 * D-027 전용 — 기존 queryCleaningJobCounts는 그대로 두고 새로 추가한 함수라 기존 호출부에는
 * 영향 없음).
 *
 * @param {object} db
 * @param {{ from: Date, to: Date }} range
 * @param {string[]} propertyIds - 빈 배열이면 DB 호출 없이 빈 배열 반환
 * @returns {Promise<{ property_id: string, created: number, assigned: number }[]>}
 */
export async function queryCleaningJobCountsByProperty(db, range, propertyIds) {
  if (!Array.isArray(propertyIds) || propertyIds.length === 0) return [];

  const { rows } = await db.query(
    `SELECT
       j.property_id,
       COUNT(*)                                                       AS created,
       COUNT(*) FILTER (WHERE j.status IN ${ASSIGNED_STATUSES_SQL})  AS assigned
     FROM cleaning_jobs j
     WHERE j.checkout_at >= $1 AND j.checkout_at <= $2
       AND j.property_id = ANY($3::text[])
       AND ${CHECKOUT_STILL_THERE}
     GROUP BY j.property_id`,
    [range.from, range.to, propertyIds]
  );

  return rows.map(r => ({
    property_id: r.property_id,
    created:  Number(r.created)  || 0,
    assigned: Number(r.assigned) || 0,
  }));
}

/**
 * 이미 체크아웃 시각이 지났지만 배정/완료되지 않은 청소 잡을 문제 아이템으로 반환한다.
 * 미래 잡은 아직 문제가 아니므로 now 이후는 조회하지 않는다. 퇴실이 없어진 날의 잡은 문제가 아니다(DEC-39).
 */
export async function queryCleaningIssueItems(db, range, propertyIds = null, now = new Date()) {
  if (Array.isArray(propertyIds) && propertyIds.length === 0) return [];

  const cappedTo = new Date(Math.min(range.to.getTime(), now.getTime()));
  if (cappedTo < range.from) return [];

  const params = [range.from, cappedTo];
  let where = `j.checkout_at >= $1 AND j.checkout_at <= $2 AND j.status NOT IN ${ASSIGNED_STATUSES_SQL} AND ${CHECKOUT_STILL_THERE}`;
  if (Array.isArray(propertyIds)) {
    where += " AND j.property_id = ANY($3::text[])";
    params.push(propertyIds);
  }

  const { rows } = await db.query(
    `SELECT j.id, j.property_id, j.checkout_at, j.status
       FROM cleaning_jobs j
      WHERE ${where}
      ORDER BY j.checkout_at ASC`,
    params
  );

  return rows.map(row => ({
    property_id: row.property_id,
    occurred_at: row.checkout_at,
    category: 'CLEANING',
    type: 'cleaning_assignment_issue',
    label: cleaningAssignmentIssueLabel(row.status),
    detail: { status: row.status, jobId: row.id },
  }));
}
