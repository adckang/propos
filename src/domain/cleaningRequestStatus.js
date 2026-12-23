/**
 * 청소 요청 상태의 묶음 — 정본(MP-Q8 ②, 2026-12-22 사용자 결정, docs/maintainability_plan.md 3.3절 K3).
 *
 * 청소 일정의 상태(`cleaning_jobs.status`)는 열 개이고(DB 상태 제약 `cleaning_jobs_status_check`) 둘로 나뉜다.
 *   요청 중 여섯 — 담당자를 구하는 중: 요청 전·1~3순위 요청·전체 요청·전체 재알림
 *   끝난 넷 — 더 요청하지 않는다: 배정 완료·청소 완료·배정 실패·취소
 * 요청 단계를 더하거나(예: 4순위·두 번째 재알림) 끝난 상태를 더하면 이 두 목록과 DB 상태 제약만 고친다 — 나머지 묶음은 둘에서 만든다.
 * 누구에게 언제까지 요청하는지는 작업봇이 정하므로(BND-01) 작업봇 영역(WRK.2)에 둔다. 다른 봇은 읽기만 한다.
 * 시험 tests/unit/s190이 두 목록이 DB 상태 제약의 열 개를 빠짐없이, 겹치지 않게 나누는지 대조한다.
 */

/** 요청 중 — 담당자를 구하는 중인 청소 */
export const REQUESTING_CLEANING_STATUSES = Object.freeze([
  'PENDING', 'NOTIFYING_VIP_1', 'NOTIFYING_VIP_2', 'NOTIFYING_VIP_3', 'NOTIFYING_BULK', 'BULK_REMINDED',
]);

/** 끝난 청소 — 더 요청하지 않는다(배정 완료·청소 완료·배정 실패·취소) */
export const REQUEST_ENDED_STATUSES = Object.freeze(['ASSIGNED', 'COMPLETED', 'ESCALATED', 'CANCELLED']);

/** 청소 일정 상태 열 개 전체 — DB 상태 제약과 같다 */
export const CLEANING_JOB_STATUSES = Object.freeze([...REQUESTING_CLEANING_STATUSES, ...REQUEST_ENDED_STATUSES]);

/** 아직 담당자가 없는 청소 = 요청 중 + 배정 실패(운영자가 배정할 수 있다) — 언제든 취소할 수 있고, 담당자가 캘린더 칸을 예약하면 배정된다 */
export const UNASSIGNED_OPEN_STATUSES = Object.freeze([...REQUESTING_CLEANING_STATUSES, 'ESCALATED']);

/** 요청이 나간 청소 = 요청 중에서 요청 전을 빼고 배정 실패를 더한 것 — 담당자가 예약할 수 있게 그날 칸이 열려 있어야 한다 */
export const REQUEST_SENT_STATUSES = Object.freeze([
  ...REQUESTING_CLEANING_STATUSES.filter(status => status !== 'PENDING'), 'ESCALATED',
]);

/** SQL에서 쓰는 같은 목록 — `status IN ${toSqlList(list)}` = `status IN ('A','B')` */
export const toSqlList = statuses => `(${statuses.map(status => `'${status}'`).join(',')})`;
