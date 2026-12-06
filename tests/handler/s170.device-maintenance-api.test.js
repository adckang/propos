/**
 * s170 — 기기 관리 화면 경로 (/api/events/device-maintenance, TC-DEV-MAINTENANCE-API).
 * 실제 api/events/[...slug].js 를 가짜 DB 연결로 돌린다(운영 DB·HA 없음, 기기 제어 없음):
 *   - 로그인이 없으면 DB 에 닿기 전에 401 — Pi 키로는 열리지 않는다(사람이 쓰는 화면).
 *   - 운영자는 배정된 숙소만 묻는다(D-034). 관리자는 전부.
 *   - 누른 일(예정·조치함·보류)은 한 트랜잭션 — 숙소 잠금 → 항목 잠금 → 바꾸기. 범위 밖·허브 항목(운영자)은 404, 바꾸지 않는다.
 *   - 어떤 경우에도 밖으로 나가는 요청(HA·Slack)이 없다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Pool } from 'pg';
import eventsHandler from '../../api/events/[...slug].js';
import { COOKIE_NAME, createSessionToken } from '../../server/auth/operatorAuth.js';
import { passwordFingerprint } from '../../server/auth/operatorAccounts.js';
import { useEnv, useFetch } from '../helpers/sandbox.js';
import { kstMonthOf, previousKstMonth } from '../../src/domain/deviceMonthlyReportDomain.js';

const SECRET = 's'.repeat(32);
const PI_KEY = 'fixture-pi-key';
const HASH = `scrypt$${'a'.repeat(32)}$${'b'.repeat(64)}`;
const ITEM_ID = '0b6c3f0e-4a57-4d0e-9a3e-1f2d3c4b5a69';
const MINE = 'fixture-mine';
const OTHER = 'fixture-other';

const adminCookie = () => `${COOKIE_NAME}=${createSessionToken({ PROPOS_SESSION_SECRET: SECRET })}`;
const opCookie = () => `${COOKIE_NAME}=${createSessionToken({ PROPOS_SESSION_SECRET: SECRET }, Date.now(), { role: 'operator', sub: 'op-1', ph: passwordFingerprint(HASH) })}`;

function env(t, extra = {}) {
  useEnv(t, {
    PROPOS_DATA_PROFILE: 'hybrid', PROPOS_PI_SECRET: PI_KEY, POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none',
    PROPOS_AUTH_MODE: 'enforce', PROPOS_ADMIN_PASSWORD: 'admin-pass-123', PROPOS_SESSION_SECRET: SECRET, ...extra,
  });
  t.mock.method(Pool.prototype, 'end', async () => {});
  const fetches = [];
  useFetch(t, async (...args) => { fetches.push(args[0]); throw new Error('밖으로 나가는 요청은 없어야 한다'); });
  return fetches;
}

async function call({ method = 'GET', id = null, body, headers = {}, query = {} }) {
  const slug = id ? ['device-maintenance', id] : ['device-maintenance'];
  const req = Object.assign(Readable.from(method === 'POST' ? [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? {}))] : []), {
    method, url: `/api/events/${slug.join('/')}`, query: { slug, ...query }, headers,
  });
  // 두 가지 응답 방식 — 핸들러(status·json)와 로그인 문지기(statusCode·setHeader·end)
  const res = {
    headers: {},
    status(code) { this.code = code; return this; }, json(value) { this.body = value; },
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    end(text) { this.code = this.statusCode; this.body = text ? JSON.parse(text) : null; },
  };
  await eventsHandler(req, res);
  return res;
}

const squash = text => text.replace(/\s+/g, ' ').trim();
/** 운영자 세션 확인 질의(FROM operators)에 답한다 — 배정 숙소는 MINE 하나. */
const operatorRow = { active: true, password_hash: HASH, property_ids: [MINE] };

/** 가짜 트랜잭션 연결 — 항목 하나(숙소·상태·대상)를 들고 질의를 순서대로 기록한다. */
function fakeClient({ property = MINE, status = 'open', targetRef = 'binary_sensor.fixture_door', grade = 'A' } = {}) {
  const sql = [];
  const params = [];
  return {
    sql, params,
    client: {
      async query(text, values) {
        sql.push(squash(text));
        params.push(values);
        if (text.includes('SELECT property_id FROM device_maintenance_items')) return { rows: [{ property_id: property }] };
        if (text.includes('FOR UPDATE OF i')) {
          return { rows: [{ id: ITEM_ID, property_id: property, check_id: 'DM-01', target_ref: targetRef, status, verdict: 'action', reason: '3시간째 끊김', target_name: '현관 문 센서', target_grade: grade, history: [] }] };
        }
        if (text.startsWith('UPDATE device_maintenance_items')) {
          return { rows: [{ id: ITEM_ID, property_id: property, check_id: 'DM-01', target_ref: targetRef, status: values[1], verdict: 'action', reason: '3시간째 끊김', scheduled_for: values[2] }] };
        }
        return { rows: [] };
      },
      release() {},
    },
  };
}

describe('로그인', () => {
  for (const method of ['GET', 'POST']) {
    test(`${method} — 로그인이 없으면 DB 에 닿기 전에 401, Pi 키로도 열리지 않는다`, async t => {
      env(t);
      const query = t.mock.method(Pool.prototype, 'query', async () => assert.fail('SQL 에 닿으면 안 된다'));
      const connect = t.mock.method(Pool.prototype, 'connect', async () => assert.fail('SQL 에 닿으면 안 된다'));
      for (const headers of [{}, { 'x-pi-secret': PI_KEY }, { cookie: `${COOKIE_NAME}=forged.token` }]) {
        const res = await call({ method, id: method === 'POST' ? ITEM_ID : null, body: { action: 'schedule', input: { date: '2099-01-01' } }, headers });
        assert.equal(res.code, 401, JSON.stringify(headers));
      }
      assert.equal(query.mock.callCount() + connect.mock.callCount(), 0);
    });
  }

  test('정지된 운영자 계정은 401 — 항목을 묻지 않는다', async t => {
    env(t);
    const sql = [];
    t.mock.method(Pool.prototype, 'query', async text => { sql.push(squash(text)); return { rows: [{ ...operatorRow, active: false }] }; });
    const res = await call({ headers: { cookie: opCookie() } });
    assert.equal(res.code, 401);
    assert.ok(sql.every(s => s.includes('FROM operators')), '세션 확인 말고는 묻지 않는다');
  });

  test('보기 전용 데모는 읽기·쓰기 모두 403', async t => {
    env(t, { PROPOS_DATA_PROFILE: 'demo' });
    const connect = t.mock.method(Pool.prototype, 'connect', async () => assert.fail('SQL 에 닿으면 안 된다'));
    for (const method of ['GET', 'POST']) {
      assert.equal((await call({ method, id: ITEM_ID, headers: { cookie: adminCookie() } })).code, 403);
    }
    assert.equal(connect.mock.callCount(), 0);
  });
});

describe('GET /api/events/device-maintenance', () => {
  test('관리자 — 숙소를 제한 없이 묻는다, 응답은 { properties, generatedAt }', async t => {
    const fetches = env(t);
    const calls = [];
    t.mock.method(Pool.prototype, 'query', async (text, values) => { calls.push([squash(text), values]); return { rows: [] }; });
    const res = await call({ headers: { cookie: adminCookie() } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.properties, []);
    assert.ok(!Number.isNaN(Date.parse(res.body.generatedAt)));
    const [registry] = calls.filter(([s]) => s.includes('FROM device_registry'));
    assert.deepEqual(registry[1], [null, ['A', 'B', 'C', 'HUB']], '관리자는 숙소 제한 없음, 허브만 있는 숙소도');
    assert.ok(!calls.some(([s]) => s.includes('FROM operators')), '관리자는 계정 표를 읽지 않는다');
    assert.deepEqual(fetches, []);
  });

  test('운영자 — 배정된 숙소만 묻는다', async t => {
    env(t);
    const calls = [];
    t.mock.method(Pool.prototype, 'query', async (text, values) => {
      calls.push([squash(text), values]);
      return { rows: text.includes('FROM operators') ? [operatorRow] : [] };
    });
    const res = await call({ headers: { cookie: opCookie() } });
    assert.equal(res.code, 200);
    const [registry] = calls.filter(([s]) => s.includes('FROM device_registry'));
    assert.deepEqual(registry[1], [[MINE], ['A', 'B', 'C']], '운영자는 배정된 숙소만, 허브만 있는 숙소는 빼고');
  });

  test('운영자에게 숙소가 하나도 없으면 빈 목록 — 기기 표를 묻지 않는다', async t => {
    env(t);
    const calls = [];
    t.mock.method(Pool.prototype, 'query', async text => { calls.push(squash(text)); return { rows: text.includes('FROM operators') ? [{ ...operatorRow, property_ids: [] }] : [] }; });
    const res = await call({ headers: { cookie: opCookie() } });
    assert.deepEqual([res.code, res.body.properties], [200, []]);
    assert.ok(!calls.some(s => s.includes('device_')));
  });
});

describe('GET /api/events/device-maintenance?view=monthly — 월간 기기 점검', () => {
  test('달을 안 주면 지난달(한국) — 응답은 { month, properties, generatedAt }', async t => {
    env(t);
    t.mock.method(Pool.prototype, 'query', async () => ({ rows: [] }));
    const res = await call({ headers: { cookie: adminCookie() }, query: { view: 'monthly' } });
    assert.equal(res.code, 200);
    assert.equal(res.body.month, previousKstMonth(new Date()));
    assert.deepEqual(res.body.properties, []);
  });

  test('운영자 — 배정된 숙소만, 이번 달까지 고를 수 있다', async t => {
    env(t);
    const calls = [];
    t.mock.method(Pool.prototype, 'query', async (text, values) => {
      calls.push([squash(text), values]);
      return { rows: text.includes('FROM operators') ? [operatorRow] : [] };
    });
    const month = kstMonthOf(new Date());
    const res = await call({ headers: { cookie: opCookie() }, query: { view: 'monthly', month } });
    assert.deepEqual([res.code, res.body.month], [200, month]);
    assert.deepEqual(calls.find(([s]) => s.includes('FROM device_registry'))[1], [[MINE], ['A', 'B', 'C']]);
  });

  test('달 형식이 틀리거나 앞으로의 달이면 400 — 기기 표를 묻지 않는다', async t => {
    env(t);
    const calls = [];
    t.mock.method(Pool.prototype, 'query', async text => { calls.push(squash(text)); return { rows: [] }; });
    for (const month of ['2026-13', '2026-1', '', ['2026-11'], '9999-01']) {
      const res = await call({ headers: { cookie: adminCookie() }, query: { view: 'monthly', month } });
      assert.equal(res.code, 400, JSON.stringify(month));
    }
    assert.ok(!calls.some(s => s.includes('device_')));
  });

  test('로그인이 없으면 DB 전에 401', async t => {
    env(t);
    const query = t.mock.method(Pool.prototype, 'query', async () => assert.fail('SQL 에 닿으면 안 된다'));
    assert.equal((await call({ query: { view: 'monthly' } })).code, 401);
    assert.equal(query.mock.callCount(), 0);
  });
});

describe('POST /api/events/device-maintenance/:id', () => {
  const session = role => ({ cookie: role === 'admin' ? adminCookie() : opCookie() });
  const asOperator = t => t.mock.method(Pool.prototype, 'query', async text => ({ rows: text.includes('FROM operators') ? [operatorRow] : [] }));

  test('예정 — 한 트랜잭션: 숙소 잠금 → 항목 잠금 → 바꾸기(이력 한 줄) → COMMIT, 200', async t => {
    const fetches = env(t);
    asOperator(t);
    const fake = fakeClient();
    t.mock.method(Pool.prototype, 'connect', async () => fake.client);
    const date = new Date(Date.now() + 2 * 86_400_000 + 9 * 3_600_000).toISOString().slice(0, 10);
    const res = await call({ method: 'POST', id: ITEM_ID, body: { action: 'schedule', input: { date } }, headers: session('operator') });
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(res.body.item.status, 'scheduled');
    const order = ['BEGIN', 'SELECT property_id FROM device_maintenance_items', 'pg_advisory_xact_lock', 'FOR UPDATE OF i', 'UPDATE device_maintenance_items SET status=$2, scheduled_for=$3', 'COMMIT'];
    let at = -1;
    for (const step of order) {
      const next = fake.sql.findIndex((s, i) => i > at && s.includes(step));
      assert.ok(next > at, `${step} 순서`);
      at = next;
    }
    const update = fake.params[fake.sql.findIndex(s => s.startsWith('UPDATE device_maintenance_items'))];
    const history = JSON.parse(update.at(-1));
    assert.deepEqual(history.map(h => [h.event, h.by]), [['scheduled', 'operator']], '이력에는 역할만(개인 정보 없음)');
    assert.deepEqual(fetches, [], '기록만 바꾼다 — HA·Slack 으로 나가지 않는다');
  });

  test('관리자 조치함 — 원인과 함께, 이력의 by 는 admin', async t => {
    env(t);
    const fake = fakeClient();
    t.mock.method(Pool.prototype, 'connect', async () => fake.client);
    const res = await call({ method: 'POST', id: ITEM_ID, body: { action: 'act', input: { cause: 'battery_replaced', note: '교체' } }, headers: session('admin') });
    assert.equal(res.code, 200);
    const update = fake.params[fake.sql.findIndex(s => s.startsWith('UPDATE device_maintenance_items'))];
    assert.equal(update[1], 'acted');
    assert.ok(update.includes('battery_replaced'));
    assert.deepEqual(JSON.parse(update.at(-1)).map(h => [h.event, h.by, h.cause]), [['acted', 'admin', 'battery_replaced']]);
  });

  test('운영자 — 배정 밖 숙소의 항목은 없는 것처럼 404, 잠그거나 바꾸지 않는다', async t => {
    env(t);
    asOperator(t);
    const fake = fakeClient({ property: OTHER });
    t.mock.method(Pool.prototype, 'connect', async () => fake.client);
    const res = await call({ method: 'POST', id: ITEM_ID, body: { action: 'act', input: { cause: 'unknown' } }, headers: session('operator') });
    assert.equal(res.code, 404);
    assert.ok(!fake.sql.some(s => s.includes('pg_advisory_xact_lock') || s.startsWith('UPDATE')));
  });

  for (const [label, over] of [['허브 대상(hub:)', { targetRef: 'hub:watcher' }], ['대장의 허브 기기', { grade: 'HUB' }]]) {
    test(`운영자 — ${label} 항목은 404(관리자 전용), 관리자는 된다`, async t => {
      env(t);
      asOperator(t);
      const operatorFake = fakeClient(over);
      t.mock.method(Pool.prototype, 'connect', async () => operatorFake.client);
      const denied = await call({ method: 'POST', id: ITEM_ID, body: { action: 'act', input: { cause: 'unknown' } }, headers: session('operator') });
      assert.equal(denied.code, 404);
      assert.ok(!operatorFake.sql.some(s => s.startsWith('UPDATE')));
      const adminFake = fakeClient(over);
      Pool.prototype.connect.mock.mockImplementation(async () => adminFake.client);
      const allowed = await call({ method: 'POST', id: ITEM_ID, body: { action: 'act', input: { cause: 'unknown' } }, headers: session('admin') });
      assert.equal(allowed.code, 200);
    });
  }

  test('항목 번호가 UUID 가 아니면 DB 에 닿기 전에 404', async t => {
    env(t);
    const connect = t.mock.method(Pool.prototype, 'connect', async () => assert.fail('SQL 에 닿으면 안 된다'));
    for (const id of [null, 'not-a-uuid', "x' OR 1=1 --"]) {
      assert.equal((await call({ method: 'POST', id, body: { action: 'act', input: { cause: 'unknown' } }, headers: session('admin') })).code, 404, String(id));
    }
    assert.equal(connect.mock.callCount(), 0);
  });

  test('거절 — 모르는 동작·깨진 본문 400, 끝난 항목·조치함 다시 누르기 409, 바꾸지 않는다', async t => {
    env(t);
    const cases = [
      [{ action: 'close' }, {}, 400, 'UNKNOWN_ACTION'],
      ['not json', {}, 400, 'UNKNOWN_ACTION'],
      [{ action: 'act', input: { cause: 'magic' } }, {}, 400, 'INVALID_INPUT'],
      [{ action: 'act', input: { cause: 'unknown' } }, { status: 'confirmed' }, 409, 'ITEM_CLOSED'],
      [{ action: 'act', input: { cause: 'unknown' } }, { status: 'acted' }, 409, 'NOT_ALLOWED'],
    ];
    for (const [body, over, code, errorCode] of cases) {
      const fake = fakeClient(over);
      t.mock.method(Pool.prototype, 'connect', async () => fake.client);
      const res = await call({ method: 'POST', id: ITEM_ID, body, headers: session('admin') });
      assert.deepEqual([res.code, res.body.code], [code, errorCode], JSON.stringify(body));
      assert.ok(!fake.sql.some(s => s.startsWith('UPDATE')));
      Pool.prototype.connect.mock.restore();
    }
  });
});
