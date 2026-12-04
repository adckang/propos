/**
 * 담당자를 가리키는 Slack·로그 문구에 쓰는 표시 이름 — 이름만 싣고 전화번호는 싣지 않는다(RF-57·RF-60).
 * 이름이 비었거나 빈칸뿐이면 "이름 없음"(담당자 목록과 같은 말, DEC-20).
 * 순수 함수라 따로 둔다 — 시험 대역이 `_notify.js`·`_slack.js`를 통째로 바꿔 끼워도 같은 규칙을 쓰게.
 */
export const cleanerLabel = cleaner => cleaner?.name?.trim() || "이름 없음";
