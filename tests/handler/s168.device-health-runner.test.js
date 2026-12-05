/**
 * s168 — Pi 현장 점검 실행기 (docs/device_maintenance.md 11.3절, TC-DEV-HEALTH-RUNNER).
 * 실제 server/deviceHealthRunner.js 를 가짜 HA·가짜 서버(fetch)·임시 폴더·고정 시계로 돌린다.
 * 매시·매일 07:30 칸, 재시작 뒤 놓친 칸, 보내지 못한 실행의 대기열, 형식 오류 거절, 대장 캐시, 상태 변화 기록.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEVICE_HEALTH_POLICY, countDisconnects, createDeviceHealthRunner, dueRun, kstSlots, resolveDeviceHealthUrls, statisticsToSamples,
} from '../../server/deviceHealthRunner.js';

const H = 3_600_000;
const kst = text => Date.parse(`${text}+09:00`);
const EVENT_URL = 'https://propos.example/api/events/write';
const REGISTRY = [
  { propertyId: '숙소', entityId: 'binary_sensor.fx_door', name: '현관 문 센서', grade: 'A', powerType: 'battery', connectionPath: 'tuya_cloud',
    batteryEntityId: 'sensor.fx_door_battery', tamperEntityId: 'binary_sensor.fx_door_tamper' },
  { propertyId: '숙소', entityId: 'light.fx_bulb', name: '거실 전구', grade: 'B', powerType: 'mains', connectionPath: 'tuya_cloud' },
];
const STATE = (state, changedAt) => ({ state, last_changed: changedAt, last_reported: changedAt });

function harness({ registryStatus = 200, postStatus = () => 201, eventApiUrl = EVENT_URL, pending = () => 0, dataDir, registry = REGISTRY } = {}) {
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), 'propos-device-health-'));
  const calls = [];
  const logs = [];
  let nowMs = kst('2026-12-05T07:30:10');
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (url.includes('/device-registry')) {
      if (registryStatus === 'throw') throw new Error('network down');
      return { ok: registryStatus === 200, status: registryStatus, json: async () => ({ entries: registry, humanCheckDates: { 'DM-21': {}, 'DM-22': null } }) };
    }
    const status = postStatus(calls.filter(c => c.url.includes('/device-health')).length);
    if (status === 'throw') throw new Error('network down');
    return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
  };
  const ha = {
    getStates: async ids => Object.fromEntries(ids.map(id => [id, id === 'light.fx_bulb' ? STATE('unavailable', new Date(nowMs - 2 * H).toISOString()) : STATE(id.endsWith('battery') ? '100' : 'off', new Date(nowMs - H).toISOString())])),
    getHistory: async ids => Object.fromEntries(ids.map(id => [id, [{ state: 'off' }, { state: 'unavailable' }, { state: 'off' }]])),
    getStatistics: async ids => Object.fromEntries(ids.map(id => [id, [{ start: kst('2026-12-04T00:00:00'), mean: 100 }]])),
  };
  const runner = createDeviceHealthRunner({
    getPropertyId: () => '숙소',
    getAreaEntityIds: () => ['binary_sensor.fx_door', 'sensor.fx_door_battery', 'binary_sensor.fx_door_tamper', 'light.fx_bulb'],
    getWatcherStatus: () => ({ haConnected: true, haDisconnectedSince: null, statePersistenceFailed: false, eventDeliveryPending: pending() }),
    getReservations: () => [{ checkIn: '2026-12-06T15:00:00+09:00', checkOut: '2026-12-08T11:00:00+09:00' }],
    ha, fetchImpl, eventApiUrl, secret: 'fixture-pi-key', dataDir: dir, diskUsage: async () => 12.5,
    clock: () => nowMs, log: { warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
  });
  return {
    dir, calls, logs, runner,
    set now(v) { nowMs = v; }, get now() { return nowMs; },
    posts: () => calls.filter(c => c.url.includes('/device-health')),
    saved: () => JSON.parse(readFileSync(join(dir, 'device-health-state.json'), 'utf8')),
    cleanup() { runner.stop(); rmSync(dir, { recursive: true, force: true }); },
  };
}

describe('칸과 주소', () => {
  test('이벤트 수신 주소(/api/events/write)와 같은 서버의 기기 점검 주소 — 주소가 없으면 보내지 않는다', () => {
    assert.deepEqual(resolveDeviceHealthUrls(EVENT_URL), {
      healthUrl: 'https://propos.example/api/events/device-health',
      registryUrl: 'https://propos.example/api/events/device-registry',
    });
    assert.equal(resolveDeviceHealthUrls(null), null);
  });

  test('07:29 는 매시, 07:30 부터 그날 첫 실행은 매일(빠른 점검 포함), 같은 칸은 한 번만', () => {
    assert.deepEqual(dueRun(kst('2026-12-05T07:29:59'), {}), { kind: 'hourly', slot: '2026-12-05T07', hourSlot: '2026-12-05T07' });
    assert.equal(dueRun(kst('2026-12-05T07:30:00'), { lastHourlySlot: '2026-12-05T07' }).kind, 'daily');
    assert.equal(dueRun(kst('2026-12-05T07:45:00'), { lastHourlySlot: '2026-12-05T07', lastDailyDay: '2026-12-05' }), null);
    assert.equal(dueRun(kst('2026-12-05T08:00:00'), { lastHourlySlot: '2026-12-05T07', lastDailyDay: '2026-12-05' }).kind, 'hourly');
    assert.equal(dueRun(kst('2026-12-06T00:10:00'), { lastHourlySlot: '2026-12-05T23', lastDailyDay: '2026-12-05' }).kind, 'hourly', '자정 뒤 07:30 전에는 매일 점검을 하지 않는다');
  });

  test('재시작으로 놓친 매일 점검은 07:30 뒤 언제든 그날 한 번 돈다(10:05 재시작)', () => {
    assert.equal(dueRun(kst('2026-12-05T10:05:00'), { lastHourlySlot: '2026-12-04T23', lastDailyDay: '2026-12-04' }).kind, 'daily');
  });

  test('한국 시각 칸은 UTC 날짜와 다르다(UTC 22:30 = 다음날 07:30)', () => {
    const s = kstSlots(Date.parse('2026-12-04T22:30:00Z'));
    assert.deepEqual([s.day, s.hour, s.minuteOfDay], ['2026-12-05', '2026-12-05T07', 450]);
  });

  test('끊김 횟수 — 시작 시점 상태는 세지 않는다, 기록이 없으면 null', () => {
    assert.equal(countDisconnects([{ state: 'unavailable' }, { state: 'on' }, { state: 'unavailable' }, { state: 'unavailable' }, { state: 'off' }, { state: 'unavailable' }]), 2);
    assert.equal(countDisconnects([]), null);
    assert.equal(countDisconnects(undefined), null);
  });

  test('HA 통계 하루 칸 → KST 정오 시각의 값', () => {
    const samples = statisticsToSamples({ 'sensor.x': [{ start: kst('2026-12-04T00:00:00'), mean: 57.4 }, { start: 'bad', mean: 1 }, { start: kst('2026-12-05T00:00:00'), mean: null }] });
    assert.deepEqual(samples['sensor.x'], [{ at: '2026-12-04T03:00:00.000Z', value: 57.4 }]);
  });
});

describe('실행과 보내기', () => {
  test('07:30 첫 실행은 전체 점검 — 대장을 키와 함께 읽고, 결과·하루 요약을 보내고, 대기열을 비운다', async t => {
    const h = harness();
    t.after(() => h.cleanup());
    h.runner.start();
    await h.runner.tick();
    const registryCall = h.calls.find(c => c.url.includes('/device-registry'));
    assert.match(registryCall.url, /property_id=%EC%88%99%EC%86%8C/);
    assert.equal(registryCall.options.headers['x-pi-secret'], 'fixture-pi-key');
    const [post] = h.posts();
    assert.equal(post.options.method, 'POST');
    assert.equal(post.options.headers['x-pi-secret'], 'fixture-pi-key');
    assert.equal(post.body.run.kind, 'daily');
    assert.equal(post.body.run.source_ref, 'pi:숙소:daily:2026-12-05');
    assert.equal(post.body.run.device_count, 2);
    assert.ok(post.body.results.some(r => r.checkId === 'DM-04' && r.targetRef === 'binary_sensor.fx_door' && r.verdict === 'ok'));
    assert.equal(post.body.results.find(r => r.checkId === 'DM-01' && r.targetRef === 'light.fx_bulb').verdict, 'action');
    assert.equal(post.body.results.find(r => r.checkId === 'DM-03' && r.targetRef === 'light.fx_bulb').reason, '24시간에 1번 끊김');
    assert.equal(post.body.results.find(r => r.checkId === 'DM-13').reason, '디스크 12.5%');
    assert.deepEqual(post.body.records.map(r => r.kind), ['daily', 'daily']);
    assert.equal(h.saved().outbox.length, 0);
    assert.equal(h.runner.snapshot().lastRun.kind, 'daily');

    await h.runner.tick();
    assert.equal(h.posts().length, 1, '같은 칸은 다시 돌지 않는다');
    h.now = kst('2026-12-05T08:00:30');
    await h.runner.tick();
    assert.equal(h.posts()[1].body.run.kind, 'hourly');
    assert.ok(!h.posts()[1].body.results.some(r => r.checkId === 'DM-04'), '매시에는 배터리 점검을 하지 않는다');
  });

  test('서버가 응답하지 않으면 대기열에 남고(파일), 재시작 뒤 같은 칸을 다시 돌지 않고 남은 것을 보낸다', async t => {
    let down = true;
    const h = harness({ postStatus: () => (down ? 503 : 201) });
    t.after(() => h.cleanup());
    h.runner.start();
    await h.runner.tick();
    assert.equal(h.saved().outbox.length, 1);
    assert.equal(h.saved().lastDailyDay, '2026-12-05');
    h.runner.stop();

    down = false;
    const restarted = harness({ dataDir: h.dir });
    restarted.now = kst('2026-12-05T07:40:00');
    restarted.runner.start();
    await restarted.runner.tick();
    const posts = restarted.posts();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.run.source_ref, 'pi:숙소:daily:2026-12-05', '남아 있던 그 실행을 보낸다');
    assert.equal(restarted.saved().outbox.length, 0);
    restarted.runner.stop();
  });

  test('네트워크 오류도 대기열에 남긴다', async t => {
    const h = harness({ postStatus: () => 'throw' });
    t.after(() => h.cleanup());
    h.runner.start();
    await h.runner.tick();
    assert.equal(h.saved().outbox.length, 1);
  });

  test('서버가 형식 오류(400·422)로 거절한 실행은 버리고 로그에 남긴다 — 같은 실행을 영원히 다시 보내지 않게', async t => {
    for (const status of [400, 422]) {
      const h = harness({ postStatus: () => status });
      t.after(() => h.cleanup());
      h.runner.start();
      await h.runner.tick();
      assert.equal(h.saved().outbox.length, 0, String(status));
      assert.ok(h.logs.some(l => l.includes('거절')));
    }
  });

  test('한 실행은 기록 500줄까지 — 하루 요약은 모두 싣고, 넘는 변화 기록은 버리지 않고 다음 실행으로 넘긴다', async t => {
    const many = Array.from({ length: 120 }, (_, i) => ({ propertyId: '숙소', entityId: `light.fx_bulk_${i}`, name: `전구 ${i}`, grade: 'C', powerType: 'mains', connectionPath: 'tuya_cloud' }));
    const h = harness({ registry: many });
    t.after(() => h.cleanup());
    const changes = Array.from({ length: 400 }, (_, i) => ({
      targetRef: 'light.fx_bulk_0', kind: 'change', observedAt: new Date(kst('2026-12-05T06:00:00') + i * 1000).toISOString(),
      data: { event: 'disconnected' }, sourceRef: `change:숙소:light.fx_bulk_0:${i}`,
    }));
    writeFileSync(join(h.dir, 'device-health-state.json'), JSON.stringify({ outbox: [], pendingChanges: changes })); // 재시작 전에 쌓인 변화 기록
    h.runner.start();
    await h.runner.tick();
    const [daily] = h.posts();
    assert.equal(daily.body.run.kind, 'daily');
    assert.equal(daily.body.records.length, 500);
    assert.equal(daily.body.records.filter(r => r.kind === 'daily').length, 120, '하루 요약은 모두');
    assert.equal(daily.body.records.find(r => r.kind === 'change').sourceRef, changes[0].sourceRef, '오래된 변화부터');
    assert.equal(h.saved().pendingChanges.length, 20, '못 실은 변화 기록은 파일에 남는다');
    h.now = kst('2026-12-05T08:00:10');
    await h.runner.tick();
    assert.deepEqual(h.posts()[1].body.records.map(r => r.sourceRef), changes.slice(380).map(c => c.sourceRef));
    assert.equal(h.saved().pendingChanges.length, 0);
  });

  test('주소·키가 없으면 아무 데도 보내지 않고 대기열에 이틀치까지만 남긴다', async t => {
    const h = harness({ eventApiUrl: null });
    t.after(() => h.cleanup());
    h.runner.start();
    for (let i = 0; i < DEVICE_HEALTH_POLICY.maxOutbox + 3; i += 1) {
      h.now = kst('2026-12-05T08:00:00') + i * H;
      await h.runner.tick();
    }
    assert.equal(h.calls.length, 0);
    assert.equal(h.saved().outbox.length, DEVICE_HEALTH_POLICY.maxOutbox);
    assert.equal(h.runner.snapshot().configured, false);
  });

  test('서버의 대장을 못 읽으면 남긴 대장으로 점검한다', async t => {
    const h = harness();
    t.after(() => h.cleanup());
    h.runner.start();
    await h.runner.tick();
    h.runner.stop();
    const offline = harness({ dataDir: h.dir, registryStatus: 'throw' });
    offline.now = kst('2026-12-05T09:00:00');
    offline.runner.start();
    await offline.runner.tick();
    const post = offline.posts()[0];
    assert.equal(post.body.run.device_count, 2, '남긴 대장의 기기 2개');
    assert.ok(offline.logs.some(l => l.includes('남긴 대장')));
    offline.runner.stop();
  });

  test('보낼 기록이 1시간 넘게 늘기만 하면 DM-17 주의', async t => {
    let pending = 3;
    const h = harness({ pending: () => pending });
    t.after(() => h.cleanup());
    h.runner.start();
    await h.runner.tick();
    const dm17 = n => h.posts()[n].body.results.find(r => r.checkId === 'DM-17');
    assert.equal(dm17(0).verdict, 'ok');
    pending = 5;
    h.now = kst('2026-12-05T08:30:10');
    await h.runner.tick();
    assert.equal(dm17(1).verdict, 'ok', '1시간째는 아직');
    pending = 6;
    h.now = kst('2026-12-05T09:30:10');
    await h.runner.tick();
    assert.equal(dm17(2).verdict, 'warn');
    pending = 0;
    h.now = kst('2026-12-05T10:30:10');
    await h.runner.tick();
    assert.equal(dm17(3).verdict, 'ok', '다 보내면 다시 정상');
  });
});

describe('상태가 바뀔 때', () => {
  test('대장 기기의 끊김·떼어짐은 다음 실행에 실어 보낸다 — 대장에 없는 기기·문 열림은 남기지 않는다', async t => {
    const h = harness();
    t.after(() => h.cleanup());
    h.runner.start();
    await h.runner.tick(); // 대장을 읽는다
    const changedAt = new Date(kst('2026-12-05T07:50:00')).toISOString();
    h.runner.noteStateChange('light.fx_bulb', { state: 'on' }, { state: 'unavailable', last_changed: changedAt });
    h.runner.noteStateChange('binary_sensor.fx_door_tamper', { state: 'off' }, { state: 'on', last_changed: changedAt });
    h.runner.noteStateChange('binary_sensor.fx_door', { state: 'off' }, { state: 'on', last_changed: changedAt });
    h.runner.noteStateChange('light.someone_else', { state: 'on' }, { state: 'unavailable', last_changed: changedAt });
    assert.equal(h.saved().pendingChanges.length, 2, '재시작해도 잃지 않게 파일에 남긴다');
    h.now = kst('2026-12-05T08:00:10');
    await h.runner.tick();
    const records = h.posts()[1].body.records;
    assert.deepEqual(records.map(r => [r.targetRef, r.data.event]), [['light.fx_bulb', 'disconnected'], ['binary_sensor.fx_door', 'tamper_on']]);
    assert.equal(h.saved().pendingChanges.length, 0);
  });

  test('대장을 아직 못 읽었으면 남기지 않는다', t => {
    const h = harness();
    t.after(() => h.cleanup());
    h.runner.start();
    h.runner.noteStateChange('light.fx_bulb', { state: 'on' }, { state: 'unavailable', last_changed: new Date(h.now).toISOString() });
    assert.equal(h.runner.snapshot().pendingChanges, 0);
  });
});
