/**
 * 청소 "배정됨"의 기본 뜻 — 담당자가 정해진 청소 = 배정 완료(ASSIGNED)·청소 완료(COMPLETED).
 * 정본은 이 값이다(MP-Q1 ①, docs/maintainability_plan.md 3.2절). 실제 숙소는 이 두 상태면 담당자가 있다 —
 * 캘린더 배정·관리자 직접 배정 모두 담당자를 함께 넣는다. 다른 파일에 따로 적힌 같은 목록은 MP-4에서 이 값을 쓰게 바꾼다.
 */
export const ASSIGNED_STATUSES = new Set(['ASSIGNED', 'COMPLETED']);
