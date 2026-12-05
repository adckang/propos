/**
 * s169 — 아침 브리핑 기기 한 줄 (docs/device_maintenance.md 10.4·10.5 ①, TC-DEV-DEVICE-HEALTH-REPORT).
 * 같은 입력이면 같은 문장. 정상이어도 한 줄(안심 줄) — 줄이 없으면 "알림 없음 = 정상"으로 오해하기 때문이다(11.4).
 * 월간 기기 점검 지표는 4단계에서 이 시험에 더한다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_BRIEFING_UNREADABLE, HANDOFF_RULES, deviceBriefingLine, deviceBriefingLines } from '../../src/domain/deviceHandoffDomain.js';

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
