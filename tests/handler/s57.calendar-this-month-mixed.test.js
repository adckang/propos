/**
 * s57 — 대시보드 캘린더 "이번달"에서 지금 이후 날짜는 "다음달"과 같은 포맷으로
 *
 * 사용자 요청 (2026-09-24): "Dashboard의 이번달 캘린더에서 지금 이후의 값은 다음달캘린더의 포멧으로
 * 보여줘야지." — 이번달 탭에서 오늘 이전(지난 날짜)은 기존처럼 "문제" 배지, 오늘(포함)부터 월말까지는
 * 다음달과 똑같이 체류/공실/입실/퇴실/청소배정 포맷(D-020)을 보여준다. 지난달·다음달은 그대로(전체
 * 한 포맷)이고, 이번달만 칸 단위로 두 포맷이 섞인다.
 *
 * 레이어: L1 = 실제 함수 import / L2 = 실제 소스 파일 계약(readFileSync).
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { periodToRemainingRange } from '../../src/domain/periodDomain.js';
import { buildFutureCalendarDays } from '../../src/domain/monthlyCalendarDomain.js';
import { renderComponent, visibleText } from '../helpers/renderComponent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

async function renderCalendar(statsPeriod, { noSelection = false, isMobile = false, monthlyCalendarState, cleaning } = {}) {
  const calls = [];
  const properties = [{ id: 'A', name: 'A', reservations: [] }, { id: 'B', name: 'B', reservations: [] }];
  const { html } = await renderComponent('src/components/v2/reporting/MonthlyCalendar.jsx', {
    statsPeriod, scopedProperties: noSelection ? [] : properties, noSelection, properties, isMobile,
    onSelectProperty() {}, onNavigateToList() {},
    monthlyCalendarState: monthlyCalendarState ?? { data: null, loading: false, error: null },
  }, { replace: { 'src/hooks/useFutureCleaningStats.js': {
    useFutureCleaningStats: (...args) => { calls.push(args); return cleaning ?? { data: null, loading: false, error: null }; },
  } } });
  return { html, request: calls.at(-1) };
}

// ══════════════════════════════════════════════════════════════════════════
// A. 전제 — periodToRemainingRange('this_month')는 "지금 ~ 월말"이라 이번달의
//    미래 포맷 데이터가 정확히 "오늘부터"만 채워진다 (이미 구현된 함수의 계약을 재확인)
// ══════════════════════════════════════════════════════════════════════════
describe('전제: this_month의 남은 구간은 "지금"부터', () => {
  test('this_month remaining range의 시작은 오늘 자정이 아니라 지금 이 순간', () => {
    const now = new Date('2026-09-24T11:20:00Z'); // KST 9/24 20:20
    const range = periodToRemainingRange('this_month', now.getTime());
    assert.equal(range.from.getTime(), now.getTime());
    assert.equal(range.to.toISOString(), '2026-09-30T15:00:00.000Z');
  });

  test('buildFutureCalendarDays에 this_month 남은 구간을 주면 오늘 날짜도 포함된다 (시각과 무관)', () => {
    const now = new Date('2026-09-24T11:20:00Z'); // KST 9/24 20:20 — 하루가 거의 끝나갈 때도
    const range = periodToRemainingRange('this_month', now.getTime());
    const properties = [{ id: 'A', name: 'A', reservations: [] }];
    const days = buildFutureCalendarDays(properties, range, []);
    assert.deepEqual(Object.keys(days), ['2026-09-24', '2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30']);
    assert.deepEqual(days['2026-09-24'].vacantPropertyIds, ['A']);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// B. MonthlyCalendar 배선 (L2 — 실제 소스)
// ══════════════════════════════════════════════════════════════════════════
describe('MonthlyCalendar — 이번달은 칸 단위로 지난 날짜(문제 배지)/오늘 이후(다음달 포맷)가 섞인다', () => {
  const src = read('src/components/v2/reporting/MonthlyCalendar.jsx');
  const startOfSep24 = new Date('2026-09-23T15:00:00.000Z');

  test('cellIsFuture — 날짜 키를 오늘과 문자열 비교해서 판단한다 (YYYY-MM-DD라 사전식 비교 = 날짜 비교)', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: startOfSep24 });
    const { html } = await renderCalendar('this_month');
    assert.match(html, />24<\/span><div data-testid="now-marker-line"[\s\S]*?>[\s\S]*?data-testid="future-occupancy-count" data-occupied="0" data-vacant="2"/);
    assert.equal((html.match(/data-testid="future-occupancy-count"/g) ?? []).length, 7);
  });

  test('needsFutureData — 이번달과 다음달 둘 다 미래 데이터를 가져온다 (지난달은 안 가져옴)', async () => {
    for (const [period, expected] of [['this_month', 'this_month'], ['next_month', 'next_month'], ['last_month', null]]) {
      assert.deepEqual((await renderCalendar(period)).request, [expected, ['A', 'B']]);
    }
  });

  test('미래 포맷 블록은 statsPeriod가 아니라 그 칸이 미래인지로 켜진다 (다음달 전용 조건이 아님)', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: startOfSep24 });
    for (const [period, expected] of [['last_month', 0], ['this_month', 7], ['next_month', 31]]) {
      const { html } = await renderCalendar(period);
      assert.equal((html.match(/data-testid="future-occupancy-count"/g) ?? []).length, expected, period);
    }
  });

  test('"문제" 배지는 그 칸이 미래가 아닐 때만 (오늘·이후엔 안 뜸)', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: startOfSep24 });
    const { html } = await renderCalendar('this_month', {
      monthlyCalendarState: { data: { days: {
        '2026-09-23': { total: 2 }, '2026-09-24': { total: 1 }, '2026-09-25': { total: 4 },
      } }, loading: false, error: null },
    });
    assert.deepEqual(html.match(/aria-label="2026-09-\d{2} 문제 \d+건"/g), ['aria-label="2026-09-23 문제 2건"']);
  });

  // 2026-11-10 ACT-14: 요청이 레포트와 같이 쓰는 공용 훅(useFutureCleaningStats)으로 옮겨져, 실제 캘린더를 렌더링해
  // 훅에 넘기는 기간·숙소로 같은 약속을 확인한다
  test('미래 데이터 조회 기간은 statsPeriod 그대로 사용한다 (이번달이면 this_month로 요청 — next_month로 고정되지 않음)', async () => {
    assert.deepEqual((await renderCalendar('this_month')).request, ['this_month', ['A', 'B']]);
    assert.deepEqual((await renderCalendar('next_month')).request, ['next_month', ['A', 'B']]);
  });

  test('미래 구간(futureRange)도 statsPeriod로 계산한다 (this_month면 지금~월말, next_month면 월 전체)', () => {
    // 2026-11-04(s91): 지금 기준은 칸의 지금 표시와 같은 1분 시계(now)
    assert.match(src, /\(\) => \(needsFutureData \? periodToRemainingRange\(statsPeriod, now\.getTime\(\)\) : null\)/);
  });

  test('지난달은 미래 데이터를 아예 안 가져온다 (needsFutureData가 false) — 숙소를 안 골라도 안 가져온다', async () => {
    assert.deepEqual((await renderCalendar('last_month')).request, [null, ['A', 'B']]);
    const result = await renderCalendar('this_month', { noSelection: true });
    assert.deepEqual(result.request, [null, []]);
    assert.equal(visibleText(result.html), '숙소를 선택해주세요');
  });

  test('숙소 하나만 선택했을 때(gantt 막대) 이번달은 지난 실제 기록 + 오늘 이후 예약 예측을 이어 붙인다', () => {
    const start = src.indexOf('const stateSegments = useMemo(');
    const end = src.indexOf('}, [singleProperty, statsPeriod');
    const block = src.slice(start, end);
    assert.match(block, /if \(statsPeriod === 'next_month'\) return buildFutureReservationSegments\(singleProperty, futureRange\);/);
    assert.match(block, /if \(statsPeriod === 'this_month' && futureRange\) \{/);
    assert.match(block, /return \[\.\.\.past, \.\.\.buildFutureReservationSegments\(singleProperty, futureRange\)\];/);
  });

  test('로딩·에러 상태도 이번달·다음달은 두 데이터 소스를 함께 본다', async () => {
    for (const period of ['this_month', 'next_month']) {
      const loading = await renderCalendar(period, { cleaning: { loading: true, error: new Error('fixture') } });
      assert.match(visibleText(loading.html), /불러오는 중…/);
      assert.doesNotMatch(visibleText(loading.html), /데이터를 불러오지 못했어요/);
      const failed = await renderCalendar(period, { cleaning: { loading: false, error: new Error('fixture') } });
      assert.match(visibleText(failed.html), /데이터를 불러오지 못했어요/);
    }
    const last = await renderCalendar('last_month', { cleaning: { loading: true, error: new Error('fixture') } });
    assert.doesNotMatch(visibleText(last.html), /불러오는 중…|데이터를 불러오지 못했어요/);
  });

  test('칸 높이는 숙소 하나 선택 또는 미래 데이터가 필요한 달(이번달·다음달)일 때 더 크다', async () => {
    for (const [period, isMobile, height] of [
      ['this_month', false, 112], ['this_month', true, 86], ['last_month', false, 100], ['last_month', true, 68],
    ]) {
      const { html } = await renderCalendar(period, { isMobile });
      assert.ok(html.includes('position:relative;min-height:' + height + 'px;'));
    }
    assert.match(src, /minHeight: singleProperty \|\| needsFutureData/);
  });

  test('훅은 모두 조건부 early return(if (noSelection) return) 보다 앞에 있다 (Rules of Hooks)', () => {
    const early = src.indexOf('if (noSelection) {');
    assert.ok(early > 0);
    const lastHook = Math.max(
      src.lastIndexOf('useMemo('),
      src.lastIndexOf('useState('),
      src.lastIndexOf('useEffect('),
    );
    assert.ok(lastHook < early, '훅이 early return 뒤에 있음');
  });
});
