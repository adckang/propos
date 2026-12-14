/**
 * 앱 알림 이름표 — 청소·단계마다 하나(DEC-38, error_observability.md 10.2). 알림 서버가 응답을 잃어 같은 알림을 두 번 보내도
 * 안드로이드 알림 목록은 같은 이름표의 알림을 하나로 바꿔 보여 준다(앱이 꺼져 있거나 뒤에 있을 때 — 앱을 보고 있을 때는 앱 화면이
 * 받은 메시지마다 처리한다). 단계(request·bulk·remind·assigned·cancelled·day-before)가 다르면 서로 덮지 않는다 — 취소 알림이 와도
 * 앞서 받은 요청 알림은 목록에 남는다.
 * 순수 함수라 따로 둔다 — 시험 대역이 `_push.js`·`_notify.js`를 통째로 바꿔 끼워도 같은 이름표를 쓰게.
 */
export const pushTag = (jobId, step) => `propos-job-${jobId}-${step}`;
