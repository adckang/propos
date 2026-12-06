// ACT-08 단계 ⑥-2 — 관리자 청소 설정 API를 실제 라우터로 실행한다.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { cleaningDeclineFixture } from '../helpers/cleaningDeclineFixture.js';
import { createSessionToken } from '../../server/auth/operatorAuth.js';

async function actualAdminRoute(t, { responses = [], expectedErrors = 0, notify, ...options } = {}) {
  const f = await cleaningDeclineFixture({ ...options, responses, notify: notify ?? (async () => ({ ok: true })) });
  t.after(() => {
    try {
      assert.equal(f.pendingResponses, 0, 'all scripted DB results consumed');
      assert.deepEqual(f.unexpectedQueries, [], 'no hidden unexpected SQL');
      assert.equal(f.errors.length, expectedErrors, 'only planned failures logged');
      assert.deepEqual(f.blocked, [], 'no unmocked external I/O');
      assert.deepEqual(globalThis.__productionFetchTrap?.calls ?? [], [], 'no production requests');
    } finally { f.restore(); }
  });
  return { ...f, send({ method = 'GET', url, body, headers = {}, ...request }) {
    const cookie = 'propos_session=' + createSessionToken(process.env, Date.now(), { role: 'admin' });
    return f.invoke({ method, url, body, ...request, headers: { cookie, ...headers } });
  } };
}

describe('actual bootstrap handler — target month dates', () => {
  const property = { property_id: 'fixture-bootstrap', google_calendar_id: 'fixture-calendar',
    checkout_hour: 11, cleaning_duration_hours: 2.5, data_origin: 'REAL' };
  for (const [month, count, last] of [
    ['2026-09', 30, '2026-09-30'], ['2026-02', 28, '2026-02-28'],
    ['2024-02', 29, '2024-02-29'], ['2026-12', 31, '2026-12-31'],
  ]) test(`${month} passes its complete date set to the actual blocker policy`, async t => {
    const dates = Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
    const f = await actualAdminRoute(t, { responses: [[property], dates.map(day => ({ day }))], calendar: {} });
    const res = await f.send({ method: 'POST', url: '/api/cleaning/bootstrap',
      body: { property_id: property.property_id, month } });
    assert.equal(res.code, 200); assert.deepEqual(res.body, { ok: true, created: 0, skipped: count });
    assert.deepEqual(f.queries[0].params, [property.property_id]);
    assert.deepEqual(f.queries[1].params, [property.property_id, dates]);
    assert.equal(f.queries[1].params[1].at(-1), last);
    assert.deepEqual(f.calendarRequests, []);
  });

  test('an invalid month currently falls back to the current KST month', async t => {
    const realNow = Date.now;
    Date.now = () => Date.parse('2026-10-31T15:00:00.000Z');
    t.after(() => { Date.now = realNow; });
    const dates = Array.from({ length: 30 }, (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`);
    const f = await actualAdminRoute(t, { responses: [[property], dates.map(day => ({ day }))], calendar: {} });
    const res = await f.send({ method: 'POST', url: '/api/cleaning/bootstrap',
      body: { property_id: property.property_id, month: '2026-9' } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, created: 0, skipped: 30 });
    assert.deepEqual(f.queries[1].params, [property.property_id, dates]);
  });
});

describe('actual Gmail Watch handler', () => {
  test('returns the current 500 response before OAuth when GOOGLE_PUBSUB_TOPIC is absent', async t => {
    const f = await actualAdminRoute(t, { environment: { GOOGLE_PUBSUB_TOPIC: '' } });
    const res = await f.send({ method: 'POST', url: '/api/cleaning/gmail-watch', body: {} });
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, { error: 'GOOGLE_PUBSUB_TOPIC 환경변수 없음', code: 'CONFIG_MISSING' });
    assert.deepEqual(f.tokenCalls, []); assert.deepEqual(f.calendarRequests, []);
  });

  test('posts the real Watch payload and stores a seven-day expiration with one-hour TTL margin', async t => {
    const realNow = Date.now;
    const now = Date.parse('2026-11-18T03:00:00.000Z');
    Date.now = () => now;
    t.after(() => { Date.now = realNow; });
    const expiration = String(now + 7 * 24 * 60 * 60 * 1000);
    const topicName = 'projects/fixture/topics/gmail-watch';
    const f = await actualAdminRoute(t, { environment: { GOOGLE_PUBSUB_TOPIC: topicName },
      calendar: { methods: ['POST'], kv: { get: async () => null, set: async () => 'OK' },
        fetch: async () => new Response(JSON.stringify({ historyId: 'fixture-history', expiration }), { status: 200 }) } });
    const res = await f.send({ method: 'POST', url: '/api/cleaning/gmail-watch', body: {} });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, historyId: 'fixture-history', expiration });
    assert.equal(f.calendarRequests.length, 1);
    assert.equal(f.calendarRequests[0].url, 'https://gmail.googleapis.com/gmail/v1/users/me/watch');
    assert.deepEqual(JSON.parse(f.calendarRequests[0].options.body), {
      topicName, labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE',
    });
    assert.deepEqual(f.kvCalls.map(call => call.args), [
      ['gmail_watch_expiration', expiration, { ex: 7 * 24 * 60 * 60 + 3600 }],
      ['token_health:gmail_watch:last_renewed_at', now, { ex: 60 * 24 * 60 * 60 }],
      ['token_health:gmail_watch:failing_since'],
    ]);
  });

  test('a successful manual registration clears the previous Gmail Watch failure state', async t => {
    const deleted = [];
    const f = await actualAdminRoute(t, { environment: { GOOGLE_PUBSUB_TOPIC: 'projects/fixture/topics/gmail-watch' },
      calendar: { methods: ['POST'], kv: {
        get: async key => key === 'token_health:gmail_watch:failing_since' ? Date.now() - 60_000 : null,
        set: async () => 'OK',
        del: async key => { deleted.push(key); return 1; },
      }, fetch: async () => new Response(JSON.stringify({ historyId: 'fixture-history' }), { status: 200 }) } });
    const res = await f.send({ method: 'POST', url: '/api/cleaning/gmail-watch', body: {} });
    assert.equal(res.code, 200);
    assert.deepEqual(deleted, [
      'token_health:gmail_watch:failing_since',
      'token_health:gmail_watch:last_alert_at',
    ]);
  });
});

describe('actual property handler — iCal persistence contract', () => {
  const propertyId = 'fixture-property';
  const name = 'Fixture Property';
  const icalUrl = 'https://www.airbnb.com/calendar/ical/fixture.ics';

  async function saveProperty(t, body) {
    const saved = { property_id: propertyId, name, ...body };
    const f = await actualAdminRoute(t, { responses: [[], [], [saved]] });
    const res = await f.send({ method: 'POST', url: '/api/cleaning/properties',
      body: { property_id: propertyId, name, ...body } });
    return { f, res };
  }

  test('passes ical_url to the actual upsert parameter', async t => {
    const { f, res } = await saveProperty(t, { ical_url: icalUrl });
    assert.equal(res.code, 200); assert.equal(f.queries[2].params[7], icalUrl);
  });

  test('omitted ical_url is null and the actual conflict clause preserves the stored value', async t => {
    const { f } = await saveProperty(t, {});
    assert.equal(f.queries[2].params[7], null);
    assert.match(f.queries[2].sql, /ical_url=COALESCE\(\$8,property_cleaning_config\.ical_url\)/);
  });

  test('rejects a missing name before querying the database', async t => {
    const f = await actualAdminRoute(t);
    const res = await f.send({ method: 'POST', url: '/api/cleaning/properties', body: { property_id: propertyId } });
    assert.equal(res.code, 400); assert.deepEqual(res.body, { error: 'property_id, name 필수', code: 'VALIDATION_FAILED' });
    assert.deepEqual(f.queries, []);
  });

  test('omitted hours are passed as null instead of copied test defaults', async t => {
    const { f } = await saveProperty(t, {});
    assert.equal(f.queries[2].params[2], null);
    assert.equal(f.queries[2].params[3], null);
  });

  test('admin property listing returns the actual stored ical_url field', async t => {
    const row = { property_id: propertyId, name, ical_url: icalUrl, google_calendar_id: 'fixture-calendar' };
    const f = await actualAdminRoute(t, { responses: [[row]] });
    const res = await f.send({ url: '/api/cleaning/properties' });
    assert.equal(res.code, 200); assert.deepEqual(res.body, [row]);
    assert.match(f.queries[0].sql, /SELECT p\.\*/);
  });
});
