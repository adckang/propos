// ACT-08 단계 ⑥-9 — Gmail 웹훅 수신·Watch 등록과 아침 갱신을 실제 핸들러로 검증한다.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleaningDeclineFixture } from '../helpers/cleaningDeclineFixture.js';
import { logLine } from '../helpers/structuredLog.js';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';
import { useEnv } from '../helpers/sandbox.js';

const SECRET = 'fixture-webhook-secret';
const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64');

// ── Gmail 새 메일 알림 (공개 경로 gmail-webhook) ─────────────────────────────
// RF-39: Gmail 알림은 "메일함이 바뀌었다 + 지금 기록 번호"만 준다. 새 메일은 그 번호 "까지"에 들어 있으므로
// 마지막으로 처리한 번호(KV)부터 읽어야 한다 — 예전엔 알림의 번호부터 읽어 새 메일을 늘 놓쳤다.

const LAST = 'gmail_last_history_id';
const LOCK = 'gmail_history_lock';
const RESERVATION_SLACK = '[PROPOS] 📬 에어비앤비 신규 예약 이메일 감지. iCal 재폴링 트리거.';

/** 가짜 Gmail. pages: history.list 응답을 차례로(시작 번호·쪽 표시는 실제 요청 주소로 확인한다) */
function gmailApi({ pages = [{ history: [], historyId: '0' }], subjects = {}, froms = {}, fullMessages = {}, status = 200, fail = false, watch, current = '0' } = {}) {
  let page = 0;
  return async (url, options = {}) => {
    if (fail) throw new Error('fixture gmail outage');
    const u = new URL(url);
    if (u.pathname === '/gmail/v1/users/me/watch' && (options.method ?? 'GET') === 'POST') return { ok: true, status: 200, json: async () => watch };
    if (u.pathname === '/gmail/v1/users/me/profile') return { ok: true, status: 200, json: async () => ({ historyId: current }) };
    if (u.pathname === '/gmail/v1/users/me/history') {
      if (status !== 200) return { ok: false, status, json: async () => ({ error: { code: status } }) };
      return { ok: true, status: 200, json: async () => pages[Math.min(page++, pages.length - 1)] };
    }
    const id = u.pathname.split('/').pop();
    if (u.searchParams.get('format') === 'full') return { ok: true, status: 200, json: async () => fullMessages[id] };
    return { ok: true, status: 200, json: async () => ({ payload: { headers: [
      { name: 'Subject', value: subjects[id] ?? '' },
      ...(froms[id] ? [{ name: 'From', value: froms[id] }] : []),
    ] } }) };
  };
}

/** KV 한 곳(값·NX·만료 옵션 기록) */
function memoryKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  const writes = [];
  return {
    store, writes,
    get: async key => (store.has(key) ? store.get(key) : null),
    set: async (key, value, options = {}) => {
      writes.push([key, String(value), options]);
      if (options.nx && store.has(key)) return null;
      store.set(key, String(value)); return 'OK';
    },
    del: async key => { const had = store.delete(key); return had ? 1 : 0; },
  };
}

async function gmailWebhook(t, { api = gmailApi(), kv = memoryKv(), expectErrors = false, methods = ['GET'], guestComplaint } = {}) {
  const f = await cleaningDeclineFixture({ icalSync: async () => ({}), guestComplaint, calendar: { fetch: api, methods, kv } });
  t.after(() => {
    try {
      assert.equal(f.pendingResponses, 0, 'all scripted DB results consumed');
      assert.deepEqual(f.unexpectedQueries, [], 'no hidden unexpected SQL');
      assert.deepEqual(f.blocked, [], 'no unmocked external I/O');
      if (!expectErrors) assert.deepEqual(f.errors, [], 'no hidden handler errors');
      assert.ok(!kv.store.has(LOCK), 'the processing lock is always released');
      assert.deepEqual(globalThis.__productionFetchTrap?.calls ?? [], [], 'no production requests');
    } finally { f.restore(); }
  });
  const send = ({ method = 'POST', url = `/api/cleaning/gmail-webhook?secret=${SECRET}`, data, rawBody } = {}) =>
    f.invoke({ method, url, headers: {}, rawBody: rawBody ?? JSON.stringify({ message: data === undefined ? {} : { data } }) });
  return { ...f, send, kv };
}
const historyUrls = f => f.calendarRequests.map(r => r.url).filter(u => u.includes('/users/me/history'));

function assertNothingHappened(f) {
  assert.deepEqual(f.tokenCalls, []);
  assert.deepEqual(f.calendarRequests, []);
  assert.deepEqual(f.slackCalls, []);
  assert.deepEqual(f.icalSyncCalls, []);
  assert.deepEqual(f.queries, []);
}

describe('actual gmail-webhook — Pub/Sub new-mail notice', () => {
  test('only POST is accepted', async t => {
    const f = await gmailWebhook(t);
    const res = await f.send({ method: 'GET' });
    assert.equal(res.code, 405);
    assertNothingHappened(f);
  });

  test('a wrong secret is acknowledged with 200 and ignored', async t => {
    const f = await gmailWebhook(t);
    const res = await f.send({ url: '/api/cleaning/gmail-webhook?secret=wrong', data: b64({ historyId: '1' }) });
    assert.equal(res.code, 200);
    assert.equal(res.kind, 'empty');
    assertNothingHappened(f);
    assert.deepEqual(f.kv.writes, []);
  });

  test('a non-JSON body is 400', async t => {
    const f = await gmailWebhook(t);
    const res = await f.send({ rawBody: 'not json' });
    assert.equal(res.code, 400);
    assert.equal(res.kind, 'empty');
    assertNothingHappened(f);
  });

  for (const [label, data] of [
    ['missing message.data', undefined],
    ['message.data with invalid base64 characters', '!!!invalid!!!'],
    ['message.data that is not base64 JSON', b64('!!! not json')],
    ['a payload without historyId', b64({ emailAddress: 'fixture@example.invalid' })],
    ['a historyId that is not a number', b64({ historyId: '12abc' })],
  ]) test(`${label} is acknowledged with 200 without reading Gmail`, async t => {
    const f = await gmailWebhook(t);
    const res = await f.send({ data });
    assert.equal(res.code, 200);
    assertNothingHappened(f);
    assert.deepEqual(f.kv.writes, []);
  });

  test('RF-39: a reservation email is found by reading from the last handled number, not from the notice number', async t => {
    const kv = memoryKv({ [LAST]: '100' });
    const f = await gmailWebhook(t, { kv, api: gmailApi({
      pages: [{ historyId: '106', history: [{ messagesAdded: [{ message: { id: 'm1' } }, { message: { id: 'm2' } }, { message: { id: 'm3' } }] }] }],
      subjects: { m1: 'Weekly digest', m2: 'Reservation confirmed - Fixture Stay', m3: 'Reservation confirmed - Other' },
    }) });
    const res = await f.send({ data: b64({ historyId: '105', emailAddress: 'fixture@example.invalid' }) });
    assert.equal(res.code, 200);
    assert.deepEqual(f.calendarRequests.map(r => r.url), [
      'https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=100&historyTypes=messageAdded',
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/m1?format=metadata&metadataHeaders=Subject&metadataHeaders=From',
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/m2?format=metadata&metadataHeaders=Subject&metadataHeaders=From',
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/m3?format=metadata&metadataHeaders=Subject&metadataHeaders=From',
    ]);
    assert.ok(f.calendarRequests.every(r => r.options.headers.Authorization === 'Bearer fixture-gmail-token'));
    assert.deepEqual(f.slackCalls, [[RESERVATION_SLACK]]);
    assert.equal(f.icalSyncCalls.length, 1);
    assert.equal(f.icalSyncCalls[0][0], f.db);
    assert.ok('kv' in f.icalSyncCalls[0][1]);
    assert.equal(kv.store.get(LAST), '106', 'moves to the newest number Gmail reported');
  });

  test('every page of the mailbox history is read, from the same start number', async t => {
    const kv = memoryKv({ [LAST]: '100' });
    const f = await gmailWebhook(t, { kv, api: gmailApi({
      pages: [{ historyId: '110', nextPageToken: 'p2', history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] },
        { historyId: '110', history: [{ messagesAdded: [{ message: { id: 'm2' } }] }] }],
      subjects: { m1: 'Newsletter', m2: '[Airbnb] 예약 확정 안내' },
    }) });
    await f.send({ data: b64({ historyId: '110' }) });
    assert.deepEqual(historyUrls(f), [
      'https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=100&historyTypes=messageAdded',
      'https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=100&historyTypes=messageAdded&pageToken=p2',
    ]);
    assert.equal(f.icalSyncCalls.length, 1);
    assert.equal(kv.store.get(LAST), '110');
  });

  test('a mixed-case Booking Confirmed subject starts one iCal sync', async t => {
    const kv = memoryKv({ [LAST]: '100' });
    const api = gmailApi({
      pages: [{ historyId: '104', history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] }],
      subjects: { m1: 'Booking Confirmed: Your Stay at Fixture Property' },
    });
    const f = await gmailWebhook(t, { kv, api });
    const res = await f.send({ data: b64({ historyId: '104' }) });
    assert.equal(res.code, 200);
    assert.equal(f.icalSyncCalls.length, 1);
    assert.deepEqual(f.slackCalls, [[RESERVATION_SLACK]]);
  });

  test('an Airbnb reply reads the full message once, stores only classified complaint topics and alerts with the criterion', async t => {
    const text = [
      '%recipient.first_name%', 'https://www.airbnb.co.kr/', 'Fixture 예약(11월 20일~23일)', '',
      'Guest', '오후 3:20', '방이 너무 덥고 습해요', '',
      '답장 보내기', 'https://www.airbnb.co.kr/hosting/thread/987654321', '',
      'https://www.airbnb.co.kr/rooms/123456789',
    ].join('\n');
    const full = { id: 'm1', threadId: 't1', internalDate: String(Date.parse('2026-11-25T10:00:00Z')),
      payload: { headers: [{ name: 'Subject', value: 'Re: Fixture' }, { name: 'From', value: 'Airbnb <automated@airbnb.com>' }],
        parts: [{ mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } }] } };
    const kv = memoryKv({ [LAST]: '6' });
    const api = gmailApi({
      pages: [{ historyId: '7', history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] }],
      subjects: { m1: 'Re: Fixture' }, froms: { m1: 'Airbnb <automated@airbnb.com>' }, fullMessages: { m1: full },
    });
    const label = '게스트 온도 불만 + 온습도 이상 · 기준: 메시지 전후 60분 이내 · 정상 10분 유지 시 해결';
    const f = await gmailWebhook(t, { kv, api, guestComplaint: async () => ({
      propertyId: 'fixture-property', recorded: 2, paired: 1, alerts: [label],
    }) });
    const res = await f.send({ data: b64({ historyId: '7' }) });
    assert.equal(res.code, 200);
    assert.equal(f.guestComplaintCalls.length, 1);
    assert.equal(f.guestComplaintCalls[0][0], f.db);
    assert.deepEqual(f.guestComplaintCalls[0][1], {
      gmailMessageId: 'm1', gmailThreadId: 't1', airbnbRoomId: '123456789', airbnbThreadId: '987654321',
      occurredAt: '2026-11-25T10:00:00.000Z', topics: ['temperature', 'humidity'],
    });
    assert.deepEqual(f.slackCalls, [[`[PROPOS] ⚠️ fixture-property ${label}`, { runbook: 'guest-complaint' }]]);
    assert.deepEqual(f.calendarRequests.filter(request => request.url.includes('format=full')).map(request => request.url), [
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/m1?format=full',
    ]);
  });

  for (const [label, subjects] of [
    ['empty history', {}],
    ['only unrelated, requested or cancelled bookings', {
      m1: 'Reservation request from a guest',
      m2: 'Payment received - Airbnb',
      m3: 'Reservation cancelled - Fixture Property',
    }],
  ]) test(`${label}: nothing is sent, but the Gmail history number moves forward`, async t => {
    const kv = memoryKv({ [LAST]: '100' });
    const messagesAdded = Object.keys(subjects).map(id => ({ message: { id } }));
    const api = gmailApi({ pages: [{ historyId: '104', history: messagesAdded.length ? [{ messagesAdded }] : [] }], subjects });
    const f = await gmailWebhook(t, { kv, api });
    assert.equal((await f.send({ data: b64({ historyId: '103' }) })).code, 200);
    assert.deepEqual(f.slackCalls, []); assert.deepEqual(f.icalSyncCalls, []);
    assert.equal(kv.store.get(LAST), '104', 'Gmail\'s newest number');
  });

  test('a forged huge notice number cannot push the start point past Gmail\'s real number (real notices keep working)', async t => {
    const kv = memoryKv({ [LAST]: '100' });
    const f = await gmailWebhook(t, { kv, api: gmailApi({ pages: [{ historyId: '130', history: [] }, { historyId: '131', history: [{ messagesAdded: [{ message: { id: 'm9' } }] }] }], subjects: { m9: 'Reservation confirmed - Real' } }) });
    await f.send({ data: b64({ historyId: '99999999999999999999' }) });
    assert.equal(kv.store.get(LAST), '130', 'only the number Gmail itself reported is kept');
    await f.send({ data: b64({ historyId: '131' }) });
    assert.equal(f.icalSyncCalls.length, 1, 'the next real notice is still processed');
    assert.equal(kv.store.get(LAST), '131');
    assert.deepEqual(historyUrls(f).map(url => new URL(url).searchParams.get('startHistoryId')), ['100', '130']);
  });

  for (const [subject, triggers] of [
    ['[Airbnb] 예약 확정 안내', true],
    ['BOOKING CONFIRMED: Fixture Stay', true],
    ['Reservation request from a guest', false],
  ]) test(`subject "${subject}" ${triggers ? 'triggers' : 'does not trigger'} the re-sync`, async t => {
    const f = await gmailWebhook(t, { kv: memoryKv({ [LAST]: '6' }), api: gmailApi({ pages: [{ historyId: '7', history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] }], subjects: { m1: subject } }) });
    const res = await f.send({ data: b64({ historyId: '7' }) });
    assert.equal(res.code, 200);
    assert.equal(f.icalSyncCalls.length, triggers ? 1 : 0);
    assert.equal(f.slackCalls.length, triggers ? 1 : 0);
  });

  test('the first notice (no number remembered yet) starts from Gmail\'s own current number and runs one catch-up sync without Slack', async t => {
    const kv = memoryKv();
    const f = await gmailWebhook(t, { kv, api: gmailApi({ current: '480' }) });
    const res = await f.send({ data: b64({ historyId: '500' }) });
    assert.equal(res.code, 200);
    assert.deepEqual(historyUrls(f), [], 'nothing to compare against yet');
    assert.equal(kv.store.get(LAST), '480', 'the start point comes from Gmail, never from the notice');
    assert.equal(f.icalSyncCalls.length, 1, 'cannot tell what was missed, so re-sync once');
    assert.deepEqual(f.slackCalls, []);
  });

  test('if Gmail will not give its current number, nothing is stored or synced (no sync loop on every mailbox change)', async t => {
    const kv = memoryKv();
    const f = await gmailWebhook(t, { kv, api: gmailApi({ current: null }), expectErrors: true });
    const res = await f.send({ data: b64({ historyId: '500' }) });
    assert.equal(res.code, 200);
    assert.equal(kv.store.get(LAST), undefined);
    assert.deepEqual(f.icalSyncCalls, []); assert.deepEqual(f.slackCalls, []);
    assert.ok(f.errors.some(args => logLine(args).tag === 'gmail-webhook'));
  });

  for (const notice of ['150', '200']) test(`a notice not newer than the remembered number (${notice} ≤ 200) is acknowledged without reading Gmail`, async t => {
    const kv = memoryKv({ [LAST]: '200' });
    const f = await gmailWebhook(t, { kv });
    const res = await f.send({ data: b64({ historyId: notice }) });
    assert.equal(res.code, 200);
    assert.deepEqual(f.calendarRequests, []);
    assert.deepEqual(f.icalSyncCalls, []);
    assert.deepEqual(f.slackCalls, []);
    assert.deepEqual(kv.writes.filter(([key]) => key === LAST), []);
    assert.equal(kv.store.get(LAST), '200');
  });

  test('if Gmail no longer has the remembered number (404), it re-syncs once and starts again from the notice', async t => {
    const kv = memoryKv({ [LAST]: '100' });
    const f = await gmailWebhook(t, { kv, api: gmailApi({ status: 404, current: '880' }) });
    const res = await f.send({ data: b64({ historyId: '900' }) });
    assert.equal(res.code, 200);
    assert.deepEqual(f.calendarRequests.map(({ url }) => url), [
      'https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=100&historyTypes=messageAdded',
      'https://gmail.googleapis.com/gmail/v1/users/me/profile',
    ]);
    assert.equal(f.icalSyncCalls.length, 1); assert.deepEqual(f.slackCalls, []);
    assert.equal(kv.store.get(LAST), '880', 'restarts from Gmail\'s current number');
  });

  for (const [label, api] of [['a Gmail outage', gmailApi({ fail: true })], ['a Gmail 500', gmailApi({ status: 500 })]]) {
    test(`${label} keeps the remembered number so the next notice reads the same range again`, async t => {
      const kv = memoryKv({ [LAST]: '100' });
      const f = await gmailWebhook(t, { kv, api, expectErrors: true });
      const res = await f.send({ data: b64({ historyId: '120' }) });
      assert.equal(res.code, 200);
      assert.deepEqual(f.slackCalls, []); assert.deepEqual(f.icalSyncCalls, []);
      assert.equal(kv.store.get(LAST), '100');
      assert.ok(f.errors.some(args => logLine(args).tag === 'gmail-webhook'));
    });
  }

  test('while another notice is being handled, the new one asks Pub/Sub to deliver it again later (503)', async t => {
    const kv = memoryKv({ [LAST]: '100', [LOCK]: '1' });
    const f = await gmailWebhook(t, { kv });
    const res = await f.send({ data: b64({ historyId: '120' }) });
    assert.equal(res.code, 503);
    assert.deepEqual(f.calendarRequests, []);
    assert.deepEqual(f.icalSyncCalls, []);
    assert.deepEqual(f.slackCalls, []);
    assert.deepEqual(kv.writes, [[LOCK, '1', { nx: true, ex: 60 }]]);
    assert.equal(kv.store.get(LAST), '100');
    kv.store.delete(LOCK); // 다른 요청이 잡고 있던 잠금 — 이 시험이 푼 게 아님을 분명히
  });

  test('asking for a later delivery is not a server error: nothing goes into the server error record (the evening summary stays quiet)', async t => {
    useEnv(t, { KV_REST_API_URL: 'https://kv.invalid', KV_REST_API_TOKEN: 'fixture' }); // 서버 오류 기록(DEC-35)이 켜지게 — KV 는 아래 가짜
    t.mock.method(console, 'warn', () => {});
    const kv = memoryKv({ [LAST]: '100', [LOCK]: '1' });
    const pushed = [];
    const chain = { lpush: (_key, value) => { pushed.push(value); return chain; }, ltrim: () => chain, expire: () => chain, exec: async () => [] };
    kv.multi = () => chain;
    const f = await gmailWebhook(t, { kv });
    const res = await f.send({ data: b64({ historyId: '120' }) });
    assert.equal(res.code, 503);
    assert.deepEqual(pushed, []);
    kv.store.delete(LOCK);
  });

  test('the lock expires on its own (1 minute) so a crashed handler cannot block notices forever', async t => {
    const kv = memoryKv({ [LAST]: '100' });
    const f = await gmailWebhook(t, { kv, api: gmailApi({ pages: [{ historyId: '101', history: [] }] }) });
    await f.send({ data: b64({ historyId: '101' }) });
    assert.deepEqual(kv.writes.find(([key]) => key === LOCK)?.[2], { nx: true, ex: 60 });
  });

  test('the /api/gmail/webhook vercel.json rewrite reaches the same handler', async t => {
    const rule = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')).rewrites
      .find(r => r.source === '/api/gmail/webhook');
    assert.ok(rule);
    const f = await gmailWebhook(t);
    const res = await f.send({ url: `${rule.destination}&secret=${SECRET}`, rawBody: 'not json' });
    assert.equal(res.code, 400);
  });
});

describe('actual gmail-watch registration — remembers where to start reading', () => {
  const now = Date.parse('2026-11-17T00:00:00Z');
  const expiration = String(Date.parse('2026-11-24T00:00:00Z'));
  async function register(t, kv) {
    t.mock.method(Date, 'now', () => now);
    const before = process.env.GOOGLE_PUBSUB_TOPIC;
    process.env.GOOGLE_PUBSUB_TOPIC = 'projects/fixture/topics/gmail';
    t.after(() => { if (before === undefined) delete process.env.GOOGLE_PUBSUB_TOPIC; else process.env.GOOGLE_PUBSUB_TOPIC = before; });
    const f = await gmailWebhook(t, { kv, methods: ['GET', 'POST'], api: gmailApi({ watch: { historyId: '777', expiration } }) });
    const { createSessionToken } = await import('../../server/auth/operatorAuth.js');
    const cookie = 'propos_session=' + createSessionToken(process.env, Date.now(), { role: 'admin' });
    return f.invoke({ method: 'POST', url: '/api/cleaning/gmail-watch', headers: { cookie } });
  }
  test('with no number remembered, the watch reply becomes the starting point', async t => {
    const kv = memoryKv();
    const res = await register(t, kv);
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, historyId: '777', expiration });
    assert.equal(kv.store.get(LAST), '777');
    assert.deepEqual(kv.writes.find(([key]) => key === 'gmail_watch_expiration'),
      ['gmail_watch_expiration', expiration, { ex: 7 * 86_400 + 3600 }]);
  });
  test('an already remembered number is kept, so mail between the two is not skipped', async t => {
    const kv = memoryKv({ [LAST]: '500' });
    const res = await register(t, kv);
    assert.equal(res.code, 200);
    assert.equal(kv.store.get(LAST), '500');
    assert.deepEqual(kv.writes.filter(([key]) => key === LAST), [[LAST, '777', { nx: true }]]);
  });
});

// ── 아침 정기 작업 — Gmail 구독 갱신(요일이 아니라 마지막 갱신 뒤 경과 시간) ───────

const TUESDAY_0800_KST = '2026-11-16T23:00:00.000Z';
const MONDAY_0800_KST = '2026-11-22T23:00:00.000Z';
const WEEK = 7 * 24 * 3600 * 1000;

async function morning(t, { now = TUESDAY_0800_KST, due = true, topic = 'projects/fixture/topics/gmail', reply } = {}) {
  const realNow = Date.now, realFetch = globalThis.fetch, realTopic = process.env.GOOGLE_PUBSUB_TOPIC;
  Date.now = () => Date.parse(now);
  if (topic) process.env.GOOGLE_PUBSUB_TOPIC = topic; else delete process.env.GOOGLE_PUBSUB_TOPIC;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    if (String(url) !== 'https://gmail.googleapis.com/gmail/v1/users/me/watch') throw new Error(`Unexpected fetch ${url}`);
    requests.push({ url: String(url), options });
    return reply ? reply() : { ok: true, json: async () => ({ historyId: '1', expiration: String(Date.parse(now) + WEEK) }) };
  };
  const { default: handler } = await actualCronModule();
  const fixture = installCronIO({ behavior: {
    isRenewalDue: async (_kv, name) => due && name === 'gmail_watch',
    getGmailToken: async () => 'fixture-gmail-token',
  } });
  t.after(() => {
    fixture.restore(); Date.now = realNow; globalThis.fetch = realFetch;
    if (realTopic === undefined) delete process.env.GOOGLE_PUBSUB_TOPIC; else process.env.GOOGLE_PUBSUB_TOPIC = realTopic;
  });
  const res = cronResponse();
  await handler({ method: 'GET', url: '/api/cron/morning', query: {}, headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
  // Calendar Watch 기록(캘린더 목록을 읽을 때마다 부르는 복구 확인 포함)은 s80 이 본다 — 여기서는 Gmail Watch 만
  const named = name => fixture.calls.filter(c => c.name === name && !String(c.args?.[1]).startsWith('calendar_watch')).map(c => c.args);
  return { res, requests, named };
}

describe('actual morning cron — Gmail Watch renewal by elapsed time', () => {
  test('when due, renews the watch, stores the expiration, marks it renewed and reports it', async t => {
    const { res, requests, named } = await morning(t);
    assert.equal(res.code, 200);
    assert.deepEqual(named('isRenewalDue').find(a => a[1] === 'gmail_watch').slice(1), ['gmail_watch', 5.5 * 24 * 3600 * 1000]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(requests[0].options.headers, { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-gmail-token' });
    assert.deepEqual(JSON.parse(requests[0].options.body),
      { topicName: 'projects/fixture/topics/gmail', labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE' });
    const expiration = String(Date.parse(TUESDAY_0800_KST) + WEEK);
    assert.deepEqual(named('kv.set').map(a => [a[0], a[1], a[2]]), [['gmail_watch_expiration', expiration, { ex: 7 * 24 * 3600 + 3600 }],
      ['gmail_last_history_id', '1', { nx: true }]], 'RF-39: the renewal number becomes the start point only if none is remembered');
    assert.deepEqual(named('markRenewed').map(a => a[1]), ['gmail_watch']);
    assert.deepEqual(named('reportTokenSuccess').map(a => a.slice(1, 3)), [['gmail_watch', 'Gmail Watch 갱신']]);
    // 만료는 화요일 08:00 KST + 7일 = 11-24 08:00 KST(UTC로는 11-23) — 한국 날짜로 알린다(RF-49)
    assert.ok(named('postSlack').some(a => a[0] === '[PROPOS] 📬 Gmail Watch 자동 갱신 완료 (만료: 2026-11-24)'), JSON.stringify(named('postSlack')));
    assert.equal(res.body.ran.at(-1), 'gmail-watch-renewed');
    assert.deepEqual(named('reportTokenFailure'), []);
  });

  test('a KST Monday does not renew on its own when the last renewal is recent', async t => {
    const { res, requests, named } = await morning(t, { now: MONDAY_0800_KST, due: false });
    assert.equal(res.code, 200);
    assert.deepEqual(requests, []);
    assert.deepEqual(named('markRenewed'), []);
    assert.deepEqual(named('reportTokenSuccess'), []);
    assert.ok(!res.body.ran.includes('gmail-watch-renewed'));
  });

  test('without a Pub/Sub topic nothing is requested, marked or reported', async t => {
    const { res, requests, named } = await morning(t, { topic: null });
    assert.deepEqual(requests, []);
    assert.deepEqual(named('getGmailToken'), []);
    assert.deepEqual(named('markRenewed'), []);
    assert.deepEqual(named('reportTokenSuccess'), []);
    assert.deepEqual(named('reportTokenFailure'), []);
    assert.ok(!res.body.ran.includes('gmail-watch-renewed'));
  });

  test('a rejected renewal reports a token failure, does not mark renewal, and the morning still finishes', async t => {
    const { res, requests, named } = await morning(t, { reply: () => ({ ok: false, status: 500, json: async () => ({}) }) });
    assert.equal(res.code, 200);
    assert.equal(requests.length, 1);
    assert.deepEqual(named('markRenewed'), []);
    assert.deepEqual(named('reportTokenSuccess'), []);
    assert.deepEqual(named('kv.set'), []);
    const [failure] = named('reportTokenFailure');
    assert.deepEqual(failure.slice(1, 3), ['gmail_watch', 'Gmail Watch 갱신']);
    assert.equal(failure[3].message, 'Gmail watch API 500');
    assert.ok(!res.body.ran.includes('gmail-watch-renewed'));
    assert.ok(named('checkStaleness').some(a => a[1] === 'gmail_watch'));
  });

  test('a renewal reply without expiration still marks renewal and reports an unknown expiry', async t => {
    const { res, named } = await morning(t, { reply: () => ({ ok: true, json: async () => ({ historyId: '1' }) }) });
    assert.deepEqual(named('kv.set').map(a => a[0]), ['gmail_last_history_id']);
    assert.deepEqual(named('markRenewed').map(a => a[1]), ['gmail_watch']);
    assert.deepEqual(named('reportTokenSuccess').map(a => a.slice(1, 3)), [['gmail_watch', 'Gmail Watch 갱신']]);
    assert.ok(named('postSlack').some(a => a[0] === '[PROPOS] 📬 Gmail Watch 자동 갱신 완료 (만료: 알 수 없음)'));
    assert.equal(res.body.ran.at(-1), 'gmail-watch-renewed');
  });
});
