/**
 * 청소 "배정됨"의 기본 뜻 — 담당자가 정해진 청소 = 배정 완료(ASSIGNED)·청소 완료(COMPLETED).
 * 정본은 이 값이다(MP-Q1 ①, docs/maintainability_plan.md 3.2절). 배정 여부는 작업봇이 정하므로(BND-01) 작업봇 영역(WRK.4)에 둔다 —
 * 다른 봇은 이 값을 읽기만 한다(MP-Q5, 2026-12-22 사용자 결정. 그 전 이름은 cleaningStatsDomain.js). 실제 숙소는 이 두 상태면 담당자가 있다 —
 * 캘린더 배정·관리자 직접 배정 모두 담당자를 함께 넣는다. 코드·SQL은 이 값(과 아래 SQL 조각)을 쓰고 목록을 따로 적지 않는다
 * (MP-4, 2026-12-22 사용자 결정). 지난 마이그레이션 SQL 파일(data/)은 그때 적은 그대로 둔다.
 */
export const ASSIGNED_STATUSES = new Set(['ASSIGNED', 'COMPLETED']);

/** SQL에서 쓰는 같은 목록 — `status IN ${ASSIGNED_STATUSES_SQL}` = `status IN ('ASSIGNED','COMPLETED')` */
export const ASSIGNED_STATUSES_SQL = `(${[...ASSIGNED_STATUSES].map(status => `'${status}'`).join(',')})`;
