/**
 * s56 — 대시보드 달력의 공용 집계와 화면 연결 계약.
 * 입퇴실 팝업, 청소 상태별 상세, 체류·공실 목록 이동은 s40(E2E-009~011)이 검증한다.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parse } from '@babel/parser';
import { renderComponent } from '../helpers/renderComponent.js';
import { PROPERTIES } from '../../src/data/roomStateMockData.js';
import { kstDayOffsetFromToday } from '../../src/domain/monthlyCalendarDomain.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

describe('MonthlyCalendar — 집계 도우미와 기존 팝업 경로', () => {
  const src = read('src/components/v2/reporting/MonthlyCalendar.jsx');

  test('classifyDayCleaningItems 호출에 그날의 checkOutPropertyIds를 넘긴다', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-24T01:00:00Z') });
    const properties = PROPERTIES.slice(0, 2);
    const [departing, other] = properties;
    const { html } = await renderComponent('src/components/v2/reporting/MonthlyCalendar.jsx', {
      statsPeriod: 'next_month', scopedProperties: properties, properties,
      monthlyCalendarState: { data: null, loading: false, error: null },
    }, {
      replace: {
        'src/hooks/useFutureCleaningStats.js': { useFutureCleaningStats: () => ({ data: null, loading: false, error: null }) },
        'src/domain/monthlyCalendarDomain.js': { buildFutureCalendarDays: () => ({
          '2026-10-04': {
            occupiedRooms: 0, vacantRooms: 2, checkIns: 0, checkOuts: 1,
            checkOutPropertyIds: [departing.id],
            cleaningItems: [{ property_id: other.id, status: 'ASSIGNED' }],
          },
        }) },
      },
    });
    assert.match(html, /data-testid="future-cleaning-unassigned"[^>]*>청소 미배정 1<\/button>/);
    assert.match(html, /data-testid="future-cleaning-orphan" data-value="1"/);
    assert.doesNotMatch(html, /data-testid="future-cleaning-assigned"/);
    assert.match(src, /classifyDayCleaningItems\(popupDayData\?\.cleaningItems \?\? \[\], popupDayData\?\.checkOutPropertyIds \?\? \[\]\)/);
  });

  test('수동배정 필요 목록은 ESCALATED/CANCELLED를 하나로 합친다 (D-018/D-019와 같은 규칙)', () => {
    assert.match(src, /kind: item\.status === 'CANCELLED' \? 'needsRequest' : 'failed'/);
    assert.match(src, /buildMixedCleaningIssueRows\(/);
  });

  test('배정요청중 목록은 buildCleaningIssueRows(\'requesting\', …) 로 만든다 (D-019와 같은 규칙)', () => {
    assert.match(src, /buildCleaningIssueRows\('requesting', popupCleaning\.requesting, Date\.now\(\)\)/);
  });

  test('팝업에서 항목을 누르면 팝업을 닫고 그 숙소를 선택한다 (존재하지 않는 ID는 안전하게 무시)', t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-24T01:00:00Z') });
    const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
    const calendar = ast.program.body.find(node => node.type === 'ExportDefaultDeclaration').declaration;
    const select = calendar.body.body.flatMap(node => node.declarations ?? [])
      .find(node => node.id?.name === 'selectPropertyById')?.init;
    assert.ok(select);
    const load = new Function('properties', 'kstDayOffsetFromToday', 'onSelectProperty',
      `return (${src.slice(select.start, select.end)});`);
    const properties = PROPERTIES.slice(0, 2);
    const observed = [];
    const selectProperty = load(properties, kstDayOffsetFromToday, (...args) => observed.push(args));
    selectProperty(properties[1].id, '2026-09-26');
    selectProperty(properties[0].id);
    selectProperty('unknown-fixture', '2026-09-26');
    assert.deepEqual(observed, [[properties[1], 2], [properties[0], null]]);
    assert.match(src, /setFuturePopup\(null\); selectPropertyById/);
  });

  test('과거·이번달의 "문제" 팝업은 그대로 유지된다 (회귀 없음)', () => {
    assert.match(src, /selectedDay &&/);
    assert.match(src, /emptyMessage="문제 없음"/);
    assert.ok(!/청소 예정 없음/.test(src), '옛 "청소 예정" 문구(다른 selectedDay 경로)가 남아 있으면 안 됨');
  });
});

describe('PropertyListView — 달력에서 받은 체류·공실 숙소 범위', () => {
  test('PropertyListView — 그 날짜의 체류/공실 숙소 ID는 mount 시점에 한 번만 고정한다', async () => {
    const src = read('src/components/v2/PropertyListView.jsx');
    assert.match(src, /const \[dayOccupantIds\] = useState\(\(\) => initialOccupantIds/);
    const properties = PROPERTIES.slice(0, 2).map((property, index) => ({
      ...property, name: index === 0 ? '날짜로 선택된 숙소' : '지금 체류인 숙소',
      currentState: { ...property.currentState, mainStatus: index === 0 ? 'VACANT' : 'OCCUPIED' },
    }));
    const { html } = await renderComponent('src/components/v2/PropertyListView.jsx', {
      properties, initialFilter: 'OCCUPIED', initialDayOffset: 1,
      initialOccupantIds: { occupied: [properties[0].id], vacant: [properties[1].id] },
    }, {
      replace: { 'src/components/v2/reporting/PeriodReport.jsx': { default: () => null } },
    });
    assert.match(html, /날짜로 선택된 숙소/);
    assert.doesNotMatch(html, /지금 체류인 숙소/);
  });
});
