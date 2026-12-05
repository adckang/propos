/**
 * s167 — 기기 원인 추정표 DMC-01~11 (docs/device_maintenance.md 8절).
 * 각 줄의 판정, 위에서부터의 우선순위, 넓은 원인이 아래 기기를 한 건으로 묶기, 근거가 없으면 "원인 미상",
 * 알림 문장 틀(증상 — 추정 원인 · 할 일)을 확인한다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CERTAINTY, DEVICE_CAUSES, formatDeviceAlert, inferDeviceCauses } from '../../src/domain/deviceCauseDomain.js';

const T0 = Date.parse('2026-12-05T03:00:00+09:00');
const min = n => new Date(T0 + n * 60_000).toISOString();
const dev = (entityId, extra = {}) => ({ entityId, propertyId: '파주201', name: entityId, grade: 'A', connectionPath: 'tuya_cloud', offline: false, ...extra });
const off = (entityId, at = 0, extra = {}) => dev(entityId, { offline: true, offlineSince: min(at), ...extra });
const ids = r => r.findings.map(f => f.causeId);

/** 파주201 관리 기기 4개 + 다른 장소 비교용 기기 2개(집 Tuya, 집 SmartThings) */
const fleet = (overrides = {}) => [
  dev('binary_sensor.door', overrides.door),
  dev('binary_sensor.motion', overrides.motion),
  dev('light.living', { grade: 'B', kind: 'bulb', ...overrides.living }),
  dev('sensor.temp', { grade: 'C', ...overrides.temp }),
  dev('switch.home_tuya', { propertyId: '마이홈', grade: 'REFERENCE', ...overrides.homeTuya }),
  dev('switch.home_st', { propertyId: '마이홈', grade: 'REFERENCE', connectionPath: 'smartthings_cloud', ...overrides.homeSt }),
];
const offAt = (at, extra) => ({ offline: true, offlineSince: min(at), ...extra });

describe('넓은 원인이 먼저 — 한 건으로 묶기', () => {
  test('DMC-07 확정: 워처가 HA 연결 끊김을 보고하면 끊긴 기기 전부가 한 건(집 Pi·HA·집 인터넷)', () => {
    const r = inferDeviceCauses({
      devices: fleet({ door: offAt(0, { batteryBeforeOffline: 5 }), motion: offAt(1) }),
      watcher: { haConnected: false },
    });
    assert.deepEqual(ids(r), ['DMC-07']);
    assert.equal(r.findings[0].certainty, CERTAINTY.CONFIRMED);
    assert.deepEqual(r.findings[0].entityIds, ['binary_sensor.door', 'binary_sensor.motion']);
  });

  test('DMC-07 추정: 서버만 Pi 점검이 멈춘 것을 안다(DM-18)', () => {
    const r = inferDeviceCauses({ devices: fleet(), watcher: { haConnected: true, runStale: true } });
    assert.deepEqual(ids(r), ['DMC-07']);
    assert.equal(r.findings[0].certainty, CERTAINTY.ESTIMATED);
  });

  test('DMC-07 추정: 모든 장소·여러 연결 경로의 기기가 5분 안에 함께 끊김', () => {
    const all = { door: offAt(0), motion: offAt(1), living: offAt(2), temp: offAt(2), homeTuya: offAt(3), homeSt: offAt(4) };
    const r = inferDeviceCauses({ devices: fleet(all), watcher: { haConnected: true } });
    assert.deepEqual(ids(r), ['DMC-07']);
    assert.equal(r.findings[0].entityIds.length, 4);
  });

  test('DMC-06: 모든 장소의 Tuya만 함께 끊기고 SmartThings·HA 연결은 정상 → Tuya 클라우드(추정)', () => {
    const tuyaDown = { door: offAt(0), motion: offAt(1), living: offAt(2), temp: offAt(3), homeTuya: offAt(4) };
    const r = inferDeviceCauses({ devices: fleet(tuyaDown), watcher: { haConnected: true } });
    assert.deepEqual(ids(r), ['DMC-06']);
    assert.equal(r.findings[0].entityIds.length, 4);
  });

  test('DMC-05: 한 숙소 기기 80% 이상이 5분 안에 끊기고 다른 장소는 정상 → 숙소 인터넷 또는 전원(한 건)', () => {
    const r = inferDeviceCauses({ devices: fleet({ door: offAt(0), motion: offAt(1), living: offAt(4), temp: offAt(5) }), watcher: { haConnected: true } });
    assert.deepEqual(ids(r), ['DMC-05']);
    assert.equal(r.findings[0].propertyId, '파주201');
    assert.equal(r.findings[0].cause, '숙소 인터넷 또는 전원');
    assert.equal(r.findings[0].entityIds.length, 4);
  });

  test('DMC-05 경계: 4개 중 3개(75%)는 "대부분"이 아니다 — 기기마다 따로 본다', () => {
    const r = inferDeviceCauses({ devices: fleet({ door: offAt(0), motion: offAt(1), living: offAt(4) }), watcher: { haConnected: true } });
    assert.ok(!ids(r).includes('DMC-05'));
    assert.equal(r.findings.length, 3);
  });

  test('4개 모두 끊겨도 5분이 넘게 흩어져 끊기면 묶지 않고 기기마다 따로 본다', () => {
    const r = inferDeviceCauses({ devices: fleet({ door: offAt(0), motion: offAt(10), living: offAt(20), temp: offAt(30) }), watcher: { haConnected: true } });
    assert.ok(!ids(r).includes('DMC-05'));
    assert.equal(r.findings.length, 4);
  });

  test('기기 2개가 함께 끊긴 것은 "숙소 전체"라고 부르지 않는다(최소 3개)', () => {
    const two = [off('binary_sensor.a', 0), off('binary_sensor.b', 1), dev('switch.home', { propertyId: '마이홈', grade: 'REFERENCE' })];
    assert.ok(!ids(inferDeviceCauses({ devices: two, watcher: { haConnected: true } })).includes('DMC-05'));
  });

  test('비교할 다른 장소 기기가 없으면 숙소 문제와 클라우드 문제를 가를 수 없어 묶지 않는다', () => {
    const only = [off('binary_sensor.a', 0), off('binary_sensor.b', 1), off('sensor.c', 2)];
    const r = inferDeviceCauses({ devices: only, watcher: { haConnected: true } });
    assert.ok(!ids(r).includes('DMC-05') && !ids(r).includes('DMC-06'));
  });
});

describe('기기 하나 — DMC-02 → 01 → 04 → 03 → 10 → 11', () => {
  const one = d => inferDeviceCauses({ devices: [d, dev('switch.home', { propertyId: '마이홈', grade: 'REFERENCE' })], watcher: { haConnected: true } }).findings;

  test('DMC-02 확정: 떼어짐 신호 — 끊겼어도 떼어짐이 먼저', () => {
    const [f] = one(off('binary_sensor.smoke', 0, { tamper: true, batteryBeforeOffline: 5 }));
    assert.equal(f.causeId, 'DMC-02');
    assert.equal(f.certainty, CERTAINTY.CONFIRMED);
  });

  test('DMC-01 확정: 끊기기 전 배터리 10% 이하 — 할 일에 대장의 배터리 규격', () => {
    const [f] = one(off('binary_sensor.motion', 0, { batteryBeforeOffline: 10, batterySpec: 'CR2450 1개' }));
    assert.equal(f.causeId, 'DMC-01');
    assert.equal(f.certainty, CERTAINTY.CONFIRMED);
    assert.equal(f.action, '배터리를 교체하세요(CR2450 1개)');
  });

  test('DMC-01 추정: 배터리가 11%였지만 직전 14일 계속 줄었다', () => {
    const [f] = one(off('binary_sensor.motion', 0, { batteryBeforeOffline: 11, batteryDeclining: true }));
    assert.equal(f.causeId, 'DMC-01');
    assert.equal(f.certainty, CERTAINTY.ESTIMATED);
  });

  test('DMC-04: 전구가 끊겼고 연결된 벽 스위치가 꺼짐 → 사람이 끔(고장으로 세지 않음)', () => {
    const [f] = one(off('light.living', 0, { grade: 'B', kind: 'bulb', powerSwitchOff: true }));
    assert.equal(f.causeId, 'DMC-04');
    assert.equal(f.countsAsFault, false);
  });

  test('DMC-03: 끊겼다 붙었다 3번 이상 + 배터리 정상 → 신호 약함(추정)', () => {
    const [f] = one(dev('binary_sensor.door', { disconnectCount24h: 3, batteryLevel: 80 }));
    assert.equal(f.causeId, 'DMC-03');
    assert.equal(f.certainty, CERTAINTY.ESTIMATED);
  });

  test('DMC-03: 배터리가 낮아도 같은 종류보다 2배 빨리 닳으면 신호 약함', () => {
    const [f] = one(dev('binary_sensor.door', { disconnectCount24h: 4, batteryLevel: 15, drainRatio: 2 }));
    assert.equal(f.causeId, 'DMC-03');
  });

  test('끊김 반복이라도 배터리가 낮고 소모가 보통이면 신호 약함이라 하지 않는다', () => {
    const [f] = one(dev('binary_sensor.door', { disconnectCount24h: 4, batteryLevel: 15, drainRatio: 1 }));
    assert.notEqual(f.causeId, 'DMC-03');
  });

  test('DMC-10: 다른 근거 없이 조치 뒤 30일 안에 같은 증상 2번 → 기기 고장(추정)', () => {
    const [f] = one(off('sensor.temp', 0, { grade: 'C', recurrences30d: 2 }));
    assert.equal(f.causeId, 'DMC-10');
  });

  test('DMC-11: 어느 규칙에도 맞지 않으면 원인 미상 — 단정하지 않는다', () => {
    const [f] = one(off('sensor.temp', 0, { grade: 'C' }));
    assert.equal(f.causeId, 'DMC-11');
    assert.equal(f.certainty, CERTAINTY.UNKNOWN);
  });

  test('증상이 없는 기기·비교용 기기는 원인을 만들지 않는다', () => {
    const r = inferDeviceCauses({ devices: [dev('binary_sensor.door'), off('switch.home', 0, { propertyId: '마이홈', grade: 'REFERENCE' })], watcher: { haConnected: true } });
    assert.deepEqual(r.findings, []);
  });
});

describe('허브 — DMC-08 → 09', () => {
  const hub = h => inferDeviceCauses({ devices: [], watcher: { haConnected: true }, hub: h }).findings;

  test('DMC-08: 지금 저전압이면 확정, 부팅 뒤 기록·재부팅 이유 전압 저하면 추정', () => {
    assert.equal(hub({ underVoltageNow: true })[0].certainty, CERTAINTY.CONFIRMED);
    assert.equal(hub({ brownoutReboot: true })[0].certainty, CERTAINTY.ESTIMATED);
    assert.equal(hub({ underVoltageSinceBoot: true, agingTrend: true })[0].causeId, 'DMC-08');
  });

  test('DMC-09: 저전압 근거 없이 응답이 느려지는 추세면 소프트웨어 노화(추정)', () => {
    assert.equal(hub({ agingTrend: true })[0].causeId, 'DMC-09');
    assert.deepEqual(hub({}), []);
  });
});

describe('우선순위 표와 알림 문장', () => {
  test('원인 표의 순서가 문서 8절과 같다', () => {
    assert.deepEqual(DEVICE_CAUSES.map(c => c.id), ['DMC-07', 'DMC-06', 'DMC-05', 'DMC-02', 'DMC-01', 'DMC-08', 'DMC-04', 'DMC-03', 'DMC-09', 'DMC-10', 'DMC-11']);
    assert.ok(DEVICE_CAUSES.every(c => c.cause && c.action));
  });

  test('같은 입력이면 같은 결과(정렬 포함)', () => {
    const input = { devices: [off('sensor.z', 0, { grade: 'C' }), off('binary_sensor.a', 30, { batteryBeforeOffline: 3 })], watcher: { haConnected: true } };
    assert.deepEqual(inferDeviceCauses(input), inferDeviceCauses({ ...input, devices: [...input.devices].reverse() }));
  });

  test('문장 틀: 확정은 "원인:", 추정은 "추정 원인:", 미상은 단정하지 않는다', () => {
    const [confirmed] = inferDeviceCauses({ devices: [off('binary_sensor.motion', 0, { batteryBeforeOffline: 8 })] }).findings;
    assert.equal(formatDeviceAlert('현관 움직임 센서가 꺼져 있어요', confirmed), '현관 움직임 센서가 꺼져 있어요 — 원인: 배터리 방전 (끊기기 전 배터리 8%) · 할 일: 배터리를 교체하세요');
    const [estimated] = inferDeviceCauses({ devices: [off('light.l', 0, { grade: 'B', powerSwitchOff: true })] }).findings;
    assert.match(formatDeviceAlert('거실 전구가 꺼져 있어요', estimated), /^거실 전구가 꺼져 있어요 — 추정 원인: 사람이 전원을 끔 \(연결된 벽 스위치가 꺼져 있어요\) · 할 일: /);
    const [unknown] = inferDeviceCauses({ devices: [off('sensor.t', 0, { grade: 'C' })] }).findings;
    assert.equal(formatDeviceAlert('온습도 센서가 꺼져 있어요', unknown), '온습도 센서가 꺼져 있어요 — 원인 미상 · 할 일: 현장에서 확인한 뒤 원인을 골라 닫아 주세요');
  });
});
