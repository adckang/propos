/**
 * S04 도메인 단위 테스트 — 체크아웃 & 청소
 * node --test tests/unit/s04.domain.test.js
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  isCheckoutEvent,
  getCheckoutWindow,
  assignCleaner,
  buildChecklist,
  buildCheckoutAlert,
  buildCleanerAssignAlert,
} from "../../src/domain/checkoutDomain.js";

import { buildCheckoutThankYouMessage } from "../../src/domain/messageDomain.js";
import {
  makeCheckoutBooking,
  makeCheckoutEvent,
  makeCleaners,
} from "../helpers/checkoutFixtures.js";

// ============================================================
// 공통 픽스처
// ============================================================

const makeBooking = makeCheckoutBooking;
const makeEvent = makeCheckoutEvent;

// ============================================================
// checkoutDomain.getCheckoutWindow
// ============================================================
describe('checkoutDomain.getCheckoutWindow', () => {
  test('checkOut 2h 전 ~ 3h 후 시간창 반환', () => {
    // "2026-04-07T11:00:00" UTC → from=09:00, until=14:00
    const w = getCheckoutWindow('2026-04-07T11:00:00');
    assert.equal(w.from,  '09:00');
    assert.equal(w.until, '14:00');
  });

  test('checkOut 없으면 에러', () => {
    assert.throws(() => getCheckoutWindow(''), { message: 'checkOut is required' });
  });

  test('잘못된 날짜 형식이면 에러', () => {
    assert.throws(() => getCheckoutWindow('not-a-date'), { message: 'checkOut is invalid date' });
  });

  test('from < until 이다', () => {
    const w = getCheckoutWindow('2026-04-07T14:00:00');
    assert.deepEqual(w, { from: '12:00', until: '17:00' });
  });
});

// ============================================================
// checkoutDomain.isCheckoutEvent
// ============================================================
describe('checkoutDomain.isCheckoutEvent — 정상 판별', () => {
  test('door_locked + occupied + 시간창 내 → true', () => {
    const result = isCheckoutEvent(makeEvent(), makeBooking(), '11:05');
    assert.equal(result, true);
  });

  test('manual_checkout 이벤트도 true', () => {
    const result = isCheckoutEvent(
      makeEvent({ event: 'manual_checkout' }),
      makeBooking(),
      '11:05'
    );
    assert.equal(result, true);
  });

  test('confirmed 상태도 true', () => {
    const result = isCheckoutEvent(
      makeEvent(),
      makeBooking({ status: 'confirmed' }),
      '11:05'
    );
    assert.equal(result, true);
  });
});

describe('checkoutDomain.isCheckoutEvent — false 케이스', () => {
  test('door_unlocked 이벤트 → false (체크아웃 아님)', () => {
    const result = isCheckoutEvent(makeEvent({ event: 'door_unlocked' }), makeBooking(), '11:05');
    assert.equal(result, false);
  });

  test('vacant 상태 예약 → false', () => {
    const result = isCheckoutEvent(makeEvent(), makeBooking({ status: 'vacant' }), '11:05');
    assert.equal(result, false);
  });

  test('시간창 밖 (너무 이름) → false', () => {
    // checkOut=11:00 → window=09:00~14:00
    // 08:00은 시간창 밖
    const result = isCheckoutEvent(makeEvent(), makeBooking(), '08:00');
    assert.equal(result, false);
  });

  test('시간창 밖 (너무 늦음) → false', () => {
    const result = isCheckoutEvent(makeEvent(), makeBooking(), '15:00');
    assert.equal(result, false);
  });

  test('window 경계값 from(09:00) 정확히 → true', () => {
    const result = isCheckoutEvent(makeEvent(), makeBooking(), '09:00');
    assert.equal(result, true);
  });

  test('window 경계값 until(14:00) 정확히 → true', () => {
    const result = isCheckoutEvent(makeEvent(), makeBooking(), '14:00');
    assert.equal(result, true);
  });
});

describe('checkoutDomain.isCheckoutEvent — 에러 케이스', () => {
  test('event 없으면 에러', () => {
    assert.throws(() => isCheckoutEvent(null, makeBooking(), '11:05'), { message: 'event is required' });
  });

  test('booking 없으면 에러', () => {
    assert.throws(() => isCheckoutEvent(makeEvent(), null, '11:05'), { message: 'booking is required' });
  });

  test('now 없으면 에러', () => {
    assert.throws(() => isCheckoutEvent(makeEvent(), makeBooking(), ''), { message: 'now is required' });
  });
});

// ============================================================
// checkoutDomain.assignCleaner
// ============================================================
describe('checkoutDomain.assignCleaner — 정상 배정', () => {
  test('가용 청소팀 중 activeJobs 최소 선택', () => {
    // C-01(activeJobs=1), C-02(activeJobs=0) → C-02 선택
    const assignment = assignCleaner(makeCleaners(), 'P-042', '11:05');
    assert.equal(assignment.cleanerId, 'C-02');
    assert.equal(assignment.cleanerName, '이청소');
  });

  test('unavailable 청소팀은 제외됨 (C-03: available=false)', () => {
    const cleaners = makeCleaners().reverse();
    const assignment = assignCleaner(cleaners, 'P-042', '11:05');
    assert.equal(assignment.cleanerId, 'C-02');
  });

  test('estimatedArrival = checkoutTime + 30분', () => {
    const assignment = assignCleaner(makeCleaners(), 'P-042', '11:05');
    assert.equal(assignment.estimatedArrival, '11:35');
  });

  test('status = assigned', () => {
    const assignment = assignCleaner(makeCleaners(), 'P-042', '11:05');
    assert.equal(assignment.status, 'assigned');
  });

  test('propId 포함', () => {
    const assignment = assignCleaner(makeCleaners(), 'P-042', '11:05');
    assert.equal(assignment.propId, 'P-042');
  });

  test('자정 넘어가는 경우 처리 (23:45 + 30분 = 00:15)', () => {
    const assignment = assignCleaner(makeCleaners(), 'P-001', '23:45');
    assert.equal(assignment.estimatedArrival, '00:15');
  });
});

describe('checkoutDomain.assignCleaner — 에러 케이스', () => {
  test('가용 청소팀 없으면 에러', () => {
    const noAvail = [{ id: 'C-99', name: '없음', available: false, activeJobs: 0 }];
    assert.throws(() => assignCleaner(noAvail, 'P-042', '11:05'), { message: '가용 청소팀 없음' });
  });

  test('cleaners 빈 배열이면 에러', () => {
    assert.throws(() => assignCleaner([], 'P-042', '11:05'), { message: 'cleaners is required' });
  });

  test('propId 없으면 에러', () => {
    assert.throws(() => assignCleaner(makeCleaners(), '', '11:05'), { message: 'propId is required' });
  });

  test('checkoutTime 없으면 에러', () => {
    assert.throws(() => assignCleaner(makeCleaners(), 'P-042', ''), { message: 'checkoutTime is required' });
  });
});

// ============================================================
// checkoutDomain.buildChecklist
// ============================================================
describe('checkoutDomain.buildChecklist', () => {
  test('8개 항목 반환', () => {
    const items = buildChecklist('P-042');
    assert.equal(items.length, 8);
  });

  test('required 항목 6개', () => {
    const items = buildChecklist('P-042');
    const required = items.filter(i => i.priority === 'required');
    assert.equal(required.length, 6);
  });

  test('optional 항목 2개', () => {
    const items = buildChecklist('P-042');
    const optional = items.filter(i => i.priority === 'optional');
    assert.equal(optional.length, 2);
  });

  test('모든 항목 done=false로 초기화', () => {
    const items = buildChecklist('P-042');
    assert.deepEqual(items.map(item => item.done), Array(8).fill(false));
  });

  test('각 항목에 id, label, done, priority 포함', () => {
    const items = buildChecklist('P-042');
    for (const item of items) {
      assert.deepEqual(Object.keys(item).sort(), ['done', 'id', 'label', 'priority']);
      assert.match(item.id, /^P-042-cl-0[1-8]$/);
      assert.match(item.label, /\S/);
      assert.equal(item.done, false);
      assert.match(item.priority, /^(required|optional)$/);
    }
  });

  test('id에 propId 포함', () => {
    const items = buildChecklist('P-042');
    assert.deepEqual(items.map(item => item.id), [
      'P-042-cl-01', 'P-042-cl-02', 'P-042-cl-03', 'P-042-cl-04',
      'P-042-cl-05', 'P-042-cl-06', 'P-042-cl-07', 'P-042-cl-08',
    ]);
  });

  test('propId 없으면 에러', () => {
    assert.throws(() => buildChecklist(''), { message: 'propId is required' });
  });

  test('필수 항목: 도어락 PIN 초기화 확인 포함', () => {
    const items = buildChecklist('P-042');
    const pinItem = items.find(item => item.id === 'P-042-cl-06');
    assert.deepEqual(pinItem, {
      id: 'P-042-cl-06', label: '도어락 PIN 초기화 확인', done: false, priority: 'required',
    });
  });
});

// ============================================================
// checkoutDomain.buildCheckoutAlert
// ============================================================
describe('checkoutDomain.buildCheckoutAlert', () => {
  test('propId, guestName, checkoutTime 모두 포함', () => {
    const msg = buildCheckoutAlert('P-042', '김민준', '11:05');
    assert.equal(msg, 'P-042 체크아웃 완료 — 김민준님 퇴실 (11:05)');
  });

  test('문자열 반환', () => {
    const msg = buildCheckoutAlert('P-042', '김민준', '11:05');
    assert.equal(typeof msg, 'string');
    assert.match(msg, /^P-042 체크아웃 완료 —/);
  });

  test('propId 없으면 에러', () => {
    assert.throws(() => buildCheckoutAlert('', '김민준', '11:05'), { message: 'propId is required' });
  });

  test('guestName 없으면 에러', () => {
    assert.throws(() => buildCheckoutAlert('P-042', '', '11:05'), { message: 'guestName is required' });
  });

  test('checkoutTime 없으면 에러', () => {
    assert.throws(() => buildCheckoutAlert('P-042', '김민준', ''), { message: 'checkoutTime is required' });
  });
});

// ============================================================
// checkoutDomain.buildCleanerAssignAlert
// ============================================================
describe('checkoutDomain.buildCleanerAssignAlert', () => {
  const ASSIGNMENT = {
    propId:           'P-042',
    cleanerId:        'C-02',
    cleanerName:      '이청소',
    assignedAt:       '11:05',
    estimatedArrival: '11:35',
    status:           'assigned',
  };

  test('propId, cleanerName, estimatedArrival 모두 포함', () => {
    const msg = buildCleanerAssignAlert('P-042', ASSIGNMENT);
    assert.equal(msg, 'P-042 청소팀 배정 완료 — 이청소 도착예정 11:35');
  });

  test('문자열 반환', () => {
    const msg = buildCleanerAssignAlert('P-042', ASSIGNMENT);
    assert.equal(typeof msg, 'string');
    assert.match(msg, /^P-042 청소팀 배정 완료 — 이청소 도착예정/);
  });

  test('propId 없으면 에러', () => {
    assert.throws(() => buildCleanerAssignAlert('', ASSIGNMENT), { message: 'propId is required' });
  });

  test('assignment 없으면 에러', () => {
    assert.throws(() => buildCleanerAssignAlert('P-042', null), { message: 'assignment is required' });
  });

  test('assignment.cleanerName 없으면 에러', () => {
    assert.throws(() => buildCleanerAssignAlert('P-042', { ...ASSIGNMENT, cleanerName: '' }), { message: 'assignment.cleanerName is required' });
  });

  test('assignment.estimatedArrival 없으면 에러', () => {
    assert.throws(() => buildCleanerAssignAlert('P-042', { ...ASSIGNMENT, estimatedArrival: '' }), { message: 'assignment.estimatedArrival is required' });
  });
});

// ============================================================
// messageDomain.buildCheckoutThankYouMessage
// ============================================================
describe('messageDomain.buildCheckoutThankYouMessage', () => {
  test('guestName 포함', () => {
    const msg = buildCheckoutThankYouMessage(makeBooking());
    assert.ok(msg.includes('김민준'));
  });

  test('propName 포함', () => {
    const msg = buildCheckoutThankYouMessage(makeBooking());
    assert.ok(msg.includes('해운대 오션뷰'));
  });

  test('퇴실 관련 문구 포함', () => {
    const msg = buildCheckoutThankYouMessage(makeBooking());
    assert.match(msg, /^김민준님, 퇴실이 확인되었습니다\.$/m);
  });

  test('문자열 반환', () => {
    const msg = buildCheckoutThankYouMessage(makeBooking());
    assert.equal(typeof msg, 'string');
    assert.match(msg, /^김민준님, 퇴실이 확인되었습니다/);
  });

  test('booking 없으면 에러', () => {
    assert.throws(() => buildCheckoutThankYouMessage(null), { message: 'booking is required' });
  });

  test('guestName 없으면 에러', () => {
    assert.throws(() => buildCheckoutThankYouMessage({ guestName: '' }), { message: 'booking.guestName is required' });
  });

  test('propName 없어도 에러 안남', () => {
    const msg = buildCheckoutThankYouMessage({ guestName: '김민준' });
    assert.match(msg, /^이용해 주셔서 감사합니다\.$/m);
    assert.doesNotMatch(msg, /undefined/);
  });
});
