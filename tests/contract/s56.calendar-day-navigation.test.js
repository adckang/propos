/**
 * s56 — 대시보드 캘린더(다음달) 칸의 체류/공실/입실/퇴실/청소배정을 각각 클릭 가능하게
 *
 * 사용자 요청 (2026-09-24, "dashboard의 캘린더 뷰 부분을 수정해달라는 말이었어" — 이전 s55는 레포트
 * 패널 얘기였고, 이번 건 캘린더 칸 자체 얘기임을 명확히 함):
 *   - 체류 N → 누르면 ListView의 해당 날짜로 이동, 체류 필터 적용
 *   - 공실 N → 누르면 ListView의 해당 날짜로 이동, 공실 필터 적용
 *   - 입실 N / 퇴실 N → 누르면 팝업에 숙소 리스트
 *   - "청소 N" 한 줄 → "배정완료 M / 미배정 K"로 표기(지금처럼 컬러로 하이라이트)
 *     · 배정완료 → 팝업에 숙소별 청소 담당자 리스트
 *     · 미배정 → 팝업에 배정요청중/수동배정 필요 등 주요 세부 상태 → 각각 또 누르면 숙소별 상세 목록
 *
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// ══════════════════════════════════════════════════════════════════════════
// D. MonthlyCalendar 배선 (L2 — 실제 소스)
// ══════════════════════════════════════════════════════════════════════════
describe('MonthlyCalendar — 체류/공실 → ListView 날짜 이동, 입실/퇴실/청소배정 → 팝업', () => {
  const src = read('src/components/v2/reporting/MonthlyCalendar.jsx');

  test('onNavigateToList prop을 받는다', () => {
    assert.match(src, /onNavigateToList,/);
  });

  test('체류를 누르면 그 날짜 오프셋 + 그날의 체류/공실 숙소 ID를 함께 넘긴다', () => {
    assert.match(src, /onNavigateToList\?\.\(kstDayOffsetFromToday\(cell\.key\), 'OCCUPIED', \{ occupied: futureDay\.occupiedPropertyIds, vacant: futureDay\.vacantPropertyIds \}\)/);
  });

  test('공실을 누르면 같은 정보로 \'VACANT\'를 넘긴다', () => {
    assert.match(src, /onNavigateToList\?\.\(kstDayOffsetFromToday\(cell\.key\), 'VACANT', \{ occupied: futureDay\.occupiedPropertyIds, vacant: futureDay\.vacantPropertyIds \}\)/);
  });

  test('체류/공실/입실/퇴실 값이 0이면 눌리지 않는다 (DayStat)', () => {
    assert.match(src, /const clickable = value > 0 && !!onClick;/);
    assert.match(src, /onClick=\{clickable \? onClick : undefined\} disabled=\{!clickable\}/);
  });

  test('입실을 누르면 체크인 팝업, 퇴실을 누르면 체크아웃 팝업', () => {
    assert.match(src, /onClick=\{\(\) => setFuturePopup\(\{ day: cell\.key, kind: 'checkin' \}\)\}/);
    assert.match(src, /onClick=\{\(\) => setFuturePopup\(\{ day: cell\.key, kind: 'checkout' \}\)\}/);
  });

  test('청소 배정은 두 줄로 나뉜다 — "청소 배정 완료"는 일반 텍스트, "청소 미배정"만 빨간 배경 강조', () => {
    assert.match(src, /label="청소 배정 완료" value=\{assigned\}/);
    assert.match(src, /청소 미배정 \{unassigned\}/);
    // 배정 완료는 DayStat(일반 텍스트, 배경 없음) 재사용 — 하이라이트 없음
    assert.match(src, /<DayStat testId="future-cleaning-assigned" label="청소 배정 완료"/);
    // 미배정만 빨간 배경 pill
    const unassignedBtn = src.slice(src.indexOf('data-testid="future-cleaning-unassigned"'), src.indexOf('data-testid="future-cleaning-unassigned"') + 300);
    assert.match(unassignedBtn, /background: '#dc2626'/);
  });

  test('미배정 수는 배정요청중+수동배정필요+청소계획없음의 합 (퇴실 수와 항상 맞아떨어진다)', () => {
    assert.match(src, /const dayUnassigned = dayCleaning\.requesting\.length \+ dayCleaning\.manual\.length \+ dayCleaning\.noJob\.length;/);
    assert.match(src, /unassigned=\{dayUnassigned\}/);
  });

  test('청소 배정 완료·미배정이 하나도 없어도 퇴실 예정이 있으면(잡이 통째로 없음) 요약을 그린다', () => {
    // 2026-11-10 DEC-05: 퇴실 없는 청소만 있는 날(퇴실 0)도 그 표시를 위해 요약을 그린다
    assert.match(src, /\(dayCleaning\.assigned\.length > 0 \|\| dayUnassigned > 0 \|\| dayCleaning\.orphan\.length > 0\) && \(/);
  });

  test('classifyDayCleaningItems 호출에 그날의 checkOutPropertyIds를 넘긴다', () => {
    assert.match(src, /classifyDayCleaningItems\(futureDay\.cleaningItems, futureDay\.checkOutPropertyIds\)/);
    assert.match(src, /classifyDayCleaningItems\(popupDayData\?\.cleaningItems \?\? \[\], popupDayData\?\.checkOutPropertyIds \?\? \[\]\)/);
  });

  test('미배정 팝업은 배정요청중/수동배정필요에 더해 "청소 계획 없음"도 보여준다', () => {
    const start = src.indexOf("{futurePopup?.kind === 'unassigned' && (");
    const end = src.indexOf("{futurePopup?.kind === 'nojob' && (", start);
    assert.ok(start > 0 && end > start, '미배정 팝업 블록을 찾지 못함');
    const block = src.slice(start, end);
    assert.match(block, /label: '청소 계획 없음'/);
    assert.match(block, /value: popupCleaning\.noJob\.length/);
  });

  test('"청소 계획 없음"을 누르면 그 숙소들의 이름 목록 팝업이 뜨고, 숙소를 누르면 그 숙소로 이동한다', () => {
    const start = src.indexOf("{futurePopup?.kind === 'nojob' && (");
    assert.ok(start > 0);
    const end = src.indexOf('\n      )}', start) + '\n      )}'.length;
    const block = src.slice(start, end);
    assert.match(block, /staticItems=\{popupCleaning\.noJob\}/);
    assert.match(block, /<SimpleListRow/);
    assert.match(block, /sub="청소 잡 미생성"/);
    assert.match(block, /selectPropertyById\(propertyId, futurePopup\.day\)/); // 그 칸 날짜로 상세(s145)
  });

  test('배정완료 배지를 누르면 assigned 팝업, 미배정 배지를 누르면 unassigned 팝업', () => {
    assert.match(src, /onAssignedClick=\{\(\) => setFuturePopup\(\{ day: cell\.key, kind: 'assigned' \}\)\}/);
    assert.match(src, /onUnassignedClick=\{\(\) => setFuturePopup\(\{ day: cell\.key, kind: 'unassigned' \}\)\}/);
  });

  test('배정완료 팝업은 AssignedCleanerRow로 숙소별 청소 담당자를 보여준다', () => {
    assert.match(src, /<AssignedCleanerRow/);
    assert.match(src, /cleanerName=\{item\.cleaner_name\}/);
    assert.match(src, /sub=\{cleanerName \|\| '담당자 미정'\}/);
  });

  test('미배정 팝업은 배정완료를 보여주지 않고, 배정요청중/수동배정필요 두 줄만 있다', () => {
    const start = src.indexOf("{futurePopup?.kind === 'unassigned' && (");
    const end = src.indexOf("{futurePopup?.kind === 'requesting' && (", start);
    assert.ok(start > 0 && end > start, '미배정 팝업 블록을 찾지 못함');
    const block = src.slice(start, end);
    assert.match(block, /label: '배정 요청중'/);
    assert.match(block, /label: '수동배정 필요'/);
    assert.ok(!/배정완료/.test(block), '미배정 팝업 안에 배정완료가 남아 있음');
  });

  test('미배정 팝업에서 배정요청중/수동배정필요를 누르면 그 상태의 숙소별 상세 목록으로 팝업이 전환된다', () => {
    assert.match(src, /onClick=\{row\.clickable \? \(\) => setFuturePopup\(\{ day: futurePopup\.day, kind: row\.key \}\) : undefined\}/);
  });

  test('배정요청중/수동배정필요 0건이면 그 줄이 눌리지 않는다', () => {
    assert.match(src, /clickable: popupCleaning\.requesting\.length > 0/);
    assert.match(src, /clickable: popupCleaning\.manual\.length > 0/);
  });

  test('수동배정 필요 목록은 ESCALATED/CANCELLED를 하나로 합친다 (D-018/D-019와 같은 규칙)', () => {
    assert.match(src, /kind: item\.status === 'CANCELLED' \? 'needsRequest' : 'failed'/);
    assert.match(src, /buildMixedCleaningIssueRows\(/);
  });

  test('배정요청중 목록은 buildCleaningIssueRows(\'requesting\', …) 로 만든다 (D-019와 같은 규칙)', () => {
    assert.match(src, /buildCleaningIssueRows\('requesting', popupCleaning\.requesting, Date\.now\(\)\)/);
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

// ══════════════════════════════════════════════════════════════════════════
// E. RoomStateApp / MonthlyView / PropertyListView 배선 (L2)
// ══════════════════════════════════════════════════════════════════════════
describe('화면 간 배선 — 대시보드 캘린더 → ListView', () => {
  test('MonthlyView가 onNavigateToList를 받아 MonthlyCalendar로 그대로 넘긴다', () => {
    const src = read('src/components/v2/MonthlyView.jsx');
    assert.match(src, /onNavigateToList,/);
    assert.match(src, /<MonthlyCalendar[\s\S]*?onNavigateToList=\{onNavigateToList\}/);
  });

  test('RoomStateApp — onNavigateToList가 listFilter/listDayOffset/listJumpIds를 채우고 리스트로 이동한다', () => {
    const src = read('src/components/v2/RoomStateApp.jsx');
    assert.match(src, /onNavigateToList=\{\(dayOffset, occupancy, propertyIds\) => \{ setListFilter\(occupancy\); setListDayOffset\(dayOffset\); setListJumpIds\(propertyIds\); setView\('list'\); \}\}/);
  });

  test('RoomStateApp — 기존 상단 상태칩(onSelectStatus)으로 이동할 때는 날짜 지정을 초기화한다 (다른 흐름과 안 섞이게)', () => {
    const src = read('src/components/v2/RoomStateApp.jsx');
    assert.match(src, /onSelectStatus=\{\(status\) => \{ setListFilter\(status\); setListDayOffset\(null\); setListJumpIds\(null\); setView\('list'\); \}\}/);
  });

  test('RoomStateApp — PropertyListView에 initialDayOffset/initialOccupantIds를 전달한다', () => {
    const src = read('src/components/v2/RoomStateApp.jsx');
    assert.match(src, /initialDayOffset=\{listDayOffset\}/);
    assert.match(src, /initialOccupantIds=\{listJumpIds\}/);
  });

  test('PropertyListView — initialDayOffset이 있으면 타임라인을 그 날짜로 열고, 일 모드로 시작한다', () => {
    const src = read('src/components/v2/PropertyListView.jsx');
    assert.match(src, /useState\(initialDayOffset \?\? 0\)/);
    assert.match(src, /useState\(initialDayOffset != null \? 'day' : 'week'\)/);
  });

  test('PropertyListView — 그 날짜의 체류/공실 숙소 ID는 mount 시점에 한 번만 고정한다', () => {
    const src = read('src/components/v2/PropertyListView.jsx');
    assert.match(src, /const \[dayOccupantIds\] = useState\(\(\) => initialOccupantIds/);
  });

  test('PropertyListView — OCCUPIED/VACANT 필터일 때 dayOccupantIds가 있으면 그걸로 거른다 (currentState 대신)', () => {
    const src = read('src/components/v2/PropertyListView.jsx');
    assert.match(src, /if \(dayOccupantIds && \(filter === 'OCCUPIED' \|\| filter === 'VACANT'\)\) return dayOccupantIds\[filter\]\.has\(p\.id\);/);
  });

  test('PropertyListView — 날짜 지정이 없으면(일반 진입) 기존처럼 currentState 로만 거른다 (회귀 없음)', () => {
    const src = read('src/components/v2/PropertyListView.jsx');
    assert.match(src, /return filter === FILTER_ALL \|\| p\.currentState\.mainStatus === filter;/);
  });

  test('PropertyListView — 상단 칩 개수도 날짜 지정 중엔 dayOccupantIds 기준으로 보여준다', () => {
    const src = read('src/components/v2/PropertyListView.jsx');
    assert.match(src, /dayOccupantIds && \(key === 'OCCUPIED' \|\| key === 'VACANT'\)\s*\n\s*\? dayOccupantIds\[key\]\.size/);
  });
});
