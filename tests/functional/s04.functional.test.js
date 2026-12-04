/**
 * S04 기능 테스트 — 체크아웃 & 청소 자동화
 * node --test tests/functional/s04.functional.test.js
 *
 * TC-F-037 ~ TC-F-054
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { handleCheckout, completeChecklistItem, finalizeClean } from "../../src/application/checkoutService.js";
import {
  makeCheckoutBooking,
  makeCheckoutEvent,
  makeCleaners,
} from "../helpers/checkoutFixtures.js";

// ─────────────────────────────────────────────
// 공통 픽스처 & Mock 빌더
// ─────────────────────────────────────────────

const makeBooking = makeCheckoutBooking;
const makeEvent = makeCheckoutEvent;

function makeDeps(overrides = {}) {
  return {
    expirePin:           async () => {},
    addAlert:            () => {},
    updateStatus:        () => {},
    setAssignment:       () => {},
    setChecklist:        () => {},
    updateChecklistItem: () => {},
    sendMessage:         async () => {},
    ...overrides,
  };
}

// ─────────────────────────────────────────────
// TC-F-037: 정상 체크아웃 전체 흐름
// ─────────────────────────────────────────────
describe('TC-F-037: 정상 체크아웃 — 전체 자동화 흐름', () => {
  test('status=success, steps 3개 모두 true, 알림 2개 생성', async () => {
    const alerts   = [];
    const expiredLocks = [];
    let cleanerSet = null;
    let checklistSet = null;
    let statusUpdated = null;

    const deps = makeDeps({
      expirePin:     async (id) => { expiredLocks.push(id); },
      addAlert:      (a) => alerts.push(a),
      setAssignment: (_, a) => { cleanerSet = a; },
      setChecklist:  (_, items) => { checklistSet = items; },
      updateStatus:  (_, s) => { statusUpdated = s; },
    });

    const result = await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(), deps, '11:05'
    );

    assert.equal(result.status, 'success');
    assert.equal(result.propId, 'P-042');
    assert.equal(result.error,  null);
    assert.equal(result.steps.pinExpired,      true);
    assert.equal(result.steps.cleanerAssigned, true);
    assert.equal(result.steps.checklistCreated, true);

    assert.deepEqual(expiredLocks, ['lock.front_door_p_042']);
    assert.equal(cleanerSet.cleanerId, 'C-02');
    assert.equal(checklistSet.length, 8);
    assert.equal(statusUpdated, 'cleaning', '숙소 상태 cleaning으로 변경');

    assert.equal(alerts.length, 2, '체크아웃 완료 + 청소 배정 알림 2개');
    assert.equal(alerts[0].type, 'info');
    assert.equal(alerts[1].type, 'info');
  });
});

// ─────────────────────────────────────────────
// TC-F-038: 체크아웃 시간창 내 판별
// ─────────────────────────────────────────────
describe('TC-F-038: 체크아웃 시간창 판별', () => {
  test('시간창 내(11:05) → success', async () => {
    const result = await handleCheckout(
      makeEvent({ time: '11:05' }), [makeBooking()], makeCleaners(), makeDeps(), '11:05'
    );
    assert.equal(result.status, 'success');
  });

  test('시간창 밖(08:00) → failed (체크아웃 이벤트 아님)', async () => {
    const deps = makeDeps({
      expirePin: async () => assert.fail('시간창 밖에서는 PIN을 만료하지 않는다'),
    });
    const result = await handleCheckout(
      makeEvent({ time: '08:00' }), [makeBooking()], makeCleaners(), deps, '08:00'
    );
    assert.deepEqual(result, {
      propId: 'P-042', status: 'failed',
      steps: { pinExpired: false, cleanerAssigned: false, checklistCreated: false },
      error: '체크아웃 이벤트 아님',
    });
  });

  test('booking 없는 propId → failed', async () => {
    const result = await handleCheckout(
      makeEvent({ propId: 'P-999' }), [makeBooking()], makeCleaners(), makeDeps(), '11:05'
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.propId, 'P-999');
    assert.equal(result.error, '체크아웃 이벤트 아님');
  });
});

// ─────────────────────────────────────────────
// TC-F-039: PIN 만료 처리
// ─────────────────────────────────────────────
describe('TC-F-039: PIN 만료 — expirePin 호출 검증', () => {
  test('expirePin에 entityId 전달됨', async () => {
    let calledEntityId = null;

    await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({ expirePin: async (id) => { calledEntityId = id; } }),
      '11:05'
    );

    assert.equal(calledEntityId, 'lock.front_door_p_042');
  });

  test('expirePin 실패 → status=partial, error 알림 생성', async () => {
    const alerts = [];

    const result = await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({
        expirePin: async () => { throw new Error('HA lock service unavailable'); },
        addAlert:  (a) => alerts.push(a),
      }),
      '11:05'
    );

    assert.equal(result.status, 'partial');
    assert.equal(result.error, 'HA lock service unavailable');
    assert.deepEqual(result.steps, { pinExpired: false, cleanerAssigned: false, checklistCreated: false });
    assert.deepEqual(alerts, [{
      type: 'error', prop: 'P-042', msg: '체크아웃 자동화 오류 (P-042): HA lock service unavailable', time: '11:05',
    }]);
  });
});

// ─────────────────────────────────────────────
// TC-F-040: 청소팀 자동 배정
// ─────────────────────────────────────────────
describe('TC-F-040: 청소팀 자동 배정 — activeJobs 최소 선택', () => {
  test('가용 청소팀 중 activeJobs 최소 팀 배정됨', async () => {
    const assignments = [];

    await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({ setAssignment: (...args) => { assignments.push(args); } }),
      '11:05'
    );

    assert.deepEqual(assignments, [['P-042', {
      propId: 'P-042', cleanerId: 'C-02', cleanerName: '이청소', cleanerPhone: '010-1111-0002',
      assignedAt: '11:05', estimatedArrival: '11:35', status: 'assigned',
    }]]);
  });

  test('청소팀 없으면 → partial', async () => {
    const alerts = [];
    const saved = [];
    const result = await handleCheckout(
      makeEvent(), [makeBooking()], [],
      makeDeps({ addAlert: (a) => alerts.push(a), setChecklist: (...args) => saved.push(args) }),
      '11:05'
    );
    assert.equal(result.status, 'partial');
    assert.equal(result.error, 'cleaners is required');
    assert.deepEqual(saved, []);
    assert.deepEqual(result.steps, { pinExpired: true, cleanerAssigned: false, checklistCreated: false });
    assert.deepEqual(alerts.map(alert => alert.type), ['info', 'error']);
  });
});

// ─────────────────────────────────────────────
// TC-F-041: 체크리스트 생성
// ─────────────────────────────────────────────
describe('TC-F-041: 체크리스트 생성 — 표준 8개 항목', () => {
  test('setChecklist에 8개 항목 전달됨', async () => {
    let savedItems = null;

    await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({ setChecklist: (_, items) => { savedItems = items; } }),
      '11:05'
    );

    assert.ok(savedItems, '체크리스트 저장되어야 함');
    assert.equal(savedItems.length, 8);
    assert.ok(savedItems.every(i => i.done === false), '초기값 모두 false');
    assert.deepEqual(savedItems.map(item => [item.label, item.priority]), [
      ['침구 교체', 'required'], ['화장실 청소', 'required'], ['주방 청소', 'required'],
      ['바닥 청소', 'required'], ['쓰레기 비우기', 'required'], ['도어락 PIN 초기화 확인', 'required'],
      ['에어컨 필터 청소', 'optional'], ['창문 닦기', 'optional'],
    ]);
  });

  test('체크리스트 propId와 이벤트 propId 일치', async () => {
    const checklists = [];

    await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({ setChecklist: (...args) => { checklists.push(args); } }),
      '11:05'
    );

    assert.equal(checklists.length, 1);
    const [[propId, items]] = checklists;
    assert.equal(propId, 'P-042');
    assert.deepEqual(items.map(item => item.id), [
      'P-042-cl-01', 'P-042-cl-02', 'P-042-cl-03', 'P-042-cl-04',
      'P-042-cl-05', 'P-042-cl-06', 'P-042-cl-07', 'P-042-cl-08',
    ]);
  });
});

// ─────────────────────────────────────────────
// TC-F-042: 알림 내용 검증
// ─────────────────────────────────────────────
describe('TC-F-042: 알림 내용 검증', () => {
  test('첫 알림 = 체크아웃 완료 (guestName + propId 포함)', async () => {
    const alerts = [];

    await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({ addAlert: (a) => alerts.push(a) }),
      '11:05'
    );

    assert.deepEqual(alerts[0], {
      type: 'info', prop: 'P-042', msg: 'P-042 체크아웃 완료 — 김민준님 퇴실 (11:05)', time: '11:05',
    });
  });

  test('두 번째 알림 = 청소 배정 완료 (cleanerName 포함)', async () => {
    const alerts = [];

    await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({ addAlert: (a) => alerts.push(a) }),
      '11:05'
    );

    assert.deepEqual(alerts[1], {
      type: 'info', prop: 'P-042', msg: 'P-042 청소팀 배정 완료 — 이청소 도착예정 11:35', time: '11:05',
    });
  });
});

// ─────────────────────────────────────────────
// TC-F-043: manual_checkout 이벤트 처리
// ─────────────────────────────────────────────
describe('TC-F-043: manual_checkout 이벤트도 처리됨', () => {
  test('manual_checkout + 시간창 내 → success', async () => {
    const result = await handleCheckout(
      makeEvent({ event: 'manual_checkout' }),
      [makeBooking()], makeCleaners(), makeDeps(), '11:05'
    );
    assert.equal(result.status, 'success');
  });
});

// ─────────────────────────────────────────────
// TC-F-044: 청소 항목 완료 처리
// ─────────────────────────────────────────────
describe('TC-F-044: completeChecklistItem — 항목 완료 처리', () => {
  test('updateChecklistItem(propId, itemId, true) 호출됨', () => {
    let called = null;

    completeChecklistItem('P-042', 'P-042-cl-01', {
      updateChecklistItem: (propId, itemId, done) => {
        called = { propId, itemId, done };
      },
    });

    assert.ok(called, 'updateChecklistItem 호출되어야 함');
    assert.equal(called.propId, 'P-042');
    assert.equal(called.itemId, 'P-042-cl-01');
    assert.equal(called.done,   true);
  });

  test('propId 없으면 에러', () => {
    assert.throws(
      () => completeChecklistItem('', 'item-1', makeDeps()),
      { message: 'propId is required' }
    );
  });

  test('itemId 없으면 에러', () => {
    assert.throws(
      () => completeChecklistItem('P-042', '', makeDeps()),
      { message: 'itemId is required' }
    );
  });
});

// ─────────────────────────────────────────────
// TC-F-045: 전체 청소 완료 처리
// ─────────────────────────────────────────────
describe('TC-F-045: finalizeClean — 청소 완료 → vacant', () => {
  test('updateStatus(propId, "vacant") 호출됨', () => {
    const updates = [];

    finalizeClean('P-042', {
      updateStatus: (...args) => { updates.push(args); },
      addAlert:     () => {},
    });

    assert.deepEqual(updates, [['P-042', 'vacant']]);
  });

  test('info 알림 생성됨 (propId 포함)', () => {
    const alerts = [];

    finalizeClean('P-042', {
      updateStatus: () => {},
      addAlert:     (a) => alerts.push(a),
    });

    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].type, 'info');
    assert.equal(alerts[0].prop, 'P-042');
    assert.equal(alerts[0].msg, 'P-042 청소 완료 — 숙소 준비 완료');
  });

  test('propId 없으면 에러', () => {
    assert.throws(() => finalizeClean('', makeDeps()), { message: 'propId is required' });
  });
});

// ─────────────────────────────────────────────
// TC-F-046: 감사 메시지 발송 (선택)
// ─────────────────────────────────────────────
describe('TC-F-046: 체크아웃 감사 메시지 발송', () => {
  test('sendMessage 제공 시 guestId로 발송됨', async () => {
    let sentGuestId = null;
    let sentText    = null;

    await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({
        sendMessage: async (guestId, text) => {
          sentGuestId = guestId;
          sentText    = text;
        },
      }),
      '11:05'
    );

    assert.equal(sentGuestId, 'guest-001');
    assert.ok(sentText && sentText.includes('김민준'), `메시지: ${sentText}`);
  });

  test('sendMessage 실패해도 전체 status=success 유지', async () => {
    const attemptedRecipients = [];
    const result = await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(),
      makeDeps({
        sendMessage: async (guestId) => {
          attemptedRecipients.push(guestId);
          throw new Error('메시지 채널 오류');
        },
      }),
      '11:05'
    );

    assert.equal(result.status, 'success');
    assert.deepEqual(attemptedRecipients, ['guest-001']);
  });

  test('sendMessage 미제공 시 에러 없이 처리됨', async () => {
    const deps = makeDeps();
    delete deps.sendMessage;

    const result = await handleCheckout(
      makeEvent(), [makeBooking()], makeCleaners(), deps, '11:05'
    );

    assert.equal(result.status, 'success');
  });
});

// ─────────────────────────────────────────────
// TC-F-047: 인수 누락 예외
// ─────────────────────────────────────────────
describe('TC-F-047: handleCheckout — 인수 누락 예외', () => {
  test('event 없으면 에러', async () => {
    await assert.rejects(
      () => handleCheckout(null, [makeBooking()], makeCleaners(), makeDeps(), '11:05'),
      { message: 'event is required' }
    );
  });

  test('allBookings 없으면 에러', async () => {
    await assert.rejects(
      () => handleCheckout(makeEvent(), null, makeCleaners(), makeDeps(), '11:05'),
      { message: 'allBookings is required' }
    );
  });

  test('cleaners 없으면 에러', async () => {
    await assert.rejects(
      () => handleCheckout(makeEvent(), [makeBooking()], null, makeDeps(), '11:05'),
      { message: 'cleaners is required' }
    );
  });
});
