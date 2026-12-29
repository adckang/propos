/**
 * TC-RUNTIME-SERVER-ERROR-LEDGER — 서버 오류(5xx) 기록과 밤 결산 한 줄(DEC-35, error_observability.md 10.2).
 *
 * 운영 로그는 Vercel 에 1시간만 남는다(2026-12-14 확인). 5xx 응답이 나가면 오류 경계가 KV 에 남긴다 —
 * 최근 200건(server_errors:recent: 요청 번호·상태·code·operation·가린 원인 한 줄), 14일. 응답은 쓰기를 마친 뒤에 끝난다.
 * 같은 곳·상태·code 는 인스턴스마다 10분에 한 번만 쓰고 그 사이 반복은 다음 기록의 repeats 로 — 5초마다 묻는 워처 상태가 KV 를 채우지 않게.
 * 밤 결산은 지난 결산 뒤에 쌓인 것을 곳별로 묶어 한 줄로 붙이고, Slack 이 받았을 때만 "보고함"으로 적는다. 0건이면 붙이지 않는다.
 * KV 설정이 없으면(시험·로컬) 아무것도 하지 않고, 기록하다 실패해도 응답 내용은 그대로다.
 * 4xx 는 남기지 않는다 — 사람이 고쳐야 하는 거절(code 목록의 ledger 칸, Pi·서버 이상 기준 어긋남)만 남기고 밤 결산에 그 말을 붙인다(DEC-41).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { withErrorBoundary } from '../../server/observability/httpBoundary.js';
import {
  _setServerErrorKvForTest, recordServerError, serverErrorsSinceReport, SERVER_ERROR_KEYS, startServerErrorRecord,
} from '../../server/observability/serverErrorLedger.js';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';
import { useEnv } from '../helpers/sandbox.js';

const NOW = Date.parse('2026-12-14T13:00:00.000Z'); // KST 12-14 22:00
const HOUR = 3_600_000;

function fakeKv({ fail, execDelay } = {}) {
  const store = new Map(), lists = new Map(), ttl = new Map(), calls = [];
  const guard = name => { calls.push(name); if (fail?.includes(name)) throw new Error(`fixture kv ${name} down`); };
  const kv = {
    store, lists, ttl, calls,
    async expire(k, s) { guard('expire'); ttl.set(k, s); return 1; },
    async lpush(k, ...v) { guard('lpush'); const l = lists.get(k) ?? []; l.unshift(...v.reverse()); lists.set(k, l); return l.length; },
    async ltrim(k, a, b) { guard('ltrim'); lists.set(k, (lists.get(k) ?? []).slice(a, b + 1)); return 'OK'; },
    // MULTI — 쌓은 명령을 exec 에서 한 번에(@upstash/redis 의 multi() 모양)
    multi() {
      const queued = [];
      const chain = {
        lpush: (...a) => { queued.push(['lpush', a]); return chain; },
        ltrim: (...a) => { queued.push(['ltrim', a]); return chain; },
        expire: (...a) => { queued.push(['expire', a]); return chain; },
        async exec() {
          guard('exec');
          if (execDelay) await execDelay();
          const out = [];
          for (const [name, args] of queued) out.push(await kv[name](...args));
          return out;
        },
      };
      return chain;
    },
    // @vercel/kv 는 JSON 으로 저장한 값을 읽을 때 객체로 돌려준다 — 그대로 흉내
    async lrange(k, a, b) { guard('lrange'); return (lists.get(k) ?? []).slice(a, b + 1).map(v => (typeof v === 'string' ? JSON.parse(v) : v)); },
    async get(k) { guard('get'); return store.get(k) ?? null; },
    async set(k, v, o) { guard('set'); store.set(k, v); if (o?.ex) ttl.set(k, o.ex); return 'OK'; },
  };
  return kv;
}
const useKv = (t, kv) => { _setServerErrorKvForTest(kv); t.after(() => _setServerErrorKvForTest(undefined)); return kv; };
const entry = (minutesAgo, n, extra = {}) => ({ at: new Date(NOW - minutesAgo * 60_000).toISOString(), requestId: `req_${String(n).padStart(12, '0')}`,
  status: 500, code: 'INTERNAL_ERROR', operation: 'cleaning.jobs', cause: 'Error: fixture', ...extra });

describe('recordServerError — what is kept', () => {
  test('one MULTI: the recent list keeps 200 for 14 days, newest first', async t => {
    const kv = useKv(t, fakeKv());
    for (let i = 0; i < 202; i++) assert.equal(await recordServerError({ requestId: `req_${i}`, status: 500 }, { now: NOW }), true);
    assert.equal(kv.calls.filter(c => c === 'exec').length, 202, 'one round trip per record');
    assert.equal(kv.lists.get(SERVER_ERROR_KEYS.recent).length, 200);
    assert.equal(kv.ttl.get(SERVER_ERROR_KEYS.recent), 14 * 24 * 3600);
    const [newest] = await kv.lrange(SERVER_ERROR_KEYS.recent, 0, 0);
    assert.deepEqual(newest, { at: new Date(NOW).toISOString(), requestId: 'req_201', status: 500 });
  });
  test('no KV settings (tests, local): nothing happens, and the boundary does not wait', async t => {
    useEnv(t, { KV_REST_API_URL: undefined, KV_REST_API_TOKEN: undefined });
    assert.equal(await recordServerError({ requestId: 'req_x', status: 500 }, { now: NOW }), false);
    assert.equal(startServerErrorRecord({ requestId: 'req_x', status: 500 }, { now: NOW }), null);
  });
  test('KV down or hanging: false, one warning, never throws', async t => {
    const warnings = []; t.mock.method(console, 'warn', line => warnings.push(String(line)));
    useKv(t, fakeKv({ fail: ['exec'] }));
    assert.equal(await recordServerError({ requestId: 'req_x', status: 500 }, { now: NOW }), false);
    _setServerErrorKvForTest(fakeKv({ execDelay: () => new Promise(() => {}) }));
    const started = Date.now();
    assert.equal(await recordServerError({ requestId: 'req_y', status: 500 }, { now: NOW, timeoutMs: 30 }), false);
    assert.ok(Date.now() - started < 1_000, 'a hanging KV cannot hold the request');
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /server-errors/);
  });
});

describe('startServerErrorRecord — repeats of one place are written once per 10 minutes', () => {
  const at = minutes => NOW + minutes * 60_000;
  const e = (n, extra = {}) => ({ requestId: `req_${n}`, status: 503, code: 'DEPENDENCY_UNAVAILABLE', operation: 'monitoring.state', ...extra });

  test('the Pi is off and the screen asks every 5 seconds: one write, the rest counted into the next one', async t => {
    const kv = useKv(t, fakeKv());
    assert.equal(await startServerErrorRecord(e(1), { now: at(0) }), true);
    for (let i = 0; i < 119; i++) assert.equal(startServerErrorRecord(e(i + 2), { now: at(i / 12) }), null); // 10분 동안 5초마다
    assert.equal(await startServerErrorRecord(e(200), { now: at(10) }), true);
    const kept = await kv.lrange(SERVER_ERROR_KEYS.recent, 0, 10);
    assert.deepEqual(kept.map(x => [x.requestId, x.repeats]), [['req_200', 119], ['req_1', undefined]]);
  });
  test('another place, status or code is its own: a real 500 is never held back by the polling 503s', async t => {
    const kv = useKv(t, fakeKv());
    await startServerErrorRecord(e(1), { now: at(0) });
    assert.equal(await startServerErrorRecord(e(2, { status: 500, code: 'INTERNAL_ERROR' }), { now: at(1) }), true);
    assert.equal(await startServerErrorRecord(e(3, { operation: 'cleaning.jobs' }), { now: at(1) }), true);
    assert.equal(startServerErrorRecord(e(4), { now: at(2) }), null);
    assert.equal((await kv.lrange(SERVER_ERROR_KEYS.recent, 0, 10)).length, 3);
  });
});

describe('serverErrorsSinceReport — the evening line', () => {
  test('nothing since the last report: no line', async t => {
    const kv = useKv(t, fakeKv());
    kv.store.set(SERVER_ERROR_KEYS.reportedAt, NOW - HOUR);
    kv.lists.set(SERVER_ERROR_KEYS.recent, [entry(120, 1)]);
    assert.equal((await serverErrorsSinceReport(kv, { now: NOW })).line, null);
  });
  test('errors since the last report: grouped by place and status, unexpected 500s first, newest request number each, "외 N곳"', async t => {
    const kv = useKv(t, fakeKv());
    kv.store.set(SERVER_ERROR_KEYS.reportedAt, NOW - 24 * HOUR);
    const watcher = { operation: 'monitoring.state', status: 503, code: 'DEPENDENCY_UNAVAILABLE' };
    kv.lists.set(SERVER_ERROR_KEYS.recent, [
      entry(3, 9, { ...watcher, repeats: 119 }), entry(5, 8, { operation: 'cron.morning', status: 504 }), entry(8, 7, { operation: 'ha.states', status: 503 }),
      entry(10, 6), entry(13, 5, watcher), entry(20, 4), entry(25 * 60, 1),
    ]);
    const { line } = await serverErrorsSinceReport(kv, { now: NOW });
    assert.equal(line, '⚠ 서버 오류 *125건* — cleaning.jobs 500 ×2 (req_000000000006) · monitoring.state 503 ×121 (req_000000000009) · cron.morning 504 (req_000000000008) 외 1곳');
  });
  test('a rejection the operator has to fix says what it is in Korean (DEC-41) — grouped apart from other answers of the same place', async t => {
    const kv = useKv(t, fakeKv());
    kv.store.set(SERVER_ERROR_KEYS.reportedAt, NOW - 24 * HOUR);
    const mismatch = { operation: 'events.write', status: 422, code: 'ANOMALY_CRITERION_MISMATCH' };
    kv.lists.set(SERVER_ERROR_KEYS.recent, [entry(3, 4, mismatch), entry(5, 3, { operation: 'events.write' }), entry(8, 2, { ...mismatch, repeats: 4 })]);
    assert.equal((await serverErrorsSinceReport(kv, { now: NOW })).line,
      '⚠ 서버 오류 *7건* — events.write 500 (req_000000000003) · events.write 422 이상 기준이 Pi와 달라요 ×6 (req_000000000004)');
  });
  test('never reported before: the last 24 hours', async t => {
    const kv = useKv(t, fakeKv());
    kv.lists.set(SERVER_ERROR_KEYS.recent, [entry(60, 2), entry(25 * 60, 1)]);
    assert.equal((await serverErrorsSinceReport(kv, { now: NOW })).line, '⚠ 서버 오류 *1건* — cleaning.jobs 500 (req_000000000002)');
  });
  test('the whole kept list (200) is inside the window: older ones may have been cut, "N건 이상"', async t => {
    const kv = useKv(t, fakeKv());
    kv.lists.set(SERVER_ERROR_KEYS.recent, Array.from({ length: 200 }, (_, i) => entry(i + 1, 200 - i)));
    assert.match((await serverErrorsSinceReport(kv, { now: NOW })).line, /^⚠ 서버 오류 \*200건 이상\* — cleaning\.jobs 500 ×200 /);
    kv.lists.set(SERVER_ERROR_KEYS.recent, [...kv.lists.get(SERVER_ERROR_KEYS.recent).slice(0, 199), entry(25 * 60, 1)]);
    assert.match((await serverErrorsSinceReport(kv, { now: NOW })).line, /^⚠ 서버 오류 \*199건\* — /);
  });
  test('markReported writes the time the list was read (errors after the read go to the next evening)', async t => {
    const kv = useKv(t, fakeKv());
    kv.lists.set(SERVER_ERROR_KEYS.recent, [entry(5, 1)]);
    const report = await serverErrorsSinceReport(kv, { now: NOW });
    assert.equal(kv.store.has(SERVER_ERROR_KEYS.reportedAt), false, 'reading does not mark');
    await report.markReported();
    assert.equal(kv.store.get(SERVER_ERROR_KEYS.reportedAt), NOW);
  });
  test('KV down: no line, nothing thrown, marking does nothing', async t => {
    t.mock.method(console, 'warn', () => {});
    const kv = useKv(t, fakeKv({ fail: ['lrange', 'get', 'set'] }));
    const report = await serverErrorsSinceReport(kv, { now: NOW });
    assert.equal(report.line, null);
    await report.markReported();
  });
});

describe('the error boundary records each 5xx response once', () => {
  const res = () => ({ statusCode: 200, headersSent: false, setHeader() {}, getHeader() {},
    status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; this.headersSent = true; return this; }, end() { return this; } });
  const recorded = kv => (kv.lists.get(SERVER_ERROR_KEYS.recent) ?? []).map(v => (typeof v === 'string' ? JSON.parse(v) : v));

  test('a thrown error: one record with the response request number, status, code, operation and a masked cause', async t => {
    t.mock.method(console, 'error', () => {});
    const kv = useKv(t, fakeKv());
    const r = res();
    await withErrorBoundary('cleaning', async () => { throw new Error('boom for guest@example.com at https://x.invalid/secret/path'); })(
      { method: 'GET', url: '/api/cleaning/jobs', query: { slug: ['jobs'] } }, r);
    const [one, ...rest] = recorded(kv);
    assert.deepEqual(rest, []);
    assert.equal(one.requestId, r.body.requestId);
    assert.equal(one.status, 500); assert.equal(one.code, 'INTERNAL_ERROR'); assert.equal(one.operation, 'cleaning.jobs');
    assert.match(one.cause, /^Error: boom/);
    assert.doesNotMatch(one.cause, /guest@example\.com|secret\/path/);
  });
  test('a handler that answers 503 itself is recorded too (no cause)', async t => {
    t.mock.method(console, 'warn', () => {});
    const kv = useKv(t, fakeKv());
    const r = res();
    await withErrorBoundary('monitoring', async (_req, out) => out.status(503).json({ error: '워처가 준비 중이에요' }))(
      { method: 'GET', url: '/api/monitoring/state', query: { slug: ['state'] } }, r);
    const [one] = recorded(kv);
    assert.equal(one.status, 503); assert.equal(one.requestId, r.body.requestId); assert.equal(one.operation, 'monitoring.state');
    assert.equal(one.cause, undefined);
  });
  test('a handler that asks the sender to try again later (5xx on purpose) is logged but not recorded; a failure in the same request still is', async t => {
    const warnings = []; t.mock.method(console, 'warn', line => warnings.push(String(line))); t.mock.method(console, 'error', () => {});
    const kv = useKv(t, fakeKv());
    const { markRetryRequest } = await import('../../server/observability/httpBoundary.js');
    const request = { method: 'POST', url: '/api/cleaning/gmail-webhook', query: { slug: ['gmail-webhook'] } };
    const r = res();
    await withErrorBoundary('cleaning', async (_req, out) => { markRetryRequest(out); return out.status(503).end(); })(request, r);
    assert.equal(r.statusCode, 503);
    assert.deepEqual(recorded(kv), []);
    assert.equal(warnings.filter(line => line.includes('"status":503')).length, 1, 'still findable in the log');
    await withErrorBoundary('cleaning', async (_req, out) => { markRetryRequest(out); throw new Error('boom'); })(request, res());
    assert.deepEqual(recorded(kv).map(e => e.status), [500], 'the mark never hides a thrown error');
  });
  test('home tunnel down (HA relay got Cloudflare 530) is logged but not recorded — the watcher stop (DM-23) already reports it; other HA failures still are', async t => {
    // 2026-12-21~29: 집 터널이 끊긴 동안 화면의 HA 호출이 ha.template 5xx 로 쌓여 밤 결산에 감시 멈춤 줄과 같은 멈춤이 한 번 더 나왔다
    const errors = []; t.mock.method(console, 'error', line => errors.push(String(line))); t.mock.method(console, 'warn', () => {});
    const kv = useKv(t, fakeKv());
    useEnv(t, { PROPOS_HA_BASE_URL: 'https://ha.invalid', PROPOS_HA_TOKEN: 'fixture-ha-token' });
    const { handleVercelTemplate } = await import('../../server/haApiHandlers.js');
    const request = { method: 'POST', url: '/api/ha/template', query: { slug: ['template'] }, body: { template: '{{ 1 }}' } };
    const original = globalThis.fetch;
    try {
      globalThis.fetch = async () => ({ ok: false, status: 530, text: async () => 'tunnel error' });
      const down = res();
      await withErrorBoundary('ha', handleVercelTemplate)(request, down);
      assert.equal(down.statusCode, 502);
      assert.deepEqual(recorded(kv), [], 'not a server fault — the stop is reported once by DM-23');
      assert.ok(errors.some(line => /HA template 530/.test(line)), 'still in the log');
      globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'ha broke' });
      await withErrorBoundary('ha', handleVercelTemplate)(request, res());
      assert.deepEqual(recorded(kv).map(e => [e.operation, e.status]), [['ha.template', 502]], 'HA itself failing is still recorded');
    } finally { globalThis.fetch = original; }
  });
  test('4xx and 2xx are not recorded', async t => {
    const kv = useKv(t, fakeKv());
    await withErrorBoundary('cleaning', async (_req, out) => out.status(404).json({ error: '없어요' }))({ method: 'GET', url: '/api/cleaning/x' }, res());
    await withErrorBoundary('cleaning', async (_req, out) => out.status(200).json({ ok: true }))({ method: 'GET', url: '/api/cleaning/x' }, res());
    assert.deepEqual(recorded(kv), []);
  });
  test('a 4xx the operator has to fix — Pi and server anomaly criteria differ (DEC-41) — is recorded and logged; other 4xx stay out', async t => {
    // Pi 는 422 를 "다시 보내도 같은 거절"로 따로 두고 넘어간다 — 여기에 남기지 않으면 밤 결산에도 안 나와 아무도 모른다
    const warnings = []; t.mock.method(console, 'warn', line => warnings.push(String(line)));
    const kv = useKv(t, fakeKv());
    const { AppError } = await import('../../src/domain/appError.js');
    const r = res();
    await withErrorBoundary('events', async () => {
      throw new AppError('ANOMALY_CRITERION_MISMATCH', '소음 감지 기준이 서버와 달라요', { status: 422 });
    })({ method: 'POST', url: '/api/events/write', query: { slug: ['write'] } }, r);
    assert.equal(r.statusCode, 422);
    assert.equal(r.body.code, 'ANOMALY_CRITERION_MISMATCH');
    assert.equal(r.body.error, '소음 감지 기준이 서버와 달라요', '4xx 문장은 그대로 — Pi 상태에서 볼 수 있게');
    const [one, ...rest] = recorded(kv);
    assert.deepEqual(rest, []);
    assert.equal(one.status, 422); assert.equal(one.code, 'ANOMALY_CRITERION_MISMATCH'); assert.equal(one.operation, 'events.write');
    assert.equal(one.requestId, r.body.requestId);
    assert.match(one.cause, /소음 감지 기준이 서버와 달라요/);
    assert.equal(warnings.filter(line => line.includes(r.body.requestId)).length, 1, 'findable in the log by request number');
    // 같은 422 라도 사람이 고칠 일이 아닌 code(숙소 없음 등)는 남기지 않는다
    await withErrorBoundary('events', async (_req, out) => out.status(422).json({ error: 'Unknown property' }))(
      { method: 'POST', url: '/api/events/device-health', query: { slug: ['device-health'] } }, res());
    assert.equal(recorded(kv).length, 1);
  });
  test('a real response ends only after the KV write is done (work after the response may be stopped)', async t => {
    t.mock.method(console, 'error', () => {});
    let release;
    const kv = useKv(t, fakeKv({ execDelay: () => new Promise(r => { release = r; }) }));
    const ended = [];
    const r = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, getHeader(k) { return this.headers[k]; },
      status(c) { this.statusCode = c; return this; },
      json(b) { return this.end(JSON.stringify(b)); }, // Vercel 의 res.json 처럼 res.end 로 보낸다
      end(chunk) { ended.push(chunk); return this; } };
    const done = withErrorBoundary('cleaning', async () => { throw new Error('boom'); })({ method: 'GET', url: '/api/cleaning/jobs' }, r);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(ended, [], 'not ended while the record is being written');
    release();
    await done;
    assert.equal(ended.length, 1);
    assert.match(JSON.parse(ended[0]).error, /요청 번호 req_/);
    assert.equal(recorded(kv).length, 1);
  });
  test('a failure after a 200 was sent is recorded too (afterResponse)', async t => {
    t.mock.method(console, 'error', () => {});
    const kv = useKv(t, fakeKv());
    const r = res();
    await withErrorBoundary('cleaning', async (_req, out) => { out.status(200).json({ ok: true }); throw new Error('later write failed'); })(
      { method: 'POST', url: '/api/cleaning/jobs', query: { slug: ['jobs'] } }, r);
    assert.equal(r.statusCode, 200);
    const [one] = recorded(kv);
    assert.equal(one.afterResponse, true); assert.equal(one.status, 500); assert.match(one.requestId, /^req_[0-9a-f]{12}$/);
    assert.match(one.cause, /^Error: later write failed/);
  });
  test('a handler that logs the error and then answers 500 itself keeps the cause', async t => {
    t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {});
    const kv = useKv(t, fakeKv());
    const { logHandledError } = await import('../../server/observability/httpBoundary.js');
    await withErrorBoundary('cleaning', async (_req, out) => {
      logHandledError(out, new Error('db said no'));
      return out.status(500).json({ error: '저장하지 못했어요' });
    })({ method: 'POST', url: '/api/cleaning/jobs', query: { slug: ['jobs'] } }, res());
    assert.match(recorded(kv)[0].cause, /^Error: db said no/);
  });
  test('a KV failure while recording leaves the response as it was', async t => {
    t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {});
    useKv(t, fakeKv({ fail: ['exec'] }));
    const r = res();
    await withErrorBoundary('cleaning', async () => { throw new Error('boom'); })({ method: 'GET', url: '/api/cleaning/jobs' }, r);
    assert.equal(r.statusCode, 500);
    assert.match(r.body.error, /요청 번호 req_/);
  });
});

describe('evening summary carries the line', () => {
  async function evening(behavior) {
    const { default: handler } = await actualCronModule();
    const io = installCronIO({ behavior: { countPeriodEvents: () => ({ checkIns: 0, checkOuts: 0, anomalies: 0, energyWaste: 0 }),
      getStatsForPeriod: async () => ({ stats: { occupied: 0, vacant: 1, cleaning: 0, anomalyCount: 0 } }), queryEvents: async () => [], ...behavior } });
    try {
      const res = cronResponse();
      await handler({ method: 'GET', url: '/api/cron/evening', query: {}, headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
      return { res, io };
    } finally { io.restore(); }
  }
  const summary = io => io.calls.filter(c => c.name === 'postSlack').map(c => c.args[0]).find(text => text.startsWith('🌙'));

  test('a line before the dashboard link, marked reported after Slack took it', async () => {
    let marked = 0;
    const { res, io } = await evening({ postSlack: async () => true,
      serverErrorsSinceReport: async () => ({ line: '⚠ 서버 오류 *1건* — req_000000000001(cleaning.jobs 500)', markReported: async () => { marked++; } }) });
    assert.equal(res.code, 200);
    const lines = summary(io).split('\n');
    assert.equal(lines.at(-2), '⚠ 서버 오류 *1건* — req_000000000001(cleaning.jobs 500)');
    assert.match(lines.at(-1), /^→ /);
    assert.equal(marked, 1);
  });
  test('Slack did not take the summary: not marked, so the next evening reports them again', async () => {
    let marked = 0;
    await evening({ postSlack: async () => false,
      serverErrorsSinceReport: async () => ({ line: '⚠ 서버 오류 *1건* — req_000000000001(cleaning.jobs 500)', markReported: async () => { marked++; } }) });
    assert.equal(marked, 0);
  });
  test('no errors: the summary has no such line', async () => {
    const { io } = await evening({ postSlack: async () => true, serverErrorsSinceReport: async () => ({ line: null, markReported: async () => {} }) });
    assert.doesNotMatch(summary(io), /서버 오류/);
  });
});
