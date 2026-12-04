/**
 * S08 단위 테스트 — S05 월말 정산 자동 트리거 유틸
 * node --test tests/unit/s08.monthstart.test.js
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { getSettlementPeriod, isSettlementDay } from "../../src/utils/settlementSchedule.js";

// ============================================================
// TC-MS-001 ~ TC-MS-007
// ============================================================

describe('settlementSchedule — TC-MS-001 ~ TC-MS-007', () => {

  test('TC-MS-001: 1일이면 isSettlementDay() === true', () => {
    assert.ok(isSettlementDay(new Date('2026-04-01T00:00:00')));
    assert.ok(isSettlementDay(new Date('2026-01-01T23:59:59')));
    assert.ok(isSettlementDay(new Date('2026-12-01T12:00:00')));
  });

  test('TC-MS-002: 1일이 아니면 isSettlementDay() === false', () => {
    assert.ok(!isSettlementDay(new Date('2026-04-02T00:00:00')));
    assert.ok(!isSettlementDay(new Date('2026-04-15T00:00:00')));
    assert.ok(!isSettlementDay(new Date('2026-04-30T23:59:59')));
  });

  test('TC-MS-003: getSettlementPeriod() — 1월이면 전년도 12월 반환', () => {
    const p = getSettlementPeriod(new Date(2026, 0, 1));
    assert.equal(p.year,  2025);
    assert.equal(p.month, 12);
    assert.equal(p.label, '2025년 12월');
  });

  test('TC-MS-004: getSettlementPeriod() — 4월이면 3월 반환', () => {
    const p = getSettlementPeriod(new Date(2026, 3, 1));
    assert.equal(p.year,  2026);
    assert.equal(p.month, 3);
    assert.equal(p.label, '2026년 3월');
  });

  test('TC-MS-005: getSettlementPeriod() — 12월이면 11월 반환', () => {
    const p = getSettlementPeriod(new Date(2026, 11, 1));
    assert.equal(p.year,  2026);
    assert.equal(p.month, 11);
    assert.equal(p.label, '2026년 11월');
  });

  test('TC-MS-006: isSettlementDay(undefined) — 현재 날짜로 처리 (에러 없음)', t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 3, 30, 23, 59, 59, 999) });
    assert.equal(isSettlementDay(), false);
    t.mock.timers.tick(1);
    assert.equal(isSettlementDay(), true);
  });

  test('TC-MS-007: getSettlementPeriod(undefined) — 현재 날짜 기준 전월 반환 (에러 없음)', t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2025, 11, 31, 23, 59, 59, 999) });
    assert.deepEqual(getSettlementPeriod(), { year: 2025, month: 11, label: '2025년 11월' });
    t.mock.timers.tick(1);
    assert.deepEqual(getSettlementPeriod(), { year: 2025, month: 12, label: '2025년 12월' });
  });

});
