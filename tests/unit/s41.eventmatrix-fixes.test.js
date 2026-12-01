/**
 * s41 — EventMatrixPanel 버그 픽스 TC
 *
 * 검증 항목:
 *   A. pctColor / pctBg named export
 *      — metricRowDomain.js 내부 함수로만 존재 → EventMatrixPanel.jsx:95 에서
 *        pctColor(avgScore) 호출 시 ReferenceError (안심지수 렌더 크래시)
 *      — 목표: export 후 EventMatrixPanel이 import해 사용
 *
 * 시작 시 A 그룹은 전부 FAIL (pctColor/pctBg not exported). 구현 후 전부 PASS.
 *
 * (예전 B 그룹 "로딩 상태 계약 — noData vs null/null"은 같은 입력·더 많은 단언을 가진
 *  s40 "computeMetricRowDisplay — noData 모드 / ratio 모드"와 겹쳐 지웠다 — TCR-05.)
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { pctColor, pctBg } from '../../src/domain/metricRowDomain.js';

// ══════════════════════════════════════════════════════════════════════════
// A. pctColor named export
//    경계값: 90 (green 하한), 70 (amber 하한), 69 (red 상한)
// ══════════════════════════════════════════════════════════════════════════

describe('pctColor — named export', () => {

  test('pct=100 → green (#059669)', () => {
    assert.equal(pctColor(100), '#059669');
  });

  test('pct=90 → green (경계 포함)', () => {
    assert.equal(pctColor(90), '#059669');
  });

  test('pct=89 → amber (#d97706)', () => {
    assert.equal(pctColor(89), '#d97706');
  });

  test('pct=70 → amber (경계 포함)', () => {
    assert.equal(pctColor(70), '#d97706');
  });

  test('pct=69 → red (#dc2626)', () => {
    assert.equal(pctColor(69), '#dc2626');
  });

  test('pct=0 → red', () => {
    assert.equal(pctColor(0), '#dc2626');
  });
});

// ══════════════════════════════════════════════════════════════════════════
// A. pctBg named export
//    pctColor와 동일 경계 — 배경색 반환
// ══════════════════════════════════════════════════════════════════════════

describe('pctBg — named export', () => {

  test('pct=90 → green bg (#dcfce7)', () => {
    assert.equal(pctBg(90), '#dcfce7');
  });

  test('pct=89 → amber bg (#fef9c3)', () => {
    assert.equal(pctBg(89), '#fef9c3');
  });

  test('pct=70 → amber bg (경계 포함)', () => {
    assert.equal(pctBg(70), '#fef9c3');
  });

  test('pct=69 → red bg (#fee2e2)', () => {
    assert.equal(pctBg(69), '#fee2e2');
  });
});
