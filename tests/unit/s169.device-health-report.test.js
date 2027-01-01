/**
 * s169 — 아침 브리핑 기기 한 줄 (docs/device_maintenance.md 10.4·10.5 ①, TC-DEV-DEVICE-HEALTH-REPORT).
 * 같은 입력이면 같은 문장. 정상이어도 한 줄(안심 줄) — 줄이 없으면 "알림 없음 = 정상"으로 오해하기 때문이다(11.4).
 * 월간 기기 점검(10.5 ③, 4단계) — 일곱 지표의 경계와 문장도 여기서 본다(아래 "월간 기기 점검" 묶음).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_BRIEFING_UNREADABLE, HANDOFF_RULES, deviceBriefingLine, deviceBriefingLines } from '../../src/domain/deviceHandoffDomain.js';
import {
  MONTHLY_RULES, formatDuration, kstMonthOf, kstMonthRange, monthlyDeviceReport, monthlyReportLines, previousKstMonth,
} from '../../src/domain/deviceMonthlyReportDomain.js';

const H = 3_600_000;
const DAY = 24 * H;
const kst = text => Date.parse(`${text}+09:00`);
const NOW = kst('2026-12-05T08:00:30');
const iso = ms => new Date(ms).toISOString();
const run = (over = {}) => ({ receivedAt: iso(kst('2026-12-05T07:30:12')), deviceCount: 17, unmeasurableCount: 0, ...over });
const item = (over = {}) => ({ checkId: 'DM-04', targetRef: 'binary_sensor.fx_door', targetName: '현관 문 센서', verdict: 'warn', status: 'open',
  reason: '배터리 45% — 안전선 50% 이하', openedAt: iso(NOW - DAY), dueAt: null, ...over });

describe('네 가지 줄', () => {
  test('정상 — 관리 기기 수와 마지막 점검 시각(한국 시각)', () => {
    assert.equal(deviceBriefingLine({ propertyId: 'fx', lastRun: run(), items: [] }, NOW), '🔧 기기 점검 정상 · 관리 기기 17개 · 07:30 점검');
  });
  test('정상이어도 측정 불가가 있으면 그 수를 함께 — 못 본 것이 몇 개인지', () => {
    assert.equal(deviceBriefingLine({ propertyId: 'fx', lastRun: run({ unmeasurableCount: 3 }), items: [] }, NOW),
      '🔧 기기 점검 정상 · 관리 기기 17개 · 07:30 점검 · 측정 불가 3');
  });
  test('할 일 있음 — 조치·정비·오래된 항목 수와 가장 급한 것(기한은 한국 시각)', () => {
    const items = [
      item(),
      item({ checkId: 'DM-09', targetRef: 'binary_sensor.fx_smoke', targetName: '거실 연기감지기', verdict: 'action', reason: '떼어짐 신호 켜짐',
        dueAt: iso(kst('2026-12-07T11:00:00')) }),
      item({ checkId: 'DM-01', targetRef: 'light.fx_bulb', targetName: '거실 전구', reason: '2일째 끊김', openedAt: iso(NOW - 8 * DAY) }),
    ];
    assert.equal(deviceBriefingLine({ propertyId: 'fx', lastRun: run(), items }, NOW),
      '🔧 기기 조치 1 · 정비 2 · 오래된 항목 1 — 가장 급한 것: 거실 연기감지기 떼어짐 신호 켜짐 (기한 12/7 11:00)');
  });
  test('멈춤 — 마지막 점검 기록이 2시간보다 오래되면(DM-18 과 같은 규칙) 할 일 수 대신 멈춤', () => {
    const stale = run({ receivedAt: iso(kst('2026-12-04T22:10:00')) });
    assert.equal(deviceBriefingLine({ propertyId: 'fx', lastRun: stale, items: [item()] }, NOW),
      '🔧 기기 점검이 멈춰 있어요 — 마지막 점검 12/4 22:10 · Pi 전원·집 인터넷 확인');
  });
  test('아직 시작 전 — 점검 기록을 한 번도 받지 않았으면(Pi 반영 전)', () => {
    assert.equal(deviceBriefingLine({ propertyId: 'fx', lastRun: null, items: [] }, NOW),
      '🔧 기기 점검이 아직 시작되지 않았어요 — 점검 기록이 한 번도 오지 않았어요 · Pi에 점검 반영을 확인하세요');
  });
});

describe('경계', () => {
  test('2시간 정각은 아직 정상, 2시간을 넘으면 멈춤', () => {
    assert.match(deviceBriefingLine({ propertyId: 'fx', lastRun: run({ receivedAt: iso(NOW - 2 * H) }), items: [] }, NOW), /점검 정상/);
    assert.match(deviceBriefingLine({ propertyId: 'fx', lastRun: run({ receivedAt: iso(NOW - 2 * H - 1000) }), items: [] }, NOW), /멈춰 있어요/);
  });
  test('오래된 항목은 7일을 넘긴 것 — 정확히 7일은 아니다', () => {
    const at = days => deviceBriefingLine({ propertyId: 'fx', lastRun: run(), items: [item({ openedAt: iso(NOW - days) })] }, NOW);
    assert.doesNotMatch(at(HANDOFF_RULES.STALE_ITEM_DAYS * DAY), /오래된 항목/);
    assert.match(at(HANDOFF_RULES.STALE_ITEM_DAYS * DAY + 1000), /오래된 항목 1/);
  });
  test('운영자가 손댄 항목(조치함·보류)은 세지 않는다 — 남은 게 없으면 정상', () => {
    const items = [item({ status: 'acted' }), item({ status: 'deferred' })];
    assert.match(deviceBriefingLine({ propertyId: 'fx', lastRun: run(), items }, NOW), /^🔧 기기 점검 정상/);
    assert.match(deviceBriefingLine({ propertyId: 'fx', lastRun: run(), items: [item({ status: 'scheduled' })] }, NOW), /^🔧 기기 정비 1/, '예정은 아직 할 일');
  });
  test('점검 기록이 방금 왔으면 남아 있는 감시의 감시(DM-18) 항목은 세지 않는다', () => {
    const items = [item({ checkId: 'DM-18', targetRef: 'hub:watcher', targetName: null, verdict: 'action', reason: '점검이 멈춰 있어요' })];
    assert.match(deviceBriefingLine({ propertyId: 'fx', lastRun: run(), items }, NOW), /^🔧 기기 점검 정상/);
  });
  test('가장 급한 것 — 조치 필요 먼저, 그다음 기한이 이른 것, 기한이 없으면 뒤, 대장에 없는 허브는 허브 이름', () => {
    const items = [
      item({ targetName: 'B', dueAt: null }),
      item({ targetName: 'A', dueAt: iso(kst('2026-12-06T11:00:00')) }),
      item({ checkId: 'DM-13', targetRef: 'hub:pi', targetName: null, reason: '디스크 85%', dueAt: iso(kst('2026-12-05T15:00:00')) }),
    ];
    assert.match(deviceBriefingLine({ propertyId: 'fx', lastRun: run(), items }, NOW), /가장 급한 것: 집 Pi 디스크 85% \(기한 12\/5 15:00\)$/);
  });
});

describe('숙소 여러 곳과 못 읽은 경우', () => {
  test('숙소마다 한 줄 — 둘 이상이면 줄 앞에 숙소 이름', () => {
    const lines = deviceBriefingLines([{ propertyId: 'fx-a', lastRun: run(), items: [] }, { propertyId: 'fx-b', lastRun: null, items: [] }], NOW);
    assert.deepEqual(lines.map(l => l.slice(0, 12)), ['🔧 [fx-a] 기기', '🔧 [fx-b] 기기']);
  });
  test('점검받는 숙소가 없으면 줄이 없다', () => {
    assert.deepEqual(deviceBriefingLines([], NOW), []);
  });
  test('기록을 못 읽었을 때의 줄은 줄을 빼지 않고 못 읽었다고 적는다', () => {
    assert.equal(DEVICE_BRIEFING_UNREADABLE, '🔧 기기 점검 기록을 읽지 못했어요 — 서버 기록을 확인하세요');
  });
  test('같은 입력이면 같은 문장', () => {
    const input = { propertyId: 'fx', lastRun: run(), items: [item(), item({ targetName: '다른 기기', verdict: 'action' })] };
    assert.equal(deviceBriefingLine(input, NOW), deviceBriefingLine(structuredClone(input), NOW));
  });
});

// ── 월간 기기 점검 (10.5 ③) ────────────────────────────────────────────────
describe('월간 기기 점검 — 한국 달력', () => {
  test('달 범위는 한국 1일 0시부터 다음 달 1일 0시 전까지, 지난달·이번 달', () => {
    assert.deepEqual(kstMonthRange('2026-11'), { start: kst('2026-11-01T00:00:00'), end: kst('2026-12-01T00:00:00') });
    assert.deepEqual(kstMonthRange('2026-12').end, kst('2027-01-01T00:00:00'), '연말을 넘는다');
    for (const bad of ['2026-13', '2026-1', '', null, '2026-11-01']) assert.equal(kstMonthRange(bad), null, String(bad));
    assert.equal(kstMonthOf(kst('2026-12-01T00:10:00')), '2026-12', '한국 0시 10분은 새 달');
    assert.equal(previousKstMonth(kst('2026-12-01T00:10:00')), '2026-11');
    assert.equal(previousKstMonth(kst('2026-01-15T12:00:00')), '2025-12');
  });
});

describe('월간 기기 점검 — 일곱 지표', () => {
  const DOOR = 'binary_sensor.fx_door';
  const SMOKE = 'binary_sensor.fx_smoke';
  const BULB = 'light.fx_bulb';
  const MOTION = 'binary_sensor.fx_motion';
  const ENTRIES = [
    { entityId: DOOR, name: '현관 문 센서', grade: 'A', powerType: 'battery', batteryReplacedOn: '2026-10-25', lastBatteryLifeDays: 60 },
    { entityId: SMOKE, name: '거실 연기감지기', grade: 'A', powerType: 'battery', batterySpec: 'CR123A' },
    { entityId: MOTION, name: '현관 움직임 센서', grade: 'A', powerType: 'battery' },
    { entityId: BULB, name: '거실 전구', grade: 'B', powerType: 'mains' },
    { entityId: 'sensor.fx_gateway', name: '게이트웨이', grade: 'HUB', powerType: 'adapter' },
    { entityId: 'sensor.fx_old', name: '옛 센서', grade: 'C', powerType: 'battery', lifecycle: 'retired', batteryReplacedOn: '2026-11-10' },
  ];
  const AFTER = kst('2026-12-05T08:00:00'); // 지난달(11월)을 12월에 본다
  let seq = 0;
  const it = (checkId, targetRef, openedAt, over = {}) => ({ id: `i${++seq}`, checkId, targetRef, status: 'open', openedAt: iso(kst(openedAt)), closedAt: null, actedAt: null, closeCause: null, recurrenceOf: null, ...over });
  const report = (over = {}, now = AFTER) => monthlyDeviceReport({ month: '2026-11', entries: ENTRIES, items: [], runs: [], firstRunAt: null, needTimes: [], ...over }, now);

  test('미리 잡은 비율 — 끊김 가운데 그 전 30일 안에 같은 기기 항목이 있던 것, 허브·지난달 밖 끊김은 세지 않는다', () => {
    const r = report({ items: [
      it('DM-04', DOOR, '2026-11-01T09:00:00'),                       // 배터리 경고 → 11/10 끊김: 미리 잡음
      it('DM-01', DOOR, '2026-11-10T09:00:00'),
      it('DM-04', MOTION, '2026-10-01T09:00:00'),                      // 40일 전 경고는 너무 오래됐다
      it('DM-01', MOTION, '2026-11-11T09:00:00'),
      it('DM-01', 'hub:watcher', '2026-11-12T09:00:00'),               // 허브는 기기 고장으로 세지 않는다
      it('DM-01', SMOKE, '2026-10-31T23:59:00'),                       // 10월 끊김
      it('DM-21', SMOKE, '2026-11-09T09:00:00'), it('DM-01', SMOKE, '2026-11-20T09:00:00'), // 사람 점검은 "미리 잡음"이 아니다
    ] });
    assert.deepEqual(r.earlyCatch, { failures: 3, caught: 1, rate: 33 });
    const lookbackEdge = report({ items: [it('DM-04', DOOR, '2026-10-11T09:00:00'), it('DM-01', DOOR, '2026-11-10T09:00:00')] });
    assert.equal(lookbackEdge.earlyCatch.caught, 1, `정확히 ${MONTHLY_RULES.EARLY_LOOKBACK_DAYS}일 전은 포함`);
    const afterOnly = report({ items: [it('DM-01', DOOR, '2026-11-10T09:00:00'), it('DM-04', DOOR, '2026-11-12T09:00:00')] });
    assert.equal(afterOnly.earlyCatch.caught, 0, '끊김 뒤에 열린 항목은 "미리"가 아니다');
  });

  test('조치까지 걸린 시간 — 확인됨만, 등급별 중앙값(자동 복구·사람 점검 제외)', () => {
    const closed = (checkId, ref, opened, hours, status = 'confirmed', cause = 'battery_replaced') =>
      it(checkId, ref, opened, { status, closedAt: iso(kst(opened) + hours * H), actedAt: iso(kst(opened) + hours * H - H), closeCause: status === 'confirmed' ? cause : null });
    const r = report({ items: [
      closed('DM-04', DOOR, '2026-11-02T09:00:00', 4), closed('DM-01', MOTION, '2026-11-03T09:00:00', 10), closed('DM-01', SMOKE, '2026-11-04T09:00:00', 30),
      closed('DM-01', BULB, '2026-11-05T09:00:00', 0.5, 'confirmed', 'reconnected'),
      closed('DM-12', 'hub:pi', '2026-11-06T09:00:00', 48, 'confirmed', 'power_replaced'),
      closed('DM-01', BULB, '2026-11-07T09:00:00', 2, 'auto_recovered'),
      closed('DM-21', SMOKE, '2026-11-08T09:00:00', 1, 'confirmed', 'unknown'),
      closed('DM-04', DOOR, '2026-10-20T09:00:00', 2),                 // 10월에 닫힘
    ] });
    assert.deepEqual(r.repairTime, { A: { count: 3, medianHours: 10 }, B: { count: 1, medianHours: 0.5 }, HUB: { count: 1, medianHours: 48 } });
    assert.deepEqual(r.causes, {
      counts: { battery_replaced: 3, reconnected: 1, relocated: 0, power_replaced: 1, turned_off_by_person: 0, unknown: 0 },
      confirmed: 5, haRestarted: 0, personFixed: 0, autoRecovered: 1, unknownRate: 0,
    });
  });

  test('화면에서 조치하지 않았는데 돌아온 것 — 누가 고쳤나로 셋(HA가 재시작·사람이 조치·조치자 미상, 13절 14번 ⑥)', () => {
    const back = (opened, recoveredBy) => it('DM-23', 'hub:watcher', opened, { status: 'auto_recovered', closedAt: iso(kst(opened) + H), recoveredBy });
    const r = report({ items: [
      back('2026-11-02T09:00:00', 'ha'), back('2026-11-03T09:00:00', 'ha'), back('2026-11-04T09:00:00', 'person'),
      back('2026-11-05T09:00:00', null), back('2026-11-06T09:00:00', undefined),
      back('2026-10-20T09:00:00', 'ha'),                                 // 10월에 닫힘
    ] });
    assert.deepEqual([r.causes.haRestarted, r.causes.personFixed, r.causes.autoRecovered], [2, 1, 2]);
    assert.equal(monthlyReportLines(r)[2].text, 'HA가 재시작 2 · 사람이 조치 1 · 조치자 미상 2');
  });

  test('재발 기기 — 그 달에 30일 안 재발로 이어진 항목의 기기, 많은 순', () => {
    const r = report({ items: [
      it('DM-01', MOTION, '2026-11-05T09:00:00', { recurrenceOf: 'prev-1' }),
      it('DM-01', MOTION, '2026-11-15T09:00:00', { recurrenceOf: 'prev-2' }),
      it('DM-01', DOOR, '2026-11-20T09:00:00', { recurrenceOf: 'prev-3' }),
      it('DM-01', BULB, '2026-10-20T09:00:00', { recurrenceOf: 'prev-4' }), // 10월
    ] });
    assert.deepEqual(r.recurring.map(x => [x.name, x.count]), [['현관 움직임 센서', 3], ['현관 문 센서', 2]]);
    const mixed = report({ items: [
      it('DM-01', DOOR, '2026-11-05T09:00:00', { recurrenceOf: 'prev-5' }),
      it('DM-04', DOOR, '2026-11-15T09:00:00', { recurrenceOf: 'prev-6' }),
    ] });
    assert.deepEqual(mixed.recurring.map(x => [x.name, x.count]), [['현관 문 센서', 2]], '다른 증상의 재발은 더하지 않는다');
  });

  test('배터리 달력 — 그 달 교체(조치함 원인·대장 교체일), 다음 달 끝까지 교체 예상(예측·지난 수명·이미 낮음)', () => {
    const samples = from => Array.from({ length: 14 }, (_, d) => ({ at: iso(kst('2026-11-17T12:00:00') + d * DAY), value: from - d }));
    const r = report({
      items: [it('DM-04', SMOKE, '2026-11-02T09:00:00', { status: 'confirmed', actedAt: iso(kst('2026-11-03T10:00:00')), closedAt: iso(kst('2026-11-03T11:00:00')), closeCause: 'battery_replaced' })],
      batterySamples: { [MOTION]: samples(40), [SMOKE]: samples(15) },
    });
    assert.deepEqual(r.batteryCalendar.replaced.map(x => [x.name, x.date]), [['거실 연기감지기', '2026-11-03']], '폐기 기기·대장 교체일 10월은 빠진다');
    assert.equal(r.batteryCalendar.horizonEnd, '2026-12-31');
    assert.deepEqual(r.batteryCalendar.upcoming.map(x => [x.name, x.date, x.basis]), [
      ['거실 연기감지기', '2026-11-30', 'monthEnd'], // 이미 20% 이하 — 지난달 마지막 날에 이미 낮았다
      ['현관 움직임 센서', '2026-12-08', 'forecast'], // 하루 1%씩 — 11/30 27% → 약 7일 뒤
      ['현관 문 센서', '2026-12-24', 'life'],        // 10/25 교체 + 지난 수명 60일
    ]);
    assert.match(monthlyReportLines(r).find(l => l.key === 'battery').text, /거실 연기감지기\[CR123A\] 11\/30에 이미 낮음/, '지난달 보고서에 "지금"이라고 쓰지 않는다');
    const thisMonth = report({ batterySamples: { [SMOKE]: samples(15) } }, kst('2026-11-30T20:00:00'));
    assert.deepEqual(thisMonth.batteryCalendar.upcoming.map(x => [x.name, x.date, x.basis]), [['거실 연기감지기', '2026-11-30', 'now'], ['현관 문 센서', '2026-12-24', 'life']]);
    assert.match(monthlyReportLines(thisMonth).find(l => l.key === 'battery').text, /거실 연기감지기\[CR123A\] 지금/);
    const slow = report({ batterySamples: { [MOTION]: samples(90) } }); // 하루 1%씩 — 11/30 77% → 20%는 1월 하순
    assert.equal(slow.batteryCalendar.upcoming.some(x => x.name === '현관 움직임 센서'), false, '다음 달 끝 뒤의 예상은 넣지 않는다');
  });

  test('현장 준비도 — 입실·퇴실 시각에 A급 끊김·떼어짐이 없었던 비율, 점검 기록이 없던 때는 측정 불가', () => {
    const runs = ['2026-11-10T09:10:00', '2026-11-12T13:30:00', '2026-11-14T10:40:00'].map(t => ({ startedAt: iso(kst(t)), checksTotal: 10, unmeasurableCount: 0, excludedCount: 0 }));
    const r = report({
      runs,
      items: [
        it('DM-01', MOTION, '2026-11-12T12:00:00', { status: 'auto_recovered', closedAt: iso(kst('2026-11-12T16:00:00')) }),
        it('DM-01', BULB, '2026-11-14T09:00:00'), // B급 끊김은 현장 준비도에 들어가지 않는다
      ],
      needTimes: ['2026-11-10T11:00:00', '2026-11-12T15:00:00', '2026-11-14T11:00:00', '2026-11-20T11:00:00', '2026-10-30T11:00:00'].map(t => iso(kst(t))),
    });
    // 11/10 정상 · 11/12 움직임 센서 끊김(12:00~16:00) · 11/14 정상(B급 끊김은 안 셈) · 11/20 점검 기록 없음 · 10/30 지난달 밖
    assert.deepEqual(r.readiness, { total: 4, ready: 2, notReady: 1, unmeasured: 1, rate: 67 });
  });

  test('감시 건강 — 첫 실행부터 빠진 시간 칸, 측정 불가 비율(제외 점검은 분모에서 뺀다)', () => {
    const at = t => iso(kst(t));
    const r = report({
      firstRunAt: at('2026-11-30T20:05:00'),
      runs: [
        { startedAt: at('2026-11-30T20:05:00'), checksTotal: 10, unmeasurableCount: 1, excludedCount: 2 },
        { startedAt: at('2026-11-30T21:05:00'), checksTotal: 10, unmeasurableCount: 1, excludedCount: 2 },
        { startedAt: at('2026-11-30T23:05:00'), checksTotal: 10, unmeasurableCount: 2, excludedCount: 2 },
      ],
    });
    assert.deepEqual(r.watch, { started: true, expectedHours: 4, missingHours: 1, unmeasurableRate: 17 });
    assert.deepEqual(report().watch, { started: false, expectedHours: 0, missingHours: 0, unmeasurableRate: null }, 'Pi 반영 전');
  });

  test('이번 달은 지금까지만 센다 — 아직 오지 않은 시간 칸은 누락이 아니다', () => {
    const now = kst('2026-11-10T12:30:00');
    const r = report({ firstRunAt: iso(kst('2026-11-10T10:05:00')), runs: [{ startedAt: iso(kst('2026-11-10T10:05:00')), checksTotal: 1, unmeasurableCount: 0, excludedCount: 0 }],
      needTimes: [iso(kst('2026-11-20T11:00:00'))] }, now);
    assert.deepEqual([r.watch.expectedHours, r.watch.missingHours], [2, 1], '10시·11시 칸만(12시 칸은 진행 중)');
    assert.equal(r.readiness.total, 0, '앞으로의 입실은 세지 않는다');
  });

  test('일곱 줄 문장 — 숫자가 없으면 없다고 말한다', () => {
    assert.deepEqual(monthlyReportLines(report()).map(l => [l.label, l.text]), [
      ['미리 잡은 비율', '고장(끊김) 없음'],
      ['조치까지 걸린 시간', '확인된 조치 없음'],
      ['원인별 건수', '닫힌 항목 없음'],
      ['재발 기기', '없음'],
      ['배터리 달력', '교체 없음 · 12/31까지 교체 예상 현관 문 센서 12/24쯤'],
      ['현장 준비도', '입실·퇴실 없음'],
      ['감시 건강', '점검 시작 전(Pi 반영 전)'],
    ]);
  });

  test('일곱 줄 문장 — 값이 있을 때', () => {
    const r = report({
      items: [
        it('DM-04', DOOR, '2026-11-01T09:00:00'),
        it('DM-01', DOOR, '2026-11-10T09:00:00', { status: 'confirmed', actedAt: iso(kst('2026-11-10T13:00:00')), closedAt: iso(kst('2026-11-10T14:00:00')), closeCause: 'unknown' }),
        it('DM-01', MOTION, '2026-11-11T09:00:00', { recurrenceOf: 'prev', status: 'auto_recovered', closedAt: iso(kst('2026-11-11T10:00:00')) }),
      ],
      firstRunAt: iso(kst('2026-11-30T22:05:00')),
      runs: [{ startedAt: iso(kst('2026-11-30T22:05:00')), checksTotal: 10, unmeasurableCount: 0, excludedCount: 0 }],
      needTimes: [iso(kst('2026-11-30T22:30:00'))],
    });
    assert.deepEqual(monthlyReportLines(r).map(l => l.text), [
      '고장 2건 중 1건을 미리 잡았어요 (50%)',
      'A 5시간(1건)',
      '모름 1 · 미상 100% · 조치자 미상 1',
      '현관 움직임 센서 2회',
      '교체 없음 · 12/31까지 교체 예상 현관 문 센서 12/24쯤',
      '입실·퇴실 1번 중 1번 A급 기기 정상 (100%)',
      '점검 누락 1시간 / 2시간 · 측정 불가 0%', // 22시 칸만 돌았고 23시 칸이 빠졌다
    ]);
  });

  test('시간 표기 — 분·시간·일', () => {
    assert.deepEqual([0.25, 1, 5.55, 24, 60].map(formatDuration), ['15분', '1시간', '5.6시간', '1일', '2.5일']);
  });

  test('같은 입력이면 같은 결과, 달 형식이 틀리면 예외', () => {
    assert.deepEqual(report(), report());
    assert.throws(() => monthlyDeviceReport({ month: '2026-13' }, AFTER));
  });
});
