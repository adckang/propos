/**
 * s27 — Worker 앱 헬스체크 실제 크론 핸들러 테스트
 *
 * 예전 테스트는 30일/7일 판정과 Slack 문구를 이 파일에 다시 구현했다. 여기서는
 * /api/cron/worker-health-check를 실행해 실제 SQL, 실행 순서, 응답, Slack 경계를 검증한다.
 */

import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';
import { internalErrorBody } from '../helpers/errorEnvelope.js';

let handler;
before(async () => { ({ default: handler } = await actualCronModule()); });
after(() => { delete globalThis.__cronHandlerIO; });
afterEach(() => {
  assert.deepEqual(globalThis.__productionFetchTrap?.calls ?? [], [], 'no production requests');
});

function dbSequence(...results) {
  let index = 0;
  return async () => {
    if (index >= results.length) throw new Error(`unexpected worker-health query ${index + 1}`);
    const result = results[index++];
    if (result instanceof Error) throw result;
    return result;
  };
}

async function runHealth(t, { deactivated = 0, stale = [], behavior = {} } = {}) {
  const fixture = installCronIO({
    behavior: {
      'db.query': dbSequence(
        { rows: [], rowCount: deactivated },
        { rows: stale, rowCount: stale.length },
      ),
      ...behavior,
    },
  });
  const res = cronResponse();
  // 한 시험에서 여러 날을 이어 돌리므로 실행이 끝날 때마다 바로 되돌린다
  try {
    await handler({
      method: 'GET',
      url: '/api/cron/worker-health-check',
      query: {},
      headers: { authorization: 'Bearer fixture-cron-secret' },
    }, res);
  } finally { fixture.restore(); }
  return { fixture, res };
}

const sqlCalls = fixture => fixture.calls
  .filter(call => call.name === 'db.query')
  .map(call => call.args[0].replace(/\s+/g, ' ').trim());

const slackMessages = fixture => fixture.calls
  .filter(call => call.name === 'postSlack')
  .map(call => call.args[0]);

async function healthDatabase(t) {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE cleaners (name TEXT, phone TEXT, last_seen_at TIMESTAMPTZ, fcm_status TEXT, id SERIAL);
    BEGIN;
  `);
  return db;
}

async function queryHealthDatabase(db, sql, params) {
  const result = await db.query(sql, params);
  return { rows: result.rows, rowCount: result.affectedRows };
}

describe('actual worker-health cron — database contract', () => {
  test('30일 초과 active를 먼저 inactive로 바꾸고, 남은 active 중 7일 초과를 조회한다', async t => {
    const { fixture, res } = await runHealth(t);
    const [deactivateSql, staleSql] = sqlCalls(fixture);

    assert.match(deactivateSql, /^UPDATE cleaners SET fcm_status = 'inactive'/i);
    assert.match(deactivateSql, /WHERE fcm_status = 'active'/i);
    assert.match(deactivateSql, /last_seen_at < NOW\(\) - INTERVAL '30 days'/i);
    assert.doesNotMatch(deactivateSql, /last_seen_at\s*<=/i);

    assert.match(staleSql, /^SELECT id, name, last_seen_at FROM cleaners/i);
    assert.match(staleSql, /WHERE fcm_status = 'active'/i);
    assert.match(staleSql, /last_seen_at < NOW\(\) - INTERVAL '7 days'/i);
    assert.match(staleSql, /ORDER BY last_seen_at ASC/i);
    assert.doesNotMatch(staleSql, /last_seen_at\s*<=/i);

    assert.deepEqual(res.body, { ok: true, deactivated: 0, stale: 0 });
    assert.equal(fixture.names().at(-1), 'db.end');
  });

  test('30일 전환 뒤 7일 목록을 조회하므로 같은 실행에서 전환된 직원은 경고 목록에서 빠진다', async t => {
    const db = await healthDatabase(t);
    await db.exec(`
      INSERT INTO cleaners VALUES
        ('InactiveNow', NULL, NOW() - INTERVAL '30 days 1 millisecond', 'active'),
        ('Just30Days', NULL, NOW() - INTERVAL '30 days', 'active'),
        ('JustOver7Days', NULL, NOW() - INTERVAL '7 days 1 millisecond', 'active'),
        ('Just7Days', NULL, NOW() - INTERVAL '7 days', 'active'),
        ('PreviouslyInactive', NULL, NOW() - INTERVAL '30 days', 'inactive');
    `);
    const { rows: [{ now }] } = await db.query('SELECT NOW() AS now');
    t.mock.timers.enable({ apis: ['Date'], now });
    const { fixture, res } = await runHealth(t, {
      behavior: { 'db.query': (sql, params) => queryHealthDatabase(db, sql, params) },
    });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, deactivated: 1, stale: 2 });
    assert.deepEqual(slackMessages(fixture), [
      '[PROPOS] 🟡 Worker 앱 장기 미접속 (2명)\n  • Just30Days — 30일 미접속\n  • JustOver7Days — 7일 미접속',
      '[PROPOS] 🟠 Worker 앱 비활성 전환 — 1명 (30일 미접속)',
    ]);
    const { rows } = await db.query('SELECT name, fcm_status FROM cleaners ORDER BY name');
    assert.deepEqual(rows.map(row => [row.name, row.fcm_status]), [
      ['InactiveNow', 'inactive'], ['Just30Days', 'active'], ['Just7Days', 'active'],
      ['JustOver7Days', 'active'], ['PreviouslyInactive', 'inactive'],
    ]);
  });

  test('null last_seen_at은 두 SQL의 엄격한 비교에서 제외하고 별도 미기록 문구를 만들지 않는다', async t => {
    const db = await healthDatabase(t);
    await db.exec("INSERT INTO cleaners VALUES ('FirstLogin', NULL, NULL, 'active')");
    const { fixture, res } = await runHealth(t, {
      behavior: { 'db.query': (sql, params) => queryHealthDatabase(db, sql, params) },
    });
    assert.deepEqual(slackMessages(fixture), []);
    assert.deepEqual(res.body, { ok: true, deactivated: 0, stale: 0 });
    assert.deepEqual((await db.query('SELECT fcm_status, last_seen_at FROM cleaners')).rows, [
      { fcm_status: 'active', last_seen_at: null },
    ]);
  });
});

describe('actual worker-health cron — response and Slack messages', () => {
  test('대상 없으면 Slack 없이 0건 성공 응답을 반환한다', async t => {
    const { fixture, res } = await runHealth(t);
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, deactivated: 0, stale: 0 });
    assert.deepEqual(slackMessages(fixture), []);
  });

  test('7일 초과 active 목록은 조회 순서대로 인원·이름·경과 일수를 알린다', async t => {
    const realNow = Date.now;
    Date.now = () => Date.parse('2026-11-18T00:00:00.000Z');
    t.after(() => { Date.now = realNow; });
    const stale = [
      { name: '김청소', phone: '010-1111-1111', last_seen_at: '2026-11-08T00:00:00.000Z' },
      { name: '이청소', phone: '010-2222-2222', last_seen_at: '2026-11-10T12:00:00.000Z' },
    ];
    const { fixture, res } = await runHealth(t, { stale });

    assert.deepEqual(res.body, { ok: true, deactivated: 0, stale: 2 });
    assert.deepEqual(slackMessages(fixture), [
      '[PROPOS] 🟡 Worker 앱 장기 미접속 (2명)\n  • 김청소 — 10일 미접속\n  • 이청소 — 7일 미접속',
    ]);
  });

  test('이름이 없거나 빈칸이면 전화번호 대신 "이름 없음"을 쓰고 경과 일수는 내림한다 (RF-57·RF-60)', async t => {
    const realNow = Date.now;
    Date.now = () => Date.parse('2026-11-18T00:00:00.000Z');
    t.after(() => { Date.now = realNow; });
    const { fixture } = await runHealth(t, { stale: [
      { name: null, phone: '010-3333-3333', last_seen_at: '2026-11-09T01:00:00.000Z' },
      { name: '  ', phone: '010-4444-4444', last_seen_at: '2026-11-10T00:00:00.000Z' },
    ] });
    assert.deepEqual(slackMessages(fixture), [
      '[PROPOS] 🟡 Worker 앱 장기 미접속 (2명)\n  • 이름 없음 — 8일 미접속\n  • 이름 없음 — 8일 미접속',
    ]);
    assert.doesNotMatch(slackMessages(fixture).join('\n'), /010-/, 'Slack에는 전화번호를 싣지 않는다');
  });

  test('30일 초과 전환 건수는 별도 Slack과 응답에 반영한다', async t => {
    const { fixture, res } = await runHealth(t, { deactivated: 3 });
    assert.deepEqual(res.body, { ok: true, deactivated: 3, stale: 0 });
    assert.deepEqual(slackMessages(fixture), [
      '[PROPOS] 🟠 Worker 앱 비활성 전환 — 3명 (30일 미접속)',
    ]);
  });

  test('경고 목록과 전환 건수가 모두 있으면 경고를 먼저, 전환을 나중에 알린다', async t => {
    const realNow = Date.now;
    Date.now = () => Date.parse('2026-11-18T00:00:00.000Z');
    t.after(() => { Date.now = realNow; });
    const { fixture, res } = await runHealth(t, { deactivated: 2, stale: [
      { name: '이청소', phone: '010-2222-2222', last_seen_at: '2026-11-10T00:00:00.000Z' },
    ] });
    assert.deepEqual(res.body, { ok: true, deactivated: 2, stale: 1 });
    assert.deepEqual(slackMessages(fixture), [
      '[PROPOS] 🟡 Worker 앱 장기 미접속 (1명)\n  • 이청소 — 8일 미접속',
      '[PROPOS] 🟠 Worker 앱 비활성 전환 — 2명 (30일 미접속)',
    ]);
  });
});

describe('actual worker-health cron — 7일째 한 번만 알린다 (DEC-32)', () => {
  const NOW = new Date('2026-11-18T00:00:00.000Z');
  const kim = { id: 1, name: '김청소', last_seen_at: new Date('2026-11-10T00:00:00.000Z') };
  const lee = { id: 2, name: '이청소', last_seen_at: new Date('2026-11-10T12:00:00.000Z') };
  const memory = () => {
    const store = new Map(), sets = [];
    return { store, sets, behavior: {
      'kv.get': async key => store.get(key) ?? null,
      'kv.set': async (key, value, options) => { store.set(key, value); sets.push([key, value, options]); return 'OK'; },
    } };
  };
  const freeze = t => t.mock.timers.enable({ apis: ['Date'], now: NOW });

  test('알린 담당자는 다음 날 다시 알리지 않고, 새로 7일을 넘긴 담당자만 알린다', async t => {
    freeze(t);
    const kv = memory();
    const first = await runHealth(t, { stale: [kim], behavior: kv.behavior });
    assert.deepEqual(slackMessages(first.fixture), ['[PROPOS] 🟡 Worker 앱 장기 미접속 (1명)\n  • 김청소 — 8일 미접속']);
    assert.deepEqual(kv.sets, [['worker_inactive_alert:1', '2026-11-10T00:00:00.000Z', { ex: 40 * 86_400 }]]);
    const next = await runHealth(t, { stale: [kim, lee], behavior: kv.behavior });
    assert.deepEqual(slackMessages(next.fixture), ['[PROPOS] 🟡 Worker 앱 장기 미접속 (1명)\n  • 이청소 — 7일 미접속']);
    assert.deepEqual(next.res.body, { ok: true, deactivated: 0, stale: 2 }, '응답의 건수는 지금 미접속인 전체');
    const again = await runHealth(t, { stale: [kim, lee], behavior: kv.behavior });
    assert.deepEqual(slackMessages(again.fixture), []);
  });

  test('다시 접속했다가 또 7일을 넘기면 새로 한 번 알린다', async t => {
    freeze(t);
    const kv = memory();
    kv.store.set('worker_inactive_alert:1', '2026-10-01T00:00:00.000Z'); // 지난번 미접속 때 알린 기록
    const { fixture } = await runHealth(t, { stale: [kim], behavior: kv.behavior });
    assert.equal(slackMessages(fixture).length, 1);
    assert.equal(kv.store.get('worker_inactive_alert:1'), '2026-11-10T00:00:00.000Z');
  });

  test('Slack 이 받지 않으면 알린 것으로 남기지 않아 다음 날 다시 보낸다', async t => {
    freeze(t);
    const kv = memory();
    await runHealth(t, { stale: [kim], behavior: { ...kv.behavior, postSlack: async () => false } });
    assert.deepEqual(kv.sets, []);
    const { fixture } = await runHealth(t, { stale: [kim], behavior: kv.behavior });
    assert.equal(slackMessages(fixture).length, 1);
  });

  test('알린 기록을 읽거나 쓰지 못하면 빠뜨리지 않는 쪽으로 — 알리고 작업은 끝난다', async t => {
    freeze(t);
    const { fixture, res } = await runHealth(t, { stale: [kim], behavior: {
      'kv.get': async () => { throw new Error('kv down'); }, 'kv.set': async () => { throw new Error('kv down'); },
    } });
    assert.equal(res.code, 200);
    assert.equal(slackMessages(fixture).length, 1);
  });
});

describe('actual worker-health cron — failure boundary', () => {
  test('inactive UPDATE 실패는 500이고 조회·Slack 없이 DB를 닫는다', async t => {
    const { fixture, res } = await runHealth(t, { behavior: {
      'db.query': dbSequence(new Error('deactivate failed')),
    } });
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, internalErrorBody());
    assert.deepEqual(fixture.names(), ['db.pool', 'db.query', 'db.end']);
  });

  test('7일 목록 조회 실패는 이미 끝난 UPDATE를 되돌리지 않고 500을 반환한다', async t => {
    const { fixture, res } = await runHealth(t, { behavior: {
      'db.query': dbSequence({ rows: [], rowCount: 2 }, new Error('stale query failed')),
    } });
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, internalErrorBody());
    assert.deepEqual(fixture.names(), ['db.pool', 'db.query', 'db.query', 'db.end']);
  });

  test('장기 미접속 Slack 실패는 전환 알림 전 500으로 끝난다', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-18T00:00:00.000Z') });
    const { fixture, res } = await runHealth(t, {
      deactivated: 1,
      stale: [{ name: '김청소', phone: '010-1111-1111', last_seen_at: '2026-11-01T00:00:00.000Z' }],
      behavior: { postSlack: new Error('slack failed') },
    });
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, internalErrorBody());
    assert.deepEqual(slackMessages(fixture), ['[PROPOS] 🟡 Worker 앱 장기 미접속 (1명)\n  • 김청소 — 17일 미접속']);
    assert.deepEqual(fixture.names(), ['db.pool', 'db.query', 'db.query', 'kv.get', 'postSlack', 'db.end'], '못 보냈으면 알렸다고 남기지 않는다');
  });
});
