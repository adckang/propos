/**
 * s61 — 대시보드 "지난달/이번달/다음달" 버튼을 ListView "지난주/이번주/다음주"와 같은
 * 크기·모양으로 맞추고, 네비게이터를 레포트 패널 위로 올린다 (D-025)
 *
 * 사용자 요청 (2026-09-24): "dashboard의 '지난달, 이번달, 다음달' 버튼도 listview의
 * '지난주,이번주, 다음주' 버튼처럼 똑같은 사이즈와 모양으로 만들어주고. 레포트 패널과
 * 위치 바꿔. 리스트 뷰처럼." — D-024(ListView 네비게이터를 레포트 패널 위로)와 같은 이유로
 * 대시보드(MonthlyView)에도 적용.
 *
 * 레이어: L2 — 실제 렌더링에서 버튼 스타일과 배치 순서를 검증.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderComponent } from '../helpers/renderComponent.js';
import { PROPERTIES } from '../../src/data/roomStateMockData.js';
const MONTH_FILTER = 'src/components/v2/reporting/MonthlyViewFilter.jsx';
const WEEK_FILTER = 'src/components/v2/reporting/ListViewFilter.jsx';
const stylesOf = buttons => buttons.map(button => button.props.style);

async function monthlyFilter(props = {}) {
  const input = { statsPeriod: 'last_month', onPeriodChange() {}, ...props };
  const { mod } = await renderComponent(MONTH_FILTER, input);
  return mod.default(input);
}

describe('MonthlyViewFilter — ListViewFilter의 3버튼 네비게이터와 같은 치수/색', () => {
  test('버튼이 flex:1로 균등하게 늘어난다 (기존의 justifyContent 중앙정렬 칩 방식이 아님)', async () => {
    const filter = await monthlyFilter();
    assert.equal(filter.props.style.display, 'flex');
    assert.deepEqual(stylesOf(filter.props.children).map(style => style.flex), [1, 1, 1]);
  });

  test('버튼 모양(테두리 반경 20, active 배경 #1a202c)이 ListViewFilter와 동일하다', async () => {
    const month = await monthlyFilter();
    const props = { windowOffset: -7, mode: 'week', onOffsetChange() {}, onModeChange() {} };
    const { mod } = await renderComponent(WEEK_FILTER, props);
    const weekButtons = mod.default(props).props.children[1].props.children;
    const select = buttons => stylesOf(buttons).map(({ borderRadius, background, color }) => ({ borderRadius, background, color }));
    assert.deepEqual(select(weekButtons), select(month.props.children));
    assert.deepEqual(select(month.props.children), [
      { borderRadius: 20, background: '#1a202c', color: '#fff' },
      { borderRadius: 20, background: '#f8fafc', color: '#374151' },
      { borderRadius: 20, background: '#fff', color: '#94a3b8' },
    ]);
  });

  test("가운데(이번달)는 ListView의 '오늘'/'이번주'처럼 isCenter로 강조되고, 폰트 크기·굵기도 동일하다", async () => {
    for (const isMobile of [false, true]) {
      const month = await monthlyFilter({ isMobile });
      const styles = stylesOf(month.props.children);
      assert.deepEqual(styles.map(style => style.fontSize), Array(3).fill(isMobile ? 10 : 11));
      assert.deepEqual(styles.map(style => style.fontWeight), [700, 600, 500]);
    }
  });

  test('data-testid는 그대로 유지 (다른 테스트가 이 셀렉터에 의존)', async () => {
    const periods = [];
    const filter = await monthlyFilter({ onPeriodChange: value => periods.push(value) });
    assert.equal(filter.props['data-testid'], 'monthly-view-filter');
    for (const button of filter.props.children) button.props.onClick();
    assert.deepEqual(periods, ['last_month', 'this_month', 'next_month']);
  });
});

describe('MonthlyView — 네비게이터가 레포트보다 먼저, 그 아래 숙소 선택·캘린더 (실제 렌더링 순서)', () => {
  test('화면 순서: [기간 버튼] → [레포트] → [숙소 선택] → [캘린더]', async () => {
    const { html } = await renderComponent('src/components/v2/MonthlyView.jsx', { properties: PROPERTIES.slice(0, 3) }, {
      replace: {
        'src/hooks/useReportingStats.js': { useReportingStats: () => ({ stats: null, summary: '', insights: [], loading: false }) },
        'src/hooks/useMonthlyCalendar.js': { useMonthlyCalendar: () => ({ data: null, loading: false, error: null }) },
      },
    });
    const order = ['monthly-view-filter', 'selected-property-report', 'property-multi-select-toggle', 'monthly-calendar']
      .map(id => [id, html.indexOf(`data-testid="${id}"`)]);
    for (const [id, index] of order) {
      assert.ok(index >= 0, `${id} 가 화면에 없음`);
      assert.equal(html.split(`data-testid="${id}"`).length - 1, 1, id);
    }
    const indexes = order.map(([, index]) => index);
    assert.deepEqual(indexes, [...indexes].sort((a, b) => a - b), `화면 순서가 다름: ${order.map(([id]) => id).join(' → ')}`);
  });
});
