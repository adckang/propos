// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s168.device-health-watchdog-sql.test.js
/**
 * s168 — 감시의 감시(DM-18), 실제 SQL (docs/device_maintenance.md 11.4, TC-DEV-HEALTH-WATCHDOG).
 * 서버 아침·저녁 정기 작업이 부르는 runDeviceWatchdog 를 연습용 DB 에서 그대로 돌린다.
 * 기준은 서버가 실행을 "받은" 시각 — Pi 시계가 어긋나도 판정이 틀어지지 않는다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { recordDeviceCheckRun, runDeviceWatchdog, watchedProperties } from '../../server/deviceHealthStore.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property';
const H = 3_600_000;

async function setup(t) {
  const f = await createCleaningSqlFixture();
  t.after(() => f.close());
  const base = new Date((await f.pool.query('SELECT NOW() AS now')).rows[0].now).getTime();
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,power_type,connection_path)
    VALUES($1,'binary_sensor.fixture_door','문 센서','A','battery','tuya_cloud')`, [PROPERTY]);
  const dm18 = async () => (await f.pool.query(`SELECT * FROM device_maintenance_items WHERE check_id='DM-18' ORDER BY opened_at`)).rows;
  const piRun = (startedAtMs, sourceRef) => recordDeviceCheckRun(f.pool, {
    propertyId: PROPERTY,
    run: { kind: 'hourly', startedAt: new Date(startedAtMs).toISOString(), sourceRef, deviceCount: 1 },
    results: [{ checkId: 'DM-01', targetRef: 'binary_sensor.fixture_door', verdict: 'ok', reason: '연결됨', todo: null, dueAt: null }],
    records: [],
  });
  return { f, base, dm18, piRun };
}

test('점검 기록이 한 번도 없으면 조치 필요 — 서버 실행 기록도 남는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, dm18 } = await setup(t);
  const [outcome] = await runDeviceWatchdog(f.pool, { now: new Date(base) });
  assert.deepEqual([outcome.propertyId, outcome.verdict, outcome.lastRunReceivedAt], [PROPERTY, 'action', null]);
  const [item] = await dm18();
  assert.deepEqual([item.target_ref, item.status, item.verdict, item.reason], ['hub:watcher', 'open', 'action', '점검 기록이 한 번도 오지 않았어요']);
  assert.equal(item.todo, 'Pi 전원·집 인터넷을 확인하세요');
  const { rows: [server] } = await f.pool.query(`SELECT * FROM device_check_runs WHERE kind='server'`);
  assert.deepEqual([server.checks_total, server.action_count, server.applied], [1, 1, true]);

  await runDeviceWatchdog(f.pool, { now: new Date(base + 14 * H) });
  assert.equal((await dm18()).length, 1, '다음 정기 작업도 같은 항목 하나');
});

test('Pi 실행이 오면 정상으로 돌아오고(자동 복구), 2시간 넘게 끊기면 다시 조치 필요(재발)', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, dm18, piRun } = await setup(t);
  await runDeviceWatchdog(f.pool, { now: new Date(base) });
  await piRun(base, 'pi:fixture:hourly:1');
  const [ok] = await runDeviceWatchdog(f.pool, { now: new Date(base + 60_000) });
  assert.equal(ok.verdict, 'ok');
  assert.equal((await dm18())[0].status, 'auto_recovered');

  const [late] = await runDeviceWatchdog(f.pool, { now: new Date(base + 2 * H + 120_000) });
  assert.equal(late.verdict, 'action');
  assert.match(late.reason, /점검이 멈춰 있어요/);
  const items = await dm18();
  assert.equal(items.length, 2);
  assert.equal(items[1].recurrence_of, items[0].id);
});

test('Pi 시계가 어긋나도(실행 시각 3일 전) 서버가 방금 받았으면 정상', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, piRun } = await setup(t);
  await piRun(base - 3 * 24 * H, 'pi:fixture:hourly:skewed');
  const [outcome] = await runDeviceWatchdog(f.pool, { now: new Date(base + 60_000) });
  assert.equal(outcome.verdict, 'ok');
});

test('서버 실행 기록(kind server)은 Pi 가 살아 있다는 근거가 아니다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base } = await setup(t);
  await runDeviceWatchdog(f.pool, { now: new Date(base) });
  const [again] = await runDeviceWatchdog(f.pool, { now: new Date(base + 60_000) });
  assert.equal(again.verdict, 'action');
});

test('감시 대상은 대장에 관리 기기가 있는 숙소만 — 폐기·비교용만 있으면 보지 않는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f } = await setup(t);
  assert.deepEqual(await watchedProperties(f.pool), [PROPERTY]);
  await f.pool.query(`UPDATE device_registry SET lifecycle='retired'`);
  assert.deepEqual(await watchedProperties(f.pool), []);
  await f.pool.query(`UPDATE device_registry SET lifecycle='active', grade='REFERENCE'`);
  assert.deepEqual(await watchedProperties(f.pool), []);
});
