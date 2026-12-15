/**
 * ACT-08 단계 ④ — 청소 일정 수동 취소의 실제 API 계약.
 * API·권한·블로커 생성은 실제 구현, DB·OAuth·발송·HTTP는 가짜 I/O.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

// ACT-08 단계 ④: actual API; scripted rows and external adapters contain no cancellation policy.
import { cleaningDeclineFixture } from '../helpers/cleaningDeclineFixture.js';
import { advanceJob } from '../../server/cleaning/_dispatch.js';
import { createSessionToken } from '../../server/auth/operatorAuth.js';
import { passwordFingerprint } from '../../server/auth/operatorAccounts.js';
import { internalErrorBody } from '../helpers/errorEnvelope.js';
import { logText } from '../helpers/structuredLog.js';

const CANCEL_JOB = { id: '33333333-3333-4333-8333-333333333333', property_id: 'fixture-cancel-property',
  status: 'PENDING', data_origin: 'REAL', google_calendar_id: null, google_event_id: null,
  cleaning_start_at: '2026-11-20T02:00:00.000Z', checkout_hour: 11, cleaning_duration_hours: 2.5 };
const CANCEL_CALENDAR = 'fixture-calendar@group.calendar.google.com';
const CANCEL_NOTIF = { cleaner_id: '44444444-4444-4444-8444-444444444444', cleaner_name: 'Fixture Cleaner', phone: '01000000000',
  fcm_token: 'fixture-fcm-token', fcm_status: 'active', channel: 'FCM' }; // channel = 요청이 실제로 갔다
const CANCEL_OPERATOR = { active: true, password_hash: 'fixture-password-hash', property_ids: [CANCEL_JOB.property_id] };
function cancellationCookie(role = 'admin') {
  return 'propos_session=' + createSessionToken(process.env, Date.now(), role === 'operator'
    ? { role, sub: 'fixture-operator', ph: passwordFingerprint(CANCEL_OPERATOR.password_hash) } : { role });
}
// 지금 = 일정(11/20 11:00 KST)의 전날 — 배정된 청소는 시작 전까지만 취소된다(DEC-39). 시작 뒤를 볼 때만 now 를 바꾼다
const BEFORE_START = Date.parse('2026-11-19T00:00:00.000Z');
async function actualCancellation(t, { responses = [], google = [], expectedErrors = 0, expectedSlack = [], calendar = {}, notify, now = BEFORE_START, ...options } = {}) {
  t.mock.method(Date, 'now', () => now);
  const pendingGoogle = [...google], unexpectedGoogle = [];
  const f = await cleaningDeclineFixture({ ...options, responses, notify: notify ?? (async () => ({ ok: true, channel: 'FCM' })),
    calendar: { ...calendar, methods: ['POST', 'DELETE'], async fetch(url, request) {
      if (!pendingGoogle.length) unexpectedGoogle.push({ url, request });
      assert.ok(pendingGoogle.length, 'unexpected fake Google call');
      const next = pendingGoogle.shift();
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(url, request) : next;
    } },
  });
  t.after(() => {
    try {
      assert.equal(f.pendingResponses, 0, 'all scripted DB results consumed');
      assert.deepEqual(f.unexpectedQueries, [], 'no hidden unexpected SQL');
      assert.equal(pendingGoogle.length, 0, 'all scripted Google responses consumed');
      assert.deepEqual(unexpectedGoogle, [], 'no hidden unexpected Google calls');
      assert.equal(f.errors.length, expectedErrors, 'only planned failures logged');
      assert.deepEqual(f.blocked, [], 'no unmocked external I/O');
      assert.deepEqual(f.advances, [], 'cancellation does not redispatch');
      assert.deepEqual(f.slackCalls, expectedSlack, 'only the planned operator Slack (DEC-15: Google delete failed)');
      assert.deepEqual(f.completionCalls, [], 'cancellation does not send assignment completion');
      assert.deepEqual(f.kvCalls, [], 'OAuth boundary is fake');
      assert.deepEqual(globalThis.__productionFetchTrap?.calls ?? [], [], 'no production requests');
    } finally { f.restore(); }
  });
  return { ...f, send({ method = 'PATCH', url = `/api/cleaning/jobs?id=${CANCEL_JOB.id}`,
    body = { status: 'CANCELLED' }, headers = {}, role = 'admin', ...request } = {}) {
    return f.invoke({ method, url, body, ...request,
      headers: { cookie: cancellationCookie(role), ...headers } });
  } };
}
function assertCancelReply(res, blocker = null) {
  assert.equal(res.code, 200); assert.equal(res.kind, 'json');
  assert.deepEqual(res.body, { ok: true, newBlockerEventId: blocker });
}
function assertCancelWrite(f, id = CANCEL_JOB.id, { status, actor } = {}) {
  const write = f.queries.find(q => /UPDATE cleaning_jobs SET status='CANCELLED'/.test(q.sql));
  assert.ok(write, 'actual CANCELLED update must execute');
  // 읽어 둔 상태일 때만 취소한다 — 그사이 배정되면(구글 일정이 생김) 0행 → 409, 담당자 일정을 남긴 채 취소하지 않는다
  assert.match(write.sql, /updated_at=NOW\(\) WHERE id=\$1 AND status=\$2\s+RETURNING id/);
  assert.match(write.sql, /record_cleaning_assignment_history/);
  assert.equal(write.params[0], id);
  assert.equal(write.params[1], status ?? CANCEL_JOB.status);
  assert.equal(write.params[2], actor ?? 'ADMIN');
  const recipients = f.queries.find(q => /SELECT n\.\*, c\.phone/.test(q.sql));
  assert.ok(recipients); assert.match(recipients.sql, /JOIN cleaners c ON c.id = n.cleaner_id/);
  assert.match(recipients.sql, /n.job_id = \$1 AND n.response IS NULL/);
  assert.deepEqual(recipients.params, [id]);
}
function assertBlockerPersistence(f, eventId = 'fixture-new-blocker') {
  const insert = f.queries.find(q => /INSERT INTO property_calendar_blockers/.test(q.sql));
  assert.ok(insert); assert.match(insert.sql, /ON CONFLICT \(property_id, block_date\) DO UPDATE SET event_id=\$3/);
  assert.deepEqual(insert.params, [CANCEL_JOB.property_id, '2026-11-20', eventId]);
  const update = f.queries.find(q => /SET google_blocker_event_id=\$1/.test(q.sql));
  assert.ok(update); assert.deepEqual(update.params, [eventId, CANCEL_JOB.id]);
}
const blockerReply = () => new Response(JSON.stringify({ id: 'fixture-new-blocker' }), { status: 200 });

describe('actual job cancellation — request and access contract', () => {
  test('login is required before querying the job', async t => {
    const f = await actualCancellation(t); const r = await f.send({ headers: { cookie: '' } });
    assert.equal(r.code, 401); assert.deepEqual(r.body, { error: '로그인이 필요해요', code: 'AUTH_REQUIRED' });
    assert.deepEqual(f.queries, []); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
  for (const method of ['POST', 'PUT', 'DELETE']) test(`${method} with job ID cannot cancel`, async t => {
    const f = await actualCancellation(t); const r = await f.send({ method });
    assert.equal(r.code, 404); assert.deepEqual(r.body, { error: 'Not found', code: 'NOT_FOUND' });
    assert.deepEqual(f.queries, []); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
  for (const request of [{ url: '/api/cleaning/jobs' }, { body: {} }, { rawBody: '{bad json' }]) {
    test(`missing cancellation route/body does not write (${JSON.stringify(request)})`, async t => {
      const f = await actualCancellation(t); const r = await f.send(request);
      assert.equal(r.code, 404); assert.deepEqual(r.body, { error: 'Not found', code: 'NOT_FOUND' });
      assert.deepEqual(f.queries, []);
    });
  }
  test('DEMO blocks cancellation before login/DB/delivery/Google', async t => {
    const f = await actualCancellation(t, { profile: 'demo' }); const r = await f.send();
    assert.equal(r.code, 403); assert.deepEqual(r.body, { error: 'demo profile is read-only', dataProfile: 'demo', code: 'FORBIDDEN' });
    assert.deepEqual(f.queries, []); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
  test('missing job returns 404 without update or external work', async t => {
    const f = await actualCancellation(t, { responses: [[]] }); const r = await f.send();
    assert.equal(r.code, 404); assert.deepEqual(r.body, { error: '일정 없음', code: 'NOT_FOUND' });
    assert.deepEqual(f.queries[0].params, [CANCEL_JOB.id]);
    assert.match(f.queries[0].sql, /LEFT JOIN property_cleaning_config p ON p.property_id = j.property_id/);
  });
  test('SIMULATED job is rejected without external cancellation', async t => {
    const f = await actualCancellation(t, { responses: [[{ ...CANCEL_JOB, data_origin: 'SIMULATED', google_calendar_id: CANCEL_CALENDAR }]] });
    const r = await f.send(); assert.equal(r.code, 409);
    assert.deepEqual(r.body, { error: '시뮬레이션 일정은 외부 취소 처리를 하지 않습니다.', data_origin: 'SIMULATED', code: 'CONFLICT' });
    assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
  for (const [url, id] of [
    [`/api/cleaning/jobs/${CANCEL_JOB.id}`, CANCEL_JOB.id],
    [`/api/cleaning/jobs/55555555-5555-4555-8555-555555555555?id=${CANCEL_JOB.id}`, CANCEL_JOB.id],
  ]) test(`UUID path fallback and query precedence: ${url}`, async t => {
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id }], []] });
    assertCancelReply(await f.send({ url })); assertCancelWrite(f, id);
    assert.deepEqual(f.queries[0].params, [id]);
  });
  test('operator can cancel an assigned property', async t => {
    const f = await actualCancellation(t, { responses: [[CANCEL_OPERATOR], [CANCEL_JOB], [{ id: CANCEL_JOB.id }], []] });
    assertCancelReply(await f.send({ role: 'operator' })); assertCancelWrite(f, CANCEL_JOB.id, { actor: 'OPERATOR' });
    assert.deepEqual(f.queries[0].params, ['fixture-operator']);
    assert.match(f.queries[0].sql, /FROM operators o LEFT JOIN operator_properties/);
  });
  for (const property_ids of [[], ['fixture-other-property']]) test(`operator cannot cancel an out-of-scope property (${property_ids})`, async t => {
    const f = await actualCancellation(t, { responses: [[{ ...CANCEL_OPERATOR, property_ids }], [CANCEL_JOB]] });
    const r = await f.send({ role: 'operator' }); assert.equal(r.code, 404); assert.deepEqual(r.body, { error: '일정 없음', code: 'NOT_FOUND' });
    assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
  test('inactive operator is rejected before job lookup', async t => {
    const f = await actualCancellation(t, { responses: [[{ ...CANCEL_OPERATOR, active: false }]] });
    const r = await f.send({ role: 'operator' });
    assert.equal(r.code, 401);
    assert.deepEqual(r.body, { error: '로그인이 필요해요', code: 'AUTH_REQUIRED' });
    assert.equal(f.queries.length, 1);
  });
});

describe('actual job cancellation — state and retry results', () => {
  for (const status of ['PENDING', 'NOTIFYING_VIP_1', 'NOTIFYING_VIP_2', 'NOTIFYING_VIP_3',
    'NOTIFYING_BULK', 'BULK_REMINDED', 'ESCALATED', 'ASSIGNED']) {
    test(`${status} persists CANCELLED, queries unanswered recipients, and returns success`, async t => {
      const f = await actualCancellation(t, { responses: [[{ ...CANCEL_JOB, status }], [{ id: CANCEL_JOB.id }], []] });
      assertCancelReply(await f.send()); assertCancelWrite(f, CANCEL_JOB.id, { status });
      assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []); assert.deepEqual(f.calendarRequests, []);
    });
  }
  // DEC-39: 배정된 청소는 시작 전까지만 — 시작한 뒤에는 담당자가 이미 와 있거나 청소를 마쳤을 수 있다. 화면과 같은 규칙(canCancelCleaningJob)
  for (const now of [Date.parse(CANCEL_JOB.cleaning_start_at), Date.parse(CANCEL_JOB.cleaning_start_at) + 3_600_000]) {
    test(`ASSIGNED whose cleaning has started (${new Date(now).toISOString()}) returns 409 without writes or external work`, async t => {
      const f = await actualCancellation(t, { now, responses: [[{ ...CANCEL_JOB, status: 'ASSIGNED', assigned_cleaner_id: CANCEL_NOTIF.cleaner_id,
        google_calendar_id: CANCEL_CALENDAR, google_event_id: 'fixture-event' }]] });
      const r = await f.send(); assert.equal(r.code, 409);
      assert.deepEqual(r.body, { error: '청소 시작 시각이 지난 배정 청소는 취소할 수 없어요', code: 'CONFLICT' });
      assert.equal(f.queries.length, 1); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []); assert.deepEqual(f.calendarRequests, []);
    });
  }
  test('not-yet-assigned statuses are cancelled even after the start time (as before)', async t => {
    const f = await actualCancellation(t, { now: Date.parse(CANCEL_JOB.cleaning_start_at) + 3_600_000,
      responses: [[{ ...CANCEL_JOB, status: 'ESCALATED' }], [{ id: CANCEL_JOB.id }], []] });
    assertCancelReply(await f.send()); assertCancelWrite(f, CANCEL_JOB.id, { status: 'ESCALATED' });
  });
  for (const status of ['COMPLETED', 'CANCELLED']) test(`${status} returns 409 without writes or external work`, async t => {
    const f = await actualCancellation(t, { responses: [[{ ...CANCEL_JOB, status }]] }); const r = await f.send();
    assert.equal(r.code, 409); assert.deepEqual(r.body, { error: `이미 ${status} 상태`, code: 'CONFLICT' });
    assert.equal(f.queries.length, 1); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
  test('zero-row UPDATE returns 409 before notifications and Google', async t => {
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], []] }); const r = await f.send();
    assert.equal(r.code, 409); assert.deepEqual(r.body, { error: '업데이트 실패', code: 'CONFLICT' });
    assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
  test('the cancel write only applies to the status that was read (a concurrent assignment loses the cancel, not the calendar)', async t => {
    const read = { ...CANCEL_JOB, status: 'NOTIFYING_BULK' };
    const f = await actualCancellation(t, { responses: [[read], []] }); const r = await f.send();
    const write = f.queries.find(q => /UPDATE cleaning_jobs SET status='CANCELLED'/.test(q.sql));
    assert.deepEqual(write.params, [CANCEL_JOB.id, 'NOTIFYING_BULK', 'ADMIN']);
    assert.equal(r.code, 409); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []); assert.deepEqual(f.calendarRequests, []);
  });
  test('a sequential retry sees CANCELLED and does not notify or update again', async t => {
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], [], [{ ...CANCEL_JOB, status: 'CANCELLED' }]] });
    assertCancelReply(await f.send());
    const retry = await f.send();
    assert.equal(retry.code, 409);
    assert.deepEqual(retry.body, { error: '이미 CANCELLED 상태', code: 'CONFLICT' });
    assert.equal(f.queries.filter(q => /UPDATE cleaning_jobs/.test(q.sql)).length, 1);
    assertCancelWrite(f); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
});

describe('actual job cancellation — delivery boundary', () => {
  for (const config of [{ name: 'Fixture Property' }, null]) test(`notifies each unanswered recipient with ${config ? 'configured name' : 'property ID fallback'}`, async t => {
    const other = { ...CANCEL_NOTIF, cleaner_id: 'fixture-other-cleaner', fcm_token: null, fcm_status: 'uninstalled' };
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], [CANCEL_NOTIF, other], config ? [config] : []] });
    assertCancelReply(await f.send()); assertCancelWrite(f);
    assert.deepEqual(f.queries[3].params, [CANCEL_JOB.property_id]);
    assert.match(f.queries[3].sql, /FROM property_cleaning_config WHERE property_id\s*=\s*\$1/);
    const name = config?.name ?? CANCEL_JOB.property_id;
    // 이름도 읽어 넘긴다 — 앱 삭제 등 Slack이 전화번호가 아니라 이름으로 알리게(RF-60)
    assert.match(f.queries[2].sql, /FROM cleaning_notifs n/);
    assert.match(f.queries[2].sql, /c\.name AS cleaner_name/);
    assert.deepEqual(f.notifyCalls, [CANCEL_NOTIF, other].map(n => [f.db, {
      id: n.cleaner_id, name: n.cleaner_name, phone: n.phone, fcm_token: n.fcm_token, fcm_status: n.fcm_status,
    }, {
      title: '[PROPOS] 청소 일정 취소', body: `${name} 2026-11-20 청소가 취소됐습니다`, data: {},
      smsText: `[PROPOS] ${name} 2026-11-20 청소 일정이 취소됐습니다.`, tag: `propos-job-${CANCEL_JOB.id}-cancelled`,
    }]));
    assert.deepEqual(f.tokenCalls, []);
  });
  // 취소 알림을 못 보낸 담당자는 운영자에게 한 줄로 넘긴다 — 담당자 이름만, 전화번호 없이(RF-57·60), 취소 한 번에 한 번(2026-12-14 사용자 결정)
  const CANCELLED_RUNBOOK = { runbook: 'cleaning-cancelled' }; // 할 일 안내 링크(DEC-36)
  const cancelSlack = names => `[PROPOS] ⚠️ Fixture Property 2026-11-20 청소 취소 — 담당자 ${names}에게 취소 알림을 보내지 못했어요. 직접 연락해 주세요.`;
  test('one notification rejection is logged, the next recipient is still attempted, and the operator is told once', async t => {
    const other = { ...CANCEL_NOTIF, cleaner_id: 'fixture-other-cleaner', cleaner_name: 'Other Cleaner' };
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], [CANCEL_NOTIF, other], [{ name: 'Fixture Property' }]],
      expectedErrors: 1, expectedSlack: [[cancelSlack('Fixture Cleaner'), CANCELLED_RUNBOOK]],
      notify: async (_db, recipient) => {
        if (recipient.id === CANCEL_NOTIF.cleaner_id) throw new Error('fixture notification unavailable');
        return { ok: true, channel: 'FCM' };
      } });
    assertCancelReply(await f.send());
    assert.deepEqual(f.notifyCalls.map(([, recipient]) => recipient.id), [CANCEL_NOTIF.cleaner_id, other.cleaner_id]);
    assert.equal(logText(f.errors[0]), `[cancelJob] 취소 알림 실패 (${CANCEL_NOTIF.cleaner_id}): fixture notification unavailable`);
  });
  test('push answered "not sent" (lost response, quota, no channel) for two recipients: one Slack naming both, no phone numbers', async t => {
    const nameless = { ...CANCEL_NOTIF, cleaner_id: 'fixture-nameless', cleaner_name: '  ', phone: '01099998888' };
    const fine = { ...CANCEL_NOTIF, cleaner_id: 'fixture-fine', cleaner_name: 'Fine Cleaner' };
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], [CANCEL_NOTIF, nameless, fine], [{ name: 'Fixture Property' }]],
      expectedSlack: [[cancelSlack('Fixture Cleaner, 이름 없음'), CANCELLED_RUNBOOK]],
      notify: async (_db, recipient) => (recipient.id === fine.cleaner_id ? { ok: true, channel: 'FCM' } : { ok: false, channel: 'NONE' }) });
    assertCancelReply(await f.send());
    assert.equal(f.notifyCalls.length, 3);
    assert.doesNotMatch(f.slackCalls.flat().join(' '), /0100000000|01099998888/);
  });
  // 요청을 받은 적 없는 담당자(최초 요청 실패·준비 중, 단체 요청 실패 — channel 없음)는 이 청소를 모른다 — 연락할 필요가 없다.
  // 응답을 잃은 최초 요청(UNKNOWN·SENDING)은 받았을 수 있어 넣는다
  test('only cleaners who did or may have received the request are handed to the operator', async t => {
    const rows = [
      { ...CANCEL_NOTIF, cleaner_id: 'never-failed', cleaner_name: 'Never Failed', channel: null, initial_delivery_state: 'FAILED' },
      { ...CANCEL_NOTIF, cleaner_id: 'never-ready', cleaner_name: 'Never Ready', channel: null, initial_delivery_state: 'READY' },
      { ...CANCEL_NOTIF, cleaner_id: 'never-bulk', cleaner_name: 'Never Bulk', channel: null, initial_delivery_state: null },
      { ...CANCEL_NOTIF, cleaner_id: 'maybe-unknown', cleaner_name: 'Maybe Unknown', channel: null, initial_delivery_state: 'UNKNOWN' },
      { ...CANCEL_NOTIF, cleaner_id: 'maybe-sending', cleaner_name: 'Maybe Sending', channel: null, initial_delivery_state: 'SENDING' },
      { ...CANCEL_NOTIF, cleaner_id: 'got-sms', cleaner_name: 'Got Sms', channel: 'SMS_FALLBACK' },
    ];
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], rows, [{ name: 'Fixture Property' }]],
      expectedSlack: [[cancelSlack('Maybe Unknown, Maybe Sending, Got Sms'), CANCELLED_RUNBOOK]], notify: async () => ({ ok: false, channel: 'NONE' }) });
    assertCancelReply(await f.send());
    assert.equal(f.notifyCalls.length, rows.length, '취소 알림 자체는 지금처럼 모두에게 시도한다');
  });
  test('nobody who knew about the job failed: no operator Slack', async t => {
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], [{ ...CANCEL_NOTIF, channel: null }], [{ name: 'Fixture Property' }]],
      notify: async () => ({ ok: false, channel: 'NONE' }) });
    assertCancelReply(await f.send());
  });
  test('operator Slack that could not be sent is logged without names or phone numbers', async t => {
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], [CANCEL_NOTIF], [{ name: 'Fixture Property' }]],
      expectedSlack: [[cancelSlack('Fixture Cleaner'), CANCELLED_RUNBOOK]], slack: async () => false, expectedErrors: 1,
      notify: async () => ({ ok: false, channel: 'NONE' }) });
    assertCancelReply(await f.send());
    assert.match(logText(f.errors[0]), /^\[cancelJob\] 운영자 Slack 실패 — 취소 알림 못 받은 담당자 1명/);
    assert.doesNotMatch(logText(f.errors[0]), /Fixture Cleaner|01000000000/);
  });
});

describe('actual job cancellation — real blocker creation with fake Google', () => {
  test('ASSIGNED deletes the original event, creates a blocking event, and persists both links', async t => {
    const job = { ...CANCEL_JOB, status: 'ASSIGNED', google_calendar_id: CANCEL_CALENDAR, google_event_id: 'fixture-assigned-event' };
    const f = await actualCancellation(t, { responses: [[job], [{ id: job.id }], [], [], []],
      google: [new Response(null, { status: 204 }), blockerReply()] });
    assertCancelReply(await f.send(), 'fixture-new-blocker');
    assertCancelWrite(f, job.id, { status: 'ASSIGNED' }); assertBlockerPersistence(f);
    assert.deepEqual(f.tokenCalls, [[f.kv], [f.kv]]);
    assert.deepEqual(f.calendarRequests.map(r => r.options.method), ['DELETE', 'POST']);
    assert.equal(f.calendarRequests[0].url, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CANCEL_CALENDAR)}/events/fixture-assigned-event`);
    assert.deepEqual(f.calendarRequests[0].options.headers, { Authorization: 'Bearer fixture-google-token' });
    const create = f.calendarRequests[1];
    assert.equal(create.url, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CANCEL_CALENDAR)}/events`);
    assert.equal(create.options.headers.Authorization, 'Bearer fixture-google-token');
    assert.equal(create.options.headers['Content-Type'], 'application/json');
    const event = JSON.parse(create.options.body);
    assert.equal(event.summary, '청소 예약 차단');
    assert.deepEqual(event.start, { dateTime: '2026-11-20T11:00:00+09:00' });
    assert.deepEqual(event.end, { dateTime: '2026-11-20T13:30:00+09:00' });
    assert.equal(event.transparency, 'opaque'); assert.equal(event.visibility, 'private');
    assert.deepEqual(event.extendedProperties.private, { propos: 'blocker', property_id: job.property_id });
    assert.ok(event.extendedProperties.shared['goo.createdByAvailId']);
    assert.equal(event.extendedProperties.shared['goo.createdBySet'], 'default_cita');
  });
  for (const job of [
    { ...CANCEL_JOB, google_calendar_id: CANCEL_CALENDAR, google_event_id: 'fixture-old-event' },
    { ...CANCEL_JOB, status: 'ASSIGNED', google_calendar_id: CANCEL_CALENDAR },
  ]) test(`does not DELETE without both assigned state and event ID (${job.status}/${job.google_event_id})`, async t => {
    const f = await actualCancellation(t, { responses: [[job], [{ id: job.id }], [], [], []], google: [blockerReply()] });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assertBlockerPersistence(f);
    assert.deepEqual(f.calendarRequests.map(r => r.options.method), ['POST']); assert.equal(f.tokenCalls.length, 1);
  });
  test('UPDATE is accepted before delivery and Google operations', async t => {
    const order = [];
    const f = await actualCancellation(t, { responses: [[{ ...CANCEL_JOB, google_calendar_id: CANCEL_CALENDAR }],
      () => { order.push('cancel-update'); return { rows: [{ id: CANCEL_JOB.id }] }; }, [CANCEL_NOTIF], [{ name: 'Fixture Property' }], [], []],
      notify: async () => { order.push('notification'); return { ok: true, channel: 'FCM' }; }, google: [() => { order.push('google-create'); return blockerReply(); }] });
    assertCancelReply(await f.send(), 'fixture-new-blocker');
    assert.deepEqual(order, ['cancel-update', 'notification', 'google-create']); assertBlockerPersistence(f);
  });
  // DEC-14·15: 청소 취소는 그 자체가 "청소 미배정(취소)" 문제 1건이다. 뒤따르는 구글 작업이 실패해도 취소는 그대로, 따로 문제를 기록하거나
  // 응답에 칸을 덧붙이지 않는다. 담당자 구글 일정을 못 지우면(그 사람이 올 수 있다) 운영자 Slack 한 줄만 보낸다
  const ASSIGNED_JOB = { ...CANCEL_JOB, status: 'ASSIGNED', google_calendar_id: CANCEL_CALENDAR, google_event_id: 'fixture-event',
    checkout_at: '2026-11-20T02:00:00.000Z' };
  const assertNoProblemRecord = f => assert.equal(f.queries.filter(q => /INSERT INTO events/.test(q.sql)).length, 0, '취소 말고 다른 문제를 기록하지 않는다');
  const DELETE_FAILED_SLACK = [['[PROPOS] ⚠️ fixture-cancel-property 2026-11-20 청소 취소 — 담당자 구글 일정을 지우지 못했어요. 담당자에게 직접 알려 주세요.', { runbook: 'cleaning-cancelled' }]];

  test('assigned cleaner missed both the cancel notice and the calendar delete: two operator lines, notice first', async t => {
    const f = await actualCancellation(t, { responses: [[ASSIGNED_JOB], [{ id: CANCEL_JOB.id }], [CANCEL_NOTIF], [], [], []],
      google: [new Error('fixture DELETE unavailable'), blockerReply()], expectedErrors: 1,
      notify: async () => ({ ok: false, channel: 'NONE' }),
      expectedSlack: [['[PROPOS] ⚠️ fixture-cancel-property 2026-11-20 청소 취소 — 담당자 Fixture Cleaner에게 취소 알림을 보내지 못했어요. 직접 연락해 주세요.', { runbook: 'cleaning-cancelled' }], ...DELETE_FAILED_SLACK] });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assertBlockerPersistence(f); assertNoProblemRecord(f);
  });
  // DEC-39: 담당자가 배정된 청소는 그 담당자에게만 취소를 알린다 — 구글 예약으로 배정돼도 요청 답 칸은 비어 있고, 요청을 받았던 나머지는
  // 이미 "배정 완료" 안내를 받아 오지 않는다. 나머지에게 "취소"를 보내거나 그들의 실패로 운영자에게 "직접 연락"을 넘기지 않는다
  const WITH_CLEANER = { ...ASSIGNED_JOB, assigned_cleaner_id: CANCEL_NOTIF.cleaner_id };
  const ASSIGNED_CLEANER_ROW = { cleaner_id: CANCEL_NOTIF.cleaner_id, cleaner_name: 'Fixture Cleaner', phone: '01000000000',
    fcm_token: 'fixture-fcm-token', fcm_status: 'active' };
  const deleted = () => new Response(null, { status: 204 });
  test('assigned cleaner: only that cleaner is told — looked up by the assignment, not by unanswered requests', async t => {
    const f = await actualCancellation(t, { responses: [[WITH_CLEANER], [{ id: CANCEL_JOB.id }], [ASSIGNED_CLEANER_ROW], [{ name: 'Fixture Property' }], [], []],
      google: [deleted(), blockerReply()] });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assertBlockerPersistence(f); assertNoProblemRecord(f);
    const write = f.queries.find(q => /UPDATE cleaning_jobs SET status='CANCELLED'/.test(q.sql));
    assert.deepEqual(write.params, [CANCEL_JOB.id, 'ASSIGNED', 'ADMIN']);
    assert.match(f.queries[2].sql, /FROM cleaners c WHERE c\.id = \$1/);
    assert.doesNotMatch(f.queries[2].sql, /cleaning_notifs/, '요청 대상 목록으로 고르지 않는다');
    assert.deepEqual(f.queries[2].params, [CANCEL_NOTIF.cleaner_id]);
    assert.deepEqual(f.notifyCalls.map(([, recipient]) => recipient), [{
      id: CANCEL_NOTIF.cleaner_id, name: 'Fixture Cleaner', phone: '01000000000', fcm_token: 'fixture-fcm-token', fcm_status: 'active' }]);
    assert.equal(f.notifyCalls[0][2].body, 'Fixture Property 2026-11-20 청소가 취소됐습니다');
  });
  test('assigned cleaner not reached: the operator is told to contact that cleaner (once, by name)', async t => {
    const f = await actualCancellation(t, { responses: [[WITH_CLEANER], [{ id: CANCEL_JOB.id }], [ASSIGNED_CLEANER_ROW], [], [], []],
      google: [deleted(), blockerReply()], notify: async () => ({ ok: false, channel: 'NONE' }),
      expectedSlack: [['[PROPOS] ⚠️ fixture-cancel-property 2026-11-20 청소 취소 — 담당자 Fixture Cleaner에게 취소 알림을 보내지 못했어요. 직접 연락해 주세요.', { runbook: 'cleaning-cancelled' }]] });
    assertCancelReply(await f.send(), 'fixture-new-blocker');
    assert.equal(f.notifyCalls.length, 1);
  });
  test('DELETE transport failure is logged while blocker recreation still runs', async t => {
    const f = await actualCancellation(t, { responses: [[ASSIGNED_JOB], [{ id: CANCEL_JOB.id }], [], [], []],
      google: [new Error('fixture DELETE unavailable'), blockerReply()], expectedErrors: 1, expectedSlack: DELETE_FAILED_SLACK });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assertBlockerPersistence(f); assertNoProblemRecord(f);
    assert.equal(f.calendarRequests[0].url, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CANCEL_CALENDAR)}/events/fixture-event`);
    assert.equal(logText(f.errors[0]), `[cancelJob] 캘린더 이벤트 삭제 실패 (${CANCEL_JOB.id}): fixture DELETE unavailable`);
    assert.deepEqual(f.slackCalls, DELETE_FAILED_SLACK);
  });
  for (const status of [403, 500]) test(`DELETE HTTP ${status} is not silently ignored — it is logged`, async t => {
    const f = await actualCancellation(t, { responses: [[ASSIGNED_JOB], [{ id: CANCEL_JOB.id }], [], [], []],
      google: [new Response('fixture denied', { status }), blockerReply()], expectedErrors: 1, expectedSlack: DELETE_FAILED_SLACK });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assertBlockerPersistence(f); assertNoProblemRecord(f);
    assert.deepEqual(f.calendarRequests.map(r => r.options.method), ['DELETE', 'POST']);
    assert.equal(logText(f.errors[0]), `[cancelJob] 캘린더 이벤트 삭제 실패 (${CANCEL_JOB.id}): HTTP ${status}`);
    assert.deepEqual(f.slackCalls, DELETE_FAILED_SLACK, '담당자에게 직접 알려 달라고 운영자에게 한 줄');
  });
  for (const status of [404, 410]) test(`DELETE HTTP ${status} means already gone — nothing logged`, async t => {
    const f = await actualCancellation(t, { responses: [[ASSIGNED_JOB], [{ id: CANCEL_JOB.id }], [], [], []],
      google: [new Response(null, { status }), blockerReply()] });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assertBlockerPersistence(f); assertNoProblemRecord(f);
    assert.deepEqual(f.slackCalls, [], '이미 지워졌으면 알릴 것이 없다');
  });
  test('blocker OAuth failure keeps the cancellation and is logged', async t => {
    const f = await actualCancellation(t, { responses: [[{ ...CANCEL_JOB, google_calendar_id: CANCEL_CALENDAR }], [{ id: CANCEL_JOB.id }], []],
      expectedErrors: 1, calendar: { getToken: async () => { throw new Error('fixture OAuth unavailable'); } } });
    assertCancelReply(await f.send()); assertCancelWrite(f); assert.deepEqual(f.calendarRequests, []); assertNoProblemRecord(f);
    assert.equal(logText(f.errors[0]), `[cancelJob] 블로커 재생성 실패 (${CANCEL_JOB.id}): fixture OAuth unavailable`);
    assert.deepEqual(f.slackCalls, [], '막힘 일정 실패는 로그만');
  });
  for (const response of [new Error('fixture POST unavailable'), new Response('fixture rejected', { status: 403 })]) {
    test(`blocker creation failure is logged (${response instanceof Error ? 'transport' : 'HTTP 403'})`, async t => {
      const f = await actualCancellation(t, { responses: [[{ ...CANCEL_JOB, google_calendar_id: CANCEL_CALENDAR }], [{ id: CANCEL_JOB.id }], []],
        google: [response], expectedErrors: 1 });
      assertCancelReply(await f.send()); assertCancelWrite(f); assert.match(f.errors[0][0], /블로커 재생성 실패/);
      assert.equal(f.queries.length, 3); assertNoProblemRecord(f);
    });
  }
  for (const failedWrite of ['blocker-insert', 'job-link']) test(`partial failure at ${failedWrite} is logged and no blocker link is answered`, async t => {
    const responses = [[{ ...CANCEL_JOB, google_calendar_id: CANCEL_CALENDAR }], [{ id: CANCEL_JOB.id }], [],
      ...(failedWrite === 'job-link' ? [[]] : []), new Error(`fixture ${failedWrite} unavailable`)];
    const f = await actualCancellation(t, { responses, google: [blockerReply()], expectedErrors: 1 });
    assertCancelReply(await f.send()); assertCancelWrite(f); assert.match(f.errors[0][0], /블로커 재생성 실패/);
    assert.match(f.errors[0][0], /구글에만 남은 막힘 일정 fixture-new-blocker/, '정리할 막힘 일정 번호를 로그에 남긴다');
    assert.equal(f.calendarRequests.length, 1); assertNoProblemRecord(f);
    assert.equal(f.queries.filter(q => /SET google_blocker_event_id/.test(q.sql)).length, failedWrite === 'job-link' ? 1 : 0);
  });
  test('both steps failing still answers 200 with the cancellation kept, both logged', async t => {
    const f = await actualCancellation(t, { responses: [[ASSIGNED_JOB], [{ id: CANCEL_JOB.id }], []],
      google: [new Response('fixture denied', { status: 403 }), new Response(JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED',
        message: 'fixture rejected owner@example.com', errors: [{ reason: 'forbidden', message: 'fixture rejected owner@example.com' }] } }), { status: 403 })],
      expectedErrors: 2, expectedSlack: DELETE_FAILED_SLACK });
    assertCancelReply(await f.send()); assertCancelWrite(f, CANCEL_JOB.id, { status: 'ASSIGNED' }); assertNoProblemRecord(f);
    assert.deepEqual(f.errors.map(logText), [
      `[cancelJob] 캘린더 이벤트 삭제 실패 (${CANCEL_JOB.id}): HTTP 403`,
      // 구글 응답 본문은 통째로 싣지 않는다 — 정해진 칸(status·reason)만, 오류 문장 속 주소는 버린다(7.4)
      `[cancelJob] 블로커 재생성 실패 (${CANCEL_JOB.id}): Blocker 생성 실패 (2026-11-20): 403 PERMISSION_DENIED · forbidden`,
    ]);
    assert.deepEqual(f.slackCalls, DELETE_FAILED_SLACK);
  });
  test('a Slack failure does not change the cancellation answer', async t => {
    const f = await actualCancellation(t, { responses: [[ASSIGNED_JOB], [{ id: CANCEL_JOB.id }], [], [], []],
      google: [new Response('fixture denied', { status: 403 }), blockerReply()], expectedErrors: 1, expectedSlack: DELETE_FAILED_SLACK,
      slack: async () => { throw new Error('fixture Slack down'); } });
    assertCancelReply(await f.send(), 'fixture-new-blocker');
  });
  test('a successful delete sends no Slack', async t => {
    const f = await actualCancellation(t, { responses: [[ASSIGNED_JOB], [{ id: CANCEL_JOB.id }], [], [], []],
      google: [new Response(null, { status: 204 }), blockerReply()] });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assert.deepEqual(f.slackCalls, []);
  });
});

describe('actual job cancellation — Korean date (RF-49, DEC-14)', () => {
  test('a cleaning at 08:30 KST is cancelled for that Korean day — notice and blocker both say 11-20, not the UTC 11-19', async t => {
    const early = { ...CANCEL_JOB, cleaning_start_at: '2026-11-19T23:30:00.000Z', google_calendar_id: CANCEL_CALENDAR };
    const f = await actualCancellation(t, { responses: [[early], [{ id: early.id }], [CANCEL_NOTIF], [{ name: 'Fixture Property' }], [], []],
      google: [blockerReply()] });
    assertCancelReply(await f.send(), 'fixture-new-blocker'); assertBlockerPersistence(f);
    assert.equal(f.notifyCalls[0][2].body, 'Fixture Property 2026-11-20 청소가 취소됐습니다');
    assert.equal(f.notifyCalls[0][2].smsText, '[PROPOS] Fixture Property 2026-11-20 청소 일정이 취소됐습니다.');
    assert.deepEqual(JSON.parse(f.calendarRequests[0].options.body).start, { dateTime: '2026-11-20T11:00:00+09:00' });
  });
});

describe('actual job cancellation — DB failures stop subsequent work', () => {
  for (const stage of ['job-read', 'cancel-update', 'recipient-read']) test(`500 at ${stage} preserves current API error`, async t => {
    const responses = stage === 'job-read' ? [] : [[CANCEL_JOB]];
    if (stage === 'recipient-read') responses.push([{ id: CANCEL_JOB.id }]);
    responses.push(new Error(`fixture ${stage} unavailable`));
    const f = await actualCancellation(t, { responses, expectedErrors: 1 }); const r = await f.send();
    assert.equal(r.code, 500); assert.deepEqual(r.body, internalErrorBody());
    assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []); assert.deepEqual(f.calendarRequests, []);
  });
  test('property config lookup failure returns 500 after cancellation was already accepted', async t => {
    const f = await actualCancellation(t, { responses: [[CANCEL_JOB], [{ id: CANCEL_JOB.id }], [CANCEL_NOTIF],
      new Error('fixture property lookup unavailable')], expectedErrors: 1 });
    const r = await f.send();
    assert.equal(r.code, 500); assert.deepEqual(r.body, internalErrorBody());
    assertCancelWrite(f); assert.deepEqual(f.notifyCalls, []); assert.deepEqual(f.tokenCalls, []);
  });
});

describe('actual dispatch — cancelled state boundary', () => {
  test('advanceJob returns without DB or delivery work for CANCELLED', async () => {
    const calls = [];
    const db = { query: async (...args) => { calls.push(args); throw new Error('must not query'); } };
    assert.equal(await advanceJob(db, { id: 'fixture-cancelled', status: 'CANCELLED', data_origin: 'REAL' }), undefined);
    assert.deepEqual(calls, []);
  });
});
