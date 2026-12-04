/**
 * s64 — "발견된 패턴"(insightDomain) 상세 팝업 + 디테일뷰 연결 (D-028)
 *
 * 사용자 요청: "화살표 누르면 아래팝업창뜨는기능 있자나 그런식으로 구체적인 문제 내역과
 * 해야할일을 상세하게 띄워주는게좋겠어" + "그 팝업의 상세데이터를 누르면 디테일뷰로
 * 자연스럽게 연결가능할지도 검토하자".
 *
 * 팝업은 인사이트 모양에 따라 3가지: property_items(REPEAT/CONCENTRATION, 건별 드릴다운 가능한
 * 6개 지표) / property_no_history(REPEAT/CONCENTRATION, cleaning_assign — 건별 기록 자체가 없음)
 * / scope_comparison(MONTH_OVER_MONTH/CONSECUTIVE, 숙소가 특정 안 됨 — 기간별 비교 수치).
 *
 * 팝업·날짜 이동은 s40 브라우저 시험(E2E-006·007)이 검증한다.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  insightDrilldownShape,
  describeInsightAction,
  buildScopeComparisonRows,
} from '../../src/domain/insightActionGuideDomain.js';
import {
  detectMonthOverMonthInsights,
  detectConsecutiveInsights,
} from '../../src/domain/insightDomain.js';

// ── L1: insightActionGuideDomain ─────────────────────────────────────────────
describe('insightDrilldownShape — 인사이트 모양 판정', () => {
  test('숙소가 특정된(propertyId 있음) + 건별 드릴다운 가능한 지표 → property_items', () => {
    for (const metricKey of ['pre_stay_optimization', 'post_checkout_energy', 'post_checkout_security', 'vacant_energy', 'post_cleaning_security', 'cleaning_time']) {
      assert.equal(insightDrilldownShape({ propertyId: 'p1', metricKey }), 'property_items', metricKey);
    }
  });

  test('숙소가 특정됐지만 cleaning_assign은 건별 기록이 없어 property_no_history', () => {
    assert.equal(insightDrilldownShape({ propertyId: 'p1', metricKey: 'cleaning_assign' }), 'property_no_history');
  });

  test('propertyId가 null이면(스코프 전체) 지표와 무관하게 scope_comparison', () => {
    assert.equal(insightDrilldownShape({ propertyId: null, metricKey: 'cleaning_time' }), 'scope_comparison');
    assert.equal(insightDrilldownShape({ propertyId: null, metricKey: 'cleaning_assign' }), 'scope_comparison');
  });
});

describe('describeInsightAction — 타입 힌트 + 지표 체크리스트 조합', () => {
  test('REPEAT + cleaning_time → 반복 힌트 + 청소시간 체크리스트가 한 문단으로', () => {
    const text = describeInsightAction({ type: 'REPEAT', metricKey: 'cleaning_time' });
    assert.match(text, /계속되고 있어요/);
    assert.match(text, /담당 청소자와 소통/);
  });

  test('타입 4종·지표 7종 전부 빈 문자열 없이 텍스트가 나온다(체크리스트 누락 없음 확인)', () => {
    const hints = {
      REPEAT: '계속되고 있어요',
      CONCENTRATION: '이 숙소만 그래요',
      MONTH_OVER_MONTH: '지난달과 뭐가 달라졌는지',
      CONSECUTIVE: '몇 달째 이어지고 있어요',
    };
    const checks = {
      pre_stay_optimization: '체크인 전 자동화 씬',
      post_checkout_energy: '조명·냉난방 자동 차단',
      post_checkout_security: '도어락 자동 잠금',
      vacant_energy: '절전 재실행',
      post_cleaning_security: '청소 후 문단속',
      cleaning_time: '담당 청소자와 소통',
      cleaning_assign: '담당 청소 인력 풀이 부족',
    };
    for (const [type, hint] of Object.entries(hints)) {
      for (const [metricKey, checklist] of Object.entries(checks)) {
        const text = describeInsightAction({ type, metricKey });
        const hintAt = text.indexOf(hint);
        const checklistAt = text.indexOf(checklist);
        assert.ok(hintAt >= 0 && checklistAt > hintAt, `${type}/${metricKey}: ${text}`);
      }
    }
  });
});

describe('buildScopeComparisonRows — MONTH_OVER_MONTH(2행)/CONSECUTIVE(N행)', () => {
  test('MONTH_OVER_MONTH → 지난달/이번달 두 행, 원본 건수 그대로 노출', () => {
    const insight = {
      type: 'MONTH_OVER_MONTH',
      evidence: { previousNumerator: 17, previousDenominator: 18, currentNumerator: 12, currentDenominator: 20 },
    };
    const rows = buildScopeComparisonRows(insight);
    assert.deepEqual(rows, [
      { label: '지난달', text: '18건 중 1건 실패 (6%)' },
      { label: '이번 달', text: '20건 중 8건 실패 (40%)' },
    ]);
    assert.deepEqual(buildScopeComparisonRows({ ...insight, periodUnit: 'week' }), [
      { label: '지난주', text: '18건 중 1건 실패 (6%)' },
      { label: '이번 주', text: '20건 중 8건 실패 (40%)' },
    ]);
  });

  test('CONSECUTIVE → 월별 건수를 과거→최근 순으로', () => {
    const insight = {
      type: 'CONSECUTIVE',
      evidence: { periodCounts: [{ period: '2026-07', failCount: 2 }, { period: '2026-08', failCount: 1 }, { period: '2026-09', failCount: 3 }] },
    };
    assert.deepEqual(buildScopeComparisonRows(insight), [
      { label: '7월', text: '2건 실패' },
      { label: '8월', text: '1건 실패' },
      { label: '9월', text: '3건 실패' },
    ]);
  });

  test('그 외 타입은 빈 배열', () => {
    assert.deepEqual(buildScopeComparisonRows({ type: 'REPEAT', evidence: {} }), []);
  });
});

// ── L1: insightDomain evidence 확장 (팝업 상세용 원본 수치) ──────────────────────
describe('detectMonthOverMonthInsights — evidence에 원본 numerator/denominator도 담긴다', () => {
  test('팝업 비교 행을 만들 수 있도록 현재·직전 달의 원본 건수를 그대로 보존', () => {
    const current = [{ metricKey: 'm', metricLabel: 'M', numerator: 12, denominator: 20 }];
    const previous = [{ metricKey: 'm', metricLabel: 'M', numerator: 17, denominator: 18 }];
    const [insight] = detectMonthOverMonthInsights(current, previous, '2026-09');
    assert.equal(insight.evidence.currentNumerator, 12);
    assert.equal(insight.evidence.currentDenominator, 20);
    assert.equal(insight.evidence.previousNumerator, 17);
    assert.equal(insight.evidence.previousDenominator, 18);
  });
});

describe('detectConsecutiveInsights — evidence에 기간별 건수(periodCounts)도 담긴다', () => {
  test('과거→최근 순, periods와 같은 개수·순서', () => {
    const history = [
      { period: '2026-09', metricKey: 'm', metricLabel: 'M', failCount: 2 },
      { period: '2026-08', metricKey: 'm', metricLabel: 'M', failCount: 1 },
      { period: '2026-07', metricKey: 'm', metricLabel: 'M', failCount: 5 },
    ];
    const [insight] = detectConsecutiveInsights(history, '2026-09');
    assert.deepEqual(insight.evidence.periodCounts, [
      { period: '2026-07', failCount: 5 },
      { period: '2026-08', failCount: 1 },
      { period: '2026-09', failCount: 2 },
    ]);
    assert.deepEqual(insight.evidence.periodCounts.map(m => m.period), insight.evidence.periods);
  });
});
