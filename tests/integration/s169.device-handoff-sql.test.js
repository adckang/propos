// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s169.device-handoff-sql.test.js
/**
 * s169 — 지금 바로 1회 알림과 브리핑 값, 실제 SQL (docs/device_maintenance.md 10절, TC-DEV-HANDOFF-SQL).
 * 실제 recordDeviceCheckRun·runDeviceWatchdog 를 연습용 DB 에서 돌린다:
 *   - 같은 항목은 한 번만 알린다(항목 이력의 "알림" 표시). 다음 실행·다음 정기 작업은 다시 보내지 않는다.
 *   - 안전 기기 이상은 체류 중이거나 24시간 안에 입실이 있을 때만, 손님이 나중에 생기면 그때 한 번.
 *   - 감시 멈춤은 Pi 반영 전에는 알리지 않고, 멈췄다가 실행이 오면 받은 즉시 닫고 "다시 정상" 한 번.
 *   - 가상 숙소는 알리지 않는다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import {
  deviceBriefingInputs, listPrecheckItems, recordDeviceCheckRun, releaseImmediateAlert, runDeviceWatchdog,
} from '../../server/deviceHealthStore.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property';
const SMOKE = 'binary_sensor.fixture_smoke';
const DOOR = 'binary_sensor.fixture_door';
const BULB = 'light.fixture_bulb';
const H = 3_600_000;

async function setup(t, options = {}) {
  const f = await createCleaningSqlFixture(options);
  t.after(() => f.close());
  const base = new Date((await f.pool.query('SELECT NOW() AS now')).rows[0].now).getTime();
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,safety,power_type,connection_path,tamper_entity_id) VALUES
    ($1,$2,'거실 연기감지기','A',true,'battery','tuya_cloud','binary_sensor.fixture_smoke_tamper'),
    ($1,$3,'현관 문 센서','A',false,'battery','tuya_cloud',NULL),
    ($1,$4,'거실 전구','B',false,'mains','tuya_cloud',NULL)`, [PROPERTY, SMOKE, DOOR, BULB]);
  let seq = 0;
  const piRun = (results, { at = base, receivedAt = at } = {}) => recordDeviceCheckRun(f.pool, {
    propertyId: PROPERTY,
    run: { kind: 'hourly', startedAt: new Date(at).toISOString(), sourceRef: `pi:fixture:hourly:${++seq}`, deviceCount: 3 },
    results, records: [],
  }, { now: new Date(receivedAt) });
  const stay = (checkInMs, checkOutMs, uid = `stay-${++seq}`) => f.pool.query(
    `INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,source_system) VALUES($1,$2,$3,$4,'ICAL')`,
    [PROPERTY, uid, new Date(checkInMs).toISOString(), new Date(checkOutMs).toISOString()]);
  const items = async checkId => (await f.pool.query('SELECT * FROM device_maintenance_items WHERE check_id=$1 ORDER BY opened_at', [checkId])).rows;
  return { f, base, piRun, stay, items };
}

const r = (checkId, targetRef, verdict, reason, todo = null) => ({ checkId, targetRef, verdict, reason, todo, dueAt: null });
const TAMPER = r('DM-09', SMOKE, 'action', '떼어짐 신호 켜짐', '현장에서 부착 상태를 확인하세요');

test('안전 기기 떼어짐 + 손님 체류 중 → 지금 바로 한 번, 다음 실행은 다시 보내지 않는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, stay, items } = await setup(t);
  await stay(base - 10 * H, base + 20 * H);
  const first = await piRun([TAMPER]);
  assert.deepEqual(first.alerts.map(a => [a.kind, a.message]), [['safety',
    '🚨 안전 기기 이상(손님 체류 중) — 거실 연기감지기: 떼어짐 신호 켜짐 · 할 일: 현장에서 부착 상태를 확인하세요']]);
  assert.equal(first.alerts[0].text, `[${PROPERTY}] ${first.alerts[0].message}`);
  const [item] = await items('DM-09');
  assert.deepEqual(item.history.map(h => h.event), ['opened', 'notified'], '알림은 항목 이력에 남는다');

  const second = await piRun([TAMPER], { at: base + H });
  assert.deepEqual(second.alerts, [], '시간 간격으로 반복하지 않는다');
  assert.equal((await items('DM-09'))[0].history.filter(h => h.event === 'notified').length, 1);
});

test('손님이 없으면 지금 알리지 않고, 24시간 안에 입실이 생기면 그때 한 번 — 취소된 예약·24시간 넘은 입실은 아니다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun, stay } = await setup(t);
  assert.deepEqual((await piRun([TAMPER])).alerts, []);
  await stay(base + 30 * H, base + 50 * H);
  await f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,source_system,status)
    VALUES($1,'cancelled',$2,$3,'ICAL','CANCELLED')`, [PROPERTY, new Date(base + 3 * H).toISOString(), new Date(base + 20 * H).toISOString()]);
  assert.deepEqual((await piRun([TAMPER], { at: base + H })).alerts, []);
  await stay(base + 10 * H, base + 25 * H);
  const arriving = await piRun([TAMPER], { at: base + 2 * H });
  assert.equal(arriving.alerts.length, 1);
  assert.match(arriving.alerts[0].message, /^🚨 안전 기기 이상\(입실 \d+\/\d+ \d{2}:\d{2} 예정\)/);
});

test('안전 기기가 아니거나 주의 수준이면 지금 알리지 않는다(정비 목록·사전 점검이 맡는다)', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, stay, items } = await setup(t);
  await stay(base - 10 * H, base + 20 * H);
  const out = await piRun([
    r('DM-01', DOOR, 'action', '3시간째 끊김', '기기 전원·배터리·연결을 확인하세요'),
    r('DM-04', SMOKE, 'warn', '배터리 45%', '다음 방문 때 배터리를 교체하세요'),
  ]);
  assert.deepEqual(out.alerts, []);
  assert.equal((await items('DM-01')).length, 1, '항목은 그대로 열린다');
});

test('가상 숙소는 실제 알림을 보내지 않는다 — 항목은 그대로 남는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, stay, items } = await setup(t, { propertyOrigin: 'SIMULATED' });
  await stay(base - 10 * H, base + 20 * H);
  assert.deepEqual((await piRun([TAMPER])).alerts, []);
  assert.deepEqual((await items('DM-09'))[0].history.map(h => h.event), ['opened']);
});

test('Pi 반영 전의 DM-18 은 알리지 않고, 첫 실행이 오면 받은 즉시 닫힌다 — "다시 정상"도 없다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun, items } = await setup(t);
  const [never] = await runDeviceWatchdog(f.pool, { now: new Date(base) });
  assert.equal(never.verdict, 'action');
  assert.deepEqual(never.alerts, [], '점검 기록이 한 번도 없으면 멈춤이 아니라 시작 전');
  assert.equal((await items('DM-18'))[0].status, 'open');
  const first = await piRun([r('DM-01', DOOR, 'ok', '연결됨')], { receivedAt: base + 60_000 });
  assert.deepEqual(first.alerts, []);
  const [dm18] = await items('DM-18');
  assert.equal(dm18.status, 'auto_recovered', '실행을 받은 것 자체가 DM-18 정상');
  assert.equal(new Date(dm18.closed_at).getTime(), base + 60_000, '받은 시각에 닫는다');
});

test('멈춤 → 정기 작업이 한 번 알리고, 실행이 다시 오면 받은 즉시 "다시 정상" 한 번', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun, items } = await setup(t);
  await piRun([r('DM-01', DOOR, 'ok', '연결됨')]);
  const [stopped] = await runDeviceWatchdog(f.pool, { now: new Date(base + 3 * H) });
  assert.equal(stopped.verdict, 'action');
  assert.deepEqual(stopped.alerts.map(a => a.kind), ['watch_stopped']);
  assert.match(stopped.alerts[0].message, /^🔧 감시 멈춤 — Pi 점검: 마지막 점검 기록 \d+시간 전 — 점검이 멈춰 있어요 · 할 일: Pi 전원·집 인터넷을 확인하세요$/);
  const [again] = await runDeviceWatchdog(f.pool, { now: new Date(base + 14 * H) });
  assert.deepEqual(again.alerts, [], '다음 정기 작업은 다시 보내지 않는다');

  const back = await piRun([r('DM-01', DOOR, 'ok', '연결됨')], { at: base + 15 * H });
  assert.deepEqual(back.alerts.map(a => a.kind), ['watch_recovered']);
  assert.match(back.alerts[0].message, /^✅ 감시 다시 정상 — Pi 점검 \(\d+\/\d+ \d{2}:\d{2}부터 멈춰 있었어요\)$/);
  const [dm18] = await items('DM-18');
  assert.deepEqual([dm18.status, dm18.history.map(h => h.event)], ['auto_recovered', ['opened', 'notified', 'auto_recovered', 'recovery_notified']]);
  assert.deepEqual((await piRun([r('DM-01', DOOR, 'ok', '연결됨')], { at: base + 16 * H })).alerts, [], '"다시 정상"도 한 번');
});

test('정기 작업은 감시 멈춤만 알린다 — 안전 기기 이상은 HA 앱으로도 전하는 Pi 실행 경로가 맡는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun, stay, items } = await setup(t);
  assert.deepEqual((await piRun([TAMPER])).alerts, [], '손님이 없어 아직 알리지 않는다');
  await stay(base + 5 * H, base + 30 * H); // 아침 동기화로 들어온 입실(24시간 안)
  const [morning] = await runDeviceWatchdog(f.pool, { now: new Date(base + H) });
  assert.deepEqual(morning.alerts, [], '정기 작업이 먼저 "알림"을 남기면 HA 앱 알림이 빠진다');
  assert.deepEqual((await items('DM-09'))[0].history.map(h => h.event), ['opened']);
  const next = await piRun([TAMPER], { at: base + H + 60_000 });
  assert.deepEqual(next.alerts.map(a => a.kind), ['safety'], '다음 Pi 실행이 보낸다');
});

test('보내기에 실패해 표시를 되돌리면 다음 점검이 다시 보낸다 — 되돌리기는 그 표시 하나만 지운다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun, items } = await setup(t);
  await piRun([r('DM-01', DOOR, 'ok', '연결됨')]);
  const [stopped] = await runDeviceWatchdog(f.pool, { now: new Date(base + 3 * H) });
  const [alert] = stopped.alerts;
  assert.deepEqual(alert.release, { itemId: (await items('DM-18'))[0].id, event: 'notified', at: new Date(base + 3 * H).toISOString() });
  assert.equal(await releaseImmediateAlert(f.pool, alert), true);
  assert.deepEqual((await items('DM-18'))[0].history.map(h => h.event), ['opened'], '열림 기록은 그대로');
  const [retry] = await runDeviceWatchdog(f.pool, { now: new Date(base + 14 * H) });
  assert.deepEqual(retry.alerts.map(a => a.kind), ['watch_stopped'], '다음 정기 작업이 다시 보낸다');
  assert.equal(await releaseImmediateAlert(f.pool, { kind: 'x' }), false, '표시 정보가 없으면 아무것도 안 한다');
  assert.deepEqual((await items('DM-18'))[0].history.map(h => h.event), ['opened', 'notified']);
});

test('워처가 보낸 감시 멈춤(DM-17 HA 연결 끊김)도 한 번, 돌아오면 "다시 정상" 한 번', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun } = await setup(t);
  const down = r('DM-17', 'hub:watcher', 'action', 'HA 연결 끊김 25분', 'Pi 전원·집 인터넷·HA를 확인하세요');
  assert.deepEqual((await piRun([down])).alerts.map(a => a.kind), ['watch_stopped']);
  assert.deepEqual((await piRun([down], { at: base + H })).alerts, []);
  assert.deepEqual((await piRun([r('DM-17', 'hub:watcher', 'ok', '워처 정상')], { at: base + 2 * H })).alerts.map(a => a.kind), ['watch_recovered']);
});

test('늦게 도착한 옛 실행은 항목을 바꾸지 않으므로 알림도 없다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, stay } = await setup(t);
  await stay(base - 10 * H, base + 20 * H);
  await piRun([r('DM-09', SMOKE, 'ok', '붙어 있음')], { at: base });
  const late = await piRun([TAMPER], { at: base - H });
  assert.deepEqual([late.applied, late.alerts], [false, []]);
});

test('사전 점검에 합류할 항목 — A급 기기의 열림·예정, 사전 점검 길이 있는 점검만', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun } = await setup(t);
  await piRun([
    r('DM-01', DOOR, 'action', '3시간째 끊김', '기기 전원·배터리·연결을 확인하세요'),
    r('DM-01', BULB, 'action', '2일째 끊김', '기기 전원·배터리·연결을 확인하세요'),
    r('DM-03', DOOR, 'warn', '24시간에 4번 끊김', '신호를 확인하세요'),
    TAMPER,
  ]);
  await f.pool.query(`UPDATE device_maintenance_items SET status='deferred', deferred_until=$1, defer_reason='부품 주문'
    WHERE check_id='DM-09'`, [new Date(base + 48 * H).toISOString()]);
  const list = await listPrecheckItems(f.pool, PROPERTY);
  assert.deepEqual(list.map(i => [i.targetRef, i.checkId, i.status]), [[DOOR, 'DM-01', 'open']], 'B급·끊김 반복·보류 제외');
  assert.equal(list[0].todo, '기기 전원·배터리·연결을 확인하세요');
});

test('브리핑 값 — 실제 숙소마다 마지막 Pi 실행과 할 일 항목(대장 이름 포함), 가상 숙소는 빠진다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, piRun } = await setup(t);
  assert.deepEqual(await deviceBriefingInputs(f.pool), [{ propertyId: PROPERTY, lastRun: null, items: [] }]);
  await piRun([r('DM-01', DOOR, 'action', '3시간째 끊김', '기기 전원·배터리·연결을 확인하세요'), r('DM-04', SMOKE, 'unmeasurable', '배터리 값이 없어요')]);
  const [one] = await deviceBriefingInputs(f.pool);
  assert.deepEqual([one.lastRun.deviceCount, one.lastRun.unmeasurableCount], [3, 1]);
  assert.ok(Date.parse(one.lastRun.receivedAt) > 0);
  assert.deepEqual(one.items.map(i => [i.targetName, i.checkId, i.verdict, i.status]), [['현관 문 센서', 'DM-01', 'action', 'open']]);
  await f.pool.query(`UPDATE property_cleaning_config SET data_origin='SIMULATED' WHERE property_id=$1`, [PROPERTY]);
  assert.deepEqual(await deviceBriefingInputs(f.pool), []);
});
