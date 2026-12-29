/**
 * s169 — 같은 정비 항목이 언제 어느 길로 사람에게 가는가 (docs/device_maintenance.md 10.1, TC-DEV-HEALTH-ALERT-TIMING).
 * 순수 함수만 돌린다(운영 HA·DB 없음):
 *   - 지금 바로 1회는 두 경우만 — 감시 멈춤(DM-17·18), 안전 기기 이상(끊김·위험 배터리·떼어짐)이 체류 중이거나 24시간 안에 입실.
 *   - 항목당 한 번, 감시 멈춤만 "다시 정상" 한 번. 시간 간격으로 반복하지 않는다.
 *   - 하루 전·2시간 전 점검에는 A급 기기의 할 일 항목이 원인·할 일과 함께 합류한다. 보류·조치함은 빠진다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HANDOFF_RULES, PRECHECK_CHECK_IDS, SAFETY_IMMEDIATE_CHECK_IDS, WATCH_STOP_CHECK_IDS,
  guestWindow, immediateAlertKind, immediateAlertMessage, needsRecoveryNotice, precheckDeviceLines,
} from '../../src/domain/deviceHandoffDomain.js';
import { precheckAlertMessage } from '../../src/domain/sensorHealthDomain.js';

const H = 3_600_000;
const kst = text => Date.parse(`${text}+09:00`);
const NOW = kst('2026-12-05T20:00:00');
const item = (over = {}) => ({ id: 'item-1', checkId: 'DM-09', targetRef: 'binary_sensor.fx_smoke', verdict: 'action', status: 'open',
  reason: '떼어짐 신호 켜짐', todo: '현장에서 부착 상태를 확인하세요', openedAt: new Date(NOW - H).toISOString(), history: [], ...over });
const stay = (inAt, outAt) => ({ checkIn: new Date(inAt).toISOString(), checkOut: new Date(outAt).toISOString() });

describe('어느 점검이 어느 길로 — 점검 목록의 routes 가 정한다', () => {
  test('지금 바로: 감시 멈춤은 DM-17·18·23, 안전 기기는 끊김·위험 배터리·떼어짐(DM-01·04·09)', () => {
    assert.deepEqual(WATCH_STOP_CHECK_IDS, ['DM-17', 'DM-18', 'DM-23']);
    assert.deepEqual(SAFETY_IMMEDIATE_CHECK_IDS, ['DM-01', 'DM-04', 'DM-09']);
  });
  test('사전 점검 합류: 기기 건강 점검만(허브·대장·사람 점검은 아니다)', () => {
    assert.deepEqual(PRECHECK_CHECK_IDS, ['DM-01', 'DM-02', 'DM-04', 'DM-05', 'DM-08', 'DM-09', 'DM-10', 'DM-11']);
  });
});

describe('손님 — 체류 중이거나 24시간 안에 입실', () => {
  test('체류 중', () => {
    assert.deepEqual(guestWindow([stay(NOW - 5 * H, NOW + 10 * H)], NOW), { kind: 'staying', checkIn: new Date(NOW - 5 * H).toISOString() });
  });
  test('24시간 안의 입실은 "입실 예정", 정확히 24시간은 포함, 그 뒤는 아니다', () => {
    const limit = HANDOFF_RULES.SAFETY_LOOKAHEAD_HOURS * H;
    assert.equal(guestWindow([stay(NOW + limit, NOW + limit + 20 * H)], NOW)?.kind, 'arriving');
    assert.equal(guestWindow([stay(NOW + limit + 1, NOW + limit + 20 * H)], NOW), null);
  });
  test('퇴실 시각이 지나면 손님이 없다 — 퇴실 시각 그 순간도 체류가 아니다', () => {
    assert.equal(guestWindow([stay(NOW - 20 * H, NOW)], NOW), null);
  });
  test('여러 예약 중 가장 이른 입실, 잘못된 예약(퇴실이 입실보다 이름)은 버린다', () => {
    const g = guestWindow([stay(NOW + 10 * H, NOW + 30 * H), stay(NOW + 3 * H, NOW + 8 * H), stay(NOW + H, NOW)], NOW);
    assert.deepEqual(g, { kind: 'arriving', checkIn: new Date(NOW + 3 * H).toISOString() });
  });
});

describe('지금 바로 1회 — 두 경우만, 항목당 한 번', () => {
  const guest = { kind: 'staying', checkIn: new Date(NOW - 5 * H).toISOString() };

  test('안전 기기의 떼어짐·끊김·위험 배터리 + 손님 → 지금 바로', () => {
    for (const checkId of ['DM-09', 'DM-01', 'DM-04']) assert.equal(immediateAlertKind(item({ checkId }), { safety: true, guest }), 'safety', checkId);
  });
  test('손님이 없으면(체류 중도, 24시간 안 입실도 아니면) 지금 알리지 않는다 — 다음 사전 점검이 맡는다', () => {
    assert.equal(immediateAlertKind(item(), { safety: true, guest: null }), null);
  });
  test('안전 기기가 아니면 손님이 있어도 지금 알리지 않는다', () => {
    assert.equal(immediateAlertKind(item(), { safety: false, guest }), null);
  });
  test('안전 기기라도 주의(배터리 50% 이하)·다른 점검(배터리 예측·보고 신선도)은 지금 알리지 않는다', () => {
    assert.equal(immediateAlertKind(item({ checkId: 'DM-04', verdict: 'warn' }), { safety: true, guest }), null);
    for (const checkId of ['DM-05', 'DM-02', 'DM-08', 'DM-21']) assert.equal(immediateAlertKind(item({ checkId }), { safety: true, guest }), null, checkId);
  });
  test('감시 멈춤(DM-17·18·23)은 손님과 상관없이 지금 바로', () => {
    for (const checkId of WATCH_STOP_CHECK_IDS) {
      assert.equal(immediateAlertKind(item({ checkId, targetRef: 'hub:watcher' }), { guest: null }), 'watch_stopped', checkId);
    }
  });
  test('Pi 반영 전(점검 기록이 한 번도 없음)의 DM-18 은 멈춤이 아니라 시작 전 — 지금 알리지 않는다', () => {
    assert.equal(immediateAlertKind(item({ checkId: 'DM-18', targetRef: 'hub:watcher' }), { everReceived: false }), null);
    assert.equal(immediateAlertKind(item({ checkId: 'DM-17', targetRef: 'hub:watcher' }), { everReceived: false }), 'watch_stopped', 'DM-17 은 Pi 가 보낸 판정이다');
    // 2026-12-21~29 실제 사고: Pi 반영 전이라 DM-18 이 조용했고 Pi 가 8일 멈춘 것을 아무도 몰랐다 — DM-23 은 서버가 직접 물은 결과라 반영 전에도 알린다
    assert.equal(immediateAlertKind(item({ checkId: 'DM-23', targetRef: 'hub:watcher' }), { everReceived: false }), 'watch_stopped', 'DM-23 은 서버가 직접 물은 판정이다');
  });
  test('한 멈춤에 알림 하나 — 서버가 직접 물은 워처 응답(DM-23)이 열려 있거나 막 돌아왔으면 DM-18 은 따로 알리지 않는다', () => {
    // Pi 반영 뒤: 웹훅이 몇 분 안에 DM-23 을 알린 뒤, 다음 정기 작업의 DM-18(점검 기록 오래됨)이 같은 멈춤을 또 알리지 않게
    assert.equal(immediateAlertKind(item({ checkId: 'DM-18', targetRef: 'hub:watcher' }), { watcherStopRecent: true }), null);
    assert.equal(immediateAlertKind(item({ checkId: 'DM-18', targetRef: 'hub:watcher' }), { watcherStopRecent: false }), 'watch_stopped');
    assert.equal(immediateAlertKind(item({ checkId: 'DM-17', targetRef: 'hub:watcher' }), { watcherStopRecent: true }), 'watch_stopped', 'DM-17(HA 끊김 등)은 Pi 가 보낸 다른 판정');
    assert.equal(immediateAlertKind(item({ checkId: 'DM-23', targetRef: 'hub:watcher' }), { watcherStopRecent: true }), 'watch_stopped');
  });
  test('이미 알린 항목은 다시 알리지 않는다 — 시간 간격 반복 없음', () => {
    const notified = item({ history: [{ at: new Date(NOW - H).toISOString(), event: 'notified', kind: 'safety' }] });
    assert.equal(immediateAlertKind(notified, { safety: true, guest }), null);
  });
  test('운영자가 손댄 항목(예정·조치함·보류)과 끝난 항목은 지금 알리지 않는다', () => {
    for (const status of ['scheduled', 'acted', 'deferred', 'confirmed', 'auto_recovered']) {
      assert.equal(immediateAlertKind(item({ status }), { safety: true, guest }), null, status);
    }
  });
  test('"다시 정상"은 감시 멈춤을 알렸던 항목이 닫혔을 때 한 번만', () => {
    const watch = over => item({ checkId: 'DM-18', targetRef: 'hub:watcher', status: 'auto_recovered', ...over });
    const notified = { at: new Date(NOW - H).toISOString(), event: 'notified' };
    assert.equal(needsRecoveryNotice(watch({ history: [notified] })), true);
    assert.equal(needsRecoveryNotice(watch({ history: [notified, { event: 'recovery_notified' }] })), false, '한 번만');
    assert.equal(needsRecoveryNotice(watch({ history: [] })), false, '멈춤을 알리지 않았으면(Pi 반영 전) 다시 정상도 없다');
    assert.equal(needsRecoveryNotice(watch({ status: 'open', history: [notified] })), false, '아직 열려 있다');
    assert.equal(needsRecoveryNotice(item({ status: 'auto_recovered', history: [notified] })), false, '안전 기기는 "다시 정상"을 보내지 않는다');
  });
});

describe('지금 바로 1회 문장 — 증상·할 일, 손님 정보 없음', () => {
  test('안전 기기 이상(체류 중)', () => {
    const a = immediateAlertMessage('safety', { propertyId: 'fixture-stay', item: item(), targetName: '거실 연기감지기',
      guest: { kind: 'staying', checkIn: new Date(NOW - 5 * H).toISOString() } });
    assert.equal(a.title, '[PROPOS] fixture-stay 안전 기기 이상');
    assert.equal(a.message, '🚨 안전 기기 이상(손님 체류 중) — 거실 연기감지기: 떼어짐 신호 켜짐 · 할 일: 현장에서 부착 상태를 확인하세요');
    assert.equal(a.text, `[fixture-stay] ${a.message}`);
    assert.equal(a.notificationId, 'propos_device_safety_item-1');
  });
  test('안전 기기 이상(입실 예정) — 입실 시각은 한국 시각', () => {
    const a = immediateAlertMessage('safety', { propertyId: 'fixture-stay', item: item(), targetName: '거실 연기감지기',
      guest: { kind: 'arriving', checkIn: new Date(kst('2026-12-06T15:00:00')).toISOString() } });
    assert.match(a.message, /^🚨 안전 기기 이상\(입실 12\/6 15:00 예정\)/);
  });
  test('감시 멈춤 · 다시 정상 — 대장에 없는 허브는 허브 이름', () => {
    const stopped = immediateAlertMessage('watch_stopped', { propertyId: 'fixture-stay',
      item: item({ checkId: 'DM-18', targetRef: 'hub:watcher', reason: '마지막 점검 기록 3시간 전 — 점검이 멈춰 있어요', todo: 'Pi 전원·집 인터넷을 확인하세요' }) });
    assert.equal(stopped.message, '🔧 감시 멈춤 — Pi 점검: 마지막 점검 기록 3시간 전 — 점검이 멈춰 있어요 · 할 일: Pi 전원·집 인터넷을 확인하세요');
    const back = immediateAlertMessage('watch_recovered', { propertyId: 'fixture-stay',
      item: item({ checkId: 'DM-18', targetRef: 'hub:watcher', openedAt: new Date(kst('2026-12-04T22:10:00')).toISOString() }) });
    assert.equal(back.message, '✅ 감시 다시 정상 — Pi 점검 (12/4 22:10부터 멈춰 있었어요)');
    assert.notEqual(stopped.notificationId, back.notificationId, '멈춤 알림과 다시 정상 알림은 서로 덮어쓰지 않는다');
  });
});

describe('하루 전·2시간 전 점검 합류 — A급 할 일 항목 + 원인', () => {
  const ENTRIES = [
    { entityId: 'binary_sensor.fx_door', name: '현관 문 센서', grade: 'A', powerType: 'battery', connectionPath: 'tuya_cloud',
      batteryEntityId: 'sensor.fx_door_battery', batterySpec: 'CR2032', lifecycle: 'active' },
    { entityId: 'binary_sensor.fx_motion', name: '현관 움직임 센서', grade: 'A', powerType: 'battery', connectionPath: 'tuya_cloud',
      batteryEntityId: 'sensor.fx_motion_battery', lifecycle: 'active' },
    { entityId: 'light.fx_bulb', name: '거실 전구', grade: 'B', powerType: 'mains', connectionPath: 'tuya_cloud',
      powerSwitchEntityId: 'switch.fx_wall', lifecycle: 'active' },
  ];
  const open = (over = {}) => ({ checkId: 'DM-01', targetRef: 'binary_sensor.fx_door', verdict: 'action', status: 'open',
    reason: '3시간째 끊김', todo: '기기 전원·배터리·연결을 확인하세요', dueAt: null, ...over });
  const s = (state, changedAt = new Date(NOW - 3 * H).toISOString()) => ({ state, last_changed: changedAt });

  test('끊긴 문 센서 — 끊기기 전 배터리 8%면 원인 "배터리 방전"(확정)과 배터리 규격', () => {
    const lines = precheckDeviceLines({
      items: [open()], entries: ENTRIES, propertyId: 'fx', haConnected: true,
      states: { 'binary_sensor.fx_door': s('unavailable'), 'sensor.fx_door_battery': s('unavailable'), 'binary_sensor.fx_motion': s('off') },
      hints: { 'binary_sensor.fx_door': { batteryLast: 8 } },
    });
    assert.deepEqual(lines, [{ targetRef: 'binary_sensor.fx_door', checkId: 'DM-01',
      line: '현관 문 센서 3시간째 끊김 — 원인: 배터리 방전 (끊기기 전 배터리 8%) · 할 일: 배터리를 교체하세요(CR2032)' }]);
  });
  test('근거가 없으면 원인을 단정하지 않는다 — "원인 미상"', () => {
    const [only] = precheckDeviceLines({ items: [open()], entries: ENTRIES, propertyId: 'fx', haConnected: true,
      states: { 'binary_sensor.fx_door': s('unavailable') } });
    assert.match(only.line, /^현관 문 센서 3시간째 끊김 — 원인 미상 · 할 일: /);
  });
  test('워처가 HA 에 못 붙어 있으면 원인은 집 Pi·HA 쪽(확정)', () => {
    const [only] = precheckDeviceLines({ items: [open()], entries: ENTRIES, propertyId: 'fx', haConnected: false,
      states: { 'binary_sensor.fx_door': s('unavailable') } });
    assert.match(only.line, /원인: 집 Pi·HA·집 인터넷/);
  });
  test('배터리 항목은 점검의 할 일을 그대로', () => {
    const [only] = precheckDeviceLines({ items: [open({ checkId: 'DM-04', verdict: 'warn', reason: '배터리 45% — 안전선 50% 이하', todo: '다음 방문 때 배터리를 교체하세요' })],
      entries: ENTRIES, propertyId: 'fx', states: { 'binary_sensor.fx_door': s('off') } });
    assert.equal(only.line, '현관 문 센서 배터리 45% — 안전선 50% 이하 · 할 일: 다음 방문 때 배터리를 교체하세요');
  });
  test('지금 HA 에서 이미 돌아온 끊김은 뺀다(다음 매시 점검이 닫는다) — 상태를 못 읽으면 남긴다', () => {
    assert.deepEqual(precheckDeviceLines({ items: [open()], entries: ENTRIES, states: { 'binary_sensor.fx_door': s('off') } }), []);
    assert.equal(precheckDeviceLines({ items: [open()], entries: ENTRIES, states: {} }).length, 1);
  });
  test('지금 상태가 unknown 이면 줄은 남기되 원인은 짓지 않는다 — DM-01 처럼 측정 불가, HA 재시작 직후 동시 unknown 을 묶어 원인으로 삼지 않는다', () => {
    const [only] = precheckDeviceLines({ items: [open()], entries: ENTRIES, propertyId: 'fx', haConnected: true,
      states: { 'binary_sensor.fx_door': s('unknown'), 'binary_sensor.fx_motion': s('unknown') },
      hints: { 'binary_sensor.fx_door': { batteryLast: 8 } } });
    assert.equal(only.line, '현관 문 센서 3시간째 끊김 · 할 일: 기기 전원·배터리·연결을 확인하세요');
  });
  test('보류·조치함·끝난 항목, B급 기기, 사전 점검 길이 없는 점검은 합류하지 않는다', () => {
    const states = { 'binary_sensor.fx_door': s('unavailable'), 'light.fx_bulb': s('unavailable') };
    for (const status of ['deferred', 'acted', 'confirmed']) assert.deepEqual(precheckDeviceLines({ items: [open({ status })], entries: ENTRIES, states }), [], status);
    assert.deepEqual(precheckDeviceLines({ items: [open({ targetRef: 'light.fx_bulb' })], entries: ENTRIES, states }), [], 'B급');
    assert.deepEqual(precheckDeviceLines({ items: [open({ checkId: 'DM-03' })], entries: ENTRIES, states }), [], '끊김 반복은 정비 목록만');
    assert.deepEqual(precheckDeviceLines({ items: [open({ targetRef: 'binary_sensor.unknown' })], entries: ENTRIES, states }), [], '대장에 없는 기기');
  });
  test('급한 순 — 조치 필요가 주의보다 먼저', () => {
    const lines = precheckDeviceLines({
      items: [open({ checkId: 'DM-04', verdict: 'warn', reason: '배터리 45%' }), open({ targetRef: 'binary_sensor.fx_motion' })],
      entries: ENTRIES, states: { 'binary_sensor.fx_door': s('off'), 'binary_sensor.fx_motion': s('unavailable') },
    });
    assert.deepEqual(lines.map(l => l.targetRef), ['binary_sensor.fx_motion', 'binary_sensor.fx_door']);
  });
});

describe('사전 점검 알림 문장 — 기기 줄 합류', () => {
  const check = { phase: 'checkout', at: kst('2026-12-07T11:00:00'), offsetLabel: '하루 전' };
  test('꺼진 센서가 없고 기기 정비만 있으면 "기기 사전 점검"', () => {
    const m = precheckAlertMessage('fx', check, [], ['현관 문 센서 배터리 45% · 할 일: 교체하세요']);
    assert.equal(m.title, '[PROPOS] fx 기기 사전 점검');
    assert.equal(m.message, '12/07 11:00 퇴실 하루 전 점검 — 기기 정비가 남아 있어요. 퇴실 전에 확인해 주세요.\n기기 정비 1건:\n· 현관 문 센서 배터리 45% · 할 일: 교체하세요');
  });
  test('꺼진 센서와 기기 정비가 함께면 센서 문장 뒤에 기기 줄', () => {
    const m = precheckAlertMessage('fx', check, [{ entityId: 'binary_sensor.m', roleLabel: '움직임 센서', name: '현관 움직임' }], ['줄 1', '줄 2']);
    assert.equal(m.title, '[PROPOS] fx 감지 센서 점검');
    assert.match(m.message, /그 전에 확인해 주세요\.\n기기 정비 2건:\n· 줄 1\n· 줄 2$/);
  });
  test('기기 줄이 없으면 예전 문장 그대로', () => {
    const m = precheckAlertMessage('fx', check, [{ entityId: 'binary_sensor.m', roleLabel: '움직임 센서', name: '현관 움직임' }]);
    assert.equal(m.message, '12/07 11:00 퇴실 하루 전 점검 — 꺼져 있는 센서: 움직임 센서(현관 움직임). 그대로면 퇴실을 확인할 수 없어요. 그 전에 확인해 주세요.');
  });
});
