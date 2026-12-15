/**
 * "퇴실이 없어진 청소" 규칙(SQL 조각) — 한 곳(RF-16). 서버의 발송 확인·운영자 알림·칸 열기·청소 일정 목록
 * (server/cleaning/_reservationSync.js가 다시 내보낸다)과 레포트의 지난 청소 문제·배정률(cleaningJobRepository.js, DEC-39)이 같이 쓴다.
 *
 * 그 날짜(KST)에 살아 있는 예약이 없고, 그 날짜의 예약이 취소로 표시됐거나 작업이 만들어진 예약(같은 번호)이 취소·다른 날로
 * 옮겨졌으면 해당. 예약 기록이 아예 없는 날(다른 경로로 만든 작업 등)은 판단 근거가 없어 해당하지 않는다.
 * 인자는 바깥 질의의 열 — 예약 표에도 같은 이름의 열(property_id·reservation_uid)이 있으니 별칭을 붙여 넘긴다(예: 'j.property_id').
 */
const kstDate = expr => `(${expr} AT TIME ZONE 'Asia/Seoul')::date`;

/** @param {{ property: string, checkout: string, uid: string }} columns */
export function checkoutGoneSql({ property, checkout, uid }) {
  return `NOT EXISTS (SELECT 1 FROM property_reservations r
                       WHERE r.property_id = ${property} AND r.status = 'ACTIVE' AND ${kstDate('r.check_out')} = ${kstDate(checkout)})
    AND (EXISTS (SELECT 1 FROM property_reservations r
                  WHERE r.property_id = ${property} AND r.status = 'CANCELLED' AND ${kstDate('r.check_out')} = ${kstDate(checkout)})
      OR EXISTS (SELECT 1 FROM property_reservations r
                  WHERE r.property_id = ${property} AND r.reservation_uid = ${uid}
                    AND (r.status <> 'ACTIVE' OR ${kstDate('r.check_out')} <> ${kstDate(checkout)})))`;
}
