/**
 * s168 — 기기 점검 수신 경로 (/api/events/device-health · device-registry, TC-DEV-HEALTH-API).
 * 실제 api/events/[...slug].js 를 가짜 DB 연결로 돌린다: Pi 키가 없으면 DB 에 닿기 전에 401, 형식이 틀리면 400,
 * 모르는 숙소는 422(Pi 가 버린다), 저장은 한 트랜잭션.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Pool } from 'pg';
import eventsHandler from '../../api/events/[...slug].js';
import { runDeviceWatchdog } from '../../server/deviceHealthStore.js';
import { useEnv } from '../helpers/sandbox.js';

const SECRET = 'fixture-pi-key';
const now = () => new Date().toISOString();
const PAYLOAD = () => ({
  property_id: 'fixture-property',
  run: { kind: 'hourly', started_at: now(), source_ref: 'pi:fixture:hourly:1', device_count: 1 },
  results: [{ checkId: 'DM-01', targetRef: 'light.fixture', verdict: 'action', reason: '2시간째 끊김', todo: '기기 전원·배터리·연결을 확인하세요' }],
  records: [],
});

function env(t) {
  useEnv(t, { PROPOS_DATA_PROFILE: 'hybrid', PROPOS_PI_SECRET: SECRET, POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none' });
  t.mock.method(Pool.prototype, 'end', async () => {});
}

async function call({ method = 'POST', action, body, headers = { 'x-pi-secret': SECRET }, query = {} }) {
  const req = Object.assign(Readable.from(method === 'POST' ? [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))] : []), {
    method, url: `/api/events/${action}`, query: { slug: [action], ...query }, headers,
  });
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
  await eventsHandler(req, res);
  return res;
}

/** 가짜 DB 연결 — 트랜잭션 안의 질의를 순서대로 기록한다. */
function fakeClient({ insertedRun = true, failOn = null } = {}) {
  const sql = [];
  return {
    sql,
    client: {
      async query(text, params) {
        sql.push(text.replace(/\s+/g, ' ').trim());
        if (failOn && text.includes(failOn.match)) throw Object.assign(new Error('fixture'), { code: failOn.code });
        if (text.includes('INSERT INTO device_check_runs')) return { rows: insertedRun ? [{ id: 'run-1', received_at: now() }] : [] };
        return { rows: [] };
      },
      release() {},
    },
  };
}

describe('Pi 키', () => {
  for (const [method, action] of [['POST', 'device-health'], ['GET', 'device-registry']]) {
    test(`${method} ${action} — 키가 없거나 틀리면 DB 에 닿기 전에 401`, async t => {
      env(t);
      const query = t.mock.method(Pool.prototype, 'query', async () => assert.fail('SQL 에 닿으면 안 된다'));
      const connect = t.mock.method(Pool.prototype, 'connect', async () => assert.fail('SQL 에 닿으면 안 된다'));
      for (const headers of [{}, { 'x-pi-secret': 'wrong' }]) {
        const res = await call({ method, action, body: PAYLOAD(), headers, query: { property_id: 'fixture-property' } });
        assert.equal(res.code, 401);
      }
      assert.equal(query.mock.callCount() + connect.mock.callCount(), 0);
    });
  }
});

describe('POST /api/events/device-health', () => {
  test('형식이 틀리면 400(문제 칸 목록) — DB 에 닿지 않는다', async t => {
    env(t);
    const connect = t.mock.method(Pool.prototype, 'connect', async () => assert.fail('SQL 에 닿으면 안 된다'));
    for (const body of ['not json', { ...PAYLOAD(), results: [{ checkId: 'DM-18', targetRef: 'hub:watcher', verdict: 'ok', reason: '정상' }] }]) {
      const res = await call({ action: 'device-health', body });
      assert.equal(res.code, 400);
      assert.ok(res.body.issues.length);
    }
    assert.equal(connect.mock.callCount(), 0);
  });

  test('저장은 한 트랜잭션 — 실행 기록 → 항목 반영 → 반영 표시 → COMMIT, 201', async t => {
    env(t);
    const fake = fakeClient();
    t.mock.method(Pool.prototype, 'connect', async () => fake.client);
    const res = await call({ action: 'device-health', body: PAYLOAD() });
    assert.equal(res.code, 201);
    assert.deepEqual(res.body, { status: 'stored', runId: 'run-1', applied: true, items: { opened: 1, updated: 0, closed: 0 }, alerts: [] });
    const order = ['BEGIN', 'pg_advisory_xact_lock', 'INSERT INTO device_check_runs', 'SELECT 1 FROM device_check_runs', 'FROM device_maintenance_items WHERE property_id=$1 AND status', 'INSERT INTO device_maintenance_items', 'UPDATE device_check_runs SET applied=true', 'COMMIT'];
    let at = -1;
    for (const step of order) {
      const next = fake.sql.findIndex((s, i) => i > at && s.includes(step));
      assert.ok(next > at, `${step} 순서`);
      at = next;
    }
  });

  test('같은 실행을 다시 보내면 200 duplicate — 항목을 건드리지 않는다', async t => {
    env(t);
    const fake = fakeClient({ insertedRun: false });
    t.mock.method(Pool.prototype, 'connect', async () => fake.client);
    const res = await call({ action: 'device-health', body: PAYLOAD() });
    assert.deepEqual([res.code, res.body], [200, { status: 'duplicate', alerts: [] }]);
    assert.ok(!fake.sql.some(s => s.includes('device_maintenance_items')));
  });

  test('모르는 숙소(외래 키 위반)는 422 — Pi 가 그 실행을 버린다, 롤백한다', async t => {
    env(t);
    const fake = fakeClient({ failOn: { match: 'INSERT INTO device_check_runs', code: '23503' } });
    t.mock.method(Pool.prototype, 'connect', async () => fake.client);
    const res = await call({ action: 'device-health', body: PAYLOAD() });
    assert.equal(res.code, 422);
    assert.ok(fake.sql.includes('ROLLBACK'));
  });
});

describe('GET /api/events/device-registry', () => {
  test('숙소가 없으면 400, 있으면 대장과 사람 점검 날짜', async t => {
    env(t);
    t.mock.method(Pool.prototype, 'query', async text => {
      if (text.includes('FROM device_registry')) {
        return { rows: [{ property_id: 'fixture-property', entity_id: 'light.fixture', name: '전구', grade: 'B', safety: false, power_type: 'mains',
          related_entity_ids: [], connection_path: 'tuya_cloud', expected_report_interval_hours: '6', last_battery_life_days: null, lifecycle: 'active' }] };
      }
      return { rows: [] };
    });
    assert.equal((await call({ method: 'GET', action: 'device-registry' })).code, 400);
    const res = await call({ method: 'GET', action: 'device-registry', query: { property_id: 'fixture-property' } });
    assert.equal(res.code, 200);
    assert.equal(res.body.entries[0].expectedReportIntervalHours, 6, 'NUMERIC 문자열을 숫자로');
    assert.deepEqual(res.body.humanCheckDates, { 'DM-21': {}, 'DM-22': null });
  });
});

describe('감시의 감시(DM-18) — 숙소별로 따로', () => {
  test('한 숙소의 저장이 실패해도 나머지 숙소는 판정한다 — 실패한 숙소는 결과에 error 로 남는다', async () => {
    const committed = [];
    const pool = {
      async query(text) {
        if (text.includes('FROM device_registry')) return { rows: [{ property_id: 'fixture-a' }, { property_id: 'fixture-b' }] };
        return { rows: [] };
      },
      async connect() {
        let property = null;
        return {
          async query(text, params) {
            if (text.includes('pg_advisory_xact_lock')) property = String(params?.[0] ?? '').replace('device-items:', '');
            if (text.includes('INSERT INTO device_check_runs') && property === 'fixture-a') throw new Error('fixture lock timeout');
            if (text.includes('INSERT INTO device_check_runs')) return { rows: [{ id: 'run-b', received_at: new Date().toISOString() }] };
            if (text === 'COMMIT') committed.push(property);
            return { rows: [] };
          },
          release() {},
        };
      },
    };
    const outcomes = await runDeviceWatchdog(pool, { now: new Date('2026-12-05T08:00:00+09:00') });
    assert.deepEqual(outcomes.map(o => [o.propertyId, o.verdict]), [['fixture-a', 'error'], ['fixture-b', 'action']]);
    assert.match(outcomes[0].reason, /fixture lock timeout/);
    assert.deepEqual(committed, ['fixture-b']);
  });
});
