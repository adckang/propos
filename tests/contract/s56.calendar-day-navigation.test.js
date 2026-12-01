/**
 * s56 — 대시보드 달력의 공용 집계와 화면 연결 계약.
 * 입퇴실 팝업, 청소 상태별 상세, 체류·공실 목록 이동은 s40(E2E-009·010)이 검증한다.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

describe('MonthlyCalendar — 집계 도우미와 기존 팝업 경로', () => {
  const src = read('src/components/v2/reporting/MonthlyCalendar.jsx');

  test('classifyDayCleaningItems 호출에 그날의 checkOutPropertyIds를 넘긴다', () => {
    assert.match(src, /classifyDayCleaningItems\(futureDay\.cleaningItems, futureDay\.checkOutPropertyIds\)/);
    assert.match(src, /classifyDayCleaningItems\(popupDayData\?\.cleaningItems \?\? \[\], popupDayData\?\.checkOutPropertyIds \?\? \[\]\)/);
  });

  test('수동배정 필요 목록은 ESCALATED/CANCELLED를 하나로 합친다 (D-018/D-019와 같은 규칙)', () => {
    assert.match(src, /kind: item\.status === 'CANCELLED' \? 'needsRequest' : 'failed'/);
    assert.match(src, /buildMixedCleaningIssueRows\(/);
  });

  test('배정요청중 목록은 buildCleaningIssueRows(\'requesting\', …) 로 만든다 (D-019와 같은 규칙)', () => {
    assert.match(src, /buildCleaningIssueRows\('requesting', popupCleaning\.requesting, Date\.now\(\)\)/);
  });

  test('배정 담당자 이름이 비어 있을 때는 담당자 미정을 표시한다', () => {
    assert.match(src, /sub=\{cleanerName \|\| '담당자 미정'\}/);
  });

  test('팝업에서 항목을 누르면 팝업을 닫고 그 숙소를 선택한다 (존재하지 않는 ID는 안전하게 무시)', () => {
    assert.match(src, /const selectPropertyById = \(propertyId, dayKey\) => \{/);
    assert.match(src, /if \(property\) onSelectProperty\?\.\(property, dayKey \? kstDayOffsetFromToday\(dayKey\) : null\);/);
  });

  test('과거·이번달의 "문제" 팝업은 그대로 유지된다 (회귀 없음)', () => {
    assert.match(src, /selectedDay &&/);
    assert.match(src, /emptyMessage="문제 없음"/);
    assert.ok(!/청소 예정 없음/.test(src), '옛 "청소 예정" 문구(다른 selectedDay 경로)가 남아 있으면 안 됨');
  });
});

describe('PropertyListView — 달력에서 받은 체류·공실 숙소 범위', () => {
  test('PropertyListView — 그 날짜의 체류/공실 숙소 ID는 mount 시점에 한 번만 고정한다', () => {
    const src = read('src/components/v2/PropertyListView.jsx');
    assert.match(src, /const \[dayOccupantIds\] = useState\(\(\) => initialOccupantIds/);
  });
});
