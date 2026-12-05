// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s168.device-maintenance-items-sql.test.js
/**
 * s168 — 기기 점검 실행 저장과 정비 항목의 일생, 실제 SQL (docs/device_maintenance.md 10.2·11.3, TC-DEV-MAINTENANCE-ITEMS-SQL).
 * data/migrate-device-maintenance.sql 을 연습용 DB 에 적용하고 server/deviceHealthStore.js 를 그대로 돌린다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { lastHumanCheckDates, listDeviceRegistry, recordDeviceCheckRun } from '../../server/deviceHealthStore.js';
import { parseDeviceHealthPayload } from '../../src/domain/deviceCheckRunDomain.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property';
const DOOR = 'binary_sensor.fixture_door';
const H = 3_600_000;

async function setup(t) {
  const f = await createCleaningSqlFixture();
  t.after(() => f.close());
  const base = new Date((await f.pool.query('SELECT NOW() AS now')).rows[0].now).getTime();
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,power_type,connection_path) VALUES($1,$2,'문 센서','A','battery','tuya_cloud')`, [PROPERTY, DOOR]);
  let seq = 0;
  const run = async (offsetMs, results, { records = [], kind = 'hourly', sourceRef } = {}) => {
    const startedAt = new Date(base + offsetMs).toISOString();
    const parsed = parseDeviceHealthPayload({
      property_id: PROPERTY,
      run: { kind, started_at: startedAt, source_ref: sourceRef ?? `pi:fixture:${kind}:${seq += 1}`, device_count: 1 },
      results, records,
    }, base + offsetMs);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
    return recordDeviceCheckRun(f.pool, parsed.value);
  };
  const items = async () => (await f.pool.query(`SELECT * FROM device_maintenance_items ORDER BY opened_at, created_at`)).rows;
  return { f, base, run, items };
}
const battery = (verdict, reason = `배터리 ${verdict}`) => ({ checkId: 'DM-04', targetRef: DOOR, verdict, reason, todo: verdict === 'ok' ? null : '다음 청소 때 배터리를 교체하세요' });

test('같은 문제는 한 항목 — 열림 → 심해짐 → 자동 복구 → 30일 안 재발은 새 항목이 잇는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, run, items } = await setup(t);
  const first = await run(0, [battery('warn'), { checkId: 'DM-01', targetRef: DOOR, verdict: 'ok', reason: '연결됨', todo: null }], {
    records: [{ targetRef: DOOR, kind: 'change', observedAt: new Date().toISOString(), data: { event: 'tamper_on' }, sourceRef: 'change:1' }],
  });
  assert.equal(first.status, 'stored');
  assert.deepEqual(first.items, { opened: 1, updated: 0, closed: 0 }, '정상 결과는 항목을 만들지 않는다');
  const { rows: [runRow] } = await f.pool.query('SELECT * FROM device_check_runs WHERE id=$1', [first.runId]);
  assert.deepEqual([runRow.checks_total, runRow.ok_count, runRow.warn_count, runRow.applied], [2, 1, 1, true]);
  assert.equal((await f.pool.query('SELECT COUNT(*)::int AS n FROM device_health_records')).rows[0].n, 1);

  const again = await run(H, [battery('action')]);
  assert.deepEqual(again.items, { opened: 0, updated: 1, closed: 0 });
  let [item] = await items();
  assert.equal((await items()).length, 1);
  assert.deepEqual([item.status, item.verdict], ['open', 'action']);
  assert.deepEqual(item.history.map(h => h.event), ['opened', 'escalated']);

  await run(2 * H, [battery('ok')]);
  [item] = await items();
  assert.equal(item.status, 'auto_recovered');
  assert.ok(item.closed_at);

  await run(3 * H, [battery('warn')]);
  const all = await items();
  assert.equal(all.length, 2, '끝난 항목은 다시 열지 않는다');
  assert.equal(all[1].recurrence_of, all[0].id);
  assert.deepEqual(all[1].history.map(h => h.event), ['recurred']);
});

test('조치함 → 다음 점검이 정상이면 확인됨, 아직 문제면 다시 열림 / 보류는 만료 뒤 다시 열림', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, run, items } = await setup(t);
  await run(0, [battery('warn')]);
  const act = async () => f.pool.query(`UPDATE device_maintenance_items SET status='acted', acted_at=$1, close_cause='battery_replaced' WHERE status IN ('open','deferred')`, [new Date(base).toISOString()]);
  await act();
  await run(H, [battery('warn')]);
  let [item] = await items();
  assert.equal(item.status, 'open');
  assert.equal(item.history.at(-1).event, 'reopened_after_action');

  await act();
  await run(2 * H, [battery('ok')]);
  [item] = await items();
  assert.equal(item.status, 'confirmed');

  await run(3 * H, [battery('warn')]);
  await f.pool.query(`UPDATE device_maintenance_items SET status='deferred', deferred_until=$1, defer_reason='다음 주 방문' WHERE status='open'`,
    [new Date(base + 5 * H).toISOString()]);
  await run(4 * H, [battery('warn')]);
  assert.equal((await items()).at(-1).status, 'deferred', '만료 전에는 보류 그대로');
  await run(5 * H, [battery('warn')]);
  item = (await items()).at(-1);
  assert.deepEqual([item.status, item.deferred_until, item.defer_reason], ['open', null, null]);
  assert.equal(item.history.at(-1).event, 'defer_expired');
});

test('재전송은 아무것도 바꾸지 않고, 늦게 도착한 옛 실행은 기록만 남긴다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, run, items } = await setup(t);
  await run(2 * H, [battery('warn')], { sourceRef: 'pi:fixture:hourly:late' });
  const dup = await run(2 * H, [battery('action')], { sourceRef: 'pi:fixture:hourly:late' });
  assert.deepEqual(dup, { status: 'duplicate' });
  assert.equal((await items())[0].verdict, 'warn');

  const stale = await run(H, [battery('ok')]);
  assert.equal(stale.applied, false);
  assert.equal((await items())[0].status, 'open', '옛 실행의 정상으로 닫지 않는다');
  const { rows } = await f.pool.query('SELECT applied FROM device_check_runs ORDER BY started_at');
  assert.deepEqual(rows.map(r => r.applied), [false, true]);
});

test('DB 가 지키는 것 — 진행 중 항목은 하나, 모르는 숙소는 거절, 숙소 이름 변경을 따라감', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, run } = await setup(t);
  await run(0, [battery('warn')]);
  await assert.rejects(f.pool.query(`INSERT INTO device_maintenance_items(property_id,target_ref,check_id,status,verdict,reason,opened_at,last_seen_at)
    VALUES($1,$2,'DM-04','open','warn','중복',NOW(),NOW())`, [PROPERTY, DOOR]), /duplicate key|unique/i);
  await assert.rejects(f.pool.query(`UPDATE device_maintenance_items SET status='acted'`), /check/i, '조치함은 원인이 있어야 한다');
  await assert.rejects(f.pool.query(`UPDATE device_maintenance_items SET status='confirmed'`), /check/i, '끝난 상태는 끝난 시각이 있어야 한다');

  const parsed = parseDeviceHealthPayload({
    property_id: 'no-such-property', run: { kind: 'hourly', started_at: new Date(base).toISOString(), source_ref: 'pi:none', device_count: 0 }, results: [battery('warn')],
  }, base);
  await assert.rejects(recordDeviceCheckRun(f.pool, parsed.value), err => err.code === '23503' || /foreign key/i.test(err.message));
  assert.equal((await f.pool.query(`SELECT COUNT(*)::int AS n FROM device_check_runs WHERE source_ref='pi:none'`)).rows[0].n, 0, '실패한 실행은 흔적이 없다');

  await f.pool.query(`UPDATE property_cleaning_config SET property_id='renamed-property' WHERE property_id=$1`, [PROPERTY]);
  for (const table of ['device_registry', 'device_check_runs', 'device_health_records', 'device_maintenance_items']) {
    const { rows: [r] } = await f.pool.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE property_id='renamed-property'`);
    const { rows: [old] } = await f.pool.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE property_id=$1`, [PROPERTY]);
    assert.equal(old.n, 0, table);
    if (table !== 'device_health_records') assert.ok(r.n >= 1, table);
  }

  // 삭제 방어(D-032): 이력(실행 기록·정비 항목)이 남은 숙소는 지울 수 없다. 설정인 대장만 있는 숙소는 지우면 대장도 같이 지워진다.
  await f.pool.query(`DELETE FROM cleaning_jobs WHERE property_id='renamed-property'`);
  await assert.rejects(f.pool.query(`DELETE FROM property_cleaning_config WHERE property_id='renamed-property'`),
    err => err.code === '23503' || /foreign key/i.test(err.message), '정비 이력이 있으면 숙소 삭제를 막는다');
  await f.pool.query(`INSERT INTO property_cleaning_config(property_id,name,data_origin) VALUES('registry-only','Registry Only','REAL')`);
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,power_type,connection_path) VALUES('registry-only',$1,'문 센서','A','battery','tuya_cloud')`, [DOOR]);
  await f.pool.query(`DELETE FROM property_cleaning_config WHERE property_id='registry-only'`);
  assert.equal((await f.pool.query(`SELECT COUNT(*)::int AS n FROM device_registry WHERE property_id='registry-only'`)).rows[0].n, 0);
});

test('대장에서 뺀 기기(폐기·삭제)의 진행 중 항목은 다음 실행에서 닫힌다 — 허브·대장 항목은 그대로', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, run, items } = await setup(t);
  const BULB = 'light.fixture_bulb';
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,power_type,connection_path) VALUES($1,$2,'전구','B','mains','tuya_cloud')`, [PROPERTY, BULB]);
  const hub = { checkId: 'DM-16', targetRef: 'hub:ha', verdict: 'action', reason: '성공한 자동 백업 기록이 없어요', todo: 'HA 백업을 확인하세요' };
  const blanks = { checkId: 'DM-20', targetRef: 'registry', verdict: 'warn', reason: 'A급 기기 1개에 빈칸이 있어요', todo: '대장의 빈칸을 채우세요' };
  await run(0, [battery('warn'), { checkId: 'DM-01', targetRef: BULB, verdict: 'action', reason: '2시간째 끊김', todo: '기기 전원·배터리·연결을 확인하세요' }, hub, blanks]);
  assert.equal((await items()).length, 4);

  await f.pool.query(`UPDATE device_registry SET lifecycle='retired' WHERE entity_id=$1`, [DOOR]);
  await f.pool.query(`DELETE FROM device_registry WHERE entity_id=$1`, [BULB]);
  const next = await run(3_600_000, [hub]);
  assert.equal(next.items.closed, 2);
  const byTarget = Object.fromEntries((await items()).map(i => [i.target_ref, i]));
  for (const target of [DOOR, BULB]) {
    assert.equal(byTarget[target].status, 'auto_recovered', target);
    assert.ok(byTarget[target].closed_at, target);
    assert.equal(byTarget[target].history.at(-1).event, 'target_removed', target);
  }
  assert.equal(byTarget['hub:ha'].status, 'open');
  assert.equal(byTarget.registry.status, 'open', '대장 점검은 매일 실행만 보내므로 매시 실행에 없다고 닫지 않는다');
});

test('Pi 가 읽는 대장 — 숫자·날짜를 JS 값으로, 사람 점검 날짜는 조치한 날(KST)', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f } = await setup(t);
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,role,grade,safety,power_type,battery_entity_id,tamper_entity_id,
      related_entity_ids,connection_path,battery_replaced_on,expected_report_interval_hours,last_battery_life_days)
    VALUES($1,'binary_sensor.fixture_smoke','연기감지기','화재 감지','A',true,'battery','sensor.fixture_smoke_battery','binary_sensor.fixture_smoke_tamper',
      ARRAY['sensor.fixture_x'],'tuya_cloud','2026-10-25',6.5,66)`, [PROPERTY]);
  await assert.rejects(f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,safety,power_type,connection_path)
    VALUES($1,'light.fixture_b','전구','B',true,'mains','tuya_cloud')`, [PROPERTY]), /check/i, '안전 기기는 A급');
  const entry = (await listDeviceRegistry(f.pool, PROPERTY)).find(e => e.entityId === 'binary_sensor.fixture_smoke');
  assert.equal(entry.expectedReportIntervalHours, 6.5);
  assert.equal(entry.lastBatteryLifeDays, 66);
  assert.equal(entry.batteryReplacedOn, '2026-10-25');
  assert.deepEqual(entry.relatedEntityIds, ['sensor.fixture_x']);
  assert.equal(entry.safety, true);

  await f.pool.query(`INSERT INTO device_maintenance_items(property_id,target_ref,check_id,status,verdict,reason,opened_at,last_seen_at,acted_at,close_cause)
    VALUES($1,'binary_sensor.fixture_smoke','DM-21','acted','warn','시험할 때예요',NOW(),NOW(),'2026-12-04T16:00:00Z','unknown')`, [PROPERTY]);
  const dates = await lastHumanCheckDates(f.pool, PROPERTY);
  assert.deepEqual(dates, { 'DM-21': { 'binary_sensor.fixture_smoke': '2026-12-05' }, 'DM-22': null }, 'UTC 16:00 = KST 다음날 01:00');
});
