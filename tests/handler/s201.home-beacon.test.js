/**
 * s201 — 집 안 신호 POST /api/events/home-beacon 과 그것으로 집 쪽 끊김을 가르기 (기기 DM-Q5, 2027-01-01 사용자 결정 —
 * docs/device_maintenance.md 7.8·13절 13번).
 *
 * 사용자 상황: 2027-01-01 Pi·HA는 켜져 있는데 터널(Cloudflared)·SSH 애드온만 꺼졌다. 층별 확인은 "집 가는 길 — Pi 꺼짐·집 인터넷·
 * 터널 프로그램 중 하나"로만 말해 운영자는 Pi 전원부터 의심했다. 서버는 집 안을 터널 하나로만 보기 때문이다.
 * 그래서 HA 본체(애드온과 따로 돈다)가 5분마다 "살아 있음 + 애드온·워처 상태"를 보내고, 터널이 끊겼을 때 그것으로 가른다.
 *   - 신호가 12분 안에 왔다 → "Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요"
 *   - 신호가 왔었는데 끊겼다 → "집 터널도, 집에서 오는 신호(HA)도 끊겼어요 — Pi 전원이나 집 인터넷"
 *   - 신호를 받은 적이 없다 → 지금 문장 그대로(s200)
 * 새 알림은 없다 — 한 멈춤에 알림 하나(DM-23), 문장만 정확해진다.
 * 실제 api/events 를 가짜 DB·가짜 KV·가짜 fetch 로 돌린다(운영 DB·KV·Pi·HA·Slack 에 닿지 않는다).
 * 데이터 흐름: HA 자동화 → (Pi 공유키) → 서버 → KV(Pi 마다 하나) ··· 감시 서비스 → 서버 → 워처 530 → KV 의 신호로 가름 → 층·DM-23·Slack.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import eventsHandler from '../../api/events/[...slug].js';
import {
  HOME_BEACON_FRESH_MS, HOME_SIGNAL, WATCHER_RESPONSE, checkWatcherResponse, homeSplit, recoveryActor, runDeviceCheck,
} from '../../src/domain/deviceHealthDomain.js';
import {
  _setHomeSignalsKvForTest, _setLivenessKvForTest, homeView, parseHomeBeacon, probeState, watcherStopLines,
} from '../../server/watcherLiveness.js';
import { _setServerErrorKvForTest } from '../../server/observability/serverErrorLedger.js';
import { useEnv, useFetch } from '../helpers/sandbox.js';

const KEY = 'fixture-health-key';
const PI_SECRET = 'fixture-pi-key';
const WATCHER = 'https://watcher.invalid';
const SLACK = 'https://hooks.slack.invalid/fixture';
const PROPERTY = 'fixture-property';
const GENERIC = '집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나';
const minutesAgo = n => new Date(Date.now() - n * 60_000).toISOString();
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const fresh = (over = {}) => ({ signal: HOME_SIGNAL.fresh, at: minutesAgo(2), tunnel: 'off', ssh: 'on', watcher: 'ok', haStartedAt: null, ...over });

function env(t, overrides = {}) {
  useEnv(t, {
    PROPOS_DATA_PROFILE: 'hybrid', POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none',
    PROPOS_HEALTH_KEY: KEY, PROPOS_PI_SECRET: PI_SECRET, PROPOS_SLACK_WEBHOOK: SLACK,
    PROPOS_WATCHER_URL: WATCHER, PROPOS_WATCHER_URLS: undefined, PROPOS_BASE_URL: 'https://propos.invalid',
    KV_REST_API_URL: undefined, KV_REST_API_TOKEN: undefined, ...overrides,
  });
}

/** 가짜 KV 하나 — 층별 확인의 지난 결과와 집 안 신호가 같이 쓴다. null 이면 KV 가 없는 것 */
function fakeKv(t, { absent = false } = {}) {
  const store = new Map();
  const kv = {
    async get(key) { return store.get(key)?.value ?? null; },
    async set(key, value, opts) { store.set(key, { value, opts }); },
  };
  _setLivenessKvForTest(absent ? null : kv);
  _setHomeSignalsKvForTest(absent ? null : kv);
  t.after(() => { _setLivenessKvForTest(undefined); _setHomeSignalsKvForTest(undefined); });
  return store;
}

/** 집 안 신호를 미리 넣어 둔다(받는 곳을 거쳐서 — 실제 길 그대로) */
async function seedBeacon(body) {
  const res = await call({ path: 'home-beacon', method: 'POST', headers: { 'x-pi-secret': PI_SECRET }, body });
  assert.equal(res.code, 200, JSON.stringify(res.body));
  return res;
}

async function call({ path, method = 'GET', headers = {}, body = undefined, key = null }) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  const req = {
    method, url: `/api/events/${path}${key == null ? '' : `?key=${encodeURIComponent(key)}`}`, headers,
    query: key == null ? { slug: [path] } : { slug: [path], key },
    async *[Symbol.asyncIterator]() { yield* chunks; },
  };
  const res = {
    headers: {},
    status(code) { this.code = code; return this; }, json(value) { this.body = value; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; }, end() {},
  };
  await eventsHandler(req, res);
  return res;
}

/** 가짜 DB — s200 과 같다: 실제 숙소 하나, DM-23 항목을 열고 알림 표시를 붙였다 떼는 것만 흉내 낸다. 남긴 사유도 본다 */
function fakeDb(t) {
  const sql = [];
  let item = null;
  const run = async (text, params = []) => {
    const flat = text.replace(/\s+/g, ' ').trim();
    sql.push(flat);
    if (flat.includes('FROM events') && flat.includes('MAX(server_time)')) return { rows: [{ property_id: PROPERTY, last_at: '2026-12-20T06:00:04Z' }] };
    if (flat.includes('FROM property_reservations')) return { rows: [] };
    if (flat.startsWith('SELECT id, opened_at FROM device_maintenance_items') && flat.includes("check_id='DM-23'")) return { rows: item ? [{ id: item.id, opened_at: item.openedAt }] : [] };
    if (flat.startsWith('SELECT id, target_ref, check_id, status, verdict')) {
      return { rows: item ? [{ id: item.id, target_ref: 'hub:watcher', check_id: 'DM-23', status: 'open', verdict: 'action', deferred_until: null, closed_at: null }] : [] };
    }
    if (flat.includes('INSERT INTO device_check_runs')) return { rows: [{ id: `run-${sql.length}`, received_at: new Date().toISOString() }] };
    if (flat.startsWith('INSERT INTO device_maintenance_items')) { item = { id: 'item-23', openedAt: new Date().toISOString(), history: [{ event: 'opened' }], reason: params[4], todo: params[5] }; return { rows: [] }; }
    if (flat.startsWith('UPDATE device_maintenance_items SET status=')) { if (item) { item.reason = params[3]; item.todo = params[4]; } return { rows: [], rowCount: 1 }; }
    if (flat.includes('SELECT data_origin FROM property_cleaning_config')) return { rows: [{ data_origin: 'REAL' }] };
    if (flat.includes('FOR UPDATE OF i')) {
      return { rows: item && !item.history.some(h => h.event === 'notified') ? [{ id: item.id, check_id: 'DM-23', target_ref: 'hub:watcher', verdict: 'action', status: 'open',
        reason: item.reason, todo: item.todo, opened_at: item.openedAt, history: item.history, target_name: null, safety: false }] : [] };
    }
    if (flat.startsWith('UPDATE device_maintenance_items SET history=history ||')) { item?.history.push({ event: 'notified' }); return { rows: [], rowCount: 1 }; }
    if (flat.startsWith('UPDATE device_maintenance_items SET history = COALESCE(')) {
      if (item) item.history = item.history.filter(h => h.event !== 'notified');
      return { rows: [], rowCount: 1 };
    }
    return { rows: [] };
  };
  const client = { query: run, release() {} };
  t.mock.method(Pool.prototype, 'connect', async () => client);
  t.mock.method(Pool.prototype, 'query', async (text, params) => run(text, params));
  t.mock.method(Pool.prototype, 'end', async () => {});
  return { sql, item: () => item };
}

function quiet(t) {
  const lines = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(globalThis.console, level, line => { lines.push(String(line)); });
  const chain = new Proxy({}, { get: (_, name) => (name === 'exec' ? async () => [] : () => chain) });
  _setServerErrorKvForTest({ multi() { return chain; }, async get() { return null; }, async set() { return 'OK'; }, async lrange() { return []; } });
  t.after(() => _setServerErrorKvForTest(undefined));
  return lines;
}

function network(t, watcher) {
  const asked = [];
  const slack = [];
  useFetch(t, async (url, init) => {
    const href = String(url);
    if (href.startsWith(WATCHER)) { asked.push(href); return watcher(asked.length); }
    assert.equal(href, SLACK, '시험은 바깥 주소에 닿지 않는다');
    slack.push(JSON.parse(init.body).text);
    return { ok: true, status: 200 };
  });
  return { asked, slack };
}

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

const health = t => withClock(t, () => call({ path: 'health', key: KEY }));

describe('가르기 규칙 — 집 안 신호로 워처 응답을 더 가른다(도메인)', () => {
  test('터널 끊김(530)·응답 없음 + 신호가 12분 안에 → "Pi·HA·집 인터넷은 살아 있어요" + 터널 애드온 상태', () => {
    const cases = [
      [fresh({ tunnel: 'off' }), 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요', 'HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요'],
      [fresh({ tunnel: 'on' }), 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)은 켜져 있는데 연결되지 않아요', 'HA 화면 → 설정 → 애드온 → Cloudflared의 기록(로그)을 확인해 주세요'],
      [fresh({ tunnel: 'unknown' }), 'Pi·HA·집 인터넷은 살아 있어요 — 집 터널이 연결되지 않아요(터널 애드온 상태는 몰라요)', 'HA 화면 → 설정 → 애드온 → Cloudflared의 기록(로그)을 확인해 주세요'],
      [fresh({ tunnel: 'off', ssh: 'off' }), 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요 · SSH 애드온도 꺼져 있어 워처가 멈췄어요', 'HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요(SSH 애드온도)'],
      [fresh({ tunnel: 'off', watcher: 'fail' }), 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요 · 워처 프로그램도 응답하지 않아요', 'HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요'],
      [fresh({ tunnel: 'off', haStartedAt: '2026-12-21T04:18:32Z' }), 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요 · HA 켜진 시각 12-21 13:18', 'HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요'],
    ];
    for (const status of [WATCHER_RESPONSE.tunnelDown, WATCHER_RESPONSE.unreachable]) {
      for (const [home, reason, ask] of cases) assert.deepEqual(homeSplit(status, home), { reason, ask }, `${status} ${JSON.stringify(home)}`);
    }
  });

  test('신호가 왔었는데 끊겼다 → "Pi 전원이나 집 인터넷"(마지막 신호 시각, 한국 시각)', () => {
    const lost = { signal: HOME_SIGNAL.lost, at: '2026-12-21T04:10:00Z', tunnel: 'on', ssh: 'on', watcher: 'ok' };
    assert.deepEqual(homeSplit(WATCHER_RESPONSE.tunnelDown, lost), {
      reason: '집 터널도, 집에서 오는 신호(HA)도 끊겼어요 — Pi 전원이나 집 인터넷 · 마지막 신호 12-21 13:10',
      ask: 'Pi 전원·집 인터넷을 확인해 주세요',
    });
  });

  test('워처 프로그램 멈춤(502·504) + SSH 애드온 꺼짐 → "SSH 애드온이 꺼져 워처도 멈췄어요". SSH 가 켜져 있으면 가를 것 없음', () => {
    assert.deepEqual(homeSplit(WATCHER_RESPONSE.watcherDown, fresh({ tunnel: 'on', ssh: 'off' })), {
      reason: 'Pi와 집 인터넷은 살아 있는데 SSH 애드온이 꺼져 워처도 멈췄어요', ask: 'HA 화면 → 설정 → 애드온에서 SSH 애드온을 시작해 주세요',
    });
    assert.equal(homeSplit(WATCHER_RESPONSE.watcherDown, fresh({ tunnel: 'on', ssh: 'on' })), null);
  });

  test('가르지 않는 경우 — 신호를 받은 적 없음, 정상·HA 끊김·거절, 워처 멈춤인데 신호가 끊김', () => {
    assert.equal(homeSplit(WATCHER_RESPONSE.tunnelDown, { signal: HOME_SIGNAL.none }), null);
    assert.equal(homeSplit(WATCHER_RESPONSE.tunnelDown, null), null);
    for (const status of [WATCHER_RESPONSE.ok, WATCHER_RESPONSE.haDisconnected, WATCHER_RESPONSE.rejected]) assert.equal(homeSplit(status, fresh()), null, status);
    assert.equal(homeSplit(WATCHER_RESPONSE.watcherDown, { signal: HOME_SIGNAL.lost, at: minutesAgo(30) }), null);
  });

  test('DM-23 판정 — 가르면 사유와 할 일이 그에 맞고, 안 가르면 지금과 같다(정비 항목·알림이 이것을 쓴다)', () => {
    const split = runDeviceCheck('DM-23', { watcherResponse: WATCHER_RESPONSE.tunnelDown, home: fresh() });
    assert.deepEqual([split.verdict, split.reason, split.todo], ['action', 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요',
      'HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요. 돌아올 때까지 퇴실·입실·청소를 직접 챙기세요']);
    const plain = runDeviceCheck('DM-23', { watcherResponse: WATCHER_RESPONSE.tunnelDown });
    assert.deepEqual([plain.reason, plain.todo], [GENERIC, 'Pi 전원·집 인터넷·워처를 확인하고, 돌아올 때까지 퇴실·입실·청소를 직접 챙기세요']);
    assert.equal(checkWatcherResponse({ watcherResponse: WATCHER_RESPONSE.ok, home: fresh() }).reason, '워처가 응답해요');
  });
});

describe('신호 읽기 — 받은 본문과 지금 본 집 안', () => {
  test('숙소 이름은 꼭 있어야 하고, 애드온·워처 상태는 모르면 unknown(HA 의 unavailable·unknown 포함), 시각이 아니면 버린다', () => {
    assert.deepEqual(parseHomeBeacon({ property: ` ${PROPERTY} `, tunnel: 'OFF', ssh: 'unavailable', watcher: 'ok', haStartedAt: '2026-12-21T04:18:32+00:00' }), {
      ok: true, beacon: { property: PROPERTY, tunnel: 'off', ssh: 'unknown', watcher: 'ok', haStartedAt: '2026-12-21T04:18:32+00:00', probe: 'unknown', sshPort: 'unknown', stopFlag: 'unknown', maintenance: 'unknown', maintenanceAt: null, restartAt: null, autoRestart: 'unknown', selfTest: 'unknown' },
    });
    assert.deepEqual(parseHomeBeacon({ property: PROPERTY, tunnel: 'yes', watcher: 'unknown', haStartedAt: 'unknown' }).beacon,
      { property: PROPERTY, tunnel: 'unknown', ssh: 'unknown', watcher: 'unknown', haStartedAt: null, probe: 'unknown', sshPort: 'unknown', stopFlag: 'unknown', maintenance: 'unknown', maintenanceAt: null, restartAt: null, autoRestart: 'unknown', selfTest: 'unknown' });
    // 키 거절(rejected)은 무응답(fail)·모름(unknown)과 따로 남는다 — 0-0g 실측 때 HA 원래 값과 대조한다
    assert.equal(parseHomeBeacon({ property: PROPERTY, watcher: ' Rejected ' }).beacon.watcher, 'rejected');
    assert.equal(parseHomeBeacon({ property: PROPERTY, watcher: 'fail' }).beacon.watcher, 'fail');
    for (const bad of [null, [], 'x', {}, { property: '' }, { property: 'x'.repeat(101) }, { property: 3 }]) assert.equal(parseHomeBeacon(bad).ok, false, JSON.stringify(bad));
  });

  test('12분 안이면 fresh, 넘으면 lost, 받은 적 없으면 none', () => {
    const now = Date.parse('2027-01-01T01:00:00Z');
    const at = ms => ({ at: new Date(now - ms).toISOString(), tunnel: 'off', ssh: 'on', watcher: 'ok' });
    assert.equal(homeView(at(HOME_BEACON_FRESH_MS), { now }).signal, HOME_SIGNAL.fresh);
    assert.equal(homeView(at(HOME_BEACON_FRESH_MS + 1), { now }).signal, HOME_SIGNAL.lost);
    assert.deepEqual(homeView(null, { now }), { signal: HOME_SIGNAL.none });
    assert.deepEqual(homeView({ at: 'nope' }, { now }), { signal: HOME_SIGNAL.none });
  });
});

describe('받는 곳 — POST /api/events/home-beacon', () => {
  test('워처와 같은 공유키가 없거나 틀리면 401 — KV·DB·Pi 를 건드리지 않는다', async t => {
    env(t);
    const { sql } = fakeDb(t);
    const store = fakeKv(t);
    quiet(t);
    const { asked } = network(t, () => json({}, 530));
    for (const headers of [{}, { 'x-pi-secret': 'wrong' }, { 'x-pi-secret': '' }, { authorization: `Bearer ${PI_SECRET}` }]) {
      const res = await call({ path: 'home-beacon', method: 'POST', headers, body: { property: PROPERTY, tunnel: 'off' } });
      assert.equal(res.code, 401, JSON.stringify(headers));
    }
    assert.deepEqual([sql, asked, store.size], [[], [], 0]);
  });

  test('맞으면 Pi(주소 해시)마다 마지막 하나를 KV 에 7일 — DB·워처·Slack 은 건드리지 않고, 응답에 아무것도 싣지 않는다', async t => {
    env(t);
    const { sql } = fakeDb(t);
    const store = fakeKv(t);
    quiet(t);
    const { asked, slack } = network(t, () => json({}, 530));
    const res = await seedBeacon({ property: PROPERTY, tunnel: 'off', ssh: 'on', watcher: 'fail', haStartedAt: '2026-12-21T04:18:32Z' });
    assert.deepEqual(res.body, { ok: true });
    assert.deepEqual([sql, asked, slack], [[], [], []]);
    const [[key, { value, opts }]] = [...store];
    assert.match(key, /^propos:home:[0-9a-f]{16}$/, 'KV 에는 주소를 해시로만');
    assert.deepEqual({ ...value, at: typeof value.at }, {
      at: 'string', tunnel: 'off', ssh: 'on', watcher: 'fail', haStartedAt: '2026-12-21T04:18:32Z',
      probe: 'unknown', sshPort: 'unknown', stopFlag: 'unknown', maintenance: 'unknown', autoRestart: 'unknown', selfTest: 'unknown', maintenanceAt: null, restartAt: null,
    });
    assert.deepEqual(opts, { ex: 7 * 86_400 });
    await seedBeacon({ property: PROPERTY, tunnel: 'on', ssh: 'on', watcher: 'ok' });
    assert.equal(store.size, 1, '같은 Pi 는 마지막 하나만');
    assert.equal(store.get(key).value.tunnel, 'on');
  });

  test('본문이 틀리면 400, 맡을 워처가 없으면 404, KV 가 없으면 503 — 어느 경우도 저장하지 않는다', async t => {
    env(t);
    fakeDb(t);
    quiet(t);
    network(t, () => json({}, 530));
    let store = fakeKv(t);
    const post = body => call({ path: 'home-beacon', method: 'POST', headers: { 'x-pi-secret': PI_SECRET }, body });
    assert.equal((await post({ tunnel: 'off' })).code, 400);
    assert.equal((await post('not json')).code, 400);
    process.env.PROPOS_WATCHER_URL = ''; // useEnv 가 시험 뒤 되돌린다
    assert.equal((await post({ property: PROPERTY })).code, 404);
    process.env.PROPOS_WATCHER_URL = WATCHER;
    assert.equal(store.size, 0);
    store = fakeKv(t, { absent: true });
    assert.equal((await post({ property: PROPERTY })).code, 503);
  });

  test('POST 가 아니면 이 경로가 아니다 — 키와 본문이 맞아도 저장하지 않는다', async t => {
    env(t);
    fakeDb(t);
    quiet(t);
    const store = fakeKv(t);
    const res = await call({ path: 'home-beacon', method: 'PUT', headers: { 'x-pi-secret': PI_SECRET }, body: { property: PROPERTY, tunnel: 'off' } });
    assert.notEqual(res.code, 200);
    assert.equal(store.size, 0);
  });
});

describe('층별 확인·정기 작업이 집 안 신호로 가른다', () => {
  test('2027-01-01 장면: 530 + 신호(터널 애드온 꺼짐, SSH 애드온 꺼짐) → 2층 사유·할 일·Slack 이 "Pi·HA·집 인터넷은 살아 있어요"로', async t => {
    env(t);
    const db = fakeDb(t);
    fakeKv(t);
    quiet(t);
    const { slack } = network(t, () => json({}, 530));
    await seedBeacon({ property: PROPERTY, tunnel: 'off', ssh: 'off', watcher: 'fail', haStartedAt: '2026-12-21T04:18:32Z' });
    const res = await health(t);
    assert.equal(res.code, 503);
    const reason = 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요 · SSH 애드온도 꺼져 있어 워처가 멈췄어요 · HA 켜진 시각 12-21 13:18';
    assert.deepEqual(res.body.pis[0].layers[1], { layer: 2, key: 'home', name: '집 가는 길(Pi 전원·집 인터넷·터널)', ok: false, reason });
    assert.deepEqual({ ...res.body.pis[0].home, at: typeof res.body.pis[0].home.at },
      { signal: 'fresh', at: 'string', tunnel: 'off', ssh: 'off', watcher: 'fail', haStartedAt: '2026-12-21T04:18:32Z' });
    assert.doesNotMatch(JSON.stringify(res.body), /invalid|https?:|fixture-property/, '응답에 주소·숙소 이름이 없다');
    assert.equal(db.item().reason, reason, '정비 항목(기기 관리 화면)의 사유도 가른 문장');
    assert.match(db.item().todo, /^HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요\(SSH 애드온도\)\. /);
    assert.equal(slack.length, 1, '한 멈춤에 알림 하나');
    assert.match(slack[0], /감시 멈춤 — Pi 점검: Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온\(Cloudflared\)이 꺼져 있어요/);
  });

  test('신호가 12분 넘게 끊겼으면 "Pi 전원이나 집 인터넷", 받은 적 없으면 지금 문장 그대로', async t => {
    env(t);
    fakeDb(t);
    quiet(t);
    network(t, () => json({}, 530));
    const store = fakeKv(t);
    await seedBeacon({ property: PROPERTY, tunnel: 'on', ssh: 'on', watcher: 'ok' });
    for (const entry of store.values()) entry.value.at = minutesAgo(20);
    const lost = await health(t);
    assert.match(lost.body.pis[0].layers[1].reason, /^집 터널도, 집에서 오는 신호\(HA\)도 끊겼어요 — Pi 전원이나 집 인터넷 · 마지막 신호 \d\d-\d\d \d\d:\d\d$/);
    assert.equal(lost.body.pis[0].home.signal, 'lost');

    fakeKv(t);
    const none = await health(t);
    assert.equal(none.body.pis[0].layers[1].reason, GENERIC);
    assert.deepEqual(none.body.pis[0].home, { signal: 'none' });
  });

  test('워처가 정상이어도 집 안 신호를 보여 준다(들어오는지 확인용) — 가르기·기록에는 쓰지 않고, 신호가 바뀌어도 DB 를 깨우지 않는다', async t => {
    env(t);
    const db = fakeDb(t);
    quiet(t);
    fakeKv(t);
    const { slack } = network(t, () => json({ wsConnected: true }));
    await seedBeacon({ property: PROPERTY, tunnel: 'on', ssh: 'on', watcher: 'ok' });
    const res = await call({ path: 'health', key: KEY });
    assert.equal(res.code, 200);
    assert.deepEqual([res.body.pis[0].home.signal, res.body.pis[0].home.tunnel], ['fresh', 'on']);
    assert.ok(res.body.pis[0].layers.slice(0, 4).every(layer => layer.ok === true));

    await seedBeacon({ property: PROPERTY, tunnel: 'off', ssh: 'on', watcher: 'ok' }); // 터널은 살아 있는데 신호만 다르게
    const before = db.sql.length;
    const again = await call({ path: 'health', key: KEY });
    assert.deepEqual([again.code, again.body.pis[0].home.tunnel], [200, 'off']);
    assert.equal(db.sql.length, before, '정상일 때는 신호가 바뀌어도 DB 를 깨우지 않는다');
    assert.deepEqual(slack, []);
  });

  test('KV 가 없으면 신호 없이 지금처럼 답한다(응답에 home 없음)', async t => {
    env(t);
    fakeDb(t);
    quiet(t);
    fakeKv(t, { absent: true });
    network(t, () => json({}, 530));
    const res = await health(t);
    assert.equal(res.body.pis[0].layers[1].reason, GENERIC);
    assert.equal(res.body.pis[0].home, undefined);
  });

  test('가른 결과가 바뀌면 DM-23 사유만 고친다(새 Slack 없음). 신호 시각만 바뀌면 DB 를 깨우지 않는다', async t => {
    env(t);
    const db = fakeDb(t);
    const store = fakeKv(t);
    quiet(t);
    const { slack } = network(t, () => json({}, 530));
    await health(t); // 신호 없음 — 지금 문장으로 멈춤 한 번
    assert.equal(slack.length, 1);
    assert.equal(db.item().reason, GENERIC);

    await seedBeacon({ property: PROPERTY, tunnel: 'off', ssh: 'on', watcher: 'ok' });
    const before = db.sql.length;
    await health(t);
    assert.ok(db.sql.length > before, '가른 결과가 생겼으니 DM-23 을 다시 남긴다');
    assert.equal(db.item().reason, 'Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온(Cloudflared)이 꺼져 있어요');
    assert.equal(slack.length, 1, '열린 멈춤은 Slack 을 다시 보내지 않는다');

    await seedBeacon({ property: PROPERTY, tunnel: 'off', ssh: 'on', watcher: 'ok' }); // 5분 뒤 같은 내용
    for (const [key, entry] of store) if (key.startsWith('propos:home:')) entry.value.at = minutesAgo(1); // 시각만 다르다
    const settled = db.sql.length;
    await health(t);
    assert.equal(db.sql.length, settled, '같은 가름이면 DB 를 깨우지 않는다');
  });

  test('브리핑·결산 맨 위 줄도 가른 문장과 할 일로', async t => {
    env(t);
    fakeDb(t);
    quiet(t);
    fakeKv(t);
    network(t, () => json({}, 530));
    await seedBeacon({ property: PROPERTY, tunnel: 'off', ssh: 'on', watcher: 'ok' });
    const [line] = await watcherStopLines(new Pool());
    assert.match(line, /^⚠ fixture-property 감시가 멈춰 있어요 — Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온\(Cloudflared\)이 꺼져 있어요\(/);
    assert.match(line, /HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요$/);
  });
});

describe('자동 재시작 근거(0-0j, 13절 14번) — 같은 Pi 안의 응답·SSH 포트·멈춤 표시·점검 중·재시작 시각', () => {
  const W = WATCHER_RESPONSE.watcherDown;
  const inside = (over = {}) => fresh({ tunnel: 'on', ssh: 'on', watcher: 'fail', probe: 'unknown', sshPort: 'unknown', stopFlag: 'unknown',
    maintenance: 'off', autoRestart: 'unknown', restartAt: null, maintenanceAt: null, ...over });

  test('HA 의 curl 한 줄 → ok·rejected·refused(7)·timeout(28)·unknown — 0-0h 실측 값 그대로', () => {
    assert.deepEqual(['200 exit=0', '401 exit=0', '403 exit=0', '000 exit=7', '000 exit=28', '500 exit=0', '000 exit=6', 'ok', '', null]
      .map(probeState), ['ok', 'rejected', 'rejected', 'refused', 'timeout', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown']);
  });

  test('신호 읽기 — 시각은 input_datetime 의 초·ISO 둘 다(1970년·먼 미래는 없음), 자기 시험은 닫힌 포트는 늘·틀린 키는 워처가 답할 때만', () => {
    const b = parseHomeBeacon({ property: PROPERTY, probe: '000 exit=7', sshPort: 'CLOSED', stopFlag: 'none', maintenance: 'on', autoRestart: 'on',
      restartAt: 1798795262, maintenanceAt: 0, selfWrong: '401 exit=0', selfClosed: '000 exit=7' }).beacon;
    assert.deepEqual([b.probe, b.sshPort, b.stopFlag, b.maintenance, b.autoRestart, b.restartAt, b.maintenanceAt, b.selfTest],
      ['refused', 'closed', 'none', 'on', 'on', '2027-01-01T09:21:02.000Z', null, 'ok']);
    assert.equal(parseHomeBeacon({ property: PROPERTY, restartAt: '1798795262' }).beacon.restartAt, '2027-01-01T09:21:02.000Z');
    assert.equal(parseHomeBeacon({ property: PROPERTY, restartAt: '2027-01-01T09:21:02Z' }).beacon.restartAt, '2027-01-01T09:21:02.000Z');
    const never = ['-32400', -32400, '-32400.0', '1970-01-01 00:00:00', 86400, String(Date.now() / 1000 + 3 * 86400)]
      .map(restartAt => parseHomeBeacon({ property: PROPERTY, restartAt }).beacon.restartAt);
    assert.deepEqual(never, [null, null, null, null, null, null], '한 번도 기록하지 않은 input_datetime(1970년)·먼 미래는 없음 — 서기 32400년으로 읽지 않는다');
    const self = over => parseHomeBeacon({ property: PROPERTY, probe: '200 exit=0', selfWrong: '401 exit=0', selfClosed: '000 exit=7', ...over }).beacon.selfTest;
    assert.equal(self({}), 'ok');
    assert.equal(self({ selfWrong: '200 exit=0' }), 'mismatch', '워처가 답하는데 틀린 키가 통과하면 어긋남');
    assert.equal(self({ selfClosed: '000 exit=28' }), 'mismatch', '닫힌 포트가 연결 거절이 아니면 시험 방법이 틀렸다');
    assert.equal(self({ probe: '000 exit=7', selfWrong: '000 exit=7' }), 'ok', '워처가 멈추면 틀린 키 시험도 연결 거절 — 그때는 닫힌 포트만 본다');
    assert.equal(self({ probe: '000 exit=7', selfClosed: '000 exit=28' }), 'mismatch');
    assert.equal(self({ selfClosed: undefined }), 'mismatch', '하나만 오면 확인할 수 없다 — 맞다고 보지 않는다');
    assert.equal(self({ selfWrong: undefined, selfClosed: undefined }), 'unknown');
  });

  test('신호 읽기 — 한 번도 기록하지 않은 input_datetime 은 HA 가 만든 날 00:00(한국 시각)이라 없음(2027-01-01 붙인 날 실측)', () => {
    const kstMidnight = Math.floor((Date.now() / 1000 + 9 * 3600) / 86400) * 86400 - 9 * 3600; // 오늘 00:00(한국 시각)
    const read = over => parseHomeBeacon({ property: PROPERTY, ...over }).beacon;
    assert.deepEqual([read({ restartAt: kstMidnight }).restartAt, read({ maintenanceAt: String(kstMidnight) }).maintenanceAt, read({ restartAt: 1798729200 }).restartAt],
      [null, null, null], '붙인 날 restartAt 이 그날 00:00(2026-12-31T15:00Z)으로 왔다 — 다시 시작한 적이 없다');
    assert.equal(read({ restartAt: kstMidnight + 60 }).restartAt, new Date((kstMidnight + 60) * 1000).toISOString(), '자정 1분 뒤는 실제 기록');
    assert.equal(recoveryActor({ openedAt: '2026-12-31T14:00:00Z', home: read({ restartAt: 1798729200 }) }).actor, 'unknown',
      '자정 전에 멈춘 것이 풀려도 "HA가 재시작"으로 남기지 않는다');
    const stored = homeView({ at: new Date().toISOString(), restartAt: '2026-12-31T15:00:00.000Z', maintenanceAt: '2026-12-31T15:00:00.000Z' });
    assert.deepEqual([stored.restartAt, stored.maintenanceAt], [null, null], '고치기 전에 저장된 신호(KV)도');
  });

  test('워처 응답 없음(502) — 일부러 멈춤이 먼저, 다음 SSH 포트 닫힘, 다음 같은 Pi 안의 응답(거절·시간 초과·정상·키 거절)', () => {
    const reason = home => homeSplit(W, inside(home))?.reason ?? null;
    assert.equal(reason({ stopFlag: 'stop', sshPort: 'closed', probe: 'refused' }), 'Pi·HA·집 인터넷은 살아 있어요 — 운영자가 워처를 일부러 멈춰 두었어요(.watcher-stop)');
    assert.equal(reason({ sshPort: 'closed', probe: 'refused' }), 'Pi·HA·집 인터넷은 살아 있어요 — SSH 애드온이 켜진 채 준비되지 않아(SSH 포트 닫힘) 워처가 뜨지 못했어요');
    assert.equal(reason({ sshPort: 'open', probe: 'refused' }), 'Pi·HA·집 인터넷은 살아 있어요 — SSH 애드온은 정상인데 워처 프로그램이 꺼져 있어요(같은 Pi 안에서도 연결 거절)');
    assert.equal(reason({ sshPort: 'open', probe: 'timeout' }), 'Pi·HA·집 인터넷은 살아 있어요 — 워처 프로그램이 멈춰 답하지 않아요(같은 Pi 안에서도 5초 안에 답 없음)');
    assert.equal(reason({ probe: 'ok' }), 'Pi·HA·집 인터넷은 살아 있어요 — 같은 Pi 안에서는 워처가 답해요 — 터널에서 워처까지의 연결이 끊겼어요');
    assert.equal(reason({ probe: 'rejected' }), 'Pi·HA·집 인터넷은 살아 있어요 — 같은 Pi 안에서 물을 때 키가 거절돼요 — HA와 워처의 공유키가 달라요');
    assert.equal(reason({}), null, '근거가 없으면(0-0g 판 신호) 지금 문장 그대로');
    assert.equal(homeSplit(W, inside({ sshPort: 'closed', signal: HOME_SIGNAL.lost })), null, '신호가 끊겼으면 집 안 근거를 쓰지 않는다');
  });

  test('할 일 — 자동 재시작이 켜져 있으면 "HA가 10분 안에 한 번" + "PROPOS 점검 중"을 먼저, 재시작 뒤엔 안 돌아오면 사람, 점검 중이면 그대로', () => {
    const ssh = { sshPort: 'closed', probe: 'refused' };
    assert.equal(homeSplit(W, inside(ssh)).ask, 'HA 화면 → 설정 → 애드온에서 SSH 애드온을 다시 시작해 주세요', '자동 재시작을 모르면 사람 할 일만');
    assert.equal(homeSplit(W, inside({ ...ssh, autoRestart: 'on' })).ask,
      'HA가 10분 안에 SSH 애드온을 한 번 다시 시작해요 — 직접 보려면 먼저 HA 화면에서 "PROPOS 점검 중"을 켜고(자동 재시작이 멈춰요) HA 화면 → 설정 → 애드온에서 SSH 애드온을 다시 시작해 주세요');
    const restarted = homeSplit(W, inside({ ...ssh, autoRestart: 'on', restartAt: minutesAgo(5) }));
    assert.match(restarted.reason, / · HA가 \d\d-\d\d \d\d:\d\d에 SSH 애드온을 다시 시작했어요$/);
    assert.match(restarted.ask, /^HA가 다시 시작했는데도 몇 분 안에 돌아오지 않으면 HA 화면에서 "PROPOS 점검 중"을 켜고/);
    const busy = homeSplit(W, inside({ ...ssh, autoRestart: 'on', maintenance: 'on' }));
    assert.match(busy.reason, / · 운영자가 점검 중이에요\(HA "PROPOS 점검 중"\)$/);
    assert.equal(busy.ask, 'HA 화면 → 설정 → 애드온에서 SSH 애드온을 다시 시작해 주세요');
    assert.doesNotMatch(homeSplit(W, inside({ ...ssh, restartAt: minutesAgo(45) })).reason, /다시 시작했어요/, '30분 넘은 재시작은 이번 일이 아니다');
    assert.doesNotMatch(homeSplit(W, inside({ sshPort: 'open', probe: 'timeout', autoRestart: 'on' })).ask, /HA가 10분/, '자동 재시작은 SSH 준비 안 됨일 때만');
  });

  test('누가 고쳤나 — 멈춘 뒤의 시도 중 마지막, 멈추기 전 기록은 빼고, 없으면 조치자 미상', () => {
    const openedAt = '2027-01-01T08:00:00Z';
    assert.deepEqual(recoveryActor({ openedAt, home: { restartAt: '2027-01-01T08:11:00Z' } }), { actor: 'ha', attempts: [{ by: 'ha', at: '2027-01-01T08:11:00.000Z' }] });
    assert.deepEqual(recoveryActor({ openedAt, home: { maintenanceAt: '2027-01-01T08:05:00Z' } }).actor, 'person');
    assert.deepEqual(recoveryActor({ openedAt, home: { restartAt: '2027-01-01T08:11:00Z', maintenanceAt: '2027-01-01T08:40:00Z' } }),
      { actor: 'person', attempts: [{ by: 'ha', at: '2027-01-01T08:11:00.000Z' }, { by: 'person', at: '2027-01-01T08:40:00.000Z' }] });
    assert.equal(recoveryActor({ openedAt, home: { restartAt: '2027-01-01T08:40:00Z', maintenanceAt: '2027-01-01T08:05:00Z' } }).actor, 'ha', '사람이 본 뒤 HA 가 다시 시작해 돌아왔으면 HA');
    assert.deepEqual(recoveryActor({ openedAt, home: { restartAt: '2027-01-01T07:00:00Z' } }), { actor: 'unknown', attempts: [] }, '지난 멈춤의 재시작은 세지 않는다');
    assert.deepEqual(recoveryActor({ openedAt, home: null }), { actor: 'unknown', attempts: [] });
    assert.deepEqual(recoveryActor({ home: { restartAt: '2027-01-01T08:11:00Z' } }), { actor: 'unknown', attempts: [] });
  });

  test('층별 확인 응답에 근거를 싣는다(모르는 값은 빼고) — 옛 신호에는 근거가 없다', async t => {
    env(t);
    fakeDb(t);
    quiet(t);
    fakeKv(t);
    network(t, () => json({ wsConnected: true }));
    await seedBeacon({ property: PROPERTY, tunnel: 'on', ssh: 'on', watcher: 'ok', probe: '200 exit=0', sshPort: 'open', stopFlag: 'none',
      maintenance: 'off', autoRestart: 'on', restartAt: 1798795262, selfWrong: '401 exit=0', selfClosed: '000 exit=7' });
    const res = await call({ path: 'health', key: KEY });
    const { at, ...home } = res.body.pis[0].home;
    assert.equal(typeof at, 'string');
    assert.deepEqual(home, { signal: 'fresh', tunnel: 'on', ssh: 'on', watcher: 'ok', probe: 'ok', sshPort: 'open', stopFlag: 'none',
      maintenance: 'off', autoRestart: 'on', selfTest: 'ok', restartAt: '2027-01-01T09:21:02.000Z' });
    assert.deepEqual(homeView({ at: minutesAgo(1), tunnel: 'on', ssh: 'on', watcher: 'ok' }).probe, 'unknown', '0-0g 판 신호');
  });
});
