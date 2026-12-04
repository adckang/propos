/**
 * s52 — 월간 캘린더(대시보드)의 "지금" 표시
 *
 * 사용자 요청 (2026-09-21): 대시보드의 캘린더에도 리스트 화면과 같은 방식으로 "지금"을 표시한다.
 *   - 오늘 칸: 날짜를 진하고 굵게 + 현재 시각 위치의 굵은 세로선 위에 "지금 PM 10:11" 표식과 점
 *             (리스트 화면의 타임라인처럼 표식 → 점 → 선. 캘린더 제목 옆이 아니라 오늘 칸 안)
 *   - 하단 범례: "지금 (현재)"
 *   - 오늘 칸이 그 달력에 보일 때만 표시
 *
 * 오늘 표시와 스타일은 실제 컴포넌트 출력으로 확인하고 훅 호출 순서는 소스에서 확인한다.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderComponent, visibleText } from '../helpers/renderComponent.js';
import { extractFunction, readSource } from '../helpers/sourceCode.js';

import { kstNowMarker } from '../../src/domain/nowMarkerDomain.js';
import { PROPERTIES } from '../../src/data/roomStateMockData.js';

// ══════════════════════════════════════════════════════════════════════════
// A. kstNowMarker — 오늘 날짜·하루 중 위치·시각 라벨 (KST)
// ══════════════════════════════════════════════════════════════════════════
describe('kstNowMarker — 오늘 날짜와 시각 라벨', () => {
  test('KST 22:11 → 오늘 날짜, "PM 10:11"', () => {
    const m = kstNowMarker(new Date('2026-09-21T13:11:00Z'));
    assert.equal(m.dateKey, '2026-09-21');
    assert.equal(m.label, 'PM 10:11');
  });

  test('자정 00:00 → "AM 12:00", 하루의 시작(0)', () => {
    const m = kstNowMarker(new Date('2026-09-20T15:00:00Z')); // KST 9/21 00:00
    assert.equal(m.dateKey, '2026-09-21');
    assert.equal(m.label, 'AM 12:00');
    assert.equal(m.dayFraction, 0);
  });

  test('정오 12:00 → "PM 12:00", 하루의 딱 절반', () => {
    const m = kstNowMarker(new Date('2026-09-21T03:00:00Z'));
    assert.equal(m.label, 'PM 12:00');
    assert.equal(m.dayFraction, 0.5);
  });

  test('오전/오후 경계: 11:59 → AM 11:59, 12:01 → PM 12:01, 13:05 → PM 1:05', () => {
    assert.equal(kstNowMarker(new Date('2026-09-21T02:59:00Z')).label, 'AM 11:59');
    assert.equal(kstNowMarker(new Date('2026-09-21T03:01:00Z')).label, 'PM 12:01');
    assert.equal(kstNowMarker(new Date('2026-09-21T04:05:00Z')).label, 'PM 1:05');
  });

  test('분은 항상 두 자리 (AM 12:05)', () => {
    assert.equal(kstNowMarker(new Date('2026-09-20T15:05:00Z')).label, 'AM 12:05');
  });

  test('23:59:59.999 → 아직 같은 날, 위치는 1 미만', () => {
    const m = kstNowMarker(new Date('2026-09-21T14:59:59.999Z'));
    assert.equal(m.dateKey, '2026-09-21');
    assert.equal(m.dayFraction, 86_399_999 / 86_400_000);
    assert.equal(m.label, 'PM 11:59');
  });

  test('UTC 날짜와 KST 날짜가 다른 시각 (UTC 9/20 20:00 = KST 9/21 05:00)', () => {
    const m = kstNowMarker(new Date('2026-09-20T20:00:00Z'));
    assert.equal(m.dateKey, '2026-09-21');
    assert.equal(m.label, 'AM 5:00');
    assert.equal(m.dayFraction, 5 / 24);
  });

  test('연말 경계: UTC 12/31 15:00 = KST 다음 해 1/1 00:00', () => {
    assert.deepEqual(kstNowMarker(new Date('2026-12-31T15:00:00Z')), {
      dateKey: '2027-01-01', label: 'AM 12:00', dayFraction: 0,
    });
  });

  test('날짜 키는 월간 캘린더 칸의 key 형식(YYYY-MM-DD, 0 채움)', () => {
    assert.match(kstNowMarker(new Date('2026-03-04T03:00:00Z')).dateKey, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(kstNowMarker(new Date('2026-03-04T03:00:00Z')).dateKey, '2026-03-04');
  });

  test('하루 중 위치는 시간이 갈수록 커지고 항상 [0, 1)', () => {
    let prev = -1;
    for (let h = 0; h < 24; h++) {
      const f = kstNowMarker(new Date(Date.UTC(2026, 8, 20, 15 + h, 30))).dayFraction; // KST h:30 (다음날 새벽 포함)
      assert.ok(f >= 0 && f < 1, `h=${h} f=${f}`);
      assert.ok(f > prev, `h=${h} 증가해야 함`);
      assert.equal(f, (h + 0.5) / 24);
      prev = f;
    }
  });

  test('인자를 생략하면 현재 시각으로 계산한다', t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-21T03:30:00Z') });
    assert.deepEqual(kstNowMarker(), { dateKey: '2026-09-21', dayFraction: 12.5 / 24, label: 'PM 12:30' });
  });
});

// ══════════════════════════════════════════════════════════════════════════
// B. MonthlyCalendar와 NowMarker 렌더링
// ══════════════════════════════════════════════════════════════════════════
const calendarPath = 'src/components/v2/reporting/MonthlyCalendar.jsx';
const markerPath = 'src/components/v2/reporting/NowMarker.jsx';
const listPath = 'src/components/v2/PropertyListView.jsx';

test('훅은 "숙소를 선택해주세요" 조기 return 보다 앞에 있다 (Rules of Hooks)', () => {
  const src = readSource(calendarPath);
  const early = src.indexOf('if (noSelection)');
  assert.ok(early > 0);
  const nowHook = src.indexOf('useNow()');
  const markerHook = src.indexOf('kstNowMarker(now)');
  assert.ok(nowHook >= 0 && nowHook < early, 'useNow 를 조기 return 앞에서 호출해야 함');
  assert.ok(markerHook >= 0 && markerHook < early, 'useMemo(kstNowMarker) 를 조기 return 앞에서 호출해야 함');
});

async function renderCalendar(t, statsPeriod, isMobile = false) {
  const now = new Date('2026-11-14T16:05:00Z'); // 11월 15일 01:05 한국 시간
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-15T03:00:00Z') });
  const properties = [{ id: 'A', name: 'A', reservations: [] }, { id: 'B', name: 'B', reservations: [] }];
  return renderComponent(calendarPath, {
    statsPeriod, scopedProperties: properties, properties, noSelection: false, isMobile,
    onSelectProperty() {}, onNavigateToList() {},
    monthlyCalendarState: { data: { days: { '2026-11-14': { total: 1 } } }, loading: false, error: null },
  }, { replace: {
    'src/hooks/useNow.js': { useNow: () => now },
    'src/hooks/useFutureCleaningStats.js': { useFutureCleaningStats: () => ({ data: null }) },
  } });
}

for (const [label, isMobile, padding, badgeTop] of [
  ['데스크톱', false, '7px 7px 7px', 29],
  ['모바일', true, '5px 4px 5px', 23],
]) {
  test(`${label} 달력은 한국 날짜의 오늘 칸에 현재 시각과 범례를 한 번 그린다`, async t => {
    const { html } = await renderCalendar(t, 'this_month', isMobile);
    assert.equal((html.match(/data-testid="now-marker-line"/g) ?? []).length, 1);
    assert.equal((html.match(/data-testid="now-marker-pill"/g) ?? []).length, 1);
    assert.equal((html.match(/data-testid="now-legend"/g) ?? []).length, 1);
    const today = html.match(/<div style="([^"]+)"><span style="([^"]+)">15<\/span><div data-testid="now-marker-line"/);
    assert.ok(today, '표식은 15일 칸의 날짜 숫자 바로 다음에 있다');
    assert.ok(today[1].split(';').includes(`padding:${padding}`));
    assert.ok(today[2].split(';').includes('color:#1a202c'));
    assert.ok(today[2].split(';').includes('font-weight:700'));
    const line = html.match(/<div data-testid="now-marker-line"[^>]+>/)?.[0] ?? '';
    assert.match(line, /left:4\.51%;/);
    const badge = html.match(/<button aria-label="2026-11-14 문제 1건"[^>]+>/)?.[0] ?? '';
    assert.match(badge, new RegExp(`top:${badgeTop}px;`));
    assert.match(visibleText(html), /AM 1:05/);
    assert.doesNotMatch(html.match(/<h2\b[^>]*>.*?<\/h2>/)?.[0] ?? '', /지금|now-marker/);
  });
}

test('달력에 오늘 날짜가 없으면 현재 시각과 범례가 나타나지 않는다', async t => {
  const { html } = await renderCalendar(t, 'next_month');
  assert.doesNotMatch(html, /data-testid="now-(?:marker-line|marker-pill|legend)"/);
});

test('지금 표식은 정확한 시각 위치에서 클릭을 가로채지 않고 칩을 칸 안에 둔다', async () => {
  const { html } = await renderComponent(markerPath, { fraction: 0.25, label: 'AM 6:00' }, { exportName: 'NowCellMarker' });
  const line = html.match(/<div data-testid="now-marker-line"[^>]+>/)?.[0] ?? '';
  assert.match(line, /(?:^|;)left:25\.00%;/);
  assert.match(line, /pointer-events:none/);
  assert.match(html, /left:25\.00%;[^"]*width:8px;[^"]*border-radius:50%/);
  assert.match(html, /left:clamp\(38px, 25\.00%, calc\(100% - 38px\)\)/);
  assert.match(visibleText(html), /지금 AM 6:00/);
});

test('좁은 칸의 지금 표식은 시간만 표시하고 칩의 크기를 줄인다', async () => {
  const { html } = await renderComponent(markerPath, { label: 'PM 1:05', compact: true }, { exportName: 'NowPill' });
  assert.equal(visibleText(html), 'PM 1:05');
  assert.match(html, /font-size:8px[;"][^"]*padding:1px 3px/);
});

test('달력과 목록의 시각 표식은 자정, 정오, 오후 시간을 같은 형식으로 표시한다', () => {
  for (const [hour, expected] of [[0, 'AM 12:05'], [12, 'PM 12:05'], [13, 'PM 1:05']]) {
    const listNow = new Date(2026, 10, 15, hour, 5);
    const calendarNow = new Date(Date.UTC(2026, 10, 15, hour - 9, 5));
    const useLiveNow = extractFunction(listPath, 'useLiveNow', {
      useState: () => [listNow], useEffect() {},
    });
    assert.equal(useLiveNow(listNow, 86_400_000).timeStr, expected);
    assert.equal(kstNowMarker(calendarNow).label, expected);
  }
});

test('달력과 목록은 지금 라벨·시각 칩·범례의 표시 스타일이 일치한다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 15, 7, 5) });
  const { html: list } = await renderComponent(listPath, {
    properties: PROPERTIES.slice(0, 2).map(property => ({ ...property, snapshotLog: [], haDevices: [] })),
    onSelectProperty() {},
  });
  const { html: pill } = await renderComponent(markerPath, { label: 'AM 7:05' }, { exportName: 'NowPill' });
  const { html: legend } = await renderComponent(markerPath, {}, { exportName: 'NowLegendItem' });

  for (const html of [list, pill + legend]) {
    const label = html.match(/<span style="([^"]+)">지금<\/span>/)?.[1]?.split(';');
    const chip = html.match(/<span style="([^"]+)">AM 7:05<\/span>/)?.[1]?.split(';');
    const legendMark = html.match(/<div style="([^"]+)"><\/div><span[^>]*>지금 \(현재\)<\/span>/)?.[1]?.split(';');
    assert.ok(['font-size:8px', 'font-weight:800', 'color:#1a202c'].every(style => label?.includes(style)));
    assert.ok(['font-size:9px', 'font-weight:700', 'background:#1a202c', 'padding:1px 5px'].every(style => chip?.includes(style)));
    assert.ok(['width:2.5px', 'height:14px', 'background:#1a202c'].every(style => legendMark?.includes(style)));
  }
});
