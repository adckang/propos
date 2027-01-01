/**
 * s200 — 층별 살아 있음 GET /api/events/health?key=… (기기 DM-Q4, 2026-12-29 사용자 결정 "UptimeRobot · 주소에 비밀값"
 * — docs/device_maintenance.md 13절 12번).
 *
 * 사용자 상황: "층마다 살아 있는지 위에서부터 거의 실시간으로, 문제가 있으면 안쪽으로 내려가며, 아주 단순하게."
 * 무료 외부 감시 서비스(UptimeRobot, 5분)가 주소 하나를 묻는다. 서버가 답하면 1층(웹)이 산 것이고, 서버가 워처에 물어
 * 2층 집 가는 길(530) → 3층 워처(502·504·거절) → 4층 HA → 5층 기기 점검(워처가 이미 한 결과) 순으로 처음 끊긴 층을 답한다.
 * 1~4층 중 하나라도 끊기면 503 + PROPOS_DOWN(감시 서비스가 메일·앱으로 알린다). 결과가 바뀔 때만 DM-23 기록·Slack —
 * 지난 결과는 KV 에 하나(주소는 해시로만), 같으면 DB 를 읽지도 쓰지도 않는다(Neon 무료 계산 시간).
 * 실제 api/events 를 가짜 DB·가짜 KV·가짜 fetch 로 돌린다(운영 DB·KV·Pi·Slack 에 닿지 않는다).
 * 데이터 흐름: 감시 서비스 → (비밀값) → 서버 → (Pi 공유키) → 워처 상태 → 층 다섯 → (바뀌면) DM-23·Slack.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import eventsHandler from '../../api/events/[...slug].js';
import {
  LIVENESS_LAYERS, _setLivenessKvForTest, checkWatchersNow, kvLivenessGate, livenessAnswer, livenessLayers, livenessReport,
} from '../../server/watcherLiveness.js';
import { _setServerErrorKvForTest } from '../../server/observability/serverErrorLedger.js';
import { useEnv, useFetch } from '../helpers/sandbox.js';

const KEY = 'fixture-health-key';
const PI_SECRET = 'fixture-pi-key';
const WATCHER = 'https://watcher.invalid';
const SLACK = 'https://hooks.slack.invalid/fixture';
const NAMES = LIVENESS_LAYERS.map(layer => layer.name);
const HOME = '집 가는 길(Pi 전원·집 인터넷·터널)';
const minutesAgo = n => new Date(Date.now() - n * 60_000).toISOString();
const healthy = (over = {}) => ({ wsConnected: true, deviceHealth: { lastRun: { at: minutesAgo(10), counts: { ok: 20 } } }, ...over });
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function env(t, overrides = {}) {
  useEnv(t, {
    PROPOS_DATA_PROFILE: 'hybrid', POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none',
    PROPOS_HEALTH_KEY: KEY, PROPOS_PI_SECRET: PI_SECRET, PROPOS_SLACK_WEBHOOK: SLACK,
    PROPOS_WATCHER_URL: WATCHER, PROPOS_WATCHER_URLS: undefined, PROPOS_BASE_URL: 'https://propos.invalid', ...overrides,
  });
}

/** 가짜 KV — 지난 결과 하나. null 을 주면 KV 가 없는 것(답만 한다) */
function fakeKv(t, { failGet = false } = {}) {
  const store = new Map();
  const kv = {
    store,
    async get(key) { if (failGet) throw new Error('kv down'); return store.get(key) ?? null; },
    async set(key, value, opts) { store.set(key, { value, opts }); },
  };
  const wrapped = { ...kv, get: async key => (failGet ? kv.get(key) : store.get(key)?.value ?? null) };
  _setLivenessKvForTest(wrapped);
  t.after(() => _setLivenessKvForTest(undefined));
  return store;
}

async function get({ key = KEY, viaUrlOnly = false, method = 'GET', headers = {} } = {}) {
  const qs = key == null ? '' : `?key=${encodeURIComponent(key)}`;
  const req = {
    method, url: `/api/events/health${qs}`, headers,
    query: viaUrlOnly || key == null ? { slug: ['health'] } : { slug: ['health'], key },
  };
  const res = {
    headers: {},
    status(code) { this.code = code; return this; }, json(value) { this.body = value; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; }, end() {},
  };
  await eventsHandler(req, res);
  return res;
}

/** 가짜 DB — 실제 숙소 하나(Pi 기록 있음, 점검 실행 기록 없음). DM-23 항목을 열고 알림 표시를 붙였다 떼는 것만 흉내 낸다 */
function fakeDb(t, { connectFails = () => false, recordsFail = () => false } = {}) {
  const sql = [];
  let item = null;
  const run = async text => {
    const flat = text.replace(/\s+/g, ' ').trim();
    sql.push(flat);
    if (flat.includes('FROM events') && flat.includes('MAX(server_time)')) {
      if (recordsFail()) throw new Error('fixture db down');
      return { rows: [{ property_id: 'fixture-property', last_at: '2026-12-20T06:00:04Z' }] };
    }
    if (flat.includes('FROM property_reservations')) return { rows: [] };
    if (flat.startsWith('SELECT id, opened_at FROM device_maintenance_items') && flat.includes("check_id='DM-23'")) return { rows: item ? [{ id: item.id, opened_at: item.openedAt }] : [] };
    if (flat.startsWith('SELECT id, target_ref, check_id, status, verdict')) {
      return { rows: item ? [{ id: item.id, target_ref: 'hub:watcher', check_id: 'DM-23', status: 'open', verdict: 'action', deferred_until: null, closed_at: null }] : [] };
    }
    if (flat.includes('INSERT INTO device_check_runs')) return { rows: [{ id: `run-${sql.length}`, received_at: new Date().toISOString() }] };
    if (flat.startsWith('INSERT INTO device_maintenance_items')) { item = { id: 'item-23', openedAt: new Date().toISOString(), history: [{ event: 'opened' }] }; return { rows: [] }; }
    if (flat.includes('SELECT data_origin FROM property_cleaning_config')) return { rows: [{ data_origin: 'REAL' }] };
    if (flat.includes('FOR UPDATE OF i')) {
      return { rows: item && !item.history.some(h => h.event === 'notified') ? [{ id: item.id, check_id: 'DM-23', target_ref: 'hub:watcher', verdict: 'action', status: 'open',
        reason: '집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나', todo: 'Pi 전원·집 인터넷·워처를 확인하고, 돌아올 때까지 퇴실·입실·청소를 직접 챙기세요',
        opened_at: item.openedAt, history: item.history, target_name: null, safety: false }] : [] };
    }
    if (flat.startsWith('UPDATE device_maintenance_items SET history=history ||')) { item?.history.push({ event: 'notified' }); return { rows: [], rowCount: 1 }; }
    if (flat.startsWith('UPDATE device_maintenance_items SET history = COALESCE(')) {
      if (item) item.history = item.history.filter(h => h.event !== 'notified');
      return { rows: [], rowCount: 1 };
    }
    return { rows: [] };
  };
  const client = { query: run, release() {} };
  t.mock.method(Pool.prototype, 'connect', async () => { if (connectFails()) throw new Error('fixture db down'); return client; });
  t.mock.method(Pool.prototype, 'query', async text => run(text));
  t.mock.method(Pool.prototype, 'end', async () => {});
  return sql;
}

/** 서버 오류 기록(DEC-35, KV) — 무엇이든 쓰면 남는다 */
function ledger(t) {
  const touched = [];
  const chain = new Proxy({}, { get: (_, name) => (name === 'exec' ? async () => { touched.push('exec'); return []; } : () => chain) });
  _setServerErrorKvForTest({ multi() { touched.push('multi'); return chain; }, async get() { return null; }, async set() { touched.push('set'); return 'OK'; }, async lrange() { return []; } });
  t.after(() => _setServerErrorKvForTest(undefined));
  return touched;
}

function logs(t) {
  const lines = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(globalThis.console, level, line => { lines.push(String(line)); });
  return lines;
}

/** 워처·Slack 가짜 응답 — watcher(n) 은 n 번째 물음의 응답 */
function network(t, watcher, { slackOk = true } = {}) {
  const asked = [];
  const slack = [];
  useFetch(t, async (url, init) => {
    const href = String(url);
    if (href.startsWith(WATCHER)) { asked.push(init?.headers?.['x-pi-secret']); return watcher(asked.length); }
    assert.equal(href, SLACK, '시험은 바깥 주소에 닿지 않는다');
    slack.push(JSON.parse(init.body).text);
    return slackOk ? { ok: true, status: 200 } : { ok: false, status: 500 };
  });
  return { asked, slack };
}

/** 다시 묻기 전 5초를 가짜 시계로 넘긴다 */
async function withClock(t, run) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let done = false;
  const pending = run().finally(() => { done = true; });
  for (let i = 0; i < 50 && !done; i += 1) {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(5_000);
  }
  try { return await pending; } finally { t.mock.timers.reset(); }
}

const layerView = res => res.body.pis[0].layers.map(({ layer, ok, reason }) => [layer, ok, reason ?? null]);

describe('출입 — 주소 끝의 비밀값이 있어야 한다', () => {
  test('서버에 비밀값이 없으면 503(꺼짐) — DB·KV·Pi·Slack 을 건드리지 않는다, 캐시하지 않는다', async t => {
    env(t, { PROPOS_HEALTH_KEY: undefined });
    const sql = fakeDb(t);
    const store = fakeKv(t);
    const { asked } = network(t, () => json(healthy()));
    const res = await get();
    assert.equal(res.code, 503);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual([sql, asked, store.size], [[], [], 0]);
  });

  test('비밀값이 틀리거나 없거나 머리글에만 있으면 401 — DB·KV·Pi·Slack 을 건드리지 않는다', async t => {
    env(t);
    const sql = fakeDb(t);
    const store = fakeKv(t);
    const { asked } = network(t, () => json(healthy()));
    for (const call of [{ key: null }, { key: 'wrong' }, { key: `${KEY} ` }, { key: '' }, { key: null, headers: { 'x-health-key': KEY, authorization: `Bearer ${KEY}` } }]) {
      const res = await get(call);
      assert.equal(res.code, 401, JSON.stringify(call));
    }
    assert.deepEqual([sql, asked, store.size], [[], [], 0]);
  });

  test('POST 는 이 경로가 아니다 — 비밀값이 맞아도 워처에 묻지 않는다', async t => {
    env(t);
    fakeDb(t);
    fakeKv(t);
    logs(t);
    const { asked } = network(t, () => json(healthy()));
    const res = await get({ method: 'POST' });
    assert.notEqual(res.code, 200);
    assert.deepEqual(asked, []);
  });

  test('HEAD 도 GET 과 같은 답(상태 번호)을 준다 — UptimeRobot 이 HEAD 로 먼저 묻는다(405 뒤 GET 으로 다시 묻던 헛요청)', async t => {
    env(t);
    fakeDb(t);
    fakeKv(t);
    logs(t);
    const { asked } = network(t, () => json(healthy()));
    const res = await get({ method: 'HEAD' });
    assert.equal(res.code, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(asked.length > 0, true, '워처에 물어 층을 본다');
    assert.equal((await get({ method: 'HEAD', key: 'wrong' })).code, 401, '비밀값은 HEAD 에도 그대로');
  });
});

describe('층 다섯 — 위에서부터, 처음 끊긴 층에서 멈춘다', () => {
  test('모두 정상 → 200 PROPOS_OK, 층 다섯이 모두 정상. 처음 한 번만 기록하고, 같으면 DB 를 읽지도 쓰지도 않는다', async t => {
    env(t);
    const sql = fakeDb(t);
    const store = fakeKv(t);
    const lines = logs(t);
    const { asked, slack } = network(t, () => json(healthy()));
    const res = await get();
    assert.equal(res.code, 200);
    assert.equal(res.body.status, 'PROPOS_OK');
    assert.deepEqual(res.body.pis.map(pi => [pi.properties, pi.firstFailed]), [[1, null]]);
    assert.deepEqual(res.body.pis[0].layers.map(layer => [layer.name, layer.ok]), NAMES.map(name => [name, true]));
    assert.match(res.body.pis[0].layers[4].reason, /^마지막 기기 점검 \d\d-\d\d \d\d:\d\d · 조치 필요 없음$/);
    assert.deepEqual(asked, [PI_SECRET], 'Pi 공유키를 붙여 한 번 묻는다');
    assert.ok(sql.some(q => q.includes('INSERT INTO device_check_runs')), '처음(지난 결과 없음)에는 DM-23 을 남긴다');
    assert.equal(store.size, 1);
    const [[storedKey, stored]] = [...store];
    assert.match(storedKey, /^propos:liveness:[0-9a-f]{16}$/, 'KV 에는 주소를 해시로만');
    assert.deepEqual(stored, { value: 'ok', opts: { ex: 7 * 86_400 } });
    assert.doesNotMatch(JSON.stringify(res.body), /invalid|https?:|fixture-property/, '응답에 주소·숙소 이름이 없다');
    assert.doesNotMatch(lines.join('\n'), new RegExp(KEY), '비밀값은 로그에 남지 않는다');

    const before = sql.length;
    const again = await get({ viaUrlOnly: true });
    assert.equal(again.code, 200, '주소에서 비밀값을 읽어도 된다');
    assert.equal(sql.length, before, '같은 결과면 DB 를 깨우지 않는다');
    assert.equal(again.body.pis[0].properties, undefined, 'DB 를 안 읽었으니 숙소 수는 싣지 않는다');
    assert.deepEqual(slack, []);
  });

  test('집 터널 끊김(530) → 5초 뒤 한 번 더 묻고 503, 2층에서 멈춤. 바뀐 그때만 DM-23·Slack 한 번, 같은 멈춤은 조용', async t => {
    env(t);
    const sql = fakeDb(t);
    fakeKv(t);
    logs(t);
    const { asked, slack } = network(t, () => json({}, 530));
    const res = await withClock(t, () => get());
    assert.equal(res.code, 503);
    assert.equal(res.body.status, 'PROPOS_DOWN');
    assert.equal(res.body.pis[0].firstFailed, HOME);
    assert.deepEqual(layerView(res), [
      [1, true, null],
      [2, false, '집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나'],
      [3, null, '위층이 끊겨 확인하지 못했어요'],
      [4, null, '위층이 끊겨 확인하지 못했어요'],
      [5, null, '위층이 끊겨 확인하지 못했어요'],
    ]);
    assert.equal(asked.length, 2, '몇 초짜리 흔들림이 아닌지 한 번 더 묻는다');
    assert.equal(slack.length, 1);
    assert.match(slack[0], /🔧 감시 멈춤 — Pi 점검: 집 터널 연결이 끊겼어요/);

    const before = sql.length;
    const again = await withClock(t, () => get());
    assert.equal(again.code, 503);
    assert.deepEqual([sql.length, slack.length], [before, 1], '같은 멈춤은 DB·Slack 을 건드리지 않는다');

    // 돌아오면 바뀐 것 — 다시 기록한다(다시 정상 알림의 실제 SQL 은 s199 통합 시험)
    const recovered = network(t, () => json(healthy()));
    const back = await get();
    assert.equal(back.code, 200);
    assert.ok(sql.length > before && sql.slice(before).some(q => q.includes('INSERT INTO device_check_runs')), '돌아오면 DM-23 을 다시 남긴다');
    assert.equal(recovered.asked.length, 1);
  });

  test('몇 초짜리 흔들림(502 뒤 정상) → 200, 멈춤으로 남기지 않는다', async t => {
    env(t);
    fakeDb(t);
    fakeKv(t);
    logs(t);
    const { asked, slack } = network(t, n => (n < 2 ? json({}, 502) : json(healthy())));
    const res = await withClock(t, () => get());
    assert.deepEqual([res.code, res.body.status, asked.length, slack.length], [200, 'PROPOS_OK', 2, 0]);
  });

  test('워처 프로그램(502·504)은 3층, 공유키 거절(401)도 3층(다시 묻지 않는다), HA 끊김은 4층', async t => {
    env(t);
    fakeDb(t);
    logs(t);
    const cases = [
      [json({}, 504), 3, 'Pi와 집 인터넷은 살아 있는데 워처 프로그램이 응답하지 않아요', 2],
      [json({}, 401), 3, '워처가 서버 요청을 거절했어요 — 서버와 Pi의 공유키가 달라요', 1],
      [json(healthy({ wsConnected: false })), 4, '워처가 HA에 붙어 있지 않아요', 2],
    ];
    for (const [response, failedAt, reason, askedTimes] of cases) {
      fakeKv(t);
      const { asked } = network(t, () => response);
      const res = await withClock(t, () => get());
      assert.equal(res.code, 503, reason);
      assert.equal(asked.length, askedTimes, reason);
      const view = layerView(res);
      assert.deepEqual(view.slice(0, failedAt - 1).map(([, ok]) => ok), Array(failedAt - 1).fill(true), reason);
      assert.deepEqual(view[failedAt - 1], [failedAt, false, reason]);
      assert.ok(view.slice(failedAt).every(([, ok, why]) => ok === null && why === '위층이 끊겨 확인하지 못했어요'), reason);
    }
  });

  test('5층(기기 점검)은 보여 주기만 — 점검이 멈췄거나 조치 필요가 있어도 200, 옛 워처면 "기록 없음"', async t => {
    env(t);
    fakeDb(t);
    logs(t);
    const cases = [
      [healthy({ deviceHealth: { lastRun: { at: minutesAgo(180), counts: { ok: 10 } } } }), false, /^마지막 기기 점검 .+ — 점검이 멈춰 있어요$/],
      [healthy({ deviceHealth: { lastRun: { at: minutesAgo(5), counts: { ok: 8, action: 2 } } } }), false, /^마지막 기기 점검 .+ · 조치 필요 2건\(기기 관리 화면\)$/],
      [{ wsConnected: true }, null, /^기기 점검 기록이 아직 없어요\(Pi 반영 전\)$/],
    ];
    for (const [body, ok, reason] of cases) {
      fakeKv(t);
      network(t, () => json(body));
      const res = await get();
      assert.deepEqual([res.code, res.body.status, res.body.pis[0].firstFailed], [200, 'PROPOS_OK', null]);
      const [, layerOk, why] = layerView(res)[4];
      assert.equal(layerOk, ok);
      assert.match(why, reason);
    }
  });

  test('"집 쪽이 끊겼다"는 503 은 서버 고장이 아니다 — 서버 오류 기록(밤 결산)에 남지 않는다. 설정이 빠진 503 은 남는다', async t => {
    env(t);
    fakeDb(t);
    fakeKv(t);
    logs(t);
    network(t, () => json({}, 530));
    const touched = ledger(t);
    const down = await withClock(t, () => get());
    assert.equal(down.code, 503);
    assert.deepEqual(touched, [], '멈춤은 DM-23 이 알린다 — 밤 결산의 서버 오류 줄로 또 나오지 않는다');
    process.env.PROPOS_HEALTH_KEY = ''; // useEnv 가 시험 뒤 되돌린다
    const notConfigured = await get();
    assert.equal(notConfigured.code, 503);
    assert.ok(touched.length > 0, '사람이 고쳐야 하는 설정 누락은 서버 오류로 남는다');
  });

  test('워처 주소가 없으면 묻지 않고 503 PROPOS_DOWN(이유와 함께) — DB 도 건드리지 않고, 사람이 고칠 설정이라 서버 오류로 남는다', async t => {
    env(t, { PROPOS_WATCHER_URL: undefined });
    const sql = fakeDb(t);
    fakeKv(t);
    logs(t);
    const touched = ledger(t);
    const { asked } = network(t, () => json(healthy()));
    const res = await get();
    assert.deepEqual([res.code, res.body.status, res.body.pis, asked, sql], [503, 'PROPOS_DOWN', [], [], []]);
    assert.match(res.body.reason, /워처 주소가 설정되지 않아/);
    assert.ok(touched.length > 0, '집 쪽을 묻지도 못한 503 은 "집이 끊겼다"는 답이 아니다');
  });

  test('묻다가 서버 안에서 실패하면 "실패했다"고 알려 준다 — 응답의 이유가 "주소 없음"이 아니다(주소 없음과 같이 서버 오류로 남는다)', async () => {
    const lines = [];
    const outcome = await checkWatchersNow({ query: async () => ({ rows: [] }) }, {
      env: { PROPOS_WATCHER_URL: WATCHER, PROPOS_PI_SECRET: PI_SECRET },
      fetchImpl: async () => json(healthy()),
      now: () => { throw new Error('fixture clock broke'); },
      log: line => lines.push(String(line)),
    });
    assert.deepEqual([outcome.results, outcome.failed], [[], true]);
    assert.match(lines.join('\n'), /감시 상태를 확인하지 못함: fixture clock broke/);
    const answer = livenessAnswer(outcome);
    assert.deepEqual([answer.status, answer.body.status, answer.homeDown], [503, 'PROPOS_DOWN', false], '묻지도 못했다 — "집이 끊겼다"가 아니다');
    assert.match(answer.body.reason, /서버가 집 쪽을 묻다가 실패했어요/);
  });

  test('맡은 숙소가 없는 Pi 주소도 지난 결과를 남긴다 — 다음 확인에 DB 를 깨우지 않는다', async t => {
    env(t, { PROPOS_WATCHER_URLS: JSON.stringify({ 'fixture-property': WATCHER }), PROPOS_WATCHER_URL: `${WATCHER}/spare` });
    const sql = fakeDb(t);
    const store = fakeKv(t);
    logs(t);
    network(t, () => json(healthy()));
    const first = await get();
    assert.equal(first.code, 200);
    assert.deepEqual(first.body.pis.map(pi => pi.properties).sort(), [0, 1]);
    assert.equal(store.size, 2, 'Pi 주소마다 하나');
    const before = sql.length;
    const again = await get();
    assert.equal(again.code, 200);
    assert.equal(sql.length, before, '두 Pi 모두 같으면 DB 를 깨우지 않는다');
  });
});

describe('바뀔 때만 — KV 가 없거나 실패해도 답은 한다', () => {
  test('KV 가 설정돼 있지 않으면 답만 한다 — 멈춰 있어도 DB·Slack 을 건드리지 않는다(정기 작업이 기록한다)', async t => {
    env(t);
    const sql = fakeDb(t);
    _setLivenessKvForTest(null);
    t.after(() => _setLivenessKvForTest(undefined));
    logs(t);
    const { slack } = network(t, () => json({}, 530));
    const res = await withClock(t, () => get());
    assert.deepEqual([res.code, res.body.status, sql, slack], [503, 'PROPOS_DOWN', [], []]);
  });

  test('KV 를 읽지 못하면 바뀐 것으로 본다 — 기록·알림하고 답한다(같은 멈춤은 정비 항목이 한 번만 알린다)', async t => {
    env(t);
    const sql = fakeDb(t);
    fakeKv(t, { failGet: true });
    logs(t);
    const { slack } = network(t, () => json({}, 530));
    const first = await withClock(t, () => get());
    const second = await withClock(t, () => get());
    assert.deepEqual([first.code, second.code], [503, 503]);
    assert.ok(sql.some(q => q.includes('INSERT INTO device_check_runs')));
    assert.equal(slack.length, 1, '두 번 기록해도 Slack 은 한 번');
  });

  test('DM-23 을 남기지 못하면(DB 실패) 지난 결과를 바꾸지 않는다 — 답은 하고, 다음 확인이 다시 남긴다', async t => {
    env(t);
    let dbDown = true;
    const sql = fakeDb(t, { connectFails: () => dbDown });
    const store = fakeKv(t);
    const lines = logs(t);
    const { slack } = network(t, () => json({}, 530));
    const first = await withClock(t, () => get());
    assert.deepEqual([first.code, first.body.status, store.size, slack.length], [503, 'PROPOS_DOWN', 0, 0]);
    assert.match(lines.join('\n'), /워처 응답을 남기지 못함 \(fixture-property\): fixture db down/);
    dbDown = false;
    await withClock(t, () => get());
    assert.ok(sql.some(q => q.includes('INSERT INTO device_check_runs')), '다음 확인이 남긴다');
    assert.deepEqual([[...store.values()][0].value, slack.length], ['tunnelDown', 1]);
  });

  test('처음 멈춤을 본 순간 숙소 목록을 못 읽으면(DB 실패) 지난 결과를 남기지 않는다 — 멈춤을 놓치지 않고 다음 확인이 남긴다', async t => {
    env(t);
    let dbDown = true;
    const sql = fakeDb(t, { recordsFail: () => dbDown });
    const store = fakeKv(t);
    logs(t);
    const { slack } = network(t, () => json({}, 530));
    const first = await withClock(t, () => get());
    assert.deepEqual([first.code, first.body.pis[0].firstFailed, store.size, slack.length], [503, HOME, 0, 0]);
    dbDown = false;
    await withClock(t, () => get());
    assert.ok(sql.some(q => q.includes('INSERT INTO device_check_runs')), '다음 확인이 그 숙소에 DM-23 을 남긴다');
    assert.deepEqual([[...store.values()][0].value, slack.length], ['tunnelDown', 1]);
  });

  test('Slack 이 실패하면 지난 결과를 바꾸지 않는다 — 다음 확인이 다시 보낸다', async t => {
    env(t);
    fakeDb(t);
    const store = fakeKv(t);
    logs(t);
    const failing = network(t, () => json({}, 530), { slackOk: false });
    await withClock(t, () => get());
    assert.equal(failing.slack.length, 1);
    assert.equal(store.size, 0, '보내지 못했으니 "멈춤"을 지난 결과로 남기지 않는다');
    const working = network(t, () => json({}, 530));
    await withClock(t, () => get());
    assert.equal(working.slack.length, 1, '다음 확인이 다시 보낸다');
    assert.equal([...store.values()][0].value, 'tunnelDown');
  });
});

describe('층 계산 — 순수 함수', () => {
  test('층 이름과 순서', () => {
    assert.deepEqual(NAMES, ['웹(PROPOS 서버)', HOME, '워처 프로그램', 'HA', '기기 점검']);
  });

  test('응답 없음(연결 실패)은 2층 — 어디가 끊겼는지 모르니 집 가는 길에서 멈춘다', () => {
    const layers = livenessLayers({ status: 'unreachable' });
    assert.deepEqual(layers.map(l => l.ok), [true, false, null, null, null]);
    assert.equal(layers[1].reason, '워처가 응답하지 않아요');
  });

  test('보고서 — Pi 하나라도 1~4층이 끊기면 PROPOS_DOWN, 5층만 문제면 PROPOS_OK', () => {
    const now = new Date('2026-12-29T12:00:00Z');
    const ok = livenessLayers({ status: 'ok', devices: { at: '2026-12-29T11:50:00Z', action: 0 } }, { now });
    const staleDevices = livenessLayers({ status: 'ok', devices: { at: '2026-12-29T08:00:00Z', action: 0 } }, { now });
    const ha = livenessLayers({ status: 'haDisconnected' }, { now });
    assert.equal(livenessReport([{ properties: 1, layers: ok }, { properties: 1, layers: staleDevices }], { now }).status, 'PROPOS_OK');
    const down = livenessReport([{ properties: 1, layers: ok }, { properties: 2, layers: ha }], { now });
    assert.deepEqual([down.status, down.checkedAt, down.pis.map(pi => pi.firstFailed)], ['PROPOS_DOWN', '2026-12-29T12:00:00.000Z', [null, 'HA']]);
    assert.ok(!'PROPOS_DOWN'.includes('PROPOS_OK'), '감시 서비스는 PROPOS_OK 글자가 없으면 끊김으로 본다');
    assert.deepEqual([livenessAnswer({ results: [{ properties: 1, layers: ha }] }).status, livenessAnswer({ results: [{ properties: 1, layers: ha }] }).homeDown], [503, true]);
    assert.deepEqual([livenessAnswer({ results: [{ properties: 1, layers: ok }] }).status, livenessAnswer({ results: [{ properties: 1, layers: ok }] }).homeDown], [200, false]);
    assert.deepEqual([livenessAnswer({ results: [] }).status, livenessAnswer({ results: [] }).homeDown], [503, false]);
    assert.match(livenessReport([], { now }).reason, /워처 주소가 설정되지 않아/);
    assert.match(livenessReport([], { now, failed: true }).reason, /서버가 집 쪽을 묻다가 실패했어요/);
    assert.equal(livenessReport([], { now, failed: true }).status, 'PROPOS_DOWN');
  });

  test('KV 문 — 처음·바뀜·같음·KV 실패', async () => {
    const store = new Map();
    const gate = kvLivenessGate({ get: async key => store.get(key) ?? null, set: async (key, value) => { store.set(key, value); } });
    assert.equal(await gate.changed('https://a.invalid', 'ok'), true, '처음');
    await gate.commit('https://a.invalid', 'ok');
    assert.equal(await gate.changed('https://a.invalid', 'ok'), false, '같음');
    assert.equal(await gate.changed('https://a.invalid', 'tunnelDown'), true, '바뀜');
    assert.equal(await gate.changed('https://b.invalid', 'ok'), true, 'Pi 마다 따로');
    const broken = kvLivenessGate({ get: async () => { throw new Error('down'); }, set: async () => { throw new Error('down'); } });
    assert.equal(await broken.changed('https://a.invalid', 'ok'), true, 'KV 실패는 바뀐 것으로');
    await broken.commit('https://a.invalid', 'ok'); // 던지지 않는다
  });
});
