/**
 * s169 — 넘기기의 연결 (docs/device_maintenance.md 10절·13절 9번, TC-DEV-HANDOFF-WIRING).
 * 실제 코드를 가짜 DB·가짜 fetch·임시 폴더로 돌린다(운영 HA·DB·Slack 에 닿지 않는다):
 *   - 기기 점검 수신 경로: 저장이 끝난 뒤 지금 바로 1회 알림을 Slack 으로, 응답에는 Pi 가 HA 앱으로 보낼 제목·본문만.
 *   - 아침 정기 작업: 브리핑에 기기 한 줄(못 읽으면 못 읽었다고), 감시 멈춤 알림을 Slack 으로.
 *   - Pi 실행기: 서버가 돌려준 알림을 HA 앱으로 전달, 대장과 함께 받은 할 일 항목으로 사전 점검 기기 줄.
 *   - 외부 하트비트: 주소가 없으면 꺼짐, HA 에 붙어 있을 때만 내용 없는 접속 한 번, 주소는 로그에 남기지 않는다.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Pool } from 'pg';
import eventsHandler from '../../api/events/[...slug].js';
import { createDeviceHealthRunner } from '../../server/deviceHealthRunner.js';
import { HEARTBEAT_POLICY, createHeartbeat, resolveHeartbeatUrl } from '../../server/heartbeat.js';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';
import { useEnv, useFetch } from '../helpers/sandbox.js';

const SECRET = 'fixture-pi-key';
const WEBHOOK = 'https://hooks.slack.invalid/fixture';
const H = 3_600_000;
const kst = text => Date.parse(`${text}+09:00`);

// ── 기기 점검 수신 경로 ────────────────────────────────────────────────────────
const PAYLOAD = () => ({
  property_id: 'fixture-property',
  run: { kind: 'hourly', started_at: new Date().toISOString(), source_ref: 'pi:fixture:hourly:9', device_count: 1 },
  results: [{ checkId: 'DM-17', targetRef: 'hub:watcher', verdict: 'action', reason: 'HA 연결 끊김 25분', todo: 'Pi 전원·집 인터넷·HA를 확인하세요' }],
  records: [],
});

async function post(body) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: 'POST', url: '/api/events/device-health', query: { slug: ['device-health'] }, headers: { 'x-pi-secret': SECRET },
  });
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
  await eventsHandler(req, res);
  return res;
}

/** 가짜 DB — 실제 숙소, 열린 감시 멈춤 항목 하나. 질의 순서를 기록한다. */
function fakeDb(t) {
  const sql = [];
  const client = {
    async query(text) {
      const flat = text.replace(/\s+/g, ' ').trim();
      sql.push(flat);
      if (flat.includes('INSERT INTO device_check_runs')) return { rows: [{ id: 'run-1', received_at: new Date().toISOString() }] };
      if (flat.includes('SELECT data_origin FROM property_cleaning_config')) return { rows: [{ data_origin: 'REAL' }] };
      if (flat.includes('FOR UPDATE OF i')) {
        return { rows: [{ id: 'item-17', check_id: 'DM-17', target_ref: 'hub:watcher', verdict: 'action', status: 'open', reason: 'HA 연결 끊김 25분',
          todo: 'Pi 전원·집 인터넷·HA를 확인하세요', opened_at: new Date().toISOString(), history: [{ event: 'opened' }], target_name: null, safety: false }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  t.mock.method(Pool.prototype, 'connect', async () => client);
  t.mock.method(Pool.prototype, 'query', async text => client.query(text)); // 트랜잭션 밖 질의(알림 표시 되돌리기)
  t.mock.method(Pool.prototype, 'end', async () => {});
  return sql;
}

describe('기기 점검 수신 경로 — 지금 바로 1회', () => {
  test('저장(COMMIT)이 끝난 뒤 Slack 한 줄, 응답에는 HA 앱용 제목·본문만(Slack 문장·손님 정보 없음)', async t => {
    useEnv(t, { PROPOS_DATA_PROFILE: 'hybrid', PROPOS_PI_SECRET: SECRET, POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none', PROPOS_SLACK_WEBHOOK: WEBHOOK });
    const sql = fakeDb(t);
    const slack = [];
    useFetch(t, async (url, init) => {
      assert.equal(String(url), WEBHOOK, '시험은 바깥 주소에 닿지 않는다');
      slack.push({ body: JSON.parse(init.body), committed: sql.includes('COMMIT') });
      return { ok: true, status: 200 };
    });
    const res = await post(PAYLOAD());
    assert.equal(res.code, 201);
    assert.deepEqual(slack, [{ body: { text: '[fixture-property] 🔧 감시 멈춤 — Pi 점검: HA 연결 끊김 25분 · 할 일: Pi 전원·집 인터넷·HA를 확인하세요' }, committed: true }]);
    assert.deepEqual(res.body.alerts, [{ kind: 'watch_stopped', title: '[PROPOS] fixture-property 기기 감시 멈춤',
      message: '🔧 감시 멈춤 — Pi 점검: HA 연결 끊김 25분 · 할 일: Pi 전원·집 인터넷·HA를 확인하세요', notificationId: 'propos_device_watch_stopped_item-17' }]);
    const marked = sql.findIndex(s => s.includes('UPDATE device_maintenance_items SET history=history ||'));
    assert.ok(marked > 0 && marked < sql.indexOf('COMMIT'), '알림 표시는 같은 트랜잭션 안에서');
  });

  const RELEASE = s => s.startsWith('UPDATE device_maintenance_items SET history = COALESCE((SELECT jsonb_agg');

  test('Slack 이 실패해도 저장·응답은 그대로(201) — 커밋 뒤 "알림" 표시를 지워 다음 점검이 다시 보낸다, 실패는 로그로(출구가 원인, 부른 쪽이 어느 알림인지)', async t => {
    useEnv(t, { PROPOS_DATA_PROFILE: 'hybrid', PROPOS_PI_SECRET: SECRET, POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none', PROPOS_SLACK_WEBHOOK: WEBHOOK });
    const sql = fakeDb(t);
    useFetch(t, async () => { throw new Error('fixture slack down'); });
    const errors = [];
    t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
    const res = await post(PAYLOAD());
    assert.equal(res.code, 201);
    assert.equal(res.body.alerts.length, 1, 'Pi 는 HA 앱으로 보낸다');
    assert.ok(errors.some(e => e.includes('Slack 발송 실패') && e.includes('fixture slack down')), '보내기 실패의 원인은 출구(postSlack)가 남긴다');
    assert.ok(errors.some(e => e.includes('기기 Slack 알림이 전달되지 않음') && e.includes('watch_stopped')));
    const released = sql.findIndex(RELEASE);
    assert.ok(released > sql.indexOf('COMMIT'), '되돌리기는 커밋 뒤, 보내기에 실패했을 때만');
    assert.deepEqual(Object.keys(res.body.alerts[0]).sort(), ['kind', 'message', 'notificationId', 'title'], '되돌리기 표시는 응답에 싣지 않는다');
  });

  test('Slack 이 응답 실패(5xx)여도 같다 — 되돌린다', async t => {
    useEnv(t, { PROPOS_DATA_PROFILE: 'hybrid', PROPOS_PI_SECRET: SECRET, POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none', PROPOS_SLACK_WEBHOOK: WEBHOOK });
    const sql = fakeDb(t);
    useFetch(t, async () => ({ ok: false, status: 503 }));
    t.mock.method(console, 'error', () => {});
    await post(PAYLOAD());
    assert.equal(sql.filter(RELEASE).length, 1);
  });

  test('보냈거나, 웹훅이 없어 보내지 않은 것은 되돌리지 않는다(웹훅이 없을 때 매번 다시 고르지 않게)', async t => {
    useEnv(t, { PROPOS_DATA_PROFILE: 'hybrid', PROPOS_PI_SECRET: SECRET, POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none', PROPOS_SLACK_WEBHOOK: WEBHOOK });
    let sql = fakeDb(t);
    useFetch(t, async () => ({ ok: true, status: 200 }));
    await post(PAYLOAD());
    assert.equal(sql.filter(RELEASE).length, 0, '보냈으면 그대로');
    t.mock.restoreAll();
    useEnv(t, { PROPOS_DATA_PROFILE: 'hybrid', PROPOS_PI_SECRET: SECRET, POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none', PROPOS_SLACK_WEBHOOK: undefined });
    sql = fakeDb(t);
    t.mock.method(console, 'error', () => {});
    const res = await post(PAYLOAD());
    assert.equal(res.body.alerts.length, 1, 'HA 앱 알림은 그대로 간다');
    assert.equal(sql.filter(RELEASE).length, 0, '웹훅이 없으면 되돌리지 않는다');
  });
});

// ── 아침 정기 작업 ────────────────────────────────────────────────────────────
describe('아침 정기 작업 — 브리핑 한 줄과 감시 멈춤 알림', () => {
  let handler;
  before(async () => { ({ default: handler } = await actualCronModule()); });
  after(() => { delete globalThis.__cronHandlerIO; });

  async function morning(t, behavior) {
    t.mock.method(Date, 'now', () => kst('2026-12-05T08:00:30'));
    const fixture = installCronIO({ behavior });
    t.after(() => fixture.restore());
    const res = cronResponse();
    await handler({ method: 'GET', url: '/api/cron/morning', query: {}, headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
    return { fixture, res, slack: fixture.calls.filter(c => c.name === 'postSlack').map(c => c.args[0]) };
  }

  test('브리핑에 기기 한 줄 — 대시보드 링크 바로 앞', async t => {
    const { slack } = await morning(t, { deviceBriefingInputs: async () => [{
      propertyId: 'fixture-property', items: [],
      lastRun: { receivedAt: new Date(kst('2026-12-05T07:30:12')).toISOString(), deviceCount: 17, unmeasurableCount: 0 },
    }] });
    const lines = slack.find(text => text.includes('일일 브리핑')).split('\n');
    assert.equal(lines.at(-2), '🔧 기기 점검 정상 · 관리 기기 17개 · 07:30 점검');
    assert.match(lines.at(-1), /^→ /);
  });

  test('기기 기록을 못 읽으면 줄을 빼지 않고 못 읽었다고 적는다 — 브리핑은 그대로 간다', async t => {
    const { slack, res } = await morning(t, { deviceBriefingInputs: new Error('fixture db down') });
    assert.ok(res.body.ran.includes('daily-plan'));
    assert.ok(slack.find(text => text.includes('일일 브리핑')).includes('🔧 기기 점검 기록을 읽지 못했어요 — 서버 기록을 확인하세요'));
  });

  test('감시의 감시가 고른 알림은 Slack 으로 한 줄씩', async t => {
    const text = '[fixture-property] 🔧 감시 멈춤 — Pi 점검: 마지막 점검 기록 9시간 전 — 점검이 멈춰 있어요 · 할 일: Pi 전원·집 인터넷을 확인하세요';
    const { slack, res } = await morning(t, { runDeviceWatchdog: async () => [{ propertyId: 'fixture-property', verdict: 'action', reason: '멈춤',
      alerts: [{ kind: 'watch_stopped', text, notificationId: 'propos_device_watch_stopped_x' }] }] });
    assert.ok(slack.includes(text));
    assert.ok(res.body.ran.includes('device-watchdog'));
  });

  const FAILING_ALERT = { kind: 'watch_stopped', text: '[fixture-property] 🔧 감시 멈춤', notificationId: 'propos_device_watch_stopped_x',
    release: { itemId: 'item-18', event: 'notified', at: '2026-12-04T23:00:30.000Z' } };
  const failingSlack = {
    runDeviceWatchdog: async () => [{ propertyId: 'fixture-property', verdict: 'action', reason: '멈춤', alerts: [FAILING_ALERT] }],
    postSlack: async text => !text.includes('감시 멈춤'),
  };

  test('Slack 이 실패하면 그 알림의 표시를 되돌린다 — 다음 정기 작업·Pi 실행이 다시 보낸다', async t => {
    t.mock.method(console, 'error', () => {});
    useEnv(t, { PROPOS_SLACK_WEBHOOK: WEBHOOK });
    const { fixture } = await morning(t, failingSlack);
    const released = fixture.calls.filter(c => c.name === 'releaseImmediateAlert');
    assert.equal(released.length, 1);
    assert.equal(released[0].args[1], FAILING_ALERT, '고른 알림 그대로(표시 정보 포함)');
  });

  test('웹훅이 설정돼 있지 않아 보내지 못한 것은 되돌리지 않는다 — 매번 다시 고르지 않게', async t => {
    t.mock.method(console, 'error', () => {});
    useEnv(t, { PROPOS_SLACK_WEBHOOK: undefined });
    const { fixture } = await morning(t, failingSlack);
    assert.equal(fixture.calls.filter(c => c.name === 'releaseImmediateAlert').length, 0);
  });
});

// ── Pi 실행기 ─────────────────────────────────────────────────────────────────
describe('Pi 실행기 — 알림 전달과 사전 점검 기기 줄', () => {
  const REGISTRY = [
    { propertyId: '숙소', entityId: 'binary_sensor.fx_door', name: '현관 문 센서', grade: 'A', powerType: 'battery', connectionPath: 'tuya_cloud',
      batteryEntityId: 'sensor.fx_door_battery', batterySpec: 'CR2032' },
  ];
  const OPEN = [{ checkId: 'DM-01', targetRef: 'binary_sensor.fx_door', verdict: 'action', status: 'open', reason: '3시간째 끊김', todo: '기기 전원·배터리·연결을 확인하세요' }];

  function runnerHarness(t, { alerts = [], notify, batteryState = '7' } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'propos-handoff-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const nowMs = kst('2026-12-05T09:00:10');
    const runner = createDeviceHealthRunner({
      getPropertyId: () => '숙소',
      ha: {
        getStates: async ids => Object.fromEntries(ids.map(id => [id, { state: id.endsWith('battery') ? batteryState : 'off', last_changed: new Date(nowMs - H).toISOString() }])),
        getHistory: async () => ({}), getStatistics: async () => ({}),
      },
      fetchImpl: async url => (String(url).includes('/device-registry')
        ? { ok: true, status: 200, json: async () => ({ entries: REGISTRY, humanCheckDates: {}, openItems: OPEN }) }
        : { ok: true, status: 201, json: async () => ({ status: 'stored', alerts }) }),
      eventApiUrl: 'https://propos.example/api/events/write', secret: SECRET, dataDir: dir, diskUsage: async () => 10,
      clock: () => nowMs, log: { warn() {}, error() {}, log() {} }, notify,
    });
    runner.start(); // 보내기는 켜져 있을 때만 — 매분 칸은 시험 중에 오지 않는다(unref)
    t.after(() => runner.stop());
    return runner;
  }

  test('서버가 돌려준 알림을 HA 앱으로 — 제목·본문·알림 id 만, 형식이 틀린 것은 버린다', async t => {
    const sent = [];
    const runner = runnerHarness(t, {
      alerts: [{ kind: 'safety', title: '[PROPOS] 숙소 안전 기기 이상', message: '🚨 본문', notificationId: 'propos_device_safety_1', text: 'Slack 문장' }, { title: 3 }],
      notify: async alert => { sent.push(alert); },
    });
    await runner.runNow('hourly');
    assert.deepEqual(sent, [{ title: '[PROPOS] 숙소 안전 기기 이상', message: '🚨 본문', notificationId: 'propos_device_safety_1' }]);
  });

  test('HA 앱 전달이 실패해도 보낸 실행은 대기열에서 빠진다(Slack 은 서버가 이미 보냈다)', async t => {
    const runner = runnerHarness(t, { alerts: [{ title: 't', message: 'm' }], notify: async () => { throw new Error('HA down'); } });
    await runner.runNow('hourly');
    assert.equal(runner.snapshot().outboxPending, 0);
  });

  test('대장과 함께 받은 할 일 항목으로 사전 점검 기기 줄 — 끊기기 전에 본 배터리 값이 원인 근거', async t => {
    const runner = runnerHarness(t);
    await runner.runNow('hourly');
    assert.equal(runner.snapshot().precheckItems, 1);
    const lines = runner.precheckLines({ states: { 'binary_sensor.fx_door': { state: 'unavailable', last_changed: new Date().toISOString() } }, haConnected: true });
    assert.deepEqual(lines.map(l => l.line), ['현관 문 센서 3시간째 끊김 — 원인: 배터리 방전 (끊기기 전 배터리 7%) · 할 일: 배터리를 교체하세요(CR2032)']);
    assert.deepEqual(runner.precheckLines({ states: { 'binary_sensor.fx_door': { state: 'off' } } }), [], '이미 돌아왔으면 뺀다');
  });

  test('대장을 아직 못 받았으면 사전 점검 기기 줄은 비어 있다', async t => {
    const runner = runnerHarness(t);
    assert.deepEqual(runner.precheckLines({ states: {} }), []);
  });
});

// ── 외부 하트비트 ─────────────────────────────────────────────────────────────
describe('외부 하트비트(13절 9번)', () => {
  const URL_WITH_TOKEN = 'https://hc.example.invalid/ping/fixture-secret-token';

  test('주소가 없거나 https 가 아니면 꺼진다', () => {
    assert.equal(resolveHeartbeatUrl({}), null);
    assert.equal(resolveHeartbeatUrl({ PROPOS_HEARTBEAT_URL: '  ' }), null);
    assert.equal(resolveHeartbeatUrl({ PROPOS_HEARTBEAT_URL: 'http://hc.example.invalid/ping/x' }), null);
    assert.equal(resolveHeartbeatUrl({ PROPOS_HEARTBEAT_URL: 'not a url' }), null);
    assert.equal(resolveHeartbeatUrl({ PROPOS_HEARTBEAT_URL: ` ${URL_WITH_TOKEN} ` }), URL_WITH_TOKEN);
    assert.equal(createHeartbeat({ url: null }).enabled, false);
  });

  test('값이 있는데 쓸 수 없으면 경고 한 줄(주소는 찍지 않는다) — 켜 둔 줄 알고 믿지 않게, 비어 있으면 조용히 꺼진다', () => {
    const logs = [];
    const log = { warn: (...a) => logs.push(a.join(' ')) };
    assert.equal(resolveHeartbeatUrl({ PROPOS_HEARTBEAT_URL: 'http://hc.example.invalid/ping/fixture-secret-token' }, log), null);
    assert.equal(resolveHeartbeatUrl({ PROPOS_HEARTBEAT_URL: 'fixture-secret-token' }, log), null);
    assert.equal(logs.length, 2);
    assert.ok(logs.every(line => line.includes('PROPOS_HEARTBEAT_URL') && !line.includes('fixture-secret-token') && !line.includes('hc.example')));
    resolveHeartbeatUrl({}, log);
    resolveHeartbeatUrl({ PROPOS_HEARTBEAT_URL: URL_WITH_TOKEN }, log);
    assert.equal(logs.length, 2);
  });

  test('start 는 5분 간격만 건다 — 첫 신호는 워처가 HA 에 붙는 순간(워처 쪽은 s142)', t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const calls = [];
    const hb = createHeartbeat({ url: URL_WITH_TOKEN, fetchImpl: async () => { calls.push(1); return { ok: true, status: 200 }; }, log: { warn() {}, log() {} } });
    hb.start();
    assert.equal(calls.length, 0, '붙기 전에 보내면 늘 "안 붙어 있음"으로 건너뛴다');
    t.mock.timers.tick(HEARTBEAT_POLICY.intervalMs);
    assert.equal(calls.length, 1);
    t.mock.timers.tick(HEARTBEAT_POLICY.intervalMs);
    assert.equal(calls.length, 2);
    hb.stop();
    t.mock.timers.tick(HEARTBEAT_POLICY.intervalMs);
    assert.equal(calls.length, 2);
  });

  test('5분마다, 내용 없는 GET 한 번', async () => {
    assert.equal(HEARTBEAT_POLICY.intervalMs, 5 * 60_000);
    const calls = [];
    const hb = createHeartbeat({ url: URL_WITH_TOKEN, fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; }, log: { warn() {}, log() {} } });
    assert.deepEqual(await hb.beat(), { sent: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, URL_WITH_TOKEN);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.body, undefined, '보내는 데이터가 없다');
  });

  test('워처가 HA 에 붙어 있지 않으면 보내지 않는다 — 끊긴 동안 로그 한 번', async () => {
    const calls = [];
    const logs = [];
    let healthy = false;
    const hb = createHeartbeat({ url: URL_WITH_TOKEN, isHealthy: () => healthy,
      fetchImpl: async () => { calls.push(1); return { ok: true, status: 200 }; }, log: { warn: (...a) => logs.push(a.join(' ')), log: (...a) => logs.push(a.join(' ')) } });
    assert.deepEqual(await hb.beat(), { sent: false, reason: 'unhealthy' });
    await hb.beat();
    assert.equal(calls.length, 0);
    assert.equal(logs.length, 1);
    healthy = true;
    assert.deepEqual(await hb.beat(), { sent: true });
    assert.equal(logs.length, 2, '다시 붙으면 한 번');
  });

  test('보내기 실패는 끊긴 동안 로그 한 번 — 주소(비밀 토큰)는 로그에 남기지 않는다', async () => {
    const logs = [];
    let fail = true;
    const hb = createHeartbeat({ url: URL_WITH_TOKEN,
      fetchImpl: async () => { if (fail) throw new Error('fixture offline'); return { ok: true, status: 200 }; },
      log: { warn: (...a) => logs.push(a.join(' ')), log: (...a) => logs.push(a.join(' ')) } });
    await hb.beat();
    await hb.beat();
    assert.deepEqual(await hb.beat(), { sent: false, reason: 'failed' });
    fail = false;
    await hb.beat();
    assert.equal(logs.length, 2);
    assert.ok(logs.every(line => !line.includes('fixture-secret-token') && !line.includes('hc.example')));
  });

  test('응답이 2xx 가 아니면 실패로 본다', async () => {
    const hb = createHeartbeat({ url: URL_WITH_TOKEN, fetchImpl: async () => ({ ok: false, status: 404 }), log: { warn() {}, log() {} } });
    assert.deepEqual(await hb.beat(), { sent: false, reason: 'failed' });
  });
});
