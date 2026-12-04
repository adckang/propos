import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildFutureCalendarDays,
  classifyDayCleaningItems,
  kstDayOffsetFromToday,
} from '../../src/domain/monthlyCalendarDomain.js';

// ══════════════════════════════════════════════════════════════════════════
// A. kstDayOffsetFromToday — 캘린더 날짜 키 → ListView가 쓰는 "일 단위 오프셋"
// ══════════════════════════════════════════════════════════════════════════
describe('kstDayOffsetFromToday', () => {
  const NOW = new Date('2026-09-24T03:00:00Z'); // KST 9/24 12:00

  test('오늘 자기 자신 → 0', () => {
    assert.equal(kstDayOffsetFromToday('2026-09-24', NOW), 0);
  });

  test('내일 → 1, 어제 → -1', () => {
    assert.equal(kstDayOffsetFromToday('2026-09-25', NOW), 1);
    assert.equal(kstDayOffsetFromToday('2026-09-23', NOW), -1);
  });

  test('한 달 뒤(다음달 캘린더에서 클릭하는 상황) → 30', () => {
    assert.equal(kstDayOffsetFromToday('2026-10-24', NOW), 30);
  });

  test('KST 자정 근처에도 날짜가 밀리지 않는다 (UTC 23:30 = KST 08:30, 여전히 같은 날)', () => {
    const edge = new Date('2026-09-23T23:30:00Z'); // KST 9/24 08:30
    assert.equal(kstDayOffsetFromToday('2026-09-24', edge), 0);
    assert.equal(kstDayOffsetFromToday('2026-09-25', edge), 1);
  });

  test('연도가 바뀌는 경계도 정확', () => {
    const dec31 = new Date('2026-12-31T15:00:00Z'); // KST 2027-01-01 00:00
    assert.equal(kstDayOffsetFromToday('2027-01-01', dec31), 0);
  });

  test('인자를 생략하면 현재 시각 기준 (throw 안 함)', t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-23T15:00:00Z') });
    assert.equal(kstDayOffsetFromToday('2026-09-24'), 0);
    assert.equal(kstDayOffsetFromToday('2026-09-25'), 1);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// B. buildFutureCalendarDays — 숙소 ID 목록도 함께 (체류/공실/입실/퇴실 팝업용)
// ══════════════════════════════════════════════════════════════════════════
describe('buildFutureCalendarDays — 숙소 ID 목록', () => {
  const range = { from: new Date('2026-09-28T15:00:00Z'), to: new Date('2026-10-05T15:00:00Z') }; // 9/29~10/5 KST

  test('체류/공실 숙소 ID를 properties 원래 순서로 나눠 담는다', () => {
    const properties = [
      { id: 'A', name: 'A', reservations: [{ checkIn: new Date('2026-09-20T15:00:00Z'), checkOut: new Date('2026-10-10T15:00:00Z') }] }, // 기간 내내 체류
      { id: 'B', name: 'B', reservations: [] }, // 기간 내내 공실
      { id: 'C', name: 'C', reservations: [{ checkIn: new Date('2026-09-20T15:00:00Z'), checkOut: new Date('2026-10-10T15:00:00Z') }] }, // 체류
    ];
    const days = buildFutureCalendarDays(properties, range, []);
    const day = days['2026-09-29'];
    assert.deepEqual(day.occupiedPropertyIds, ['A', 'C']);
    assert.deepEqual(day.vacantPropertyIds, ['B']);
    assert.equal(day.occupiedRooms, 2);
    assert.equal(day.vacantRooms, 1);
  });

  test('체류/공실 숙소 ID를 합치면 항상 전체 숙소가 된다 (중복·누락 없음)', () => {
    const properties = [
      { id: 'A', name: 'A', reservations: [{ checkIn: new Date('2026-09-30T15:00:00Z'), checkOut: new Date('2026-10-01T15:00:00Z') }] },
      { id: 'B', name: 'B', reservations: [] },
      { id: 'C', name: 'C', reservations: [] },
    ];
    const days = buildFutureCalendarDays(properties, range, []);
    for (const [date, day] of Object.entries(days)) {
      const combined = [...day.occupiedPropertyIds, ...day.vacantPropertyIds].sort();
      assert.deepEqual(combined, ['A', 'B', 'C']);
      assert.deepEqual(day.occupiedPropertyIds, date === '2026-10-01' ? ['A'] : []);
    }
  });

  test('입실/퇴실 숙소 ID도 담는다 (KST 날짜 경계 — UTC 시각을 KST로 바꾼 날짜에 잡힌다)', () => {
    const properties = [
      // checkIn 9/29 15:00 UTC = KST 9/30 00:00 → "9/30"에 입실로 잡힌다
      { id: 'A', name: 'A', reservations: [{ checkIn: new Date('2026-09-29T15:00:00Z'), checkOut: new Date('2026-10-01T15:00:00Z') }] },
      // checkIn 9/28 15:00 UTC = KST 9/29 00:00 → "9/29"에 입실로 잡힌다
      { id: 'B', name: 'B', reservations: [{ checkIn: new Date('2026-09-28T15:00:00Z'), checkOut: new Date('2026-09-29T15:00:00Z') }] },
    ];
    const days = buildFutureCalendarDays(properties, range, []);
    assert.deepEqual(days['2026-09-29'].checkInPropertyIds, ['B']);
    assert.deepEqual(days['2026-09-30'].checkInPropertyIds, ['A']);
    assert.deepEqual(days['2026-09-30'].checkOutPropertyIds, ['B']);
    assert.equal(days['2026-09-29'].checkIns, 1);
    assert.equal(days['2026-09-30'].checkOuts, 1);
    assert.deepEqual(days['2026-10-02'].checkOutPropertyIds, ['A']);
    assert.deepEqual(days['2026-10-02'].occupiedPropertyIds, []);
  });

  test('숙소가 없으면 모든 날짜가 빈 배열 (에러 없음)', () => {
    const days = buildFutureCalendarDays([], range, []);
    assert.deepEqual(Object.keys(days), ['2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05']);
    for (const day of Object.values(days)) {
      assert.deepEqual(day, {
        occupiedRooms: 0, vacantRooms: 0, checkIns: 0, checkOuts: 0,
        occupiedPropertyIds: [], vacantPropertyIds: [], checkInPropertyIds: [], checkOutPropertyIds: [], cleaningItems: [],
      });
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════
// C. classifyDayCleaningItems — 배정완료/배정요청중/수동배정필요
// ══════════════════════════════════════════════════════════════════════════
describe('classifyDayCleaningItems', () => {
  test('ASSIGNED/COMPLETED → assigned, 진행중 상태 → requesting, ESCALATED/CANCELLED → manual', () => {
    const items = [
      { property_id: 'A', status: 'ASSIGNED' },
      { property_id: 'B', status: 'COMPLETED' },
      { property_id: 'C', status: 'PENDING' },
      { property_id: 'D', status: 'NOTIFYING_VIP_2' },
      { property_id: 'E', status: 'ESCALATED' },
      { property_id: 'F', status: 'CANCELLED' },
    ];
    const result = classifyDayCleaningItems(items);
    assert.deepEqual(result.assigned.map(i => i.property_id), ['A', 'B']);
    assert.deepEqual(result.requesting.map(i => i.property_id), ['C', 'D']);
    assert.deepEqual(result.manual.map(i => i.property_id), ['E', 'F']);
  });

  test('빈 입력·미지정 상태도 안전', () => {
    // 2026-11-10 DEC-05: 퇴실과 맞지 않는 살아 있는 작업(orphan) 칸이 더해졌다 — 퇴실 정보 없이 부르면 항상 빈 배열
    assert.deepEqual(classifyDayCleaningItems([]), { assigned: [], requesting: [], manual: [], noJob: [], orphan: [] });
    assert.deepEqual(classifyDayCleaningItems([{ property_id: 'X', status: undefined }]), { assigned: [], requesting: [], manual: [], noJob: [], orphan: [] });
  });

  test('청소 잡이 없는 체크아웃 숙소는 noJob에 담긴다 ("퇴실 6건인데 배정완료 1건" 문제 해결)', () => {
    const items = [{ property_id: 'A', status: 'ASSIGNED' }];
    const checkOutPropertyIds = ['A', 'B', 'C', 'D', 'E', 'F']; // 퇴실 6건, 잡은 1건뿐
    const r = classifyDayCleaningItems(items, checkOutPropertyIds);
    assert.deepEqual(r.assigned.map(i => i.property_id), ['A']);
    assert.deepEqual(r.noJob, ['B', 'C', 'D', 'E', 'F']); // A는 잡이 있으니 제외, 순서는 원래 순서 유지
    assert.equal(r.assigned.length + r.requesting.length + r.manual.length + r.noJob.length, 6);
  });

  test('checkOutPropertyIds를 안 주면(과거 호출 호환) noJob은 항상 빈 배열', () => {
    const r = classifyDayCleaningItems([{ property_id: 'A', status: 'ASSIGNED' }]);
    assert.deepEqual(r.noJob, []);
  });

  test('잡이 있는 숙소는 상태와 무관하게 noJob에서 빠진다 (배정 요청중·수동배정 필요도 "계획은 있음")', () => {
    const items = [
      { property_id: 'A', status: 'PENDING' },
      { property_id: 'B', status: 'ESCALATED' },
    ];
    const r = classifyDayCleaningItems(items, ['A', 'B', 'C']);
    assert.deepEqual(r.noJob, ['C']);
    assert.deepEqual(r.requesting, [items[0]]);
    assert.deepEqual(r.manual, [items[1]]);
  });

  test('세 분류를 합치면 입력 건수와 같다 (건 누락 없음)', () => {
    const items = [
      { property_id: 'A', status: 'ASSIGNED' }, { property_id: 'B', status: 'PENDING' },
      { property_id: 'C', status: 'ESCALATED' }, { property_id: 'D', status: 'BULK_REMINDED' },
      { property_id: 'E', status: 'CANCELLED' }, { property_id: 'F', status: 'COMPLETED' },
    ];
    const r = classifyDayCleaningItems(items);
    assert.equal(r.assigned.length + r.requesting.length + r.manual.length, items.length);
    assert.deepEqual(r, {
      assigned: [items[0], items[5]], requesting: [items[1], items[3]], manual: [items[2], items[4]], noJob: [], orphan: [],
    });
  });
});
