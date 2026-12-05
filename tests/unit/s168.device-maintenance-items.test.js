/**
 * s168 — 정비 항목의 일생 (docs/device_maintenance.md 10.2절, 11.2 TC-DEV-MAINTENANCE-ITEMS).
 * 같은 문제는 한 항목, 재발 연결(30일), 보류 만료 뒤 다시 열림, 조치함 → 다음 점검이 정상이어야 확인됨,
 * 측정 불가로는 열린 문제를 닫지 않는다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOSE_CAUSES, LIVE_ITEM_STATUSES, RECURRENCE_WINDOW_DAYS, countVerdicts, planItemUpdate,
} from '../../src/domain/deviceMaintenanceItemDomain.js';

const NOW = '2026-12-05T07:30:00.000Z';
const DAY = 24 * 3_600_000;
const bad = (verdict = 'warn', extra = {}) => ({ checkId: 'DM-04', targetRef: 'sensor.fixture_door', verdict, reason: '최근 3일 배터리 48%', todo: '다음 청소 때 배터리를 교체하세요', ...extra });
const ok = { checkId: 'DM-04', targetRef: 'sensor.fixture_door', verdict: 'ok', reason: '최근 3일 배터리 100%', todo: null };
const item = (status, extra = {}) => ({ id: 'item-1', status, verdict: 'warn', deferredUntil: null, closedAt: null, ...extra });

describe('문제가 생기면 — 한 문제는 한 항목', () => {
  test('정해진 주기로 돌아오는 사람 점검(DM-21·22)은 재발로 잇지 않는다 — 매달 시험 알림이 "같은 증상 재발"로 쌓이지 않게', () => {
    const lastClosed = item('confirmed', { id: 'prev', closedAt: new Date(Date.parse(NOW) - 29 * DAY).toISOString() });
    for (const checkId of ['DM-21', 'DM-22']) {
      const plan = planItemUpdate({ live: null, lastClosed, result: bad('warn', { checkId, targetRef: checkId === 'DM-21' ? 'binary_sensor.fixture_smoke' : 'property' }), now: NOW });
      assert.equal(plan.recurrenceOf, null, checkId);
      assert.equal(plan.event.event, 'opened', checkId);
    }
    assert.equal(planItemUpdate({ live: null, lastClosed, result: bad('warn'), now: NOW }).recurrenceOf, 'prev', '기기 증상(DM-04)은 그대로 잇는다');
  });

  test('진행 중 항목이 없으면 연다(기한은 결과가 준 다음 필요 시점)', () => {
    const plan = planItemUpdate({ live: null, result: bad('warn', { dueAt: '2026-12-07T02:00:00Z' }), now: NOW });
    assert.equal(plan.op, 'open');
    assert.equal(plan.status, 'open');
    assert.equal(plan.recurrenceOf, null);
    assert.equal(plan.patch.openedAt, NOW);
    assert.equal(plan.patch.dueAt, '2026-12-07T02:00:00.000Z');
    assert.equal(plan.event.event, 'opened');
  });

  test('진행 중 항목이 있으면 새로 열지 않고 그 항목을 고친다 — 판정이 같으면 이력은 늘지 않는다', () => {
    for (const status of ['open', 'scheduled']) {
      const plan = planItemUpdate({ live: item(status), result: bad('warn'), now: NOW });
      assert.equal(plan.op, 'update');
      assert.equal(plan.status, status, '예정은 예정 그대로');
      assert.equal(plan.event, null);
      assert.equal(plan.patch.lastSeenAt, NOW);
    }
  });

  test('주의 → 조치 필요는 "escalated", 조치 필요 → 주의는 "eased" 로 이력에 남는다', () => {
    assert.equal(planItemUpdate({ live: item('open'), result: bad('action'), now: NOW }).event.event, 'escalated');
    assert.equal(planItemUpdate({ live: item('open', { verdict: 'action' }), result: bad('warn'), now: NOW }).event.event, 'eased');
  });

  test('30일 안에 같은 기기·같은 증상으로 끝난 항목이 있으면 재발로 잇는다 — 끝난 항목은 다시 열지 않는다', () => {
    const closedAt = new Date(Date.parse(NOW) - RECURRENCE_WINDOW_DAYS * DAY).toISOString();
    const plan = planItemUpdate({ live: null, lastClosed: item('auto_recovered', { id: 'old', closedAt }), result: bad(), now: NOW });
    assert.equal(plan.op, 'open');
    assert.equal(plan.recurrenceOf, 'old');
    assert.equal(plan.event.event, 'recurred');
  });

  test('30일이 넘었으면 새 문제다', () => {
    const closedAt = new Date(Date.parse(NOW) - RECURRENCE_WINDOW_DAYS * DAY - 1).toISOString();
    const plan = planItemUpdate({ live: null, lastClosed: item('confirmed', { id: 'old', closedAt }), result: bad(), now: NOW });
    assert.equal(plan.recurrenceOf, null);
    assert.equal(plan.event.event, 'opened');
  });
});

describe('조치함 → 다음 점검이 확인한다', () => {
  test('조치함 뒤 다음 점검이 정상이면 확인됨으로 닫는다', () => {
    const plan = planItemUpdate({ live: item('acted'), result: ok, now: NOW });
    assert.deepEqual([plan.op, plan.status, plan.patch.closedAt], ['close', 'confirmed', NOW]);
  });

  test('조치함 뒤에도 같은 문제가 남아 있으면 다시 연다', () => {
    const plan = planItemUpdate({ live: item('acted'), result: bad('action'), now: NOW });
    assert.deepEqual([plan.op, plan.status, plan.event.event], ['update', 'open', 'reopened_after_action']);
  });

  test('아무도 손대지 않았는데 정상으로 돌아오면 자동 복구로 닫는다(기록은 남는다)', () => {
    for (const status of ['open', 'scheduled', 'deferred']) {
      const plan = planItemUpdate({ live: item(status, { deferredUntil: '2026-12-31T00:00:00Z' }), result: ok, now: NOW });
      assert.deepEqual([plan.op, plan.status], ['close', 'auto_recovered'], status);
      assert.equal(plan.event.event, 'auto_recovered');
    }
  });
});

describe('보류 — 만료되면 다시 열림', () => {
  test('만료일 전에는 보류 그대로', () => {
    const plan = planItemUpdate({ live: item('deferred', { deferredUntil: '2026-12-05T07:30:00.001Z' }), result: bad(), now: NOW });
    assert.equal(plan.status, 'deferred');
    assert.equal(Object.hasOwn(plan.patch, 'deferredUntil'), false);
  });

  test('만료일이 지났고 문제가 남아 있으면 다시 연다(보류 사유·만료일을 지운다)', () => {
    const plan = planItemUpdate({ live: item('deferred', { deferredUntil: NOW }), result: bad(), now: NOW });
    assert.deepEqual([plan.op, plan.status, plan.event.event], ['update', 'open', 'defer_expired']);
    assert.equal(plan.patch.deferredUntil, null);
    assert.equal(plan.patch.deferReason, null);
  });
});

describe('측정 불가·제외는 항목을 바꾸지 않는다', () => {
  test('값을 못 받았다고 열린 문제를 닫지 않고, 새 항목도 열지 않는다', () => {
    for (const verdict of ['unmeasurable', 'excluded']) {
      for (const live of [null, item('open'), item('acted')]) {
        assert.equal(planItemUpdate({ live, result: { ...ok, verdict }, now: NOW }).op, 'none');
      }
    }
  });

  test('정상인데 진행 중 항목이 없으면 할 일이 없다', () => {
    assert.equal(planItemUpdate({ live: null, result: ok, now: NOW }).op, 'none');
  });

  test('관측 시각이 없으면 예외 — 시각 없는 기록을 남기지 않는다', () => {
    assert.throws(() => planItemUpdate({ live: null, result: bad(), now: 'not-a-time' }));
  });
});

describe('목록 값', () => {
  test('닫는 원인은 여섯(모름 포함), 진행 중 상태는 넷', () => {
    assert.deepEqual(Object.keys(CLOSE_CAUSES), ['battery_replaced', 'reconnected', 'relocated', 'power_replaced', 'turned_off_by_person', 'unknown']);
    assert.deepEqual(LIVE_ITEM_STATUSES, ['open', 'scheduled', 'acted', 'deferred']);
  });

  test('판정별 수 — 모르는 판정은 세지 않는다', () => {
    assert.deepEqual(countVerdicts([{ verdict: 'ok' }, { verdict: 'warn' }, { verdict: 'action' }, { verdict: 'unmeasurable' }, { verdict: 'excluded' }, { verdict: 'ok' }, { verdict: 'nope' }]),
      { checksTotal: 6, ok: 2, warn: 1, action: 1, unmeasurable: 1, excluded: 1 });
  });
});
