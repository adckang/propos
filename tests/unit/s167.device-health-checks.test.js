/**
 * s167 — 기기 건강 점검 DM-01~22 판정 경계값, 측정 불가·제외, 기기 대장 형식 (docs/device_maintenance.md 6·7절).
 * 순수 함수만 — HA·DB·Pi 에 닿지 않는다. 판정 기준은 문서 7절 표와 같아야 한다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VERDICT, checkBackup, checkBatteryForecast, checkBatteryLevel, checkBatterySilence, checkCommandConfirmation, checkConnection,
  checkFlapping, checkFreshness, checkGateway, checkHubAging, checkNaturalTraffic, checkPiPower, checkPiThermalDisk, checkQuarterlyFieldCheck,
  checkRegistryBlanks, checkRegistryDrift, checkSmokeTest, checkTamper, checkWatchdog, checkWatcher, combineVerdicts,
  normalizeDeviceRegistryEntry, parsePiThrottled, registryEntityIds, runDeviceCheck,
} from '../../src/domain/deviceHealthDomain.js';
import { kst } from '../helpers/testTime.js';

const NOW = kst('2026-12-05T07:30');
const ago = ms => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('7.2 연결·보고', () => {
  test('DM-01: A·B급 30분째 끊김이면 조치 필요, 29분은 정상(기준 전) — C급은 24시간', () => {
    const at = (grade, ms) => checkConnection({ grade, state: 'unavailable', offlineSince: ago(ms), now: NOW }).verdict;
    assert.equal(at('A', 29 * MIN), VERDICT.OK);
    assert.equal(at('A', 30 * MIN), VERDICT.ACTION);
    assert.equal(at('B', 30 * MIN), VERDICT.ACTION);
    assert.equal(at('C', 23 * HOUR), VERDICT.OK);
    assert.equal(at('C', 24 * HOUR), VERDICT.ACTION);
  });

  test('DM-01: 연결됨은 정상, 상태 없음·unknown·끊긴 시각 모름은 측정 불가', () => {
    assert.equal(checkConnection({ grade: 'A', state: 'off', now: NOW }).verdict, VERDICT.OK);
    assert.equal(checkConnection({ grade: 'A', state: null, now: NOW }).verdict, VERDICT.UNMEASURABLE);
    assert.equal(checkConnection({ grade: 'A', state: 'unknown', now: NOW }).verdict, VERDICT.UNMEASURABLE);
    assert.equal(checkConnection({ grade: 'A', state: 'unavailable', now: NOW }).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-02: 기대 간격 6시간 — 6시간은 정상, 넘으면 주의, 12시간 넘으면 조치 필요', () => {
    const at = ms => checkFreshness({ lastReportedAt: ago(ms), expectedIntervalHours: 6, now: NOW }).verdict;
    assert.equal(at(6 * HOUR), VERDICT.OK);
    assert.equal(at(6 * HOUR + MIN), VERDICT.WARN);
    assert.equal(at(12 * HOUR), VERDICT.WARN);
    assert.equal(at(12 * HOUR + MIN), VERDICT.ACTION);
    assert.equal(checkFreshness({ lastReportedAt: ago(HOUR), now: NOW }).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-03: 24시간 끊김 2회 정상 · 3회 주의 · 10회 조치 필요', () => {
    assert.equal(checkFlapping({ disconnectCount24h: 2 }).verdict, VERDICT.OK);
    assert.equal(checkFlapping({ disconnectCount24h: 3 }).verdict, VERDICT.WARN);
    assert.equal(checkFlapping({ disconnectCount24h: 9 }).verdict, VERDICT.WARN);
    assert.equal(checkFlapping({ disconnectCount24h: 10 }).verdict, VERDICT.ACTION);
    assert.equal(checkFlapping({}).verdict, VERDICT.UNMEASURABLE);
  });
});

describe('7.3 전원·배터리 — 점검이 배터리 규칙을 그대로 쓴다', () => {
  const days = (values, start) => values.map((value, i) => ({ at: new Date(start.getTime() + i * DAY).toISOString(), value }));

  test('DM-04: 3일 50% → 주의(B1), 단계 "낮음" → 조치 필요(B2)', () => {
    const samples = days([50, 50, 50], kst('2026-12-03T12:00'));
    const r = checkBatteryLevel({ samples, now: kst('2026-12-05T23:00') });
    assert.equal(r.verdict, VERDICT.WARN);
    assert.equal(r.rule, 'B1');
    assert.equal(checkBatteryLevel({ stage: 'low', now: NOW }).rule, 'B2');
  });

  test('DM-05: B3(예측)이 조치 필요면 B5(수명) 주의보다 무겁다 · B3이 측정 불가여도 B5 주의는 남는다', () => {
    const falling = days([74, 72, 70, 68, 66, 64, 62, 60, 58, 56, 54, 52, 50, 48], kst('2026-11-22T12:00'));
    const now = kst('2026-12-05T23:00');
    const both = checkBatteryForecast({ samples: falling, now, replacedOn: '2026-10-01', lastLifeDays: 66 });
    assert.equal(both.verdict, VERDICT.ACTION);
    assert.equal(both.rule, 'B3');
    const lifeOnly = checkBatteryForecast({ samples: [], now, replacedOn: '2026-10-01', lastLifeDays: 66 });
    assert.equal(lifeOnly.verdict, VERDICT.WARN);
    assert.equal(lifeOnly.rule, 'B5');
    assert.equal(checkBatteryForecast({ samples: [], now }).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-08: 배터리 값이 7일째 안 오면 조치 필요(B6)', () => {
    assert.equal(checkBatterySilence({ lastBatteryAt: ago(7 * DAY), now: NOW }).verdict, VERDICT.ACTION);
    assert.equal(checkBatterySilence({ lastBatteryAt: ago(2 * DAY), now: NOW }).verdict, VERDICT.WARN);
    assert.equal(checkBatterySilence({ lastBatteryAt: ago(DAY), now: NOW }).verdict, VERDICT.OK);
  });
});

describe('7.4 설치·동작', () => {
  test('DM-09: 떼어짐 신호 on → 조치 필요, off → 정상, 신호 없음 → 측정 불가', () => {
    assert.equal(checkTamper({ tamper: 'on' }).verdict, VERDICT.ACTION);
    assert.equal(checkTamper({ tamper: true }).verdict, VERDICT.ACTION);
    assert.equal(checkTamper({ tamper: 'off' }).verdict, VERDICT.OK);
    assert.equal(checkTamper({ tamper: 'unavailable' }).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-10: 사람이 다녀갔는데 이 센서만 조용 — 1회 주의, 연속 2회 조치 필요', () => {
    assert.equal(checkNaturalTraffic({ silentVisitStreak: 0 }).verdict, VERDICT.OK);
    assert.equal(checkNaturalTraffic({ silentVisitStreak: 1 }).verdict, VERDICT.WARN);
    assert.equal(checkNaturalTraffic({ silentVisitStreak: 2 }).verdict, VERDICT.ACTION);
    assert.equal(checkNaturalTraffic({}).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-11: 명령 미반영 1회 주의 · 연속 2회 조치 필요 · 상태값 없는 IR 기기는 측정 불가', () => {
    assert.equal(checkCommandConfirmation({ unconfirmedStreak: 1 }).verdict, VERDICT.WARN);
    assert.equal(checkCommandConfirmation({ unconfirmedStreak: 2 }).verdict, VERDICT.ACTION);
    assert.equal(checkCommandConfirmation({ hasState: false, unconfirmedStreak: 5 }).verdict, VERDICT.UNMEASURABLE);
  });
});

describe('7.5 허브·감시', () => {
  test('Pi get_throttled 비트 — 0x1 지금 저전압, 0x10000 부팅 뒤 저전압', () => {
    assert.deepEqual(parsePiThrottled('0x50005'), { underVoltageNow: true, throttledNow: true, underVoltageSinceBoot: true });
    assert.deepEqual(parsePiThrottled('throttled=0x50000'), { underVoltageNow: false, throttledNow: false, underVoltageSinceBoot: true });
    assert.equal(parsePiThrottled('없음'), null);
  });

  test('DM-12: 지금 저전압 조치 필요 · 부팅 뒤 기록만 주의 · 정상 · 못 읽음 측정 불가', () => {
    assert.equal(checkPiPower({ throttled: '0x50005' }).verdict, VERDICT.ACTION);
    assert.equal(checkPiPower({ throttled: '0x50000' }).verdict, VERDICT.WARN);
    assert.equal(checkPiPower({ throttled: '0x0' }).verdict, VERDICT.OK);
    assert.equal(checkPiPower({ underVoltageNow: true }).verdict, VERDICT.ACTION);
    assert.equal(checkPiPower({}).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-13: 70°C 주의 · 디스크 80% 주의 · 90% 조치 필요 — 둘 중 무거운 쪽', () => {
    assert.equal(checkPiThermalDisk({ temperatureC: 69.9, diskUsedPct: 79.9 }).verdict, VERDICT.OK);
    assert.equal(checkPiThermalDisk({ temperatureC: 70, diskUsedPct: 10 }).verdict, VERDICT.WARN);
    assert.equal(checkPiThermalDisk({ temperatureC: 50, diskUsedPct: 80 }).verdict, VERDICT.WARN);
    assert.equal(checkPiThermalDisk({ temperatureC: 75, diskUsedPct: 90 }).verdict, VERDICT.ACTION);
    assert.equal(checkPiThermalDisk({}).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-14: 기준값을 정하기 전에는 측정 불가(5단계) · 추세가 나빠졌다고 주어지면 주의', () => {
    assert.equal(checkHubAging({}).verdict, VERDICT.UNMEASURABLE);
    assert.equal(checkHubAging({ worsening: true }).verdict, VERDICT.WARN);
  });

  test('DM-15·16: 게이트웨이 문제 신호 · HA 백업 7일 초과 주의 · 14일 초과 조치 필요', () => {
    assert.equal(checkGateway({ problem: 'on' }).verdict, VERDICT.ACTION);
    assert.equal(checkGateway({}).verdict, VERDICT.UNMEASURABLE);
    assert.equal(checkBackup({ lastBackupAt: ago(7 * DAY), now: NOW }).verdict, VERDICT.OK);
    assert.equal(checkBackup({ lastBackupAt: ago(7 * DAY + MIN), now: NOW }).verdict, VERDICT.WARN);
    assert.equal(checkBackup({ lastBackupAt: ago(14 * DAY + MIN), now: NOW }).verdict, VERDICT.ACTION);
    assert.equal(checkBackup({ now: NOW }).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-17: HA 연결 끊김 10분 조치 필요(9분은 아직), 상태 저장 실패 조치 필요, 대기 건수 1시간 넘게 증가 주의', () => {
    assert.equal(checkWatcher({ haConnected: false, haDisconnectedSince: ago(9 * MIN), now: NOW }).verdict, VERDICT.OK);
    assert.equal(checkWatcher({ haConnected: false, haDisconnectedSince: ago(10 * MIN), now: NOW }).verdict, VERDICT.ACTION);
    assert.equal(checkWatcher({ haConnected: true, statePersistenceFailed: true, now: NOW }).verdict, VERDICT.ACTION);
    assert.equal(checkWatcher({ haConnected: true, pendingGrowingSince: ago(HOUR + MIN), now: NOW }).verdict, VERDICT.WARN);
    assert.equal(checkWatcher({ haConnected: true, pendingGrowingSince: ago(HOUR), now: NOW }).verdict, VERDICT.OK);
    assert.equal(checkWatcher({ now: NOW }).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-18: 서버가 받은 마지막 점검 기록이 2시간보다 오래면 조치 필요 — 기록이 없어도 조치 필요', () => {
    assert.equal(checkWatchdog({ lastRunReceivedAt: ago(2 * HOUR), now: NOW }).verdict, VERDICT.OK);
    assert.equal(checkWatchdog({ lastRunReceivedAt: ago(2 * HOUR + MIN), now: NOW }).verdict, VERDICT.ACTION);
    assert.equal(checkWatchdog({ lastRunReceivedAt: null, now: NOW }).verdict, VERDICT.ACTION);
  });
});

describe('6절 기기 대장 + 7.6 기준 정보', () => {
  const door = {
    propertyId: '파주201', entityId: 'binary_sensor.door_a', name: '현관 문 센서', role: '입퇴실 감지', grade: 'A', powerType: 'battery',
    batterySpec: '코인 전지 1개', batteryEntityId: 'sensor.door_a_battery', tamperEntityId: 'binary_sensor.door_a_tamper',
    connectionPath: 'tuya_cloud', batteryReplacedOn: '2026-10-25', expectedReportIntervalHours: 6,
  };

  test('대장 한 줄 정규화 — 올바르면 errors 없음, 기본 상태는 사용 중', () => {
    const { entry, errors } = normalizeDeviceRegistryEntry(door);
    assert.deepEqual(errors, []);
    assert.equal(entry.lifecycle, 'active');
    assert.ok(Object.isFrozen(entry));
    assert.deepEqual(registryEntityIds(entry), ['binary_sensor.door_a', 'sensor.door_a_battery', 'binary_sensor.door_a_tamper']);
  });

  test('대장 검사 — 등급·전원·연결 경로·날짜·ID 형식이 틀리면 거절하고 이유를 모두 준다', () => {
    const { entry, errors } = normalizeDeviceRegistryEntry({ ...door, grade: 'D', powerType: 'solar', connectionPath: 'x', entityId: 'Door', batteryReplacedOn: '10/25', expectedReportIntervalHours: 0 });
    assert.equal(entry, null);
    assert.equal(errors.length, 6);
  });

  test('대장 검사 — 안전 기기는 A급이어야 한다', () => {
    assert.ok(normalizeDeviceRegistryEntry({ ...door, grade: 'B', safety: true }).errors.includes('안전 기기는 A급이에요'));
  });

  test('DM-19: 대장에 없는 새 기기는 주의(등록 필요), A급 기기가 HA에서 사라지면 조치 필요', () => {
    const entries = [normalizeDeviceRegistryEntry(door).entry];
    const area = ['binary_sensor.door_a', 'sensor.door_a_battery', 'binary_sensor.door_a_tamper'];
    assert.equal(checkRegistryDrift({ entries, areaEntityIds: area }).verdict, VERDICT.OK);
    const added = checkRegistryDrift({ entries, areaEntityIds: [...area, 'light.new_bulb'] });
    assert.equal(added.verdict, VERDICT.WARN);
    assert.deepEqual(added.unregistered, ['light.new_bulb']);
    assert.equal(checkRegistryDrift({ entries, areaEntityIds: ['sensor.door_a_battery'] }).verdict, VERDICT.ACTION);
    assert.equal(checkRegistryDrift({ entries }).verdict, VERDICT.UNMEASURABLE);
  });

  test('DM-19: 폐기한 기기는 사라져도 경고하지 않는다', () => {
    const retired = normalizeDeviceRegistryEntry({ ...door, lifecycle: 'retired' }).entry;
    assert.equal(checkRegistryDrift({ entries: [retired], areaEntityIds: [] }).verdict, VERDICT.OK);
  });

  test('DM-20: A급 배터리 기기의 배터리 규격·교체일·기대 보고 간격이 비면 주의', () => {
    const full = normalizeDeviceRegistryEntry(door).entry;
    assert.equal(checkRegistryBlanks({ entries: [full] }).verdict, VERDICT.OK);
    const blank = normalizeDeviceRegistryEntry({ ...door, batterySpec: '', batteryReplacedOn: null, expectedReportIntervalHours: null }).entry;
    const r = checkRegistryBlanks({ entries: [blank] });
    assert.equal(r.verdict, VERDICT.WARN);
    assert.deepEqual(r.blanks[0].missing, ['배터리 규격', '교체일', '기대 보고 간격']);
  });

  test('DM-21: 연기감지기 시험 — 30일 주의, 60일 조치 필요, 기록 없음은 지금 할 일(주의)', () => {
    assert.equal(checkSmokeTest({ lastTestedOn: '2026-11-06', now: NOW }).verdict, VERDICT.OK);     // 29일
    assert.equal(checkSmokeTest({ lastTestedOn: '2026-11-05', now: NOW }).verdict, VERDICT.WARN);   // 30일
    assert.equal(checkSmokeTest({ lastTestedOn: '2026-10-06', now: NOW }).verdict, VERDICT.ACTION); // 60일
    assert.equal(checkSmokeTest({ now: NOW }).verdict, VERDICT.WARN);
  });

  test('DM-22: 분기(KST) — 이번 분기에 했으면 정상, 지난 분기면 주의, 그 전이면 조치 필요', () => {
    assert.equal(checkQuarterlyFieldCheck({ lastCheckedOn: '2026-10-01', now: NOW }).verdict, VERDICT.OK);
    assert.equal(checkQuarterlyFieldCheck({ lastCheckedOn: '2026-09-30', now: NOW }).verdict, VERDICT.WARN);
    assert.equal(checkQuarterlyFieldCheck({ lastCheckedOn: '2026-06-30', now: NOW }).verdict, VERDICT.ACTION);
    assert.equal(checkQuarterlyFieldCheck({ lastCheckedOn: '2026-12-31', now: kst('2027-01-01T00:30') }).verdict, VERDICT.WARN);
  });
});

describe('실행 — 제외·할 일·판정 합치기', () => {
  test('정비 중(excludedUntil 이 지금보다 뒤)이면 판정하지 않고 제외 — 끝나면 다시 점검', () => {
    const input = { grade: 'A', state: 'unavailable', offlineSince: ago(2 * HOUR), now: NOW };
    assert.equal(runDeviceCheck('DM-01', { ...input, excludedUntil: new Date(NOW.getTime() + HOUR) }).verdict, VERDICT.EXCLUDED);
    assert.equal(runDeviceCheck('DM-01', { ...input, excludedUntil: ago(MIN) }).verdict, VERDICT.ACTION);
  });

  test('주의·조치 필요에만 그 점검의 할 일 문장이 붙는다', () => {
    assert.equal(runDeviceCheck('DM-09', { tamper: 'on', now: NOW }).todo, '현장에서 부착 상태를 확인하세요');
    assert.equal(runDeviceCheck('DM-09', { tamper: 'off', now: NOW }).todo, null);
    assert.equal(runDeviceCheck('DM-09', { now: NOW }).todo, null);
  });

  test('없는 점검 번호는 바로 실패', () => {
    assert.throws(() => runDeviceCheck('DM-99', {}), /알 수 없는 점검/);
  });

  test('판정 합치기 — 조치 필요 > 주의 > 정상 > 측정 불가', () => {
    assert.equal(combineVerdicts(['ok', 'action', 'warn']), VERDICT.ACTION);
    assert.equal(combineVerdicts(['unmeasurable', 'ok']), VERDICT.OK);
    assert.equal(combineVerdicts(['unmeasurable']), VERDICT.UNMEASURABLE);
    assert.equal(combineVerdicts([]), VERDICT.UNMEASURABLE);
  });
});
