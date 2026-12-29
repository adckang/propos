/**
 * 운영자 조치 안내 링크 — DEC-36(error_observability.md 10.2).
 *
 * 사람이 움직여야 하는 Slack 알림 끝에만 `할 일: <안내 문서#앵커>` 한 줄을 붙인다(postSlack 의 runbook 옵션). 지금 문장은 그대로다.
 * 안내 문서는 공개 저장소의 docs/operator-runbook.md — 로그인 없이 열리므로 비밀값을 넣지 않는다.
 * 앵커는 그 문서의 <a id="…"> 와 같아야 한다(TC-RUNTIME-RUNBOOK-LINKS 가 본다).
 */
export const RUNBOOK_URL = 'https://github.com/adckang/propos/blob/main/docs/operator-runbook.md';

export const RUNBOOK = Object.freeze({
  assignFailed: 'assign-failed',
  unregisteredCleaner: 'unregistered-cleaner',
  checkoutGone: 'checkout-gone',
  cleaningCancelled: 'cleaning-cancelled',
  slotChangeFailed: 'slot-change-failed',
  dayBeforeFailed: 'day-before-failed',
  workerApp: 'worker-app',
  googleToken: 'google-token',
  googleWatch: 'google-watch',
  guestComplaint: 'guest-complaint',
  monthlyBatch: 'monthly-batch',
  serverErrors: 'server-errors',
  reservationImport: 'reservation-import',
  watcherStopped: 'watcher-stopped',
});

/** 알림 끝에 붙는 한 줄 */
export const runbookLine = anchor => `할 일: ${RUNBOOK_URL}#${anchor}`;
