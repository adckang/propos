// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s170.device-maintenance-screen-sql.test.js
/**
 * s170 — 기기 관리 화면의 값과 누른 일, 실제 SQL (docs/device_maintenance.md 10.2·10.5 ②, TC-DEV-MAINTENANCE-SCREEN-SQL).
 * 실제 deviceMaintenanceOverview·applyOperatorAction·recordDeviceCheckRun 을 연습용 DB 에서 돌린다(기기 제어 없음):
 *   - 화면 값: 안심 줄·정비 목록·기기 목록이 Pi 가 남긴 실행·건강 기록에서 나온다. 운영자는 허브 항목을 보지 못한다.
 *   - 누른 일이 DB 제약을 지키며 저장되고 이력에 한 줄씩 남는다.
 *   - 예정한 항목이 다음 점검에서 정상이면 "자동 복구", 조치함이면 "확인됨", 조치함인데 또 문제면 다시 열림.
 *   - 사람 점검(DM-21)의 조치함은 다음 시험일 계산(lastHumanCheckDates)에 들어간다.
 *   - 월간 기기 점검(10.5 ③): 한 달의 항목·실행·입실 퇴실·배터리 기록에서 일곱 줄. 운영자는 허브 항목을 빼고 계산한다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import {
  applyOperatorAction, deviceMaintenanceOverview, deviceMonthlyReports, lastHumanCheckDates, listDeviceRegistry, recordDeviceCheckRun,
} from '../../server/deviceHealthStore.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property';
const OTHER = 'fixture-other';
const SMOKE = 'binary_sensor.fixture_smoke';
const DOOR = 'binary_sensor.fixture_door';
const BULB = 'light.fixture_bulb';
const GATEWAY = 'sensor.fixture_gateway';
const H = 3_600_000;
const DAY = 24 * H;
const ADMIN = { all: true, propertyIds: null };
const OPERATOR = { all: false, propertyIds: [PROPERTY] };
const kstDate = ms => new Date(ms + 9 * H).toISOString().slice(0, 10);
const r = (checkId, targetRef, verdict, reason, todo = null) => ({ checkId, targetRef, verdict, reason, todo, dueAt: null });

async function setup(t) {
  const f = await createCleaningSqlFixture();
  t.after(() => f.close());
  const base = new Date((await f.pool.query('SELECT NOW() AS now')).rows[0].now).getTime();
  await f.pool.query(`INSERT INTO property_cleaning_config(property_id,name,data_origin) VALUES($1,'Fixture Other','REAL')`, [OTHER]);
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,safety,power_type,connection_path,battery_spec,lifecycle) VALUES
    ($1,$2,'거실 연기감지기','A',true,'battery','tuya_cloud','CR123A','active'),
    ($1,$3,'현관 문 센서','A',false,'battery','tuya_cloud',NULL,'active'),
    ($1,$4,'거실 전구','B',false,'mains','tuya_cloud',NULL,'active'),
    ($1,$5,'게이트웨이','HUB',false,'adapter','pi_local',NULL,'active'),
    ($6,'sensor.fixture_old','옛 센서','C',false,'battery','tuya_cloud',NULL,'retired')`, [PROPERTY, SMOKE, DOOR, BULB, GATEWAY, OTHER]);
  let seq = 0;
  const piRun = (results, { at = base, records = [] } = {}) => recordDeviceCheckRun(f.pool, {
    propertyId: PROPERTY,
    run: { kind: 'hourly', startedAt: new Date(at).toISOString(), sourceRef: `pi:fixture:hourly:${++seq}`, deviceCount: 4 },
    results, records,
  }, { now: new Date(at) });
  const item = async (checkId, targetRef) => (await f.pool.query(
    'SELECT * FROM device_maintenance_items WHERE check_id=$1 AND target_ref=$2 ORDER BY opened_at DESC LIMIT 1', [checkId, targetRef])).rows[0];
  const act = (scope, itemId, action, input, at = base + 10 * 60_000) => applyOperatorAction(f.pool, { itemId, action, input, scope, now: new Date(at) });
  return { f, base, piRun, item, act };
}

const PROBLEMS = [
  r('DM-01', DOOR, 'action', '3시간째 끊김', '기기 전원·배터리·연결을 확인하세요'),
  r('DM-04', SMOKE, 'warn', '배터리 25%', '다음 방문 때 배터리를 교체하세요'),
  r('DM-12', 'hub:pi', 'warn', '저전압 1회', '정품 전원 어댑터인지 확인하세요'),
  r('DM-01', GATEWAY, 'action', '1시간째 끊김', '게이트웨이 전원을 확인하세요'),
  r('DM-02', BULB, 'ok', '정상'),
];

test('화면 값 — 안심 줄·정비 목록(급한 순, 추정 원인)·기기 목록이 Pi 기록에서 나온다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun } = await setup(t);
  await piRun(PROBLEMS, { records: [
    { targetRef: DOOR, kind: 'daily', observedAt: new Date(base - 10 * H).toISOString(), data: { state: 'off', batteryLevel: 4 }, sourceRef: 'pi:fixture:daily:door' },
    { targetRef: DOOR, kind: 'change', observedAt: new Date(base - 3 * H).toISOString(), data: { event: 'disconnected' }, sourceRef: 'pi:fixture:change:door' },
    { targetRef: SMOKE, kind: 'daily', observedAt: new Date(base - 10 * H).toISOString(), data: { state: 'off', batteryLevel: 25, batteryStage: 'replace' }, sourceRef: 'pi:fixture:daily:smoke' },
    { targetRef: BULB, kind: 'daily', observedAt: new Date(base - 15 * DAY).toISOString(), data: { state: 'on' }, sourceRef: 'pi:fixture:daily:bulb-old' }, // 14일보다 오래된 기록은 안 본다
    { targetRef: BULB, kind: 'change', observedAt: new Date(base - 31 * DAY).toISOString(), data: { event: 'disconnected' }, sourceRef: 'pi:fixture:change:bulb-old' },
  ] });
  const [view, ...rest] = await deviceMaintenanceOverview(f.pool, ADMIN, { now: new Date(base + 60_000) });
  assert.deepEqual(rest, [], '폐기 기기만 있는 숙소는 나오지 않는다');
  assert.equal(view.propertyId, PROPERTY);
  assert.equal(view.reassurance.tone, 'ok');
  assert.match(view.reassurance.text, /^마지막 점검 \d{2}:\d{2} · 관리 기기 4개 · 점검 5건 중 1 정상$/);
  assert.deepEqual(view.items.map(i => [i.targetRef, i.checkId]), [[DOOR, 'DM-01'], [GATEWAY, 'DM-01'], [SMOKE, 'DM-04'], ['hub:pi', 'DM-12']]);
  assert.equal(view.items[0].causeLine, '현관 문 센서 3시간째 끊김 — 원인: 배터리 방전 (끊기기 전 배터리 4%) · 할 일: 배터리를 교체하세요');
  assert.equal(view.items[3].targetName, '집 Pi');
  assert.deepEqual(view.counts, { action: 2, warn: 2, acted: 0, deferred: 0 });
  assert.deepEqual(view.devices.map(d => [d.name, d.connection]), [['거실 연기감지기', 'connected'], ['현관 문 센서', 'disconnected'], ['거실 전구', 'unknown']]);
  assert.deepEqual(view.devices[0].battery, { level: 25, stage: 'replace', spec: 'CR123A', tone: 'warn' });
});

test('운영자 — 허브 항목(집 Pi·대장의 허브 기기)은 보이지 않는다, 배정 밖 숙소는 나오지 않는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun } = await setup(t);
  await piRun(PROBLEMS);
  const [view] = await deviceMaintenanceOverview(f.pool, OPERATOR, { now: new Date(base + 60_000) });
  assert.deepEqual(view.items.map(i => i.targetRef), [DOOR, SMOKE]);
  assert.deepEqual(view.counts, { action: 1, warn: 1, acted: 0, deferred: 0 });
  assert.deepEqual(await deviceMaintenanceOverview(f.pool, { all: false, propertyIds: [OTHER] }, { now: new Date(base) }), []);
  assert.deepEqual(await deviceMaintenanceOverview(f.pool, { all: false, propertyIds: [] }, { now: new Date(base) }), []);
  // 허브만 있는 숙소 — 운영자에게는 볼 기기가 없으니 카드도 없다, 관리자에게는 보인다
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,safety,power_type,connection_path,lifecycle) VALUES($1,'sensor.fixture_other_hub','다른 게이트웨이','HUB',false,'adapter','pi_local','active')`, [OTHER]);
  assert.deepEqual(await deviceMaintenanceOverview(f.pool, { all: false, propertyIds: [OTHER] }, { now: new Date(base) }), []);
  assert.deepEqual(await deviceMonthlyReports(f.pool, { all: false, propertyIds: [OTHER] }, { month: '2026-11', now: new Date(base) }), []);
  assert.deepEqual((await deviceMaintenanceOverview(f.pool, ADMIN, { now: new Date(base) })).map(v => v.propertyId).sort(), [OTHER, PROPERTY].sort());
  assert.deepEqual(await deviceMaintenanceOverview(f.pool, null), []);
});

test('예정 → 다음 점검이 정상이면 자동 복구, 조치함 → 정상이면 확인됨(원인은 그대로)', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, item, act } = await setup(t);
  await piRun(PROBLEMS);
  const door = await item('DM-01', DOOR);
  const smoke = await item('DM-04', SMOKE);

  const scheduled = await act(OPERATOR, door.id, 'schedule', { date: kstDate(base + 2 * DAY) });
  assert.equal(scheduled.status, 200);
  assert.equal(scheduled.body.item.status, 'scheduled');
  const acted = await act(OPERATOR, smoke.id, 'act', { cause: 'battery_replaced', note: 'CR123A 교체' });
  assert.equal(acted.status, 200);
  const smokeActed = await item('DM-04', SMOKE);
  assert.deepEqual([smokeActed.status, smokeActed.close_cause, smokeActed.note], ['acted', 'battery_replaced', 'CR123A 교체']);
  assert.deepEqual(smokeActed.history.map(h => [h.event, h.by]), [['opened', undefined], ['acted', 'operator']]);

  await piRun([r('DM-01', DOOR, 'ok', '연결됨'), r('DM-04', SMOKE, 'ok', '배터리 100%')], { at: base + H });
  const doorAfter = await item('DM-01', DOOR);
  const smokeAfter = await item('DM-04', SMOKE);
  assert.equal(doorAfter.status, 'auto_recovered', '예정만 하고 손대지 않았는데 돌아왔다');
  assert.deepEqual([smokeAfter.status, smokeAfter.close_cause], ['confirmed', 'battery_replaced']);
});

test('조치함 · 배터리 교체 → 대장의 교체일·지난 수명이 같은 트랜잭션에 남고 Pi 가 읽는 대장에 보인다(DM-Q9 ②)', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun, item, act } = await setup(t);
  await f.pool.query(`UPDATE device_registry SET battery_replaced_on=$3::date WHERE property_id=$1 AND entity_id=$2`, [PROPERTY, DOOR, kstDate(base - 41 * DAY)]);
  await piRun([...PROBLEMS, r('DM-09', SMOKE, 'action', '떼어짐 신호 켜짐', '다시 붙이세요'), r('DM-01', BULB, 'action', '2시간째 끊김', '벽 스위치를 확인하세요')]);
  const registry = async id => (await listDeviceRegistry(f.pool, PROPERTY)).find(e => e.entityId === id);
  const at = base + 10 * 60_000;

  assert.equal((await act(OPERATOR, (await item('DM-04', SMOKE)).id, 'act', { cause: 'battery_replaced' }, at)).status, 200);
  assert.deepEqual([(await registry(SMOKE)).batteryReplacedOn, (await registry(SMOKE)).lastBatteryLifeDays], [kstDate(at), null], '전 교체일이 없으면 교체일만');
  assert.deepEqual((await item('DM-04', SMOKE)).history.at(-1).registry, { batteryReplacedOn: kstDate(at), lastBatteryLifeDays: null }, '이력에 대장에 남긴 값');

  assert.equal((await act(OPERATOR, (await item('DM-01', DOOR)).id, 'act', { cause: 'battery_replaced' }, at)).status, 200);
  assert.deepEqual([(await registry(DOOR)).batteryReplacedOn, (await registry(DOOR)).lastBatteryLifeDays], [kstDate(at), 41]);

  assert.equal((await act(OPERATOR, (await item('DM-09', SMOKE)).id, 'act', { cause: 'battery_replaced' }, at + 60_000)).status, 200);
  assert.equal((await item('DM-09', SMOKE)).history.at(-1).registry, undefined, '같은 날 같은 기기 두 번째 — 같은 교체');
  assert.equal((await registry(SMOKE)).lastBatteryLifeDays, null);

  assert.equal((await act(ADMIN, (await item('DM-01', BULB)).id, 'act', { cause: 'battery_replaced' }, at)).status, 200);
  assert.deepEqual([(await registry(BULB)).batteryReplacedOn, (await registry(BULB)).lastBatteryLifeDays], [null, null], '전원 기기는 바꾸지 않는다');
});

test('조치함인데 다음 점검에도 같은 문제면 다시 열린다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, item, act } = await setup(t);
  await piRun(PROBLEMS);
  const door = await item('DM-01', DOOR);
  assert.equal((await act(ADMIN, door.id, 'act', { cause: 'reconnected' })).status, 200);
  await piRun([PROBLEMS[0]], { at: base + H });
  const after = await item('DM-01', DOOR);
  assert.equal(after.status, 'open');
  assert.deepEqual(after.history.map(h => h.event), ['opened', 'acted', 'reopened_after_action']);
});

test('보류 — 이유·만료일 저장, 보류에서 다시 보류는 409, 예정으로 풀면 보류 칸이 비워진다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, item, act } = await setup(t);
  await piRun(PROBLEMS);
  const smoke = await item('DM-04', SMOKE);
  const deferred = await act(OPERATOR, smoke.id, 'defer', { reason: '배터리 주문', date: kstDate(base + 3 * DAY) });
  assert.equal(deferred.status, 200);
  let row = await item('DM-04', SMOKE);
  assert.equal(row.defer_reason, '배터리 주문');
  assert.equal(new Date(row.deferred_until).getTime(), Date.parse(`${kstDate(base + 4 * DAY)}T00:00:00+09:00`), '그날이 끝나는 한국 0시');
  assert.equal((await act(OPERATOR, smoke.id, 'defer', { reason: '또', date: kstDate(base + 3 * DAY) })).status, 409);
  assert.equal((await act(OPERATOR, smoke.id, 'schedule', { date: kstDate(base + DAY) })).status, 200);
  row = await item('DM-04', SMOKE);
  assert.deepEqual([row.status, row.deferred_until, row.defer_reason], ['scheduled', null, null]);
  assert.deepEqual(row.history.map(h => h.event), ['opened', 'deferred', 'scheduled']);
});

test('거절 — 배정 밖 숙소·허브 항목(운영자)·없는 항목은 404, 끝난 항목은 409, 아무것도 바꾸지 않는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, piRun, item, act } = await setup(t);
  await piRun(PROBLEMS);
  const door = await item('DM-01', DOOR);
  const pi = await item('DM-12', 'hub:pi');
  const gateway = await item('DM-01', GATEWAY);
  assert.equal((await act({ all: false, propertyIds: [OTHER] }, door.id, 'act', { cause: 'unknown' })).status, 404);
  assert.equal((await act(OPERATOR, pi.id, 'act', { cause: 'unknown' })).status, 404);
  assert.equal((await act(OPERATOR, gateway.id, 'act', { cause: 'unknown' })).status, 404);
  assert.equal((await act(OPERATOR, '00000000-0000-4000-8000-000000000000', 'act', { cause: 'unknown' })).status, 404);
  assert.deepEqual([(await item('DM-01', DOOR)).status, (await item('DM-12', 'hub:pi')).status, (await item('DM-01', GATEWAY)).status], ['open', 'open', 'open']);
  assert.equal((await act(ADMIN, pi.id, 'act', { cause: 'power_replaced' })).status, 200, '관리자는 허브 항목도 남긴다');

  await piRun([r('DM-01', DOOR, 'ok', '연결됨')], { at: base + H });
  const closed = await act(ADMIN, door.id, 'schedule', { date: kstDate(base + DAY) });
  assert.deepEqual([closed.status, closed.body.code], [409, 'ITEM_CLOSED']);
  assert.equal((await item('DM-01', DOOR)).status, 'auto_recovered');
});

test('사람 점검(DM-21) 조치함 — 원인 "모름"으로 남고 다음 시험일 계산에 들어간다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun, item, act } = await setup(t);
  await piRun([r('DM-21', SMOKE, 'warn', '시험 버튼 점검 30일 지남', '시험 버튼을 눌러 경보음을 확인하세요')]);
  const dm21 = await item('DM-21', SMOKE);
  const done = await act(OPERATOR, dm21.id, 'act', { cause: 'battery_replaced' }, base + 5 * 60_000);
  assert.equal(done.status, 200);
  const row = await item('DM-21', SMOKE);
  assert.equal(row.close_cause, 'unknown');
  assert.equal(row.history.at(-1).periodic, true);
  assert.equal((await listDeviceRegistry(f.pool, PROPERTY)).find(e => e.entityId === SMOKE).batteryReplacedOn, null, '원인을 묻지 않는 점검이라 대장 교체일도 바꾸지 않는다');
  const dates = await lastHumanCheckDates(f.pool, PROPERTY);
  assert.equal(dates['DM-21'][SMOKE], kstDate(base + 5 * 60_000));
});

test('월간 기기 점검 — 11월(한국 달력)의 기록으로 일곱 줄, 운영자는 허브 항목을 빼고 센다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f } = await setup(t);
  const at = text => new Date(Date.parse(`${text}+09:00`)).toISOString();
  const insertItem = (checkId, target, opened, over = {}) => f.pool.query(
    `INSERT INTO device_maintenance_items(property_id,target_ref,check_id,status,verdict,reason,opened_at,last_seen_at,closed_at,acted_at,close_cause,recurrence_of)
     VALUES($1,$2,$3,$4,'action','fixture',$5,$5,$6,$7,$8,$9) RETURNING id`,
    [PROPERTY, target, checkId, over.status ?? 'open', at(opened), over.closedAt ? at(over.closedAt) : null,
      over.actedAt ? at(over.actedAt) : null, over.closeCause ?? null, over.recurrenceOf ?? null]);
  await insertItem('DM-04', DOOR, '2026-11-01T09:00:00', { status: 'auto_recovered', closedAt: '2026-11-02T09:00:00' });
  const { rows: [first] } = await insertItem('DM-01', DOOR, '2026-11-10T09:00:00', { status: 'confirmed', actedAt: '2026-11-10T13:00:00', closedAt: '2026-11-10T14:00:00', closeCause: 'battery_replaced' });
  await insertItem('DM-01', DOOR, '2026-11-20T09:00:00', { recurrenceOf: first.id });
  await insertItem('DM-12', 'hub:pi', '2026-11-05T09:00:00', { status: 'confirmed', actedAt: '2026-11-05T19:00:00', closedAt: '2026-11-05T21:00:00', closeCause: 'power_replaced' });
  await f.pool.query(`INSERT INTO device_check_runs(property_id,kind,started_at,checks_total,ok_count,warn_count,action_count,unmeasurable_count,excluded_count,device_count,applied,source_ref)
    VALUES($1,'hourly',$2,10,9,0,0,1,0,4,true,'pi:fixture:monthly:1'), ($1,'hourly',$3,10,10,0,0,0,0,4,true,'pi:fixture:monthly:2')`,
    [PROPERTY, at('2026-11-30T22:05:00'), at('2026-11-30T23:05:00')]);
  await f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,source_system) VALUES($1,'monthly-stay',$2,$3,'ICAL')`,
    [PROPERTY, at('2026-11-30T23:30:00'), at('2026-12-02T11:00:00')]);
  await f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,source_system,status) VALUES($1,'monthly-cancelled',$2,$3,'ICAL','CANCELLED')`,
    [PROPERTY, at('2026-11-30T22:40:00'), at('2026-12-01T10:00:00')]); // 취소된 예약의 입실은 현장 준비도에 세지 않는다

  const now = new Date(at('2026-12-05T08:00:00'));
  const [admin] = await deviceMonthlyReports(f.pool, ADMIN, { month: '2026-11', now });
  assert.equal(admin.propertyId, PROPERTY);
  assert.deepEqual(Object.fromEntries(admin.lines.map(l => [l.key, l.text])), {
    early: '고장 2건 중 2건을 미리 잡았어요 (100%)',
    repair: 'A 5시간(1건) · 허브 12시간(1건)',
    causes: '배터리 교체 1 · 전원·어댑터 교체 1 · 조치자 미상 1',
    recurring: '현관 문 센서 2회',
    battery: '교체 현관 문 센서(11/10) · 12/31까지 교체 예상 없음',
    readiness: '입실·퇴실 1번 중 0번 A급 기기 정상 (0%)',
    watch: '점검 누락 0시간 / 2시간 · 측정 불가 5%',
  });
  const [operator] = await deviceMonthlyReports(f.pool, OPERATOR, { month: '2026-11', now });
  assert.equal(operator.report.repairTime.HUB, undefined, '운영자에게는 허브 항목이 없다');
  assert.equal(operator.report.causes.counts.power_replaced, 0);
  assert.deepEqual(await deviceMonthlyReports(f.pool, { all: false, propertyIds: [OTHER] }, { month: '2026-11', now }), []);
  await assert.rejects(deviceMonthlyReports(f.pool, ADMIN, { month: '2026-13', now }));
});
