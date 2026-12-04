/**
 * S05 기능 테스트 — 수익 정산 오케스트레이션
 * node --test tests/functional/s05.functional.test.js
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  runMonthlySettlement,
  applyPricingRecommendations,
  fetchWithRetry,
} from "../../src/application/settlementService.js";

// ============================================================
// 공통 픽스처
// ============================================================

const AIRBNB_DATA  = { gross: 12_400_000, platformFee: 744_000,  net: 11_656_000 };
const YANOLJA_DATA = { gross:  3_200_000, platformFee: 192_000,  net:  3_008_000 };

const PROP_DATA_LIST = [
  { propId: 'P-042', occupancy: 0.87, avgNightlyRate: 85_000, competitorAvg: 92_000 },
  { propId: 'P-043', occupancy: 0.75, avgNightlyRate: 70_000, competitorAvg: 75_000 },
];

const RECOMMENDATIONS = [
  { propId: 'P-042', currentRate: 85_000, suggestedRate: 101_200, confidence: 0.95, reason: '높은 점유율' },
  { propId: 'P-043', currentRate: 70_000, suggestedRate:  75_000, confidence: 0.75, reason: '경쟁사 대비 저평가' },
];

const EXPECTED_REVENUE = {
  totalGross: 15_600_000, totalFee: 936_000, totalNet: 14_664_000, operatingCost: 2_100_000, operatingProfit: 12_564_000,
};
const EXPECTED_TAX = {
  vat: 1_256_400, incomeTaxEstimate: 1_884_600, netAfterTax: 11_307_600,
  deductions: [
    { item: '플랫폼 수수료', amount: 936_000 }, { item: '청소비', amount: 468_000 }, { item: '유지보수비', amount: 312_000 },
  ],
};
const EXPECTED_RATES = [['P-042', 101_200], ['P-043', 82_500]];
const SUCCESS_MESSAGES = [
  '3월 수익 정산 시작 (48개 숙소)',
  '수익 데이터 수집 완료\n총 수익: 15,600,000원 (48개 숙소)',
  'AI 가격 최적화 완료\n예상 수익 향상: +19% (183,700원)',
  '세금 리포트 생성 완료\n(VAT: 1,256,400원 / 소득세 추정: 1,884,600원)',
];

function makeParams(overrides = {}) {
  return { year: 2026, month: 3, propCount: 48, operatingCost: 2_100_000, marketTrend: 'spring_peak', ...overrides };
}

function makeDeps(overrides = {}) {
  const alerts    = [];
  const store     = { revenueData: null, pricingData: null, taxData: null };

  return {
    fetchAirbnb:     async () => ({ ...AIRBNB_DATA }),
    fetchYanolja:    async () => ({ ...YANOLJA_DATA }),
    getPropDataList: () => [...PROP_DATA_LIST],
    setRevenueData:  (d) => { store.revenueData = d; },
    setPricingData:  (d) => { store.pricingData = d; },
    setTaxData:      (d) => { store.taxData     = d; },
    addAlert:        (a) => { alerts.push(a); },
    _alerts:  alerts,
    _store:   store,
    ...overrides,
  };
}

async function runSuccessSettlement(overrides = {}) {
  const deps = makeDeps(overrides);
  const result = await runMonthlySettlement(makeParams(), deps);
  return { deps, result };
}

// ============================================================
// TC-F-055 ~ 079
// ============================================================

// ── runMonthlySettlement 정상 흐름 ───────────────────────────

describe('TC-F-055: runMonthlySettlement 전체 성공', () => {
  test('status = success', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.equal(result.status, 'success');
  });

  test('steps.dataCollected = true', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.equal(result.steps.dataCollected, true);
  });

  test('steps.pricingOptimized = true', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.equal(result.steps.pricingOptimized, true);
  });

  test('steps.taxReported = true', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.equal(result.steps.taxReported, true);
  });

  test('revenueData 반환됨', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.ok(result.revenueData);
    assert.equal(result.revenueData.totalGross, 12_400_000 + 3_200_000);
  });

  test('pricingData 반환됨', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(result.pricingData.recommendations.map(r => [r.propId, r.suggestedRate]), EXPECTED_RATES);
    assert.equal(result.pricingData.totalProjected, 183_700);
  });

  test('taxData 반환됨', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(result.taxData, EXPECTED_TAX);
  });

  test('error = null', async () => {
    const deps   = makeDeps();
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.equal(result.error, null);
  });

  test('반환값과 store가 서로 일치하고 핵심 수치가 내부적으로 정합적이다', async () => {
    const { deps, result } = await runSuccessSettlement();

    assert.deepEqual(result.revenueData, deps._store.revenueData);
    assert.deepEqual(result.pricingData, deps._store.pricingData);
    assert.deepEqual(result.taxData, deps._store.taxData);
    assert.equal(result.steps.dataCollected, true);
    assert.equal(result.steps.pricingOptimized, true);
    assert.equal(result.steps.taxReported, true);
    const { byPlatform, ...totals } = result.revenueData;
    assert.deepEqual(totals, EXPECTED_REVENUE);
    assert.deepEqual(byPlatform, { airbnb: AIRBNB_DATA, yanolja: YANOLJA_DATA });
    assert.deepEqual(result.taxData, EXPECTED_TAX);
    assert.deepEqual(result.pricingData.recommendations.map(r => [r.propId, r.suggestedRate]), EXPECTED_RATES);
  });
});

describe('TC-F-056: runMonthlySettlement — 알림 순서 검증', () => {
  test('4개 이상의 알림 생성됨', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    // 정산 시작 + 수익 집계 + AI 최적화 + 세금 리포트 = 4개
    assert.deepEqual(deps._alerts.map(a => a.type), ['info', 'info', 'info', 'info']);
  });

  test('첫 번째 알림 = 정산 시작 (type: info)', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    assert.equal(deps._alerts[0].type, 'info');
    assert.equal(deps._alerts[0].msg, SUCCESS_MESSAGES[0]);
  });

  test('수익 집계 완료 알림 포함', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    const found = deps._alerts.find(a => a.msg.includes('수익 데이터 수집 완료'));
    assert.equal(found?.msg, SUCCESS_MESSAGES[1]);
  });

  test('AI 가격 최적화 완료 알림 포함', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    const found = deps._alerts.find(a => a.msg.includes('AI 가격 최적화 완료'));
    assert.equal(found?.msg, SUCCESS_MESSAGES[2]);
  });

  test('세금 리포트 완료 알림 포함', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    const found = deps._alerts.find(a => a.msg.includes('세금 리포트 생성 완료'));
    assert.equal(found?.msg, SUCCESS_MESSAGES[3]);
  });

  test('핵심 알림이 정산 시작 → 수익 집계 → AI 최적화 → 세금 리포트 순서로 누적된다', async () => {
    const { deps } = await runSuccessSettlement();
    assert.deepEqual(deps._alerts.map(alert => alert.msg), SUCCESS_MESSAGES);
  });
});

describe('TC-F-057: runMonthlySettlement — store 저장 검증', () => {
  test('setRevenueData 호출됨', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(deps._store.revenueData, {
      ...EXPECTED_REVENUE, byPlatform: { airbnb: AIRBNB_DATA, yanolja: YANOLJA_DATA },
    });
  });

  test('setPricingData 호출됨', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(deps._store.pricingData.recommendations.map(r => [r.propId, r.suggestedRate]), EXPECTED_RATES);
  });

  test('setTaxData 호출됨', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(deps._store.taxData, EXPECTED_TAX);
  });

  test('operatingCost 반영됨', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams({ operatingCost: 2_100_000 }), deps);
    assert.equal(deps._store.revenueData.operatingCost, 2_100_000);
  });

  test('operatingProfit = totalNet - operatingCost', async () => {
    const deps = makeDeps();
    await runMonthlySettlement(makeParams({ operatingCost: 2_100_000 }), deps);
    const { totalNet, operatingCost, operatingProfit } = deps._store.revenueData;
    assert.deepEqual([totalNet, operatingCost, operatingProfit], [14_664_000, 2_100_000, 12_564_000]);
  });
});

// ── runMonthlySettlement 에러 케이스 ────────────────────────

describe('TC-F-058: runMonthlySettlement — 에어비앤비 API 3회 실패', () => {
  test('status = failed (데이터 수집 못 하면)', async () => {
    const deps = makeDeps({
      fetchAirbnb: async () => { throw new Error('503 Service Unavailable'); },
    });
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.equal(result.status, 'failed');
  });

  test('steps.dataCollected = false', async () => {
    const deps = makeDeps({
      fetchAirbnb: async () => { throw new Error('503'); },
    });
    const result = await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(result.steps, { dataCollected: false, pricingOptimized: false, taxReported: false });
  });

  test('에러 알림 생성됨 (type: error)', async () => {
    const deps = makeDeps({
      fetchAirbnb: async () => { throw new Error('503'); },
    });
    await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(deps._alerts.filter(a => a.type === 'error').map(a => a.msg), [
      '에어비앤비 API 3회 시도 실패 — 수동 처리 필요',
      '정산 오류: 에어비앤비 API 실패 (3회 시도): 503',
    ]);
  });

  test('재시도 경고 알림 생성됨 (type: warn)', async () => {
    const deps = makeDeps({
      fetchAirbnb: async () => { throw new Error('503'); },
    });
    await runMonthlySettlement(makeParams(), deps);
    assert.deepEqual(deps._alerts.filter(a => a.type === 'warn').map(a => a.msg), [
      '에어비앤비 API 응답 없음\n5분 후 재시도 예정 (1/3)',
      '에어비앤비 API 응답 없음\n5분 후 재시도 예정 (2/3)',
    ]);
  });

  test('실패 시 반환값과 store가 부분 생성 없이 일관되게 비어 있다', async () => {
    const deps = makeDeps({
      fetchAirbnb: async () => { throw new Error('503 Service Unavailable'); },
    });
    const result = await runMonthlySettlement(makeParams(), deps);

    assert.equal(result.status, 'failed');
    assert.equal(result.steps.dataCollected, false);
    assert.equal(result.steps.pricingOptimized, false);
    assert.equal(result.steps.taxReported, false);
    assert.equal(result.revenueData, null);
    assert.equal(result.pricingData, null);
    assert.equal(result.taxData, null);
    assert.equal(deps._store.revenueData, null);
    assert.equal(deps._store.pricingData, null);
    assert.equal(deps._store.taxData, null);
    assert.equal(result.error, '에어비앤비 API 실패 (3회 시도): 503 Service Unavailable');
  });
});

describe('TC-F-059: runMonthlySettlement — params 누락', () => {
  test('params 없으면 throw', async () => {
    await assert.rejects(
      () => runMonthlySettlement(null, makeDeps()),
      /^Error: params is required$/,
    );
  });

  test('deps 없으면 throw', async () => {
    await assert.rejects(
      () => runMonthlySettlement(makeParams(), null),
      /^Error: deps is required$/,
    );
  });
});

// ── fetchWithRetry ───────────────────────────────────────────

describe('TC-F-060: fetchWithRetry — 첫 번째 시도 성공', () => {
  test('데이터 반환됨', async () => {
    let attempts = 0;
    const result = await fetchWithRetry(
      async () => {
        attempts++;
        return { value: 42 };
      },
      3,
      { platform: '에어비앤비', addAlert: () => {} },
    );
    assert.equal(result.value, 42);
    assert.equal(attempts, 1);
  });

  test('알림 없음 (성공 시)', async () => {
    const alerts = [];
    await fetchWithRetry(
      async () => 'ok',
      3,
      { platform: '에어비앤비', addAlert: (a) => alerts.push(a) },
    );
    assert.equal(alerts.length, 0);
  });
});

describe('TC-F-061: fetchWithRetry — 1회 실패 후 성공', () => {
  test('최종적으로 데이터 반환됨', async () => {
    let attempts = 0;
    const result = await fetchWithRetry(
      async () => {
        attempts++;
        if (attempts < 2) throw new Error('일시 오류');
        return { ok: true };
      },
      3,
      { platform: '에어비앤비', addAlert: () => {} },
    );
    assert.equal(result.ok, true);
    assert.equal(attempts, 2);
  });

  test('warn 알림 1개 생성됨', async () => {
    const alerts = [];
    let attempts = 0;
    await fetchWithRetry(
      async () => {
        attempts++;
        if (attempts < 2) throw new Error('오류');
        return 'ok';
      },
      3,
      { platform: '에어비앤비', addAlert: (a) => alerts.push(a) },
    );
    assert.equal(attempts, 2);
    assert.deepEqual(alerts.map(({ type, prop, msg }) => ({ type, prop, msg })), [{
      type: 'warn', prop: 'SYSTEM', msg: '에어비앤비 API 응답 없음\n5분 후 재시도 예정 (1/3)',
    }]);
  });
});

describe('TC-F-062: fetchWithRetry — 3회 모두 실패', () => {
  test('throw 발생', async () => {
    let attempts = 0;
    await assert.rejects(
      () => fetchWithRetry(
        async () => {
          attempts++;
          throw new Error('API 다운');
        },
        3,
        { platform: '에어비앤비', addAlert: () => {} },
      ),
      /^Error: 에어비앤비 API 실패 \(3회 시도\): API 다운$/,
    );
    assert.equal(attempts, 3);
  });

  test('error 알림 1개 생성됨', async () => {
    const alerts = [];
    await assert.rejects(
      () => fetchWithRetry(
        async () => { throw new Error('API 다운'); },
        3,
        { platform: '에어비앤비', addAlert: (a) => alerts.push(a) },
      ),
      /에어비앤비 API 실패/,
    );
    assert.deepEqual(alerts.filter(a => a.type === 'error').map(a => a.msg), ['에어비앤비 API 3회 시도 실패 — 수동 처리 필요']);
  });

  test('warn 알림 2개 생성됨 (attempt 1, 2)', async () => {
    const alerts = [];
    await assert.rejects(
      () => fetchWithRetry(
        async () => { throw new Error('API 다운'); },
        3,
        { platform: '야놀자', addAlert: (a) => alerts.push(a) },
      ),
      /야놀자 API 실패/,
    );
    assert.deepEqual(alerts.filter(a => a.type === 'warn').map(a => a.msg), [
      '야놀자 API 응답 없음\n5분 후 재시도 예정 (1/3)',
      '야놀자 API 응답 없음\n5분 후 재시도 예정 (2/3)',
    ]);
  });
});

// ── applyPricingRecommendations ──────────────────────────────

describe('TC-F-063: applyPricingRecommendations — 전체 적용 성공', () => {
  test('applied = 적용된 숙소 수', async () => {
    const updates = [];
    const deps = {
      updateAirbnbPricing:  async (rows) => { updates.push(['Airbnb', rows]); },
      updateYanoljaPricing: async (rows) => { updates.push(['Yanolja', rows]); },
      addAlert: () => {},
    };
    const result = await applyPricingRecommendations(
      ['P-042', 'P-043'],
      RECOMMENDATIONS,
      deps,
    );
    assert.equal(result.applied, 2);
    assert.equal(result.failed,  0);
    const rows = [{ propId: 'P-042', suggestedRate: 101_200 }, { propId: 'P-043', suggestedRate: 75_000 }];
    assert.deepEqual(updates, [['Airbnb', rows], ['Yanolja', rows]]);
  });

  test('알림 생성됨', async () => {
    const alerts = [];
    const deps = {
      updateAirbnbPricing:  async () => {},
      updateYanoljaPricing: async () => {},
      addAlert: (a) => alerts.push(a),
    };
    await applyPricingRecommendations(['P-042'], RECOMMENDATIONS, deps);
    assert.deepEqual(alerts.map(a => [a.type, a.prop, a.msg]), [['info', 'SYSTEM', 'AI 가격 최적화 적용 완료 (1개 숙소)']]);
  });

  test('propIds에 없는 숙소는 제외됨', async () => {
    const airbnbListings = [];
    const yanoljaListings = [];
    const deps = {
      updateAirbnbPricing:  async (lst) => { airbnbListings.push(...lst); },
      updateYanoljaPricing: async (lst) => { yanoljaListings.push(...lst); },
      addAlert: () => {},
    };
    await applyPricingRecommendations(['P-042'], RECOMMENDATIONS, deps);
    assert.equal(airbnbListings.length, 1);
    assert.equal(yanoljaListings.length, 1);
    assert.equal(airbnbListings[0].propId, 'P-042');
    assert.equal(airbnbListings[0].suggestedRate, 101_200);
    assert.deepEqual(airbnbListings, yanoljaListings);
  });
});

describe('TC-F-064: applyPricingRecommendations — 가격 업데이트 실패', () => {
  test('에러 발생 시 error 알림 생성됨', async () => {
    const alerts = [];
    const deps = {
      updateAirbnbPricing:  async () => { throw new Error('API 오류'); },
      updateYanoljaPricing: async () => {},
      addAlert: (a) => alerts.push(a),
    };
    await applyPricingRecommendations(['P-042'], RECOMMENDATIONS, deps);
    assert.deepEqual(alerts.map(a => [a.type, a.prop, a.msg]), [['error', 'SYSTEM', '가격 업데이트 오류: API 오류']]);
  });

  test('failed 카운트 반환됨', async () => {
    const deps = {
      updateAirbnbPricing:  async () => { throw new Error('오류'); },
      updateYanoljaPricing: async () => {},
      addAlert: () => {},
    };
    const result = await applyPricingRecommendations(['P-042', 'P-043'], RECOMMENDATIONS, deps);
    assert.equal(result.applied, 0);
    assert.equal(result.failed, 2);
  });
});

describe('TC-F-065: applyPricingRecommendations — 에러 케이스', () => {
  test('propIds 없으면 에러', async () => {
    await assert.rejects(
      () => applyPricingRecommendations([], RECOMMENDATIONS, {}),
      /^Error: propIds is required$/,
    );
  });

  test('recommendations 없으면 에러', async () => {
    await assert.rejects(
      () => applyPricingRecommendations(['P-042'], [], {}),
      /^Error: recommendations is required$/,
    );
  });
});
