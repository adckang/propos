/**
 * s92 — 레포트 계약 (주간·월간·일간·시간 레포트가 지켜야 하는 공통 규칙)
 *
 * 리팩터링(레포트 모듈 일원화) 전에 "지금 동작"을 기간·화면 전체에 걸쳐 고정하는 안전망.
 * 소스 글자를 보는 대신 실제로 실행한다 —
 *   A. 기간 규칙: 모든 기간의 시제·이름·날짜 범위. 화면용·서버용 날짜 계산이 같은 답을 내는지.
 *   B. 서버 API: 기간마다 통계·상세(드릴다운)·캘린더·발견된 패턴이 열리는지. 데모/운영 경로가 같은 판정인지.
 *   C. 요약 문장: 모든 기간 × 대표 데이터의 정확한 문장, 시제별 공통 규칙.
 *   D. 화면 연결: 리스트뷰(주/일)·대시보드(월)·숙소 상세(일)가 레포트에 같은 숙소 범위·같은 요약 규칙·
 *      같은 "숙소 누르면 그 날짜로 이동" 동작을 넘기는지 — 실제 컴포넌트를 렌더링해서 확인.
 *
 * 기존 TODO 2개는 2026-11-10 사용자의 "지난 모든 기간에 같은 안내" 결정 후
 * 수정 전 실패를 재현하고 일반 회귀로 전환했다. 실패를 허용하는 TODO는 남기지 않는다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { getPeriodRange } from '../../src/domain/reportingDomain.js';
import { periodToDateRange, describePeriod, monthsAgoRange, periodForOffset, periodCapabilities } from '../../src/domain/periodDomain.js';
import { generateSummary, getMonthlyInsights, getPeriodInsights, getWeeklyInsights } from '../../src/application/reportingService.js';
import { getDemoStats } from '../../src/application/demoReportingService.js';
import { futureSummaryFor } from '../../src/domain/futureWeekDomain.js';
import { PROPERTIES } from '../../src/data/roomStateMockData.js';
import statsHandler from '../../api/stats.js';
import { callHandler } from '../helpers/apiHandler.js';
import { renderComponent, PROBE, visibleText } from '../helpers/renderComponent.js';
import { kst, withFrozenNow } from '../helpers/testTime.js';

const NOW = kst('2026-11-04T10:00'); // 수요일
const wall = date => (date ? new Date(date.getTime() + 9 * 3_600_000).toISOString().slice(0, 23) : null);

// ── A. 기간 규칙 ────────────────────────────────────────────────────────────
// [기간, 시제, 단위, 오프셋, 이름, 서버 범위 시작, 서버 범위 끝(포함)]
const PERIODS = [
  // 시간 단위도 끝은 포함 구간(-1ms). "다음 예정"은 지금(1분)을 지난 뒤부터 — 화면과 서버가 같은 구간 (2026-11-04 일원화)
  ['last_hour',     'past',   'hour',  -1, '지난 1시간', '2026-11-04T09:00:00.000', '2026-11-04T09:59:59.999'],
  ['next_hour',     'future', 'hour',   1, '다음 예정',  '2026-11-04T10:01:00.000', '2026-11-04T11:00:59.999'],
  ['yesterday',     'past',   'day',   -1, '어제',       '2026-11-03T00:00:00.000', '2026-11-03T23:59:59.999'],
  ['today',         'active', 'day',    0, '오늘',       '2026-11-04T00:00:00.000', '2026-11-04T23:59:59.999'],
  ['tomorrow',      'future', 'day',    1, '내일',       '2026-11-05T00:00:00.000', '2026-11-05T23:59:59.999'],
  ['days_ago_5',    'past',   'day',   -5, '5일 전',     '2026-10-30T00:00:00.000', '2026-10-30T23:59:59.999'],
  ['days_ahead_2',  'future', 'day',    2, '2일 뒤',     '2026-11-06T00:00:00.000', '2026-11-06T23:59:59.999'],
  ['last_week',     'past',   'week',  -1, '지난주',     '2026-10-26T00:00:00.000', '2026-11-01T23:59:59.999'],
  ['this_week',     'active', 'week',   0, '이번 주',    '2026-11-02T00:00:00.000', '2026-11-08T23:59:59.999'],
  ['next_week',     'future', 'week',   1, '다음 주',    '2026-11-09T00:00:00.000', '2026-11-15T23:59:59.999'],
  ['weeks_ago_2',   'past',   'week',  -2, '2주 전',     '2026-10-19T00:00:00.000', '2026-10-25T23:59:59.999'],
  ['weeks_ahead_2', 'future', 'week',   2, '2주 뒤',     '2026-11-16T00:00:00.000', '2026-11-22T23:59:59.999'],
  ['last_month',    'past',   'month', -1, '지난달',     '2026-10-01T00:00:00.000', '2026-10-31T23:59:59.999'],
  ['this_month',    'active', 'month',  0, '이번 달',    '2026-11-01T00:00:00.000', '2026-11-30T23:59:59.999'],
  ['next_month',    'future', 'month',  1, '다음 달',    '2026-12-01T00:00:00.000', '2026-12-31T23:59:59.999'],
];

describe('A. 기간 규칙 — 모든 기간의 시제·이름·날짜 범위', () => {
  for (const [period, tense, unit, offset, label, from, to] of PERIODS) {
    test(`${period}: ${label} (${tense}) ${from.slice(0, 10)} ~ ${to.slice(0, 10)}`, () => {
      const desc = describePeriod(period);
      assert.deepEqual([desc.tense, desc.unit, desc.offset, desc.label], [tense, unit, offset, label]);
      const range = getPeriodRange(period, NOW);
      assert.deepEqual([wall(range.from), wall(range.to)], [from, to]);
    });
  }

  test('지금(now)은 범위가 없다', () => {
    assert.equal(getPeriodRange('now', NOW), null);
    assert.equal(describePeriod('now').tense, 'now');
  });

  test('알 수 없는 기간은 이름이 없다 (월은 이름 있는 세 기간만 — months_ago_2 는 아직 없음)', () => {
    assert.equal(describePeriod('bogus'), null);
    assert.equal(describePeriod('months_ago_2'), null);
  });

  for (const [period, , , , , from, to] of PERIODS) {
    test(`화면용 범위 = 서버 범위 (끝만 배타/포함 차이): ${period}`, () => {
      const screen = periodToDateRange(period, NOW.getTime());
      const server = getPeriodRange(period, NOW);
      assert.ok(screen, `${period}: 화면용 범위 없음`);
      assert.deepEqual([wall(screen.from), wall(new Date(screen.to.getTime() - 1))], [from, to]);
      assert.equal(screen.from.getTime(), server.from.getTime());
      assert.equal(screen.to.getTime() - 1, server.to.getTime());
    });
  }

  test('기간 기능표: 운영·데모·화면이 쓰는 한 표 (periodCapabilities)', () => {
    for (const [period, stats, drilldown, calendar, insights] of CAPABILITIES) {
      const caps = periodCapabilities(period);
      assert.deepEqual([caps.stats, caps.drilldown, caps.calendar, Boolean(caps.insights)], [stats, drilldown, calendar, insights], period);
      if (insights) assert.equal(caps.insights, describePeriod(period).unit, period);
    }
  });

  test('패턴 분석의 "N개월 전" 범위 = 지난달/이번 달 범위', () => {
    for (const [n, period, monthKey, from, to] of [
      [0, 'this_month', '2026-11', '2026-11-01T00:00:00.000', '2026-11-30T23:59:59.999'],
      [1, 'last_month', '2026-10', '2026-10-01T00:00:00.000', '2026-10-31T23:59:59.999'],
    ]) {
      const insight = monthsAgoRange(n, NOW.getTime());
      const server = getPeriodRange(period, NOW);
      assert.deepEqual([insight.monthKey, wall(insight.from), wall(new Date(insight.to.getTime() - 1))], [monthKey, from, to]);
      assert.equal(insight.from.getTime(), server.from.getTime(), period);
      assert.equal(insight.to.getTime() - 1, server.to.getTime(), period);
    }
  });

  // 경계: 일요일 밤·월요일 새벽(주의 시작은 월요일 0시), 새해 첫날 아침(UTC 로는 아직 작년 12/31)
  const EDGES = [
    ['2026-11-08T23:30', 'this_week', '2026-11-02T00:00:00.000', '2026-11-08T23:59:59.999'],
    ['2026-11-09T00:10', 'this_week', '2026-11-09T00:00:00.000', '2026-11-15T23:59:59.999'],
    ['2027-01-01T08:00', 'this_week', '2026-12-28T00:00:00.000', '2027-01-03T23:59:59.999'],
    ['2027-01-01T08:00', 'last_month', '2026-12-01T00:00:00.000', '2026-12-31T23:59:59.999'],
    ['2027-01-01T08:00', 'this_month', '2027-01-01T00:00:00.000', '2027-01-31T23:59:59.999'],
    ['2027-01-01T08:00', 'yesterday', '2026-12-31T00:00:00.000', '2026-12-31T23:59:59.999'],
    ['2028-02-15T12:00', 'this_month', '2028-02-01T00:00:00.000', '2028-02-29T23:59:59.999'],
  ];
  for (const [at, period, from, to] of EDGES) {
    test(`경계 ${at} KST → ${period}`, () => {
      const range = getPeriodRange(period, kst(at));
      assert.deepEqual([wall(range.from), wall(range.to)], [from, to]);
    });
  }

  test('오프셋 → 기간 이름: 0·±1 은 표준 이름, 그 밖은 일반 이름', () => {
    assert.deepEqual(
      [-2, -1, 0, 1, 2].map(n => periodForOffset('week', n)),
      ['weeks_ago_2', 'last_week', 'this_week', 'next_week', 'weeks_ahead_2'],
    );
    assert.deepEqual(
      [-2, -1, 0, 1, 2].map(n => periodForOffset('day', n)),
      ['days_ago_2', 'yesterday', 'today', 'tomorrow', 'days_ahead_2'],
    );
  });
});

// ── B. 서버 API — 기간별로 무엇이 열리는가 ────────────────────────────────
// [기간, 통계, 상세(드릴다운), 캘린더, 발견된 패턴]
const CAPABILITIES = [
  ['now',           true,  false, false, false],
  ['last_hour',     true,  true,  false, false],
  ['next_hour',     true,  false, false, false],
  ['yesterday',     true,  true,  false, false],
  ['today',         true,  false, false, false],
  ['tomorrow',      true,  false, false, false],
  ['days_ago_5',    true,  true,  false, false],
  ['days_ahead_2',  true,  false, false, false],
  ['last_week',     true,  true,  false, true],
  ['this_week',     true,  true,  false, true],
  ['next_week',     true,  false, false, false],
  ['weeks_ago_2',   true,  true,  false, false],
  ['weeks_ahead_2', true,  false, false, false],
  ['last_month',    true,  true,  true,  true],
  ['this_month',    true,  true,  true,  true],
  ['next_month',    true,  false, true,  false],
  ['months_ago_2',  false, false, false, false],
  ['bogus',         false, false, false, false],
];
const DEMO = { PROPOS_DATA_PROFILE: 'demo' };
const REAL = { PROPOS_DATA_PROFILE: undefined };
// 운영 경로에서 허용한 요청만 격리한 DB 조회까지 진행한다.

describe('B. 서버 API — 기간별 통계·상세·캘린더·발견된 패턴 (데모와 운영이 같은 판정)', () => {
  for (const [period, stats, drilldown, calendar, insights] of CAPABILITIES) {
    test(`${period}: 통계 ${stats ? 'O' : 'X'} · 상세 ${drilldown ? 'O' : 'X'} · 캘린더 ${calendar ? 'O' : 'X'} · 패턴 ${insights ? 'O' : 'X'}`, async t => {
      const query = t.mock.method(Pool.prototype, 'query', async () => { throw new Error('isolated DB'); });
      const urls = {
        stats: `/api/stats?period=${period}`,
        drilldown: `/api/stats/drilldown?period=${period}&metric=cleaning_time`,
        calendar: `/api/stats/calendar?period=${period}`,
      };
      const expected = { stats, drilldown, calendar };
      for (const [kind, url] of Object.entries(urls)) {
        query.mock.resetCalls();
        const demo = await callHandler(statsHandler, url, { env: DEMO });
        assert.equal(query.mock.callCount(), 0, `데모 ${kind}: DB 조회 없음`);
        const real = await callHandler(statsHandler, url, { env: REAL });
        if (expected[kind]) {
          assert.equal(demo.status, 200, `데모 ${kind}`);
          assert.ok(query.mock.callCount() > 0, `운영 ${kind}: DB 조회 도달`);
          assert.equal(real.status, 500, `운영 ${kind} (격리 DB 조회)`);
        } else {
          const error = { error: `invalid period: ${period}`, code: 'VALIDATION_FAILED' };
          assert.equal(demo.status, 400, `데모 ${kind}`);
          assert.deepEqual(demo.json, error);
          assert.equal(real.status, 400, `운영 ${kind}`);
          assert.deepEqual(real.json, error);
          assert.equal(query.mock.callCount(), 0, `운영 ${kind}: DB 조회 없음`);
        }
      }
      if (stats) {
        const demo = await callHandler(statsHandler, urls.stats, { env: DEMO });
        assert.equal(Array.isArray(demo.json.insights), insights, '데모 응답의 발견된 패턴');
      }
    });
  }

  test('발견된 패턴 진입점: 열린 기간만, 분석이 실패해도 [] 로 통계 응답을 살린다', async () => {
    const failing = { query: async () => { throw new Error('db down'); } };
    const logged = [];
    const originalError = console.error;
    console.error = (...args) => logged.push(args.join(' '));
    try {
      assert.deepEqual(await getPeriodInsights('last_month', { db: failing, now: NOW }), []);
      assert.deepEqual(await getPeriodInsights('this_week', { db: failing, now: NOW }), []);
    } finally {
      console.error = originalError;
    }
    assert.ok(logged.some(line => line.includes('getMonthlyInsights 실패')), '월간 실패 로그');
    assert.ok(logged.some(line => line.includes('getWeeklyInsights 실패')), '주간 실패 로그');
    const untouched = { query: async () => { throw new Error('호출되면 안 됨'); } };
    for (const period of ['next_month', 'weeks_ago_2', 'yesterday', 'now', 'bogus']) {
      assert.equal(await getPeriodInsights(period, { db: untouched, now: NOW }), null, period);
    }
  });

  test('운영 경로의 발견된 패턴: 열린 기간만 DB 를 조회한다', async () => {
    const queried = [];
    const db = { query: async () => { queried.push(true); return { rows: [] }; } };
    for (const [period, , , , insights] of CAPABILITIES.filter(([p]) => describePeriod(p))) {
      queried.length = 0;
      const unit = describePeriod(period).unit;
      const result = unit === 'week'
        ? await getWeeklyInsights(period, { db, now: NOW })
        : unit === 'month' ? await getMonthlyInsights(period, { db, now: NOW }) : [];
      assert.ok(Array.isArray(result), period);
      assert.equal(queried.length > 0, insights, `${period}: 조회 ${queried.length}회`);
    }
  });
});

// ── C. 요약 문장 ───────────────────────────────────────────────────────────
// 7개 운영 지표가 다 있는 기간(실패 10건) / 이벤트 몇 건만 있는 얕은 기간(노쇼 1건 — 안내는 붙지 않는다, DEC-17) / 아무 일 없는 기간
const OPS = {
  checkIns: 14, checkOuts: 12, anomalies: 3, energyWaste: 1, noShowSuspected: 1,
  vacantEnergyWaste: 3, vacantEnergyResolved: 3, preStayAttempts: 12, preStayOptimized: 11,
  cleaningFinished: 12, cleaningOnTime: 10, cleaningAssigned: 12, cleaningCreated: 12,
  postCheckoutEnergyWaste: 2, postCheckoutSecurityBreach: 1, postCleaningSecurityBreach: 1,
};
const SHALLOW = { checkIns: 3, checkOuts: 2, anomalies: 2, noShowSuspected: 1 };
const QUIET = { checkIns: 3, checkOuts: 2, anomalies: 0, noShowSuspected: 0 };

// [기간, OPS 문장, SHALLOW 문장, QUIET 문장]
// RF-26(2026-11-17): 판정 기록이 없는 4개 지표는 등급 점수에서 빠진다 — OPS는 성공률 대상 3개 평균(92)이라 "양호해요",
// SHALLOW·QUIET는 퇴실 수만 있어 계산 가능한 지표도 실제 실패도 없으므로 기존 문장으로 대체된다
// (예전엔 퇴실 후 절전·보안이 실패 기록 없이 100%로 세져 "완벽해요"가 나왔다).
const SUMMARIES = [
  ['last_hour',     `지난 1시간 양호해요 (실패 10건)`, `지난 1시간 이벤트 7건이 있었어요.`, '지난 1시간 이벤트 5건이 있었어요.'],
  ['yesterday',     `어제 양호해요 (실패 10건)`, `어제 체크인 3건, 이상감지 2건이 있었어요.`, '어제 체크인 3건 완료, 이상 없었어요.'],
  ['days_ago_5',    `5일 전 양호해요 (실패 10건)`, `5일 전 체크인 3건 완료, 이상감지 2건이 있었어요.`, '5일 전 체크인 3건 완료, 이상 없었어요.'],
  ['last_week',     `지난주 양호해요 (실패 10건)`, `지난주 체크인 3건 완료, 이상감지 2건이 있었어요.`, '지난주 체크인 3건 완료, 이상 없었어요.'],
  ['weeks_ago_2',   `2주 전 양호해요 (실패 10건)`, `2주 전 체크인 3건 완료, 이상감지 2건이 있었어요.`, '2주 전 체크인 3건 완료, 이상 없었어요.'],
  ['last_month',    `지난달 양호해요 (실패 10건)`, `지난달 체크인 3건 완료, 이상감지 2건이 있었어요.`, '지난달 체크인 3건 완료, 이상 없었어요.'],
  ['this_week',     '이번 주 양호해요 (실패 10건)', '이번 주 이상감지 2건이 있어요.', '이번 주 체크인 3건, 체크아웃 2건이에요.'],
  ['this_month',    '이번 달 양호해요 (실패 10건)', '이번 달 이상감지 2건이 있어요.', '이번 달 체크인 3건, 체크아웃 2건이에요.'],
  ['next_hour',     '1시간 내 체크인 14건 예정이에요.', '1시간 내 체크인 3건 예정이에요.', '1시간 내 체크인 3건 예정이에요.'],
  ['tomorrow',      '내일 체크인 14건 예정이에요.', '내일 체크인 3건 예정이에요.', '내일 체크인 3건 예정이에요.'],
  ['days_ahead_2',  '2일 뒤 체크인 14건 예정이에요.', '2일 뒤 체크인 3건 예정이에요.', '2일 뒤 체크인 3건 예정이에요.'],
  ['next_week',     '다음 주 체크인 14건 예정이에요.', '다음 주 체크인 3건 예정이에요.', '다음 주 체크인 3건 예정이에요.'],
  ['weeks_ahead_2', '2주 뒤 체크인 14건 예정이에요.', '2주 뒤 체크인 3건 예정이에요.', '2주 뒤 체크인 3건 예정이에요.'],
  ['next_month',    '다음 달 체크인 14건 예정이에요.', '다음 달 체크인 3건 예정이에요.', '다음 달 체크인 3건 예정이에요.'],
];

describe('C. 요약 문장 — 모든 기간의 정확한 문장', () => {
  for (const [period, ops, shallow, quiet] of SUMMARIES) {
    test(period, () => {
      assert.equal(generateSummary(period, OPS), ops);
      assert.equal(generateSummary(period, SHALLOW), shallow);
      assert.equal(generateSummary(period, QUIET), quiet);
    });
  }

  test('지금·오늘: 실시간 상태 문장', () => {
    const live = { occupied: 3, preStayReady: 1, vacant: 4, cleaning: 1, anomalyCount: 0, total: 9 };
    for (const period of ['now', 'today']) {
      assert.equal(generateSummary(period, live), '현재 9개 숙소 정상 운영 중이에요.');
      assert.equal(generateSummary(period, { ...live, anomalyCount: 2 }), '현재 이상 징후 2건이 확인됐어요. 바로 확인이 필요해요.');
    }
  });

  test('알 수 없는 기간은 빈 문장', () => {
    assert.equal(generateSummary('bogus', OPS), '');
  });

  test('DEC-17: 어느 기간에도 노쇼 의심 안내를 붙이지 않는다 — 입실 미감지는 문제 목록·이상 건수에 있다', () => {
    for (const [period] of SUMMARIES) {
      for (const stats of [OPS, SHALLOW]) assert.ok(!generateSummary(period, stats).includes('노쇼'), period);
    }
  });

  test('DEMO도 운영과 같은 요약 규칙을 따른다', () => {
    for (const [period, summary] of [
      ['last_hour', '지난 1시간 양호해요 (실패 10건)'],
      ['yesterday', '어제 양호해요 (실패 10건)'],
      ['days_ago_5', '5일 전 양호해요 (실패 10건)'],
      ['last_week', '지난주 양호해요 (실패 10건)'],
      ['weeks_ago_2', '2주 전 양호해요 (실패 10건)'],
      ['last_month', '지난달 보통이에요 (실패 8건)'],
      ['this_week', '이번 주 보통이에요 (실패 5건)'],
    ]) {
      const demo = getDemoStats(period, { now: NOW });
      assert.equal(demo.summary, summary, `데모 ${period}`);
      assert.equal(generateSummary(period, demo.stats), summary, `운영 요약 ${period}`);
    }
  });
});

describe('명시적 DEMO의 예정 요약 — 같은 응답의 입실 통계값 사용', () => {
  for (const [scope, propertyIds, checkIns] of [
    ['전체', null, 8],
    ['일부 선택', ['P001', 'P002', 'P013'], 1],
    ['선택 없음', [], 0],
  ]) {
    for (const period of ['next_hour', 'tomorrow', 'next_week']) {
      test(`${scope} / ${period}: 통계와 요약의 입실 건수가 일치한다`, () => {
        const result = getDemoStats(period, { propertyIds, now: NOW });
        const matched = result.summary.match(/체크인 (\d+)건/);
        assert.ok(matched, '기존 예정 문장 형식 유지');
        assert.equal(result.stats.checkIns, checkIns, '선택 범위의 데모 입실 건수');
        assert.equal(Number(matched[1]), checkIns, '요약의 입실 건수');
        assert.equal(result.dataProfile, 'demo');
        assert.ok(result.summary.includes('예정이에요.'));
      });
    }
  }
});

// ── D. 화면 연결 — 세 화면이 레포트에 같은 규칙으로 연결되는가 ────────────
const REPORT_PANEL = 'src/components/v2/reporting/ReportPanel.jsx';
const SUMMARY_BANNER = 'src/components/v2/reporting/SummaryBanner.jsx';

function reportDoubles() {
  const hookCalls = [];
  const replace = {
    'src/hooks/useReportingStats.js': {
      useReportingStats: (period, ids) => {
        hookCalls.push({ period, ids });
        return { stats: { checkIns: 2 }, summary: '서버 요약', insights: [{ type: 'REPEAT', sentence: '패턴' }], loading: false };
      },
    },
    'src/hooks/useMonthlyCalendar.js': { useMonthlyCalendar: () => ({ data: null, loading: false, error: null }) },
    [REPORT_PANEL]: PROBE,
    [SUMMARY_BANNER]: PROBE,
  };
  return { hookCalls, replace };
}

const SAMPLE = PROPERTIES.slice(0, 3);
const SAMPLE_IDS = SAMPLE.map(p => p.id);
const daysAgo = n => new Date(Date.now() - n * 86_400_000);

/**
 * 레포트 연결 공통 판정 — 어느 화면이든:
 *  ① 통계 훅에 (기간, 보이는 숙소 id) ② 레포트 패널·실패 상세 목록에 같은 숙소 범위 ③ 미래 기간은 예약 기준 요약
 *  ④ 발견된 패턴을 요약 배너로 ⑤ 숙소를 누르면 그 숙소 + 그 날짜(오늘 기준 며칠 전)로 이동, 없는 숙소는 무시
 */
function assertReportWiring(view, { rendered, hookCalls, period, ids, scoped, navigates, onSelectProperty }) {
  assert.deepEqual(hookCalls.at(-1), { period, ids }, `${view}: 통계 훅 인자`);
  const panel = rendered.props(REPORT_PANEL).at(-1);
  assert.ok(panel, `${view}: 레포트 패널이 그려지지 않음`);
  assert.equal(panel.period, period, `${view}: 패널 기간`);
  assert.deepEqual(panel.propertyIds, ids, `${view}: 패널 숙소 범위`);
  assert.deepEqual(panel.properties.map(p => p.id), scoped.map(p => p.id), `${view}: 패널 숙소 목록`);
  const banner = rendered.props(SUMMARY_BANNER).at(-1);
  const expectedSummary = futureSummaryFor(period, scoped) || '서버 요약';
  assert.equal(banner.summary, expectedSummary, `${view}: 요약 문장`);
  assert.deepEqual(banner.insights, [{ type: 'REPEAT', sentence: '패턴' }], `${view}: 발견된 패턴을 요약 배너로`);
  // 실제 버그였음(2026-11-04, 레포트 부품 일원화로 수정): 리스트뷰·숙소 상세가 "실패 N건" 상세 목록에 숙소 범위를
  // 안 넘겨서 고르지 않은 숙소(상세는 다른 모든 숙소)의 실패까지 목록에 나왔다. 대시보드만 넘기고 있었다.
  assert.deepEqual(panel.drilldownPropertyIds, ids, `${view}: 실패 상세 목록 숙소 범위`);
  if (navigates) {
    assert.equal(typeof panel.onSelectRoom, 'function', `${view}: 패널 숙소 선택`);
    assert.equal(banner.onSelectRoom, panel.onSelectRoom, `${view}: 패널·패턴 팝업이 같은 이동 규칙`);
    onSelectProperty.calls.length = 0;
    panel.onSelectRoom(scoped[1].id, daysAgo(3).toISOString());
    panel.onSelectRoom('없는숙소', daysAgo(1).toISOString());
    panel.onSelectRoom(scoped[0].id);
    assert.deepEqual(onSelectProperty.calls.map(([p, offset]) => [p.id, offset]), [[scoped[1].id, -3], [scoped[0].id, null]],
      `${view}: 숙소 이동`);
  }
}

function recorder() {
  const fn = (...args) => { fn.calls.push(args); };
  fn.calls = [];
  return fn;
}

function reportHighlight(html, color) {
  return [...html.matchAll(/<div style="([^"]+)"><\/div>/g)]
    .find(([, style]) => style.includes(`border:2px solid ${color};`));
}

test('목록 타임라인은 선택 기간의 가로 하이라이트를 시제별 색으로 그린다', () => withFrozenNow(NOW, async () => {
  const { replace } = reportDoubles();
  for (const [offset, color, width] of [
    [null, '#065f46', 0.35], [-3, '#475569', 0.05], [1, '#1e40af', 0.05],
  ]) {
    const { html } = await renderComponent('src/components/v2/PropertyListView.jsx', {
      properties: SAMPLE, onSelectProperty() {}, initialDayOffset: offset,
    }, { replace });
    const box = reportHighlight(html, color);
    assert.ok(box, `날짜 오프셋 ${offset}: 선택 기간의 테두리 색 ${color}`);
    const styles = box[1].split(';');
    assert.ok(['top:0', 'bottom:0', 'z-index:25', 'pointer-events:none'].every(style => styles.includes(style)));
    const actualWidth = Number(box[1].match(/width:calc\(([\d.]+) \*/)?.[1]);
    assert.ok(Math.abs(actualWidth - width) < 0.000001, box[1]);
  }
}));

test('목록 타임라인은 창에 겹치는 기간이 없으면 하이라이트를 그리지 않는다', () => withFrozenNow(NOW, async () => {
  const { replace } = reportDoubles();
  const { html } = await renderComponent('src/components/v2/PropertyListView.jsx', {
    properties: SAMPLE, onSelectProperty() {},
  }, { replace: {
    ...replace,
    'src/domain/periodDomain.js': { periodToWindowHighlight: () => null },
  } });
  assert.equal(reportHighlight(html, '#065f46'), undefined);
}));

test('숙소 상세의 내일 하이라이트는 세로 픽셀 범위를 덮고 현재 시각 선보다 앞에 렌더링된다', () => withFrozenNow(NOW, async () => {
  const { replace } = reportDoubles();
  const { html } = await renderComponent('src/components/v2/PropertyDetailView.jsx', {
    property: SAMPLE[0], initialDayOffset: 1, onBack() {},
  }, { replace });
  const box = reportHighlight(html, '#1e40af');
  assert.ok(box);
  const styles = box[1].split(';');
  // 수요일 10시부터 내일 0시까지 14시간. 타임라인 시작은 7일 전이고 시간당 38px이다.
  assert.ok(['top:6916px', 'height:912px', 'left:0', 'right:0', 'z-index:40', 'pointer-events:none']
    .every(style => styles.includes(style)), box[1]);
  const nowLine = /<div style="[^"]*height:2\.5px;background:#1a202c;z-index:30;pointer-events:none"><\/div>/.exec(html);
  assert.ok(nowLine && box.index < nowLine.index, '현재 시각 선보다 먼저 렌더링된다');
}));

test('숙소 상세는 7일 타임라인 밖에 있는 기간을 하이라이트하지 않는다', () => withFrozenNow(NOW, async () => {
  const { replace } = reportDoubles();
  const { html } = await renderComponent('src/components/v2/PropertyDetailView.jsx', {
    property: SAMPLE[0], initialDayOffset: 10, onBack() {},
  }, { replace });
  assert.equal(reportHighlight(html, '#1e40af'), undefined);
}));

describe('D. 화면 연결 — 리스트뷰·대시보드·숙소 상세가 같은 레포트 규칙', () => {
  for (const [period, props] of [['this_week', {}], ['tomorrow', { initialDayOffset: 1 }], ['days_ago_3', { initialDayOffset: -3 }]]) {
    test(`리스트뷰 ${period}`, () => withFrozenNow(NOW, async () => {
      const { hookCalls, replace } = reportDoubles();
      const onSelectProperty = recorder();
      const rendered = await renderComponent('src/components/v2/PropertyListView.jsx',
        { properties: SAMPLE, onSelectProperty, ...props }, { replace });
      assertReportWiring('리스트뷰', { rendered, hookCalls, period, ids: SAMPLE_IDS, scoped: SAMPLE, navigates: true, onSelectProperty });
    }));
  }

  test('진행 중 레포트는 완료 지표에 같은 숙소 이름 목록을 전달한다', async () => {
    const matrix = 'src/components/v2/reporting/EventMatrixPanel.jsx';
    const { props } = await renderComponent('src/components/v2/reporting/ActiveHybridPanel.jsx', {
      stats: { checkIns: 2 }, period: 'this_week', properties: SAMPLE, propertyIds: SAMPLE_IDS,
    }, { replace: { [matrix]: PROBE, 'src/components/v2/reporting/FutureMatrixPanel.jsx': PROBE } });
    assert.equal(props(matrix).length, 1);
    assert.deepEqual(props(matrix)[0].properties, SAMPLE);
  });

  // 대시보드 화면 자체(MonthlyView) — 선택 숙소 범위를 손으로 넣지 않고 화면이 만든 값을 그대로 검증한다.
  // 서버 렌더링에선 기간 버튼을 누를 수 없어 첫 화면(이번 달)만; 지난달·다음달은 같은 부품(PeriodReport)에 기간만 바꿔 검증.
  test('대시보드 화면(이번 달): 전체 선택이어도 화면 숙소 id 를 명시해 레포트·캘린더에 넘긴다', () => withFrozenNow(NOW, async () => {
    const { hookCalls, replace } = reportDoubles();
    const calendarCalls = [];
    const onSelectProperty = recorder();
    const rendered = await renderComponent('src/components/v2/MonthlyView.jsx', { properties: SAMPLE, onSelectProperty }, {
      replace: {
        ...replace,
        'src/hooks/useMonthlyCalendar.js': { useMonthlyCalendar: (...args) => { calendarCalls.push(args); return { data: null, loading: false, error: null }; } },
        'src/components/v2/reporting/MonthlyCalendar.jsx': PROBE,
      },
    });
    assertReportWiring('대시보드', { rendered, hookCalls, period: 'this_month', ids: SAMPLE_IDS, scoped: SAMPLE, navigates: true, onSelectProperty });
    assert.deepEqual(calendarCalls.at(-1), ['this_month', SAMPLE_IDS], '캘린더도 같은 숙소 범위');
    const calendar = rendered.props('src/components/v2/reporting/MonthlyCalendar.jsx').at(-1);
    assert.deepEqual(calendar.scopedProperties.map(p => p.id), SAMPLE_IDS);
    assert.match(visibleText(rendered.html), /전체 3개 숙소/);
    assert.match(rendered.html, /data-testid="selected-property-report"/);
  }));

  for (const period of ['last_month', 'next_month']) {
    test(`대시보드 레포트 ${period} (같은 부품, 기간만 다름)`, () => withFrozenNow(NOW, async () => {
      const { hookCalls, replace } = reportDoubles();
      const onSelectProperty = recorder();
      const rendered = await renderComponent('src/components/v2/reporting/PeriodReport.jsx', {
        period, properties: SAMPLE, scopedProperties: SAMPLE, propertyIds: SAMPLE_IDS, noSelection: false,
        scopeBadge: { allSelected: true, selectedCount: 3, totalCount: 3 }, onSelectProperty,
      }, { replace });
      assertReportWiring('대시보드', { rendered, hookCalls, period, ids: SAMPLE_IDS, scoped: SAMPLE, navigates: true, onSelectProperty });
    }));
  }

  test('숙소를 하나도 안 고르면 안내만 보이고 통계를 부르지 않는다', () => withFrozenNow(NOW, async () => {
    const { hookCalls, replace } = reportDoubles();
    const rendered = await renderComponent('src/components/v2/reporting/PeriodReport.jsx', {
      period: 'last_month', properties: SAMPLE, scopedProperties: [], propertyIds: [], noSelection: true,
      scopeBadge: { allSelected: false, selectedCount: 0, totalCount: 3 },
    }, { replace });
    assert.equal(visibleText(rendered.html), '숙소를 선택해주세요');
    assert.equal(hookCalls.at(-1).period, null);
    assert.equal(rendered.props(REPORT_PANEL).length, 0);
  }));

  test('일부만 고르면 "N / M개 선택 · 선택 레포트"', () => withFrozenNow(NOW, async () => {
    const { replace } = reportDoubles();
    const rendered = await renderComponent('src/components/v2/reporting/PeriodReport.jsx', {
      period: 'last_month', properties: SAMPLE, scopedProperties: SAMPLE.slice(0, 2), propertyIds: SAMPLE_IDS.slice(0, 2),
      noSelection: false, scopeBadge: { allSelected: false, selectedCount: 2, totalCount: 3 },
    }, { replace });
    assert.match(visibleText(rendered.html), /2 \/ 3개 선택 선택 레포트/);
  }));

  test('숙소 상세 "오늘": 화면 고유 활동 요약·패널을 쓰고, 오늘 데이터가 올 때까지 요약을 기다린다', () => withFrozenNow(NOW, async () => {
    const { replace } = reportDoubles();
    const loadingCalendar = { ...replace, 'src/hooks/useMonthlyCalendar.js': { useMonthlyCalendar: () => ({ data: null, loading: true, error: null }) } };
    const waiting = await renderComponent('src/components/v2/PropertyDetailView.jsx', { property: SAMPLE[0], onBack() {} }, { replace: loadingCalendar });
    assert.equal(waiting.props(SUMMARY_BANNER).at(-1).loading, true, '오늘 데이터를 기다리는 동안 서버 요약을 먼저 보여주지 않음');
    const loaded = await renderComponent('src/components/v2/PropertyDetailView.jsx', { property: SAMPLE[0], onBack() {} }, {
      replace: { ...replace, 'src/hooks/useMonthlyCalendar.js': { useMonthlyCalendar: () => ({ data: { days: {} }, loading: false, error: null }) } },
    });
    assert.equal(loaded.props(SUMMARY_BANNER).at(-1).summary, '오늘 지금까지 문제 이벤트가 없어요.');
    assert.equal(loaded.props(REPORT_PANEL).length, 0, '오늘은 기간 레포트 패널 대신 활동 패널');
  }));

  for (const [period, offset] of [['yesterday', -1], ['days_ago_3', -3], ['tomorrow', 1]]) {
    test(`숙소 상세 ${period}`, () => withFrozenNow(NOW, async () => {
      const { hookCalls, replace } = reportDoubles();
      const property = SAMPLE[0];
      const rendered = await renderComponent('src/components/v2/PropertyDetailView.jsx',
        { property, initialDayOffset: offset, onBack() {} }, { replace });
      assertReportWiring('숙소 상세', { rendered, hookCalls, period, ids: [property.id], scoped: [property], navigates: false });
    }));
  }
});
