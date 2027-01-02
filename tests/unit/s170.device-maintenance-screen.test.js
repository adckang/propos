/**
 * s170 — 기기 관리 화면의 값과 운영자가 누르는 일 (docs/device_maintenance.md 10.2·10.4·10.5 ②, TC-DEV-MAINTENANCE-SCREEN).
 * 순수 함수만 돌린다(운영 HA·DB 없음, 기기 제어 없음):
 *   - 예정·조치함·보류가 어느 상태에서 되는지, 무엇을 꼭 받아야 하는지, 날짜는 한국 날짜로 오늘부터 90일 안.
 *   - 사람 점검(DM-21·22)의 조치함은 원인을 묻지 않고 "모름"으로 남긴다.
 *   - 안심 줄은 아침 브리핑과 같은 규칙(시작 전·멈춤·정상).
 *   - 정비 목록은 급한 순, 끊김·떼어짐에는 추정 원인이 붙는다. 기기 목록은 등급 순, 허브·폐기·비교용은 빠진다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OPERATOR_ACTION_LIMITS, WATCHER_HA_DOWN_REASON, batteryTone, withObjectParticle, connectionFromRecords, dateInputBounds, itemDateNote, kstDateKey, kstDayStartMs,
  planBatterySwapRecord, planOperatorAction, propertyMaintenanceView, reassuranceLine,
} from '../../src/domain/deviceMaintenanceScreenDomain.js';
import { checkWatcher } from '../../src/domain/deviceHealthDomain.js';

const H = 3_600_000;
const DAY = 24 * H;
const kst = text => Date.parse(`${text}+09:00`);
const iso = ms => new Date(ms).toISOString();
const NOW = kst('2026-12-05T20:00:00');
const open = (over = {}) => ({ status: 'open', checkId: 'DM-01', ...over });

describe('한국 날짜', () => {
  test('YYYY-MM-DD → 그날 0시(한국), 없는 날짜·다른 모양은 null', () => {
    assert.equal(kstDayStartMs('2026-12-05'), kst('2026-12-05T00:00:00'));
    for (const bad of ['2026-02-30', '2026-13-01', '2026-1-05', '', null, 20261205, '2026-12-05T00:00']) {
      assert.equal(kstDayStartMs(bad), null, String(bad));
    }
  });
  test('ms → 한국 날짜 — 한국 0시 직전·직후가 다른 날', () => {
    assert.equal(kstDateKey(kst('2026-12-05T23:59:00')), '2026-12-05');
    assert.equal(kstDateKey(kst('2026-12-06T00:01:00')), '2026-12-06');
    assert.equal(kstDateKey('not a time'), null);
  });
});

describe('예정 — 언제 하겠다', () => {
  test('열림 → 예정, 그날 0시(한국)로 저장, 보류 칸은 비운다, 이력에 누가 했는지', () => {
    const plan = planOperatorAction({ item: open(), action: 'schedule', input: { date: '2026-12-07' }, now: NOW, actor: 'operator' });
    assert.deepEqual(plan, {
      ok: true, status: 'scheduled',
      patch: { status: 'scheduled', scheduledFor: iso(kst('2026-12-07T00:00:00')), deferredUntil: null, deferReason: null },
      event: { at: iso(NOW), event: 'scheduled', by: 'operator', scheduledFor: iso(kst('2026-12-07T00:00:00')) },
    });
  });
  test('예정·보류에서 다시 예정할 수 있다(날짜 바꾸기·보류 풀기)', () => {
    for (const status of ['scheduled', 'deferred']) {
      assert.equal(planOperatorAction({ item: open({ status }), action: 'schedule', input: { date: '2026-12-06' }, now: NOW }).ok, true, status);
    }
  });
  test('날짜는 오늘부터 90일 안 — 어제·91일 뒤·없는 날짜·빈칸은 거절', () => {
    const at = date => planOperatorAction({ item: open(), action: 'schedule', input: { date }, now: NOW });
    assert.equal(at('2026-12-05').ok, true, '오늘');
    assert.equal(at(kstDateKey(kst('2026-12-05T00:00:00') + OPERATOR_ACTION_LIMITS.maxDaysAhead * DAY)).ok, true, '90일 뒤');
    for (const date of ['2026-12-04', kstDateKey(kst('2026-12-05T00:00:00') + (OPERATOR_ACTION_LIMITS.maxDaysAhead + 1) * DAY), '2026-02-30', '', undefined]) {
      const plan = at(date);
      assert.equal(plan.ok, false, String(date));
      assert.equal(plan.code, 'INVALID_INPUT');
    }
  });
  test('"오늘"은 한국 날짜 — 한국 0시 10분이면 전날은 이미 지났다', () => {
    const lateNight = kst('2026-12-05T23:30:00');
    const justAfter = kst('2026-12-06T00:10:00');
    assert.equal(planOperatorAction({ item: open(), action: 'schedule', input: { date: '2026-12-05' }, now: lateNight }).ok, true);
    assert.equal(planOperatorAction({ item: open(), action: 'schedule', input: { date: '2026-12-05' }, now: justAfter }).ok, false);
  });
  test('입력이 객체가 아니어도 예외 없이 거절', () => {
    assert.equal(planOperatorAction({ item: open(), action: 'schedule', input: null, now: NOW }).code, 'INVALID_INPUT');
    assert.equal(planOperatorAction({ item: open(), action: 'schedule', input: 'x', now: NOW }).code, 'INVALID_INPUT');
  });
});

describe('조치함 — 무엇을 했는지 원인과 함께', () => {
  test('원인 필수, 다음 점검이 확인할 때까지 "조치함"', () => {
    const plan = planOperatorAction({ item: open(), action: 'act', input: { cause: 'battery_replaced', note: '  CR123A 교체  ' }, now: NOW, actor: 'admin' });
    assert.deepEqual(plan, {
      ok: true, status: 'acted',
      patch: { status: 'acted', actedAt: iso(NOW), closeCause: 'battery_replaced', note: 'CR123A 교체', deferredUntil: null, deferReason: null },
      event: { at: iso(NOW), event: 'acted', by: 'admin', cause: 'battery_replaced' },
    });
  });
  test('원인이 없거나 여섯 가지 밖이면 거절 — "모름"은 고를 수 있다', () => {
    for (const cause of [undefined, '', 'fixed', '__proto__', 'constructor']) {
      assert.equal(planOperatorAction({ item: open(), action: 'act', input: { cause }, now: NOW }).code, 'INVALID_INPUT', String(cause));
    }
    assert.equal(planOperatorAction({ item: open(), action: 'act', input: { cause: 'unknown' }, now: NOW }).ok, true);
  });
  test('메모는 500자까지, 빈 메모는 비운다', () => {
    const at = note => planOperatorAction({ item: open(), action: 'act', input: { cause: 'reconnected', note }, now: NOW });
    assert.equal(at('x'.repeat(OPERATOR_ACTION_LIMITS.noteMax)).ok, true);
    assert.equal(at('x'.repeat(OPERATOR_ACTION_LIMITS.noteMax + 1)).code, 'INVALID_INPUT');
    assert.equal(at('   ').patch.note, null);
    assert.equal(at(42).patch.note, null, '문자열이 아니면 메모 없음');
  });
  test('사람 점검(DM-21·22)은 원인을 묻지 않는다 — "모름"으로 남기고 이력에 사람 점검 표시', () => {
    for (const checkId of ['DM-21', 'DM-22']) {
      const plan = planOperatorAction({ item: open({ checkId }), action: 'act', input: { cause: 'battery_replaced' }, now: NOW });
      assert.equal(plan.patch.closeCause, 'unknown', checkId);
      assert.equal(plan.event.periodic, true);
    }
    assert.equal(planOperatorAction({ item: open({ checkId: 'DM-21' }), action: 'act', input: {}, now: NOW }).ok, true, '원인 없이도 된다');
  });
  test('조치함은 다시 누르지 않는다(다음 점검이 확인 중)', () => {
    const plan = planOperatorAction({ item: open({ status: 'acted' }), action: 'act', input: { cause: 'unknown' }, now: NOW });
    assert.deepEqual([plan.ok, plan.code, plan.message], [false, 'NOT_ALLOWED', '조치함으로 표시한 항목은 다음 점검이 확인하고 있어요']);
  });
});

describe('"조치함 · 배터리 교체" → 대장의 교체일·지난 수명(DM-Q9 ②)', () => {
  const battery = (over = {}) => ({ powerType: 'battery', lifecycle: 'active', batteryReplacedOn: null, installedOn: null, lastBatteryLifeDays: null, ...over });
  const swap = (entry, { cause = 'battery_replaced', at = NOW } = {}) => planBatterySwapRecord({ entry, cause, at });

  test('교체일은 누른 날(한국 날짜), 지난 수명은 전 교체일부터 센 날 수', () => {
    assert.deepEqual(swap(battery({ batteryReplacedOn: '2026-10-25' })), { batteryReplacedOn: '2026-12-05', lastBatteryLifeDays: 41 });
    assert.equal(swap(battery(), { at: Date.parse('2026-12-05T15:30:00Z') }).batteryReplacedOn, '2026-12-06', 'UTC 15:30 = 한국 다음 날 00:30');
  });
  test('전 교체일이 없으면 설치일부터 센다 — 둘 다 없으면 교체일만 남기고 지난 수명은 그대로', () => {
    assert.deepEqual(swap(battery({ installedOn: '2026-09-05' })), { batteryReplacedOn: '2026-12-05', lastBatteryLifeDays: 91 });
    assert.deepEqual(swap(battery({ installedOn: '2026-12-01' })), { batteryReplacedOn: '2026-12-05', lastBatteryLifeDays: null }, '설치 7일 안의 첫 교체도 교체일은 남긴다(수명은 모름)');
    assert.deepEqual(swap(battery()), { batteryReplacedOn: '2026-12-05', lastBatteryLifeDays: null });
    assert.deepEqual(swap(battery({ lastBatteryLifeDays: 60 })), { batteryReplacedOn: '2026-12-05', lastBatteryLifeDays: 60 });
  });
  test('전 교체일에서 7일이 안 됐으면 같은 교체를 또 누른 것 — 대장을 바꾸지 않는다(1일 수명이 남으면 지난 수명 규칙이 헛경고한다)', () => {
    assert.equal(swap(battery({ batteryReplacedOn: '2026-12-02', installedOn: '2026-09-05' })), null, '설치일이 있어도 전 교체일로 본다');
    assert.equal(swap(battery({ batteryReplacedOn: '2026-12-05' })), null, '같은 날 두 항목');
    assert.equal(swap(battery({ batteryReplacedOn: '2026-11-29' })), null, '6일');
    assert.deepEqual(swap(battery({ batteryReplacedOn: '2026-11-28' })), { batteryReplacedOn: '2026-12-05', lastBatteryLifeDays: 7 });
    assert.equal(swap(battery({ batteryReplacedOn: '2026-12-09' })), null, '교체일이 앞날(잘못 적음)이면 손대지 않는다');
  });
  test('배터리 교체가 아니거나, 배터리 기기가 아니거나, 폐기·대장에 없는 대상이면 없음', () => {
    assert.equal(swap(battery(), { cause: 'reconnected' }), null);
    assert.equal(swap(battery({ powerType: 'mains' })), null);
    assert.equal(swap(battery({ lifecycle: 'retired' })), null);
    assert.equal(swap(null), null);
  });
});

describe('보류 — 이유와 언제까지', () => {
  test('열림 → 보류, 고른 날이 끝나면(다음 날 0시, 한국) 다시 열린다', () => {
    const plan = planOperatorAction({ item: open(), action: 'defer', input: { reason: ' 부품 주문 ', date: '2026-12-10' }, now: NOW });
    assert.deepEqual(plan, {
      ok: true, status: 'deferred',
      patch: { status: 'deferred', deferredUntil: iso(kst('2026-12-11T00:00:00')), deferReason: '부품 주문' },
      event: { at: iso(NOW), event: 'deferred', by: 'operator', deferredUntil: iso(kst('2026-12-11T00:00:00')) },
    });
  });
  test('이유·날짜 필수, 이유는 200자까지, 날짜는 90일 안', () => {
    const at = input => planOperatorAction({ item: open({ status: 'scheduled' }), action: 'defer', input, now: NOW });
    assert.equal(at({ date: '2026-12-10' }).code, 'INVALID_INPUT');
    assert.equal(at({ reason: '   ', date: '2026-12-10' }).code, 'INVALID_INPUT');
    assert.equal(at({ reason: '부품' }).code, 'INVALID_INPUT');
    assert.equal(at({ reason: 'x'.repeat(OPERATOR_ACTION_LIMITS.deferReasonMax + 1), date: '2026-12-10' }).code, 'INVALID_INPUT');
    assert.equal(at({ reason: '부품', date: '2026-12-04' }).code, 'INVALID_INPUT');
    assert.equal(at({ reason: '부품', date: kstDateKey(kst('2026-12-05T00:00:00') + (OPERATOR_ACTION_LIMITS.maxDaysAhead + 1) * DAY) }).code, 'INVALID_INPUT', '91일 뒤');
    assert.equal(at({ reason: '부품', date: kstDateKey(kst('2026-12-05T00:00:00') + OPERATOR_ACTION_LIMITS.maxDaysAhead * DAY) }).ok, true, '90일 뒤');
    assert.equal(at({ reason: 'x'.repeat(OPERATOR_ACTION_LIMITS.deferReasonMax), date: '2026-12-05' }).ok, true);
  });
  test('보류·조치함에서 다시 보류하지 않는다', () => {
    for (const status of ['deferred', 'acted']) {
      assert.equal(planOperatorAction({ item: open({ status }), action: 'defer', input: { reason: 'x', date: '2026-12-10' }, now: NOW }).code, 'NOT_ALLOWED', status);
    }
    assert.equal(planOperatorAction({ item: open({ status: 'deferred' }), action: 'defer', input: { reason: 'x', date: '2026-12-10' }, now: NOW }).message,
      '보류 상태에서는 보류를 할 수 없어요', '받침 없는 말 뒤에는 "를"');
  });
});

describe('"을/를"', () => {
  test('받침 있으면 을, 없으면 를, 한글이 아니면 둘 다', () => {
    assert.deepEqual(['예정', '조치함', '보류', 'DM-01', ''].map(withObjectParticle), ['예정을', '조치함을', '보류를', 'DM-01을(를)', '을(를)']);
  });
});

describe('공통 거절', () => {
  test('끝난 항목·모르는 상태·모르는 동작', () => {
    for (const status of ['confirmed', 'auto_recovered']) {
      assert.equal(planOperatorAction({ item: open({ status }), action: 'schedule', input: { date: '2026-12-06' }, now: NOW }).code, 'ITEM_CLOSED');
    }
    assert.equal(planOperatorAction({ item: open({ status: 'weird' }), action: 'schedule', now: NOW }).code, 'NOT_FOUND');
    assert.equal(planOperatorAction({ item: null, action: 'schedule', now: NOW }).code, 'NOT_FOUND');
    for (const action of ['close', '', 'toString', '__proto__', undefined]) {
      assert.equal(planOperatorAction({ item: open(), action, now: NOW }).code, 'UNKNOWN_ACTION', String(action));
    }
  });
  test('지금 시각이 없으면 예외(호출 쪽 실수)', () => {
    assert.throws(() => planOperatorAction({ item: open(), action: 'schedule', input: { date: '2026-12-06' } }));
  });
});

describe('화면에 보이는 날짜·배터리 색', () => {
  test('날짜 칸 범위 = 서버가 받아 주는 범위(오늘~90일 뒤, 한국 날짜)', () => {
    const bounds = dateInputBounds(NOW);
    assert.deepEqual(bounds, { min: '2026-12-05', max: kstDateKey(kst('2026-12-05T00:00:00') + OPERATOR_ACTION_LIMITS.maxDaysAhead * DAY) });
    for (const date of [bounds.min, bounds.max]) {
      assert.equal(planOperatorAction({ item: open(), action: 'schedule', input: { date }, now: NOW }).ok, true, date);
    }
    assert.equal(dateInputBounds('x'), null);
  });
  test('상태마다 날짜 한 줄 — 열림·예정·보류(만료 전날까지)·조치함', () => {
    const base = { checkId: 'DM-01', openedAt: iso(kst('2026-12-05T17:00:00')) };
    assert.equal(itemDateNote({ ...base, status: 'open' }), '열림 12/5 17:00');
    assert.equal(itemDateNote({ ...base, status: 'open', dueAt: iso(kst('2026-12-07T11:00:00')) }), '열림 12/5 17:00 · 기한 12/7 11:00');
    assert.equal(itemDateNote({ ...base, status: 'scheduled', scheduledFor: iso(kst('2026-12-07T00:00:00')) }), '12/7에 하기로 함');
    assert.equal(itemDateNote({ ...base, status: 'deferred', deferredUntil: iso(kst('2026-12-11T00:00:00')), deferReason: '부품 주문' }), '12/10까지 보류 — 부품 주문');
    assert.equal(itemDateNote({ ...base, status: 'acted', actedAt: iso(kst('2026-12-05T20:10:00')), closeCause: 'battery_replaced' }), '12/5 20:10 조치함(배터리 교체) — 다음 점검이 확인해요');
    assert.equal(itemDateNote({ ...base, checkId: 'DM-21', status: 'acted', actedAt: iso(kst('2026-12-05T20:10:00')), closeCause: 'unknown' }), '12/5 20:10 조치함 — 다음 점검이 확인해요', '사람 점검은 원인을 쓰지 않는다');
    assert.equal(itemDateNote(null), '');
  });
  test('배터리 색 — 20% 이하 위험, 50% 이하 주의, %가 없으면 단계로', () => {
    assert.deepEqual([20, 21, 50, 51].map(level => batteryTone({ level })), ['danger', 'warn', 'warn', 'ok']);
    assert.deepEqual(['낮음', 'middle', 'high', 'weird', null].map(stage => batteryTone({ level: null, stage })), ['danger', 'warn', 'ok', 'unknown', 'unknown']);
  });
});

describe('안심 줄 — 아침 브리핑과 같은 규칙', () => {
  test('점검 기록이 없으면 시작 전', () => {
    assert.deepEqual(reassuranceLine(null, NOW), { tone: 'none', text: '아직 점검 기록이 없어요 — Pi에 점검 반영을 확인하세요' });
  });
  test('2시간보다 오래되면 멈춤(할 일 수를 세지 않는다)', () => {
    assert.deepEqual(reassuranceLine({ receivedAt: iso(NOW - 3 * H), deviceCount: 5 }, NOW),
      { tone: 'stopped', text: '점검이 멈춰 있어요 — 마지막 점검 12/5 17:00 · Pi 전원·집 인터넷 확인' });
    assert.equal(reassuranceLine({ receivedAt: iso(NOW - 2 * H) }, NOW).tone, 'ok', '딱 2시간은 아직 정상');
  });
  test('정상 — 마지막 점검 시각·관리 기기·점검 수, 측정 불가는 있을 때만', () => {
    const run = { receivedAt: iso(NOW - 20 * 60_000), deviceCount: 4, checksTotal: 30, okCount: 27, unmeasurableCount: 1 };
    assert.equal(reassuranceLine(run, NOW).text, '마지막 점검 19:40 · 관리 기기 4개 · 점검 30건 중 27 정상 · 측정 불가 1');
    assert.equal(reassuranceLine({ ...run, unmeasurableCount: 0 }, NOW).text, '마지막 점검 19:40 · 관리 기기 4개 · 점검 30건 중 27 정상');
  });
  test('어제 점검이면 날짜를 붙인다(한국 날짜 기준)', () => {
    const run = { receivedAt: iso(kst('2026-12-04T23:50:00')), deviceCount: 3, checksTotal: 9, okCount: 9, unmeasurableCount: 0 };
    assert.equal(reassuranceLine(run, kst('2026-12-05T00:30:00')).text, '마지막 점검 12/4 23:50 · 관리 기기 3개 · 점검 9건 중 9 정상');
  });
});

describe('연결 모습 — 하루 요약과 그 뒤의 끊김·복구 중 늦은 것', () => {
  const daily = state => ({ observedAt: iso(NOW - 10 * H), state });
  test('하루 요약 뒤 끊김 → 끊김(언제부터)', () => {
    assert.deepEqual(connectionFromRecords(daily('on'), { observedAt: iso(NOW - 3 * H), event: 'disconnected' }), { connection: 'disconnected', since: iso(NOW - 3 * H) });
    assert.deepEqual(connectionFromRecords(null, { observedAt: iso(NOW - 3 * H), event: 'reconnected' }), { connection: 'connected', since: iso(NOW - 3 * H) });
  });
  test('끊김 기록이 하루 요약보다 오래됐으면 하루 요약을 따른다', () => {
    assert.deepEqual(connectionFromRecords(daily('off'), { observedAt: iso(NOW - 20 * H), event: 'disconnected' }), { connection: 'connected', since: null });
  });
  test('하루 요약 상태 — unavailable 은 끊김, unknown·없음은 모름, 그 밖은 연결', () => {
    assert.equal(connectionFromRecords(daily('unavailable')).connection, 'disconnected');
    assert.equal(connectionFromRecords(daily('unknown')).connection, 'unknown');
    assert.equal(connectionFromRecords(null).connection, 'unknown');
    assert.equal(connectionFromRecords(daily('22.5')).connection, 'connected');
  });
});

describe('숙소 하나의 화면 값', () => {
  const DOOR = 'binary_sensor.fx_door';
  const SMOKE = 'binary_sensor.fx_smoke';
  const BULB = 'light.fx_bulb';
  const entry = (entityId, name, grade, over = {}) => ({ entityId, name, grade, safety: false, powerType: 'battery', connectionPath: 'tuya_cloud', lifecycle: 'active', relatedEntityIds: [], ...over });
  const ENTRIES = [
    entry(BULB, '거실 전구', 'B', { powerType: 'mains' }),
    entry(SMOKE, '거실 연기감지기', 'A', { safety: true, batterySpec: 'CR123A' }),
    entry(DOOR, '현관 문 센서', 'A'),
    entry('sensor.fx_gateway', '게이트웨이', 'HUB', { powerType: 'adapter' }),
    entry('sensor.fx_old', '옛 센서', 'C', { lifecycle: 'retired' }),
    entry('sensor.fx_home', '집 비교용', 'REFERENCE'),
  ];
  const item = (id, checkId, targetRef, verdict, status, over = {}) => ({
    id, checkId, targetRef, verdict, status, reason: '이유', todo: '할 일', openedAt: iso(NOW - 5 * H), ...over,
  });
  const base = over => propertyMaintenanceView({
    propertyId: 'fx',
    lastRun: { receivedAt: iso(NOW - 20 * 60_000), deviceCount: 4, checksTotal: 30, okCount: 28, unmeasurableCount: 0 },
    entries: ENTRIES,
    items: [
      item('w1', 'DM-04', SMOKE, 'warn', 'scheduled', { reason: '배터리 25%', openedAt: iso(NOW - 30 * H) }),
      item('a1', 'DM-01', DOOR, 'action', 'open', { reason: '3시간째 끊김', openedAt: iso(NOW - 3 * H) }),
      item('d1', 'DM-02', BULB, 'warn', 'deferred', { deferredUntil: iso(NOW + DAY), deferReason: '부품 주문' }),
      item('c1', 'DM-02', BULB, 'warn', 'acted', { closeCause: 'reconnected' }),
      item('x1', 'DM-03', BULB, 'warn', 'confirmed'),
    ],
    daily: { [DOOR]: { observedAt: iso(NOW - 10 * H), state: 'off', batteryLevel: 4 }, [SMOKE]: { observedAt: iso(NOW - 10 * H), state: 'off', batteryLevel: 25, batteryStage: 'replace' } },
    changes: { [DOOR]: { observedAt: iso(NOW - 3 * H), event: 'disconnected' } },
    ...over,
  }, NOW);

  test('정비 목록 — 급한 순(조치 필요 먼저), 끝난 항목은 빠진다', () => {
    assert.deepEqual(base().items.map(i => i.id), ['a1', 'w1', 'd1', 'c1']);
  });
  test('끊김에는 추정 원인 — 끊기기 전 배터리가 낮았으면 배터리 방전', () => {
    const [door] = base().items;
    assert.equal(door.causeLine, '현관 문 센서 3시간째 끊김 — 원인: 배터리 방전 (끊기기 전 배터리 4%) · 할 일: 배터리를 교체하세요');
    assert.equal(door.checkTitle, '연결');
    assert.equal(base().items[1].causeLine, null, '배터리 수준 같은 점검은 항목의 할 일을 쓴다');
  });
  test('워처의 HA 연결 끊김(DM-17)이 열려 있으면 끊김 원인은 집 쪽', () => {
    const view = base({ items: [item('a1', 'DM-01', DOOR, 'action', 'open', { reason: '3시간째 끊김' }), item('h1', 'DM-17', 'hub:watcher', 'action', 'open', { reason: 'HA 연결 끊김' })] });
    const door = view.items.find(i => i.id === 'a1');
    assert.match(door.causeLine, /원인: 집 Pi·HA·집 인터넷/);
    assert.equal(view.items.find(i => i.id === 'h1').targetName, 'Pi 점검', '허브 대상 이름');
  });
  test('워처 원인은 할 일로 남은 "HA 연결 끊김"만 — 상태 저장 실패·조치함·보류는 근거가 아니다', () => {
    const door = h1 => base({ items: [item('a1', 'DM-01', DOOR, 'action', 'open', { reason: '3시간째 끊김' }), h1] }).items.find(i => i.id === 'a1').causeLine;
    const battery = /원인: 배터리 방전/;
    assert.match(door(item('h1', 'DM-17', 'hub:watcher', 'action', 'open', { reason: '워처가 상태를 저장하지 못해요' })), battery);
    assert.match(door(item('h1', 'DM-17', 'hub:watcher', 'action', 'acted', { reason: 'HA 연결 끊김 2시간' })), battery);
    assert.match(door(item('h1', 'DM-17', 'hub:watcher', 'action', 'deferred', { reason: 'HA 연결 끊김 2시간' })), battery);
    assert.match(door(item('h1', 'DM-17', 'hub:watcher', 'action', 'scheduled', { reason: 'HA 연결 끊김 2시간' })), /원인: 집 Pi·HA·집 인터넷/);
    for (const since of [null, NOW - 2 * H]) {
      assert.ok(checkWatcher({ haConnected: false, haDisconnectedSince: since, now: NOW }).reason.startsWith(WATCHER_HA_DOWN_REASON), '워처 점검의 이유와 같은 말');
    }
  });
  test('근거가 없으면 원인을 짓지 않는다 — 떼어짐(DM-09)과 "원인 미상"은 할 일을 보인다', () => {
    const view = base({
      items: [
        item('a1', 'DM-01', DOOR, 'action', 'open', { reason: '3시간째 끊김' }),
        item('t1', 'DM-09', SMOKE, 'action', 'open', { reason: '떼어짐 신호 켜짐' }),
      ],
      // 연기감지기는 끊기기 전 배터리 4% — 끊김이었다면 배터리 원인이지만, 떼어짐 항목에는 그 원인을 붙이지 않는다
      daily: { [DOOR]: { observedAt: iso(NOW - 10 * H), state: 'off', batteryLevel: 90 }, [SMOKE]: { observedAt: iso(NOW - 10 * H), state: 'off', batteryLevel: 4 } },
      changes: { [DOOR]: { observedAt: iso(NOW - 3 * H), event: 'disconnected' }, [SMOKE]: { observedAt: iso(NOW - 2 * H), event: 'disconnected' } },
    });
    assert.deepEqual(view.items.map(i => [i.id, i.causeLine]), [['a1', null], ['t1', null]], '서버에는 벽 스위치·떼어짐 신호 기록이 없다');
    assert.deepEqual(view.items.map(i => i.todo), ['할 일', '할 일']);
  });
  test('누를 수 있는 일 — 열림·예정은 셋, 보류는 예정·조치함, 조치함은 없음', () => {
    const actions = Object.fromEntries(base().items.map(i => [i.id, i.actions]));
    assert.deepEqual(actions, { a1: ['schedule', 'act', 'defer'], w1: ['schedule', 'act', 'defer'], d1: ['schedule', 'act'], c1: [] });
  });
  test('수 — 할 일(열림·예정)은 조치·주의로, 조치함·보류는 따로', () => {
    assert.deepEqual(base().counts, { action: 1, warn: 1, acted: 1, deferred: 1 });
  });
  test('기기 목록 — 등급 순·이름 순, 허브·폐기·비교용은 빠진다', () => {
    assert.deepEqual(base().devices.map(d => d.name), ['거실 연기감지기', '현관 문 센서', '거실 전구']);
  });
  test('기기 — 연결·배터리(규격)·지금 문제, 전원 기기는 배터리 없음', () => {
    const [smoke, door, bulb] = base().devices;
    assert.deepEqual([smoke.connection, smoke.battery, smoke.safety, smoke.gradeLabel], ['connected', { level: 25, stage: 'replace', spec: 'CR123A', tone: 'warn' }, true, 'A 판단·안전']);
    assert.deepEqual(smoke.problem, { verdict: 'warn', reason: '배터리 25%', statusLabel: '예정' });
    assert.deepEqual([door.connection, door.connectionSince], ['disconnected', iso(NOW - 3 * H)]);
    assert.deepEqual([bulb.connection, bulb.battery], ['unknown', null]);
  });
  test('최근 원인 — 최근 끝난 항목 중 가장 늦은 것, 사람 점검·모르는 원인은 빼고', () => {
    const view = base({ recentClosed: [
      { checkId: 'DM-01', targetRef: DOOR, closeCause: 'reconnected', closedAt: iso(NOW - 5 * DAY) },
      { checkId: 'DM-04', targetRef: DOOR, closeCause: 'battery_replaced', closedAt: iso(NOW - 2 * DAY) },
      { checkId: 'DM-21', targetRef: DOOR, closeCause: 'unknown', closedAt: iso(NOW - DAY) },
      { checkId: 'DM-01', targetRef: SMOKE, closeCause: 'not-a-cause', closedAt: iso(NOW - DAY) },
    ] });
    const byName = Object.fromEntries(view.devices.map(d => [d.name, d.recentCause]));
    assert.deepEqual(byName['현관 문 센서'], { label: '배터리 교체', at: iso(NOW - 2 * DAY) });
    assert.equal(byName['거실 연기감지기'], null);
  });
  test('같은 입력이면 같은 결과', () => {
    assert.deepEqual(base(), base());
  });
});
