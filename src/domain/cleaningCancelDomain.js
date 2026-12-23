/**
 * 청소 관리 › 청소 일정의 "취소" 버튼 — 화면에서 취소할 수 있는 일정과, 배정된 청소를 취소하기 전 한 번 더 묻는 문장(DEC-39, 2026-12-15).
 *
 * 요청 전·요청 중·배정 실패는 언제든 취소할 수 있다. 담당자가 배정된 청소는 청소 시작 전까지만 — 시작한 뒤에는 담당자가 이미 와 있거나
 * 청소를 마쳤을 수 있다. 예약이 사라져 퇴실이 없어진 날의 배정된 청소를 운영자가 정리하는 것이 주된 쓰임이다(안내 문서 checkout-gone).
 * 서버 취소(PATCH /api/cleaning/jobs)도 이 함수로 시작한 배정 청소를 거절하고(409), 배정된 담당자에게 취소를 알리고(못 알리면
 * 운영자 Slack) 담당자의 구글 예약을 지운다.
 */

import { UNASSIGNED_OPEN_STATUSES } from './cleaningRequestStatus.js';

// 언제든 취소할 수 있는 청소 = 아직 담당자가 없는 청소(요청 전·요청 중·배정 실패)
const CANCELLABLE_ANY_TIME = new Set(UNASSIGNED_OPEN_STATUSES);

/**
 * @param {{ status?: string, cleaning_start_at?: string }} job
 * @param {number} [now]
 */
export function canCancelCleaningJob(job, now = Date.now()) {
  if (CANCELLABLE_ANY_TIME.has(job?.status)) return true;
  if (job?.status !== 'ASSIGNED') return false;
  // 서버는 DB의 Date 객체를, 화면은 ISO 문자열을 넘긴다 — 둘 다 같은 시각으로 읽는다. 시각이 없으면 취소하지 않는다
  const startMs = job.cleaning_start_at == null ? NaN : new Date(job.cleaning_start_at).getTime();
  return Number.isFinite(startMs) && startMs > now;
}

/** 배정된 청소는 바로 취소하지 않고 한 번 더 묻는다 — 오기로 한 사람의 일정이 바뀐다 */
export const needsCancelConfirm = job => job?.status === 'ASSIGNED';

/**
 * 배정된 청소를 취소하기 전 확인 문장.
 * checkoutGone = 서버가 같은 규칙(퇴실이 없어진 날)으로 준 값. false 는 "없어졌다고 볼 근거가 없다"(예약이 살아 있거나 예약 기록이
 * 아예 없는 날)라 "퇴실이 있다"고 단정하지 않는다. 모르면(일정 조회 실패) 확인하지 못했다고 알린다 — 퇴실이 남은 날을 취소하면
 * 그날 청소할 사람이 없어진다.
 *
 * 구글 예약은 일정에 예약 번호(google_event_id)가 있을 때만 지운다고 말한다 — 서버도 그때만 지운다(관리자 수동 배정은 없을 수 있다).
 * 취소 알림도 담당자에게 닿을 때만 간다고 말한다 — 앱 연결이 끊겨 있으면(cleaner_reachable false, 일정 한 건 조회가 준다) 직접 연락하라고 알린다.
 *
 * @param {{ cleaner_name?: string|null, google_event_id?: string|null, cleaner_reachable?: boolean|null }} job
 * @param {boolean|null|undefined} checkoutGone
 * @returns {{ title: string, effect: string, warning: string|null }}
 */
export function assignedCancelConfirm(job, checkoutGone) {
  const who = job?.cleaner_name ? `${job.cleaner_name}님` : '담당자';
  let warning = null;
  if (checkoutGone === false) warning = '이 날 퇴실은 없어지지 않았어요 — 취소하면 이 날 청소할 사람이 없어요.';
  else if (checkoutGone !== true) warning = '이 날 퇴실이 남아 있는지 확인하지 못했어요 — 퇴실이 있으면 취소 뒤 청소할 사람이 없어요.';
  let effect = job?.google_event_id ? `${who}에게 취소 알림이 가고 구글 예약이 지워져요.` : `${who}에게 취소 알림이 가요.`;
  if (job?.cleaner_reachable === false) {
    effect = `${who} 앱이 연결돼 있지 않아 취소 알림이 가지 않아요. 직접 연락해 주세요.${job.google_event_id ? ' 구글 예약은 지워져요.' : ''}`;
  }
  return { title: `${who} 배정을 취소할까요?`, effect, warning };
}
