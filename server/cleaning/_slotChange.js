/**
 * 체크아웃 시각·청소 시간이 바뀌어도 퇴실 하나에 청소 일정 하나(DEC-05) — DEC-28, 2026-11-30.
 *
 * Airbnb 달력에는 날짜만 있어 퇴실 시각은 숙소 설정의 체크아웃 시각으로 붙인다. 청소 일정은 "숙소 + 퇴실 시각"으로 찾으므로,
 * 설정을 11시 → 12시로 바꾸면 다음 예약 가져오기가 같은 퇴실을 "12시 퇴실"로 보고 일정을 하나 더 만들었다(옛 11시 일정은 그대로 —
 * 같은 날 2개, 둘 다 요청이 나감). 그래서
 *   ① 설정을 저장할 때 앞으로의 요청 전(PENDING) 일정은 새 시간으로 옮긴다. 요청이 나갔거나 배정된 일정은 그대로 두고 운영자에게 알린다 —
 *      담당자에게 간·담당자가 예약한 시간이 그대로여야 하고, 요청 진행 검사가 시각으로 같은 일정인지 확인하기 때문이다(시각을 바꾸면 진행 중인
 *      요청이 멈춘다). 맞추는 건 운영자 몫(예외는 사람에게).
 *   ② 일정을 만드는 곳(매일 예약 가져오기·15일 월간 작업·관리자 일괄 등록·백필)은 그 숙소의 그 한국 날짜에 다른 시각의 살아 있는 일정이
 *      이미 있으면 새로 만들지 않는다. 취소된 일정은 같은 예약의 것만 — 운영자가 취소한 청소를 시각만 바뀌었다고 되살리지 않되, 취소된 옛 예약의
 *      일정이 그날 새 예약의 청소를 막지 않게.
 */
import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
// 요청 보내기 모듈(_dispatch.js)을 끌어오지 않도록 계산은 순수 규칙에서 가져온다(_dispatch.js 도 같은 함수를 다시 내보낸다)
import { calcCleaningTimes } from "../../src/domain/cleaningDispatchRule.js";
import { toKstDateKey } from "../../src/domain/monthlyCalendarDomain.js";
import { cleaningSlotLabel } from "../../src/domain/cleaningSlotSettingsDomain.js";

/**
 * 그 숙소·그 한국 날짜에 다른 시각으로 이미 있어 이 퇴실에 쓸 청소 일정(없으면 null — 평소처럼 그 시각으로 만들거나 그 시각 일정을 쓴다).
 *   - 살아 있는(취소 안 된) 다른 시각 일정 — 그 시각 그대로의 살아 있는 일정이 없을 때만(있으면 그것을 쓴다: 이 규칙 전에 생긴 같은 날 두
 *     일정 중 지금 시각의 것. 그 시각에 취소된 일정만 있으면 살아 있는 다른 시각 일정을 쓴다)
 *   - 같은 예약의 취소된 다른 시각 일정 — 그 시각 일정이 아예 없을 때만(운영자가 취소한 청소를 되살리지 않게)
 * 살아 있는 일정을 먼저 고른다.
 * @param {{ query: Function }} db
 * @param {{ propertyId: string, checkoutAt: string|Date, reservationUid?: string|null }} target 새로 만들려는 일정의 퇴실 시각·예약 번호
 */
export async function sameDayJobAtOtherTime(db, { propertyId, checkoutAt, reservationUid = null }) {
  const { rows: [job] } = await db.query(
    `SELECT j.id, j.status, j.checkout_at FROM cleaning_jobs j
      WHERE j.property_id=$1 AND j.checkout_at <> $2::timestamptz
        AND (j.checkout_at AT TIME ZONE 'Asia/Seoul')::date = ($2::timestamptz AT TIME ZONE 'Asia/Seoul')::date
        AND (
          (j.status <> 'CANCELLED' AND NOT EXISTS (SELECT 1 FROM cleaning_jobs exact
             WHERE exact.property_id=$1 AND exact.checkout_at=$2::timestamptz AND exact.status <> 'CANCELLED'))
          OR (j.status = 'CANCELLED' AND j.reservation_uid = $3 AND NOT EXISTS (SELECT 1 FROM cleaning_jobs exact
             WHERE exact.property_id=$1 AND exact.checkout_at=$2::timestamptz))
        )
      ORDER BY (j.status = 'CANCELLED'), j.checkout_at LIMIT 1`,
    [propertyId, new Date(checkoutAt).toISOString(), reservationUid],
  );
  return job ?? null;
}

const REQUEST_LABEL = { ASSIGNED: "배정", ESCALATED: "수동배정 필요" };
const NOT_MOVED_LABEL = { past: "요청 전 — 새 시간이 이미 지나 못 옮김", blocked: "요청 전 — 못 옮김, 확인 필요" };

/**
 * 설정 저장 때 — 앞으로의 청소 일정을 새 체크아웃 시각·청소 시간에 맞춘다. 요청 전 일정은 옮기고, 요청이 나갔거나 배정된 일정은 그대로 둔 채
 * 목록으로 돌려준다(체크아웃 시각이 달라진 것만). 요청 전이어도 못 옮기는 일정도 그 목록에 넣는다 — 첫 요청이 이미 시작된 일정(보내는 중·
 * 재시도 대기 등: 시각을 바꾸면 그 요청이 "일정이 바뀜"으로 멈춘다), 새 시간이 이미 지난 일정(오늘 퇴실을 더 이르게 바꾼 경우 — 요청이 안
 * 나간다), 옮길 자리(같은 시각)에 다른 일정이 있거나 그 사이 요청이 나간 일정. 한 건이 실패해도 나머지는 계속한다(실패 수를 돌려준다).
 * @returns {Promise<{ moved: number, failed: number, kept: { checkout_at: string, status: string, cleaner_name: string|null }[] }>}
 */
export async function moveFutureJobsToSlot(db, { propertyId, checkoutHour, durationHours }) {
  const { rows } = await db.query(
    `SELECT j.id, j.status, j.checkout_at, j.cleaning_end_at, c.name AS cleaner_name
       FROM cleaning_jobs j LEFT JOIN cleaners c ON c.id = j.assigned_cleaner_id
      WHERE j.property_id=$1 AND j.status NOT IN ('CANCELLED','COMPLETED') AND j.checkout_at > NOW()
      ORDER BY j.checkout_at`,
    [propertyId],
  );
  let moved = 0, failed = 0;
  const kept = [];
  for (const job of rows) {
    const { cleaning_start_at: start, cleaning_end_at: end } = calcCleaningTimes(toKstDateKey(job.checkout_at), checkoutHour, durationHours);
    const sameStart = new Date(job.checkout_at).getTime() === start.getTime();
    if (job.status !== "PENDING") {
      if (!sameStart) kept.push(job);
      continue;
    }
    if (sameStart && new Date(job.cleaning_end_at).getTime() === end.getTime()) continue;
    if (start.getTime() <= Date.now()) { kept.push({ ...job, notMoved: "past" }); continue; }
    try {
      const { rowCount } = await db.query(
        `UPDATE cleaning_jobs SET checkout_at=$2, cleaning_start_at=$2, cleaning_end_at=$3, updated_at=NOW()
          WHERE id=$1 AND status='PENDING' AND checkout_at=$4
            AND NOT EXISTS (SELECT 1 FROM cleaning_jobs other
                             WHERE other.property_id=cleaning_jobs.property_id AND other.checkout_at=$2 AND other.id<>$1)
            AND NOT EXISTS (SELECT 1 FROM cleaning_notifs n WHERE n.job_id=$1 AND n.initial_delivery_state IS NOT NULL)`,
        [job.id, start.toISOString(), end.toISOString(), new Date(job.checkout_at).toISOString()],
      );
      if (rowCount) moved++;
      else kept.push({ ...job, notMoved: "blocked" }); // 첫 요청이 시작됐거나 새 시간 자리에 다른 일정, 또는 그 사이 요청이 나감 — 운영자가 본다
    } catch (e) {
      failed++;
      console.error(`[slot-change] 청소 일정 옮기기 실패 (${propertyId}/${toKstDateKey(job.checkout_at)}):`, e.code ?? e.message);
    }
  }
  return { moved, failed, kept };
}

/** 운영자 Slack 한 줄 — 옮긴 수, 그대로 둔(요청·배정된) 일정 목록, 칸(블로커)은 자동으로 안 바뀐다는 안내 */
export function describeSlotChange(propertyName, { moved, failed = 0, kept }, { checkoutHour, durationHours }) {
  const slot = cleaningSlotLabel(checkoutHour, durationHours);
  const keptText = kept.map(job => {
    const [, m, d] = toKstDateKey(job.checkout_at).split("-");
    const label = NOT_MOVED_LABEL[job.notMoved]
      ?? (job.status === "ASSIGNED" ? `${job.cleaner_name ?? "담당자"} ${REQUEST_LABEL.ASSIGNED}` : REQUEST_LABEL[job.status] ?? "요청 중");
    return `${Number(m)}/${Number(d)}(${label})`;
  }).join(", ");
  return `[PROPOS] 🕐 ${propertyName} 청소 시간대가 ${slot}로 바뀌었어요 — 요청 전 청소 일정 ${moved}건을 새 시간으로 옮겼어요.`
    + (kept.length ? ` ⚠️ 옛 시간 그대로 둔 청소 일정 ${kept.length}건 — 담당자와 시간을 맞춰 주세요: ${keptText}.` : "")
    + (failed ? ` ⚠️ ${failed}건은 옮기다 실패했어요(옛 시간 그대로) — 청소 일정 화면에서 확인해 주세요.` : "")
    + " 예약 캘린더 칸(블로커)과 구글 예약 일정 시간은 자동으로 바뀌지 않아요.";
}
