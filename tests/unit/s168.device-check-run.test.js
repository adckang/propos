/**
 * s168 — 현장 점검 실행 한 번 (docs/device_maintenance.md 11.3절, TC-DEV-CHECK-RUN).
 * HA 상태·대장 → 점검 결과 목록, 상태 변화 기록, 하루 요약, Pi ↔ 서버 형식 검사.
 * 기기 ID 는 가짜 이름만 쓴다(공개 저장소).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRIFT_IGNORED_DOMAINS, buildDailyRecords, buildDeviceCheckResults, describeHealthChange, driftCandidateEntityIds,
  entityIdsToRead, batteryEntityIds, managedDeviceCount, nextNeedFromReservations, parseDeviceHealthPayload, usableRegistry,
  DEVICE_HEALTH_LIMITS,
} from '../../src/domain/deviceCheckRunDomain.js';
import { DEVICE_CHECKS } from '../../src/domain/deviceHealthDomain.js';

const NOW = Date.parse('2026-12-05T07:30:00+09:00');
const H = 3_600_000;
const at = ms => new Date(ms).toISOString();
const st = (state, { changedAgoMs = H, reportedAgoMs = 0 } = {}) => ({ state, last_changed: at(NOW - changedAgoMs), last_reported: at(NOW - reportedAgoMs) });

const REGISTRY = [
  { propertyId: '숙소', entityId: 'binary_sensor.fx_door', name: '현관 문 센서', grade: 'A', powerType: 'battery', connectionPath: 'tuya_cloud',
    batteryEntityId: 'sensor.fx_door_battery', tamperEntityId: 'binary_sensor.fx_door_tamper', batterySpec: 'CR2032', batteryReplacedOn: '2026-10-25', expectedReportIntervalHours: 6 },
  { propertyId: '숙소', entityId: 'binary_sensor.fx_motion', name: '현관 움직임 센서', grade: 'A', powerType: 'battery', connectionPath: 'tuya_cloud',
    batteryEntityId: 'sensor.fx_motion_battery' },
  { propertyId: '숙소', entityId: 'binary_sensor.fx_smoke', name: '연기감지기', grade: 'A', safety: true, powerType: 'battery', connectionPath: 'tuya_cloud',
    batteryEntityId: 'sensor.fx_smoke_battery', tamperEntityId: 'binary_sensor.fx_smoke_tamper' },
  { propertyId: '숙소', entityId: 'light.fx_bulb', name: '거실 전구', grade: 'B', powerType: 'mains', connectionPath: 'tuya_cloud' },
  { propertyId: '숙소', entityId: 'sensor.fx_th_temperature', name: '온습도', grade: 'C', powerType: 'battery', connectionPath: 'tuya_cloud',
    batteryEntityId: 'sensor.fx_th_battery_state', relatedEntityIds: ['sensor.fx_th_humidity'] },
  { propertyId: '숙소', entityId: 'switch.fx_retired', name: '버린 스위치', grade: 'B', powerType: 'mains', connectionPath: 'tuya_cloud', lifecycle: 'retired' },
  { propertyId: '숙소', entityId: 'binary_sensor.fx_gateway_problem', name: '게이트웨이', grade: 'HUB', hubSignal: 'gateway_problem', powerType: 'adapter', connectionPath: 'tuya_cloud' },
  { propertyId: '숙소', entityId: 'binary_sensor.fx_rpi_power', name: 'Pi 전원', grade: 'HUB', hubSignal: 'pi_power', powerType: 'adapter', connectionPath: 'pi_local' },
  { propertyId: '숙소', entityId: 'sensor.fx_cpu_temp', name: 'Pi 온도', grade: 'HUB', hubSignal: 'pi_temperature', powerType: 'adapter', connectionPath: 'pi_local' },
  { propertyId: '숙소', entityId: 'sensor.fx_backup', name: 'HA 백업', grade: 'HUB', hubSignal: 'ha_backup', powerType: 'adapter', connectionPath: 'pi_local' },
];
const { entries } = usableRegistry(REGISTRY);

const STATES = {
  'binary_sensor.fx_door': st('off', { reportedAgoMs: 2 * H }),
  'sensor.fx_door_battery': st('100'),
  'binary_sensor.fx_door_tamper': st('off'),
  'binary_sensor.fx_motion': st('unavailable', { changedAgoMs: 36 * 24 * H }),
  'sensor.fx_motion_battery': st('unavailable', { changedAgoMs: 36 * 24 * H }),
  'binary_sensor.fx_smoke': st('off'),
  'sensor.fx_smoke_battery': st('57'),
  'binary_sensor.fx_smoke_tamper': st('on', { changedAgoMs: 11 * H }),
  'light.fx_bulb': st('unavailable', { changedAgoMs: 11 * H }),
  'sensor.fx_th_temperature': st('21.2'),
  'sensor.fx_th_battery_state': st('middle'),
  'binary_sensor.fx_gateway_problem': st('off'),
  'binary_sensor.fx_rpi_power': st('off'),
  'sensor.fx_cpu_temp': st('46.3'),
  'sensor.fx_backup': st('unknown', { changedAgoMs: 3 * 24 * H }),
};
const WATCHER = { haConnected: true, haDisconnectedSince: null, statePersistenceFailed: false, pendingGrowingSince: null };
const base = (kind, extra = {}) => buildDeviceCheckResults({ kind, now: NOW, entries, states: STATES, watcher: WATCHER, diskUsedPct: 10.84, nextNeedAt: '2026-12-07T11:00:00+09:00', ...extra });
const find = (results, checkId, targetRef) => results.find(r => r.checkId === checkId && r.targetRef === targetRef);

describe('보고 신선도(DM-02) — 기기의 마지막 보고는 본체·배터리·떼어짐·관련 항목 중 가장 늦은 것', () => {
  // 2027-01-02 파주201 HA: Tuya 연기감지기 본체는 연기가 날 때만 바뀌어 HA가 다시 켜진 01-01 23:13 뒤로 보고가 없고,
  // 배터리 값만 8시간마다(00:25·08:25·16:25) 왔다. 문 센서 본체도 문이 열릴 때만 보고한다(빈방이면 며칠).
  const smoke = [{ ...REGISTRY[2], expectedReportIntervalHours: 12 }];
  const door = [{ ...REGISTRY[0], expectedReportIntervalHours: 12 }];
  const run = (registry, states) => find(
    buildDeviceCheckResults({ kind: 'hourly', now: NOW, entries: usableRegistry(registry).entries, states, watcher: WATCHER }),
    'DM-02', registry[0].entityId,
  );

  test('연기감지기 본체 21시간째 그대로여도 배터리가 5시간 전에 보고했으면 정상', () => {
    const r = run(smoke, {
      'binary_sensor.fx_smoke': st('off', { changedAgoMs: 21 * H, reportedAgoMs: 21 * H }),
      'sensor.fx_smoke_battery': st('46', { changedAgoMs: 5 * H, reportedAgoMs: 5 * H }),
      'binary_sensor.fx_smoke_tamper': st('off', { changedAgoMs: 21 * H, reportedAgoMs: 21 * H }),
    });
    assert.equal(r.verdict, 'ok');
  });

  test('빈방의 문 센서 — 본체 30시간째 그대로여도 떼어짐 항목이 3시간 전에 보고했으면 정상', () => {
    const r = run(door, {
      'binary_sensor.fx_door': st('off', { changedAgoMs: 30 * H, reportedAgoMs: 30 * H }),
      'sensor.fx_door_battery': st('87', { changedAgoMs: 14 * H, reportedAgoMs: 14 * H }),
      'binary_sensor.fx_door_tamper': st('off', { changedAgoMs: 3 * H, reportedAgoMs: 3 * H }),
    });
    assert.equal(r.verdict, 'ok');
  });

  test('모든 항목이 기대 간격의 2배 넘게 조용하면 조치 필요 — 끊김(unavailable)으로 바뀐 시각은 보고로 치지 않는다', () => {
    const r = run(smoke, {
      'binary_sensor.fx_smoke': st('off', { changedAgoMs: 30 * H, reportedAgoMs: 30 * H }),
      'sensor.fx_smoke_battery': st('unavailable', { changedAgoMs: H, reportedAgoMs: H }),
      'binary_sensor.fx_smoke_tamper': st('off', { changedAgoMs: 26 * H, reportedAgoMs: 26 * H }),
    });
    assert.equal(r.verdict, 'action');
    assert.match(r.reason, /보고 없음 — 기대 간격의 2배 초과/);
  });
});

describe('대장 읽기', () => {
  test('형식이 틀린 줄은 버리고 이유를 남긴다 — 쓸 수 있는 줄만 점검한다', () => {
    const { entries: ok, errors } = usableRegistry([...REGISTRY, { propertyId: '숙소', entityId: 'Bad ID', name: 'x', grade: 'A', powerType: 'mains', connectionPath: 'other' }]);
    assert.equal(ok.length, REGISTRY.length);
    assert.equal(errors.length, 1);
  });

  test('읽을 HA ID는 폐기 기기를 빼고 본 기기·배터리·떼어짐·관련 항목·허브 신호 전부', () => {
    const ids = entityIdsToRead(entries);
    assert.ok(ids.includes('sensor.fx_th_humidity') && ids.includes('sensor.fx_backup'));
    assert.ok(!ids.includes('switch.fx_retired'));
    assert.deepEqual(batteryEntityIds(entries), ['sensor.fx_door_battery', 'sensor.fx_motion_battery', 'sensor.fx_smoke_battery', 'sensor.fx_th_battery_state']);
    assert.equal(managedDeviceCount(entries), 5);
  });
});

describe('매시 빠른 점검', () => {
  const results = base('hourly');

  test('매시에는 연결·보고·떼어짐·허브만 — 배터리·대장·사람 점검은 매일', () => {
    const ids = new Set(results.map(r => r.checkId));
    assert.deepEqual([...ids].sort(), ['DM-01', 'DM-02', 'DM-09', 'DM-12', 'DM-13', 'DM-15', 'DM-17']);
    assert.ok(DEVICE_CHECKS.filter(c => ids.has(c.id)).every(c => c.cadence.some(k => ['hourly', 'on_change'].includes(k))));
  });

  test('36일째 끊긴 A급 움직임 센서 → DM-01 조치 필요, 기한은 다음 필요 시점 / 보고 신선도는 DM-01에 맡긴다', () => {
    const r = find(results, 'DM-01', 'binary_sensor.fx_motion');
    assert.equal(r.verdict, 'action');
    assert.equal(r.dueAt, '2026-12-07T11:00:00+09:00');
    assert.equal(find(results, 'DM-02', 'binary_sensor.fx_motion').verdict, 'unmeasurable');
  });

  test('B급 전구 11시간 끊김 → 조치 필요(30분 기준), C급은 기한을 붙이지 않는다', () => {
    assert.equal(find(results, 'DM-01', 'light.fx_bulb').verdict, 'action');
    assert.equal(find(results, 'DM-01', 'sensor.fx_th_temperature').dueAt, null);
  });

  test('연기감지기 떼어짐 신호 켜짐 → DM-09 조치 필요', () => {
    assert.equal(find(results, 'DM-09', 'binary_sensor.fx_smoke').verdict, 'action');
    assert.equal(find(results, 'DM-09', 'binary_sensor.fx_door').verdict, 'ok');
  });

  test('기대 보고 간격이 있는 기기만 보고 신선도를 판정한다', () => {
    assert.equal(find(results, 'DM-02', 'binary_sensor.fx_door').verdict, 'ok');
    assert.equal(find(results, 'DM-02', 'binary_sensor.fx_smoke').verdict, 'unmeasurable');
  });

  test('허브 — 저전압 꺼짐·온도 46.3°C·디스크 10.8%·게이트웨이 정상·워처 정상', () => {
    assert.equal(find(results, 'DM-12', 'hub:pi').verdict, 'ok');
    assert.equal(find(results, 'DM-13', 'hub:pi').reason, '온도 46.3°C · 디스크 10.8%');
    assert.equal(find(results, 'DM-15', 'binary_sensor.fx_gateway_problem').verdict, 'ok');
    assert.equal(find(results, 'DM-17', 'hub:watcher').verdict, 'ok');
  });

  test('폐기 기기는 점검하지 않는다', () => {
    assert.ok(!results.some(r => r.targetRef === 'switch.fx_retired'));
  });

  test('정비 중(1·4·24시간)인 기기는 "제외"', () => {
    const r = find(base('hourly', { maintenanceUntil: { 'light.fx_bulb': at(NOW + H) } }), 'DM-01', 'light.fx_bulb');
    assert.equal(r.verdict, 'excluded');
  });

  test('HA를 못 읽으면(상태 없음) 숨기지 않고 측정 불가', () => {
    const r = buildDeviceCheckResults({ kind: 'hourly', now: NOW, entries, states: {}, watcher: WATCHER });
    assert.equal(find(r, 'DM-01', 'binary_sensor.fx_door').verdict, 'unmeasurable');
    assert.equal(find(r, 'DM-12', 'hub:pi').verdict, 'unmeasurable');
  });
});

describe('매일 전체 점검', () => {
  const history = {
    'sensor.fx_door_battery': Array.from({ length: 20 }, (_, i) => ({ at: at(NOW - (20 - i) * 24 * H), value: 100 })),
    'sensor.fx_smoke_battery': Array.from({ length: 20 }, (_, i) => ({ at: at(NOW - (20 - i) * 24 * H), value: 58 })),
  };
  const results = base('daily', { batteryHistory: history, disconnectCounts: { 'binary_sensor.fx_door': 0, 'light.fx_bulb': 4 }, areaEntityIds: entityIdsToRead(entries).concat('scene.fx_mood_on') });

  test('매일에는 매시 점검 + 배터리·끊김 반복·허브 가동·백업·대장·사람 점검', () => {
    const ids = new Set(results.map(r => r.checkId));
    for (const id of ['DM-03', 'DM-04', 'DM-05', 'DM-06', 'DM-07', 'DM-08', 'DM-14', 'DM-16', 'DM-19', 'DM-20', 'DM-21', 'DM-22']) assert.ok(ids.has(id), id);
    assert.ok(!ids.has('DM-10') && !ids.has('DM-11') && !ids.has('DM-18'), 'DM-10·11 은 뒤 단계, DM-18 은 서버');
  });

  test('같은 점검·같은 대상은 한 번만', () => {
    const keys = results.map(r => `${r.checkId}|${r.targetRef}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  test('연기감지기 57%(기록 58%) → 배터리 수준 정상, 단계형 "중간" → 주의', () => {
    assert.equal(find(results, 'DM-04', 'binary_sensor.fx_smoke').verdict, 'ok');
    assert.equal(find(results, 'DM-04', 'sensor.fx_th_temperature').verdict, 'warn');
  });

  test('어제 오후 배터리를 갈았다(어제 하루 평균 47%, 지금 100%) → 배터리 수준 정상, 옛 배터리 기록으로 예측·소모 속도를 보지 않는다(DM-Q9 ①)', () => {
    const swapped = {
      ...history,
      'sensor.fx_smoke_battery': [
        ...Array.from({ length: 18 }, (_, i) => ({ at: at(NOW - (19 - i) * 24 * H), value: 15 })),
        { at: at(NOW - 24 * H), value: 47 },
      ],
    };
    const states = { ...STATES, 'sensor.fx_smoke_battery': st('100') };
    // 지난 수명이 있어야 소모 속도(DM-07)를 비교한다 — 옛 배터리 기록을 넣으면 "0%/일 — 정상"이 된다
    const withLife = entries.map(e => (e.entityId === 'binary_sensor.fx_smoke' ? { ...e, lastBatteryLifeDays: 60 } : e));
    const r = buildDeviceCheckResults({ kind: 'daily', now: NOW, entries: withLife, states, watcher: WATCHER, batteryHistory: swapped, nextNeedAt: '2026-12-07T11:00:00+09:00' });
    assert.equal(find(r, 'DM-04', 'binary_sensor.fx_smoke').verdict, 'ok');
    assert.equal(find(r, 'DM-05', 'binary_sensor.fx_smoke').verdict, 'unmeasurable');
    assert.equal(find(r, 'DM-07', 'binary_sensor.fx_smoke').verdict, 'unmeasurable');
    const records = buildDailyRecords({ propertyId: '숙소', entries, states, batteryHistory: swapped, now: NOW });
    assert.equal(records.find(x => x.targetRef === 'binary_sensor.fx_smoke').data.batteryLevel, 73.5, '어제(47%)가 이미 교체선(15+30) 위라 어제부터 — [47·100]의 가운데');
  });

  test('끊긴 기기의 배터리 값 끊김은 DM-01에 맡긴다(같은 기기에 항목 둘을 만들지 않게)', () => {
    assert.equal(find(results, 'DM-08', 'binary_sensor.fx_motion').verdict, 'unmeasurable');
  });

  test('기기는 살아 있는데 배터리 값만 사라지면 그때부터 센다(1.2 움직임 센서) — 7일이면 조치 필요', () => {
    const states = { ...STATES, 'binary_sensor.fx_motion': st('off'), 'sensor.fx_motion_battery': st('unavailable', { changedAgoMs: 8 * 24 * H }) };
    const r = buildDeviceCheckResults({ kind: 'daily', now: NOW, entries, states, watcher: WATCHER });
    assert.equal(find(r, 'DM-08', 'binary_sensor.fx_motion').verdict, 'action');
    assert.equal(find(r, 'DM-08', 'binary_sensor.fx_door').verdict, 'ok');
  });

  test('끊김 반복 4번 → 주의, 기록 없음 → 측정 불가', () => {
    assert.equal(find(results, 'DM-03', 'light.fx_bulb').verdict, 'warn');
    assert.equal(find(results, 'DM-03', 'binary_sensor.fx_smoke').verdict, 'unmeasurable');
  });

  test('HA 백업 센서가 하루 넘게 unknown(성공한 자동 백업 없음)이면 조치 필요, 센서가 없으면 측정 불가', () => {
    assert.equal(find(results, 'DM-16', 'hub:ha').verdict, 'action');
    // HA 를 막 다시 켜면 값이 잠깐 unknown 이다 — 이걸 "백업 없음"으로 단정하지 않는다
    const justRestarted = buildDeviceCheckResults({ kind: 'daily', now: NOW, entries, states: { ...STATES, 'sensor.fx_backup': st('unknown', { changedAgoMs: H }) }, watcher: WATCHER });
    assert.equal(find(justRestarted, 'DM-16', 'hub:ha').verdict, 'unmeasurable');
    const noBackup = buildDeviceCheckResults({ kind: 'daily', now: NOW, entries: entries.filter(e => e.hubSignal !== 'ha_backup'), states: STATES, watcher: WATCHER });
    assert.equal(find(noBackup, 'DM-16', 'hub:ha').verdict, 'unmeasurable');
  });

  test('대장 대조 — 영역의 scene 은 기기가 아니라서 "등록 필요"로 세지 않는다', () => {
    assert.ok(DRIFT_IGNORED_DOMAINS.includes('scene'));
    assert.equal(find(results, 'DM-19', 'registry').verdict, 'ok');
    assert.deepEqual(driftCandidateEntityIds(['scene.a', 'script.b', 'automation.c', 'light.d']), ['light.d']);
    const drift = base('daily', { areaEntityIds: [...entityIdsToRead(entries), 'switch.fx_new'] });
    assert.equal(find(drift, 'DM-19', 'registry').verdict, 'warn');
  });

  test('대장 빈칸 — 배터리 규격·교체일·기대 보고 간격이 빈 A급 기기 → 주의', () => {
    assert.equal(find(results, 'DM-20', 'registry').verdict, 'warn');
  });

  test('사람 점검 — 기록이 없으면 지금 할 일, 이번 분기에 했으면 정상', () => {
    assert.equal(find(results, 'DM-21', 'binary_sensor.fx_smoke').verdict, 'warn');
    assert.equal(find(results, 'DM-22', 'property').verdict, 'warn');
    const done = base('daily', { humanCheckDates: { 'DM-21': { 'binary_sensor.fx_smoke': '2026-12-01' }, 'DM-22': '2026-10-02' } });
    assert.equal(find(done, 'DM-21', 'binary_sensor.fx_smoke').verdict, 'ok');
    assert.equal(find(done, 'DM-22', 'property').verdict, 'ok');
  });
});

describe('다음 필요 시점', () => {
  test('지금 이후 입실·퇴실 중 가장 이른 것', () => {
    const reservations = [{ checkIn: '2026-12-01T15:00:00+09:00', checkOut: '2026-12-06T11:00:00+09:00' }, { checkIn: '2026-12-08T15:00:00+09:00', checkOut: '2026-12-10T11:00:00+09:00' }];
    assert.equal(nextNeedFromReservations(reservations, NOW), '2026-12-06T02:00:00.000Z');
    assert.equal(nextNeedFromReservations([], NOW), null);
  });
});

describe('상태가 바뀔 때의 건강 기록', () => {
  const change = (entityId, from, to) => describeHealthChange({ propertyId: '숙소', entries, entityId, previous: from == null ? null : st(from), next: st(to, { changedAgoMs: 0 }) });

  test('끊김·복구, 떼어짐 켜짐·꺼짐, 배터리 값 사라짐·돌아옴·단계 변화만 남긴다', () => {
    assert.equal(change('binary_sensor.fx_door', 'off', 'unavailable').data.event, 'disconnected');
    assert.equal(change('binary_sensor.fx_door', 'unavailable', 'on').data.event, 'reconnected');
    assert.equal(change('binary_sensor.fx_smoke_tamper', 'off', 'on').data.event, 'tamper_on');
    assert.equal(change('sensor.fx_motion_battery', '40', 'unavailable').data.event, 'battery_lost');
    assert.equal(change('sensor.fx_motion_battery', 'unavailable', '100').data.event, 'battery_back');
    assert.equal(change('sensor.fx_th_battery_state', 'high', 'middle').data.event, 'battery_stage');
  });

  test('문 열림·숫자 배터리 오르내림·대장에 없는 기기·같은 값은 남기지 않는다', () => {
    assert.equal(change('binary_sensor.fx_door', 'off', 'on'), null);
    assert.equal(change('sensor.fx_door_battery', '100', '99'), null);
    assert.equal(change('light.fx_unknown', 'on', 'unavailable'), null);
    assert.equal(change('light.fx_bulb', 'unavailable', 'unavailable'), null);
  });

  test('긴 상태 문자열·긴 ID 여도 출처 이름은 서버 한도(200자) 안 — 한 줄 때문에 실행 전체가 거절되지 않게', () => {
    const longId = `binary_sensor.fx_${'x'.repeat(180)}`;
    const longEntries = usableRegistry([{ propertyId: '숙소', entityId: longId, name: '긴 이름', grade: 'B', powerType: 'mains', connectionPath: 'tuya_cloud' }]).entries;
    const a = describeHealthChange({ propertyId: '숙소', entries: longEntries, entityId: longId, previous: st('unavailable'), next: st('y'.repeat(255), { changedAgoMs: 0 }) });
    const b = describeHealthChange({ propertyId: '숙소', entries: longEntries, entityId: longId, previous: st('unavailable'), next: st('z'.repeat(255), { changedAgoMs: 0 }) });
    assert.equal(a.data.event, 'reconnected');
    assert.ok(a.sourceRef.length <= 200, String(a.sourceRef.length));
    assert.equal(a.sourceRef, b.sourceRef, '같은 시각·같은 변화는 같은 출처 이름');
    const [daily] = buildDailyRecords({ propertyId: '숙소', entries: longEntries, states: { [longId]: st('on') }, now: NOW });
    assert.ok(daily.sourceRef.length <= 200);
    const parsed = parseDeviceHealthPayload({ property_id: '숙소', run: { kind: 'daily', started_at: at(NOW), source_ref: 'pi:숙소:daily:2026-12-05', device_count: 1 }, results: [], records: [a, daily] }, NOW);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  });

  test('기록 대상은 기기의 본 ID, 같은 변화는 같은 출처 이름(재전송해도 한 줄)', () => {
    const a = change('binary_sensor.fx_smoke_tamper', 'off', 'on');
    assert.equal(a.targetRef, 'binary_sensor.fx_smoke');
    assert.equal(a.sourceRef, change('binary_sensor.fx_smoke_tamper', 'off', 'on').sourceRef);
  });
});

describe('하루 요약', () => {
  test('기기마다 하루 한 줄(KST 날짜가 출처 이름) — 허브·폐기 기기는 빼고 배터리 값·단계를 담는다', () => {
    const records = buildDailyRecords({ propertyId: '숙소', entries, states: STATES, disconnectCounts: { 'light.fx_bulb': 4 }, now: NOW });
    assert.equal(records.length, 5);
    const smoke = records.find(r => r.targetRef === 'binary_sensor.fx_smoke');
    assert.equal(smoke.sourceRef, 'daily:숙소:binary_sensor.fx_smoke:2026-12-05');
    assert.equal(smoke.data.batteryLevel, 57);
    assert.equal(records.find(r => r.targetRef === 'sensor.fx_th_temperature').data.batteryStage, 'middle');
    assert.equal(records.find(r => r.targetRef === 'light.fx_bulb').data.disconnects24h, 4);
  });

  test('마지막 보고는 DM-02와 같은 값 — 기기 항목 중 가장 늦은 보고, 끊김으로 바뀐 시각은 빼서 끊긴 기기는 모름', () => {
    const records = buildDailyRecords({ propertyId: '숙소', entries, states: STATES, now: NOW });
    assert.equal(records.find(r => r.targetRef === 'binary_sensor.fx_door').data.lastReportedAt, at(NOW)); // 본체 2시간 전, 배터리·떼어짐 지금
    assert.equal(records.find(r => r.targetRef === 'binary_sensor.fx_motion').data.lastReportedAt, null);
  });
});

describe('Pi ↔ 서버 형식', () => {
  const payload = (over = {}) => ({
    property_id: '숙소',
    run: { kind: 'hourly', started_at: at(NOW), source_ref: 'pi:숙소:hourly:2026-12-05T07', device_count: 5 },
    results: base('hourly'),
    records: [],
    ...over,
  });

  test('결과 한도는 기기가 많은 숙소도 받는다(배터리 기기 하나에 점검 약 9개) — 기록은 500줄, 실행기가 넘는 것을 다음 실행으로 넘긴다', () => {
    assert.equal(DEVICE_HEALTH_LIMITS.records, 500);
    const many = Array.from({ length: 1500 }, (_, i) => ({ checkId: 'DM-01', targetRef: `light.fx_${i}`, verdict: 'ok', reason: '연결됨', todo: null }));
    assert.equal(parseDeviceHealthPayload(payload({ results: many }), NOW).ok, true);
    assert.equal(parseDeviceHealthPayload(payload({ results: [...many, ...many.map(r => ({ ...r, targetRef: `${r.targetRef}_b` }))] }), NOW).ok, false);
  });

  test('Pi 가 만든 실행은 그대로 통과한다', () => {
    const parsed = parseDeviceHealthPayload(payload(), NOW);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
    assert.equal(parsed.value.results.length, base('hourly').length);
    assert.equal(parsed.value.run.startedAt, at(NOW));
  });

  test('DM-18·DM-23 은 서버만 판정한다 — Pi 가 보내면 거절(멈춘 Pi 가 "정상"을 보내 멈춤 항목을 닫지 못하게)', () => {
    for (const checkId of ['DM-18', 'DM-23']) {
      const results = [{ checkId, targetRef: 'hub:watcher', verdict: 'ok', reason: '정상', todo: null }];
      assert.equal(parseDeviceHealthPayload(payload({ results }), NOW).ok, false, checkId);
    }
  });

  test('시계가 크게 어긋난 실행(7일 전보다 옛날·10분 뒤보다 미래)은 거절', () => {
    for (const started of [NOW - 8 * 24 * H, NOW + 11 * 60_000]) {
      assert.equal(parseDeviceHealthPayload(payload({ run: { ...payload().run, started_at: at(started) } }), NOW).ok, false);
    }
  });

  test('같은 점검·같은 대상이 두 번, 모르는 판정, 긴 글, 큰 기록은 거절', () => {
    const r = base('hourly')[0];
    assert.equal(parseDeviceHealthPayload(payload({ results: [r, r] }), NOW).ok, false);
    assert.equal(parseDeviceHealthPayload(payload({ results: [{ ...r, verdict: 'great' }] }), NOW).ok, false);
    assert.equal(parseDeviceHealthPayload(payload({ results: [{ ...r, reason: 'x'.repeat(301) }] }), NOW).ok, false);
    const big = { targetRef: 'x.y', kind: 'daily', observedAt: at(NOW), sourceRef: 's', data: { blob: 'x'.repeat(5000) } };
    assert.equal(parseDeviceHealthPayload(payload({ records: [big] }), NOW).ok, false);
    assert.equal(parseDeviceHealthPayload(null, NOW).ok, false);
    assert.equal(parseDeviceHealthPayload(payload({ property_id: ' ' }), NOW).ok, false);
  });
});
