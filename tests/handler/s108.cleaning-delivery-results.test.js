import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actualCleaningModule, installDeliveryIO } from '../helpers/cleaningDeliveryFixture.js';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';

test('Initial SMS: a lost response remains unknown and is never blindly retransmitted', async () => {
  const io = installDeliveryIO({ sms: async () => { throw new Error('fixture response lost'); } });
  try {
    const { sendSms } = await actualCleaningModule('server/cleaning/_sms.js');
    const result = await sendSms('01000000000', 'Fixture', { detailed: true });
    assert.equal(io.calls.sms.length, 1);
    assert.equal(result.outcome, 'UNKNOWN');
    assert.ok(io.calls.sms[0].signal);
  } finally { io.restore(); }
});

test('Initial SMS: definite invalid input is not retried', async () => {
  const io = installDeliveryIO({ sms: async () => ({ ok: false, status: 400, text: async () => 'Fixture' }) });
  try {
    const { sendSms } = await actualCleaningModule('server/cleaning/_sms.js');
    const result = await sendSms('01000000000', 'Fixture', { detailed: true });
    assert.deepEqual(result, { outcome: 'FAILED', provider: 'SMS', errorCode: 'SMS_HTTP_400' });
    assert.equal(io.calls.sms.length, 1);
  } finally { io.restore(); }
});

test('Initial SMS: accepted provider reference is preserved; legacy caller still receives boolean', async () => {
  const io = installDeliveryIO();
  try {
    const { sendSms } = await actualCleaningModule('server/cleaning/_sms.js');
    const result = await sendSms('01000000000', 'Fixture', { detailed: true });
    assert.equal(result.outcome, 'ACCEPTED'); assert.equal(result.providerMessageId, 'fixture-provider-id');
    assert.equal(await sendSms('01000000000', 'Fixture'), true);
  } finally { io.restore(); }
});

test('Initial FCM: accepted message ID is preserved; legacy response remains compatible', async () => {
  const io = installDeliveryIO();
  try {
    const { sendPush } = await actualCleaningModule('server/cleaning/_push.js');
    const result = await sendPush('fixture-token', { title: 'Fixture', body: 'Fixture' }, { detailed: true });
    assert.deepEqual(result, {
      success: true, outcome: 'ACCEPTED', provider: 'FCM', providerMessageId: 'projects/fixture/messages/message-id',
    });
    assert.deepEqual(await sendPush('fixture-token', { title: 'Fixture', body: 'Fixture' }), { success: true });
    assert.deepEqual(io.calls.push.map(message => message.token), ['fixture-token', 'fixture-token']);
  } finally { io.restore(); }
});

test('Initial notify: FCM network uncertainty does not send SMS as fallback', async () => {
  const io = installDeliveryIO({ push: async () => { throw Object.assign(new Error('fixture'), { code: 'app/network-error' }); } });
  try {
    const { notify } = await actualCleaningModule('server/cleaning/_notify.js');
    const result = await notify({ query: async () => ({ rows: [] }) }, { id: 'fixture', phone: '01000000000', fcm_status: 'active', fcm_token: 'fixture' },
      { title: 'Fixture', body: 'Fixture', smsText: 'Fixture', deliveryId: 'fixture' });
    assert.deepEqual(io.calls.push.map(message => message.token), ['fixture']);
    assert.equal(io.calls.sms.length, 0); assert.equal(result.outcome, 'UNKNOWN'); assert.equal(result.ok, false);
  } finally { io.restore(); }
});

test('createNotif: job/cleaner conflict refetches the existing row instead of regenerating tokens', async () => {
  const { createNotif } = await actualCleaningModule('server/cleaning/_dispatch.js');
  let inserts = 0;
  const lookups = [];
  const db = { query: async (sql, params) => {
    if (sql.includes('INSERT INTO')) { inserts++; throw Object.assign(new Error('fixture unique'), { code: '23505', constraint: 'cleaning_notifs_job_id_cleaner_id_key' }); }
    lookups.push(params);
    return { rows: lookups.length === 1 ? [] : [{ id: 'existing', token: 'FAKE01' }] };
  } };
  assert.deepEqual(await createNotif(db, { jobId: 'job', cleanerId: 'cleaner', tier: 'VIP_1' }), { id: 'existing', token: 'FAKE01' });
  assert.equal(inserts, 1);
  assert.deepEqual(lookups, [['job', 'cleaner'], ['job', 'cleaner']]);
});

test('Dispatch API: an unaccepted delivery does not report success', async () => {
  const source = readFileSync(new URL('../../api/cleaning/[...slug].js', import.meta.url), 'utf8');
  const node = parse(source, { sourceType: 'module' }).program.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'dispatchJob');
  const deps = { db: { query: async () => ({ rows: [{ id: 'job', property_id: 'property', data_origin: 'REAL', status: 'PENDING' }] }) },
    canAccessProperty: () => true, advanceJob: async () => ({ ok: false, state: 'FAILED', errorCode: 'DELIVERY_FAILED' }), makeBlockerDeleter: () => undefined,
    sendJson: (res, code, body) => Object.assign(res, { code, body }) };
  const dispatchJob = new Function(...Object.keys(deps), `return (${source.slice(node.start, node.end)});`)(...Object.values(deps));
  const res = {}; await dispatchJob(res, 'job', {});
  assert.equal(res.code, 409);
  assert.deepEqual(res.body, { ok: false, error: 'DELIVERY_FAILED', deliveryState: 'FAILED' });
});

test('Initial FCM: a definite unregistered token keeps the existing SMS fallback', async () => {
  const io = installDeliveryIO({ push: async () => { throw Object.assign(new Error('fixture'), { code: 'messaging/registration-token-not-registered' }); } });
  try {
    const { notify } = await actualCleaningModule('server/cleaning/_notify.js');
    const result = await notify({ query: async () => ({ rows: [] }) }, { id: 'fixture', phone: '01000000000', fcm_status: 'active', fcm_token: 'fixture' },
      { title: 'Fixture', body: 'Fixture', smsText: 'Fixture', deliveryId: 'fixture' });
    assert.equal(result.ok, true);
    assert.equal(result.channel, 'SMS_FALLBACK');
    assert.equal(result.fcmFailureCode, 'UNREGISTERED');
    assert.deepEqual(io.calls.push.map(message => message.token), ['fixture']);
    assert.deepEqual(io.calls.sms.map(call => call.body), [{ phoneNumbers: ['+821000000000'], message: 'Fixture' }]);
  } finally { io.restore(); }
});

test('Initial FCM: timeout or missing receipt stays unknown without SMS', async () => {
  const io = installDeliveryIO({ push: () => new Promise(() => {}) });
  try {
    const { sendPush } = await actualCleaningModule('server/cleaning/_push.js');
    const result = await sendPush('fixture', { title: 'Fixture', body: 'Fixture' }, { detailed: true, timeoutMs: 5 });
    assert.deepEqual(result, { success: false, outcome: 'UNKNOWN', provider: 'FCM', errorCode: 'FCM_RESPONSE_TIMEOUT' });
    globalThis.__cleaningDeliveryIO.push = async () => undefined;
    const missing = await sendPush('fixture', { title: 'Fixture', body: 'Fixture' }, { detailed: true });
    assert.deepEqual(missing, { success: false, outcome: 'UNKNOWN', provider: 'FCM', errorCode: 'FCM_RECEIPT_MISSING' });
    assert.equal(io.calls.sms.length, 0);
  } finally { io.restore(); }
});

test('Initial SMS: rate limiting preserves Retry-After and is not retried by the adapter', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-02T00:00:00Z') });
  const io = installDeliveryIO({ sms: async () => ({ ok: false, status: 429, headers: { get: () => '600' } }) });
  try {
    const { sendSms } = await actualCleaningModule('server/cleaning/_sms.js');
    const result = await sendSms('01000000000', 'Fixture', { detailed: true });
    assert.equal(result.outcome, 'RETRYABLE'); assert.equal(result.retryAfterMs, 600_000); assert.equal(io.calls.sms.length, 1);
  } finally { io.restore(); }
});

test('Initial SMS: missing configuration is a definite failure without network activity', async () => {
  const io = installDeliveryIO();
  try {
    delete process.env.PROPOS_SMS_GW_ID;
    const { sendSms } = await actualCleaningModule('server/cleaning/_sms.js');
    assert.deepEqual(await sendSms('01000000000', 'Fixture', { detailed: true }), {
      outcome: 'FAILED', provider: 'SMS', errorCode: 'SMS_CONFIG_MISSING',
    });
    assert.equal(io.calls.sms.length, 0);
    assert.deepEqual(io.blocked, []);
  } finally { io.restore(); }
});

// 두 후속 처리(화면·정기 작업)는 응답 시계·복구·전체 요청 3시간 넘김을 같은 공용 함수로 한다 — 한쪽에만 고친 넘김이
// 석 달 남아 있던 일(BUG-001 화면 쪽, MP-7 K1)이 다시 생기지 않게. 넘김 동작은 s189가 실제 SQL로 본다
test('Both actual followup handlers use the shared receipt clock, recovery and bulk escalation implementation', async () => {
  for (const [file, name] of [['../../api/cleaning/[...slug].js', 'runFollowupChecks'], ['../../api/cron/[...slug].js', 'handleCleaningFollowup']]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const node = parse(source, { sourceType: 'module' }).program.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === name);
    const stages = [];
    const db = { query: async () => ({ rows: [] }) };
    const deps = {
      db,
      getVipFollowupJobs: async received => { assert.equal(received, db); stages.push('clock'); return { rows: [] }; },
      recoverInitialDeliveries: async received => { assert.equal(received, db); stages.push('recovery'); return 0; },
      escalateExpiredBulkRequests: async received => { assert.equal(received, db); stages.push('escalate'); return 0; },
      recordUnassignedAtStart: async () => 0,
      listBlockedCleaningDays: async () => [],
    };
    const actual = new Function(...Object.keys(deps), `return (${source.slice(node.start, node.end)});`)(...Object.values(deps));
    const res = { status() { return this; }, json() {} };
    await actual(db, res);
    assert.deepEqual(stages, ['recovery', 'clock', 'escalate'], name);
  }
});

for (const rollbackFails of [false, true]) {
  test(`Initial delivery transaction ${rollbackFails ? 'discards a connection after failed rollback' : 'reuses a connection after successful rollback'}`, async () => {
    const { prepareInitialDelivery } = await actualCleaningModule('server/cleaning/_initialDelivery.js');
    const released = [], queries = [];
    const rollbackError = new Error('fixture rollback failure');
    const client = {
      async query(sql) {
        queries.push(sql);
        if (sql === 'ROLLBACK') {
          if (rollbackFails) throw rollbackError;
          return { rows: [] };
        }
        if (sql === 'BEGIN') return { rows: [] };
        throw Object.assign(new Error('fixture private database detail'), { severity: 'ERROR', code: 'XX000' });
      },
      release(error) { released.push(error); },
    };
    await assert.rejects(prepareInitialDelivery({ connect: async () => client },
      { job: { id: 'fixture-job' }, cleaner: { id: 'fixture-cleaner' }, nextStatus: 'NOTIFYING_VIP_1', payload: {} }),
    error => error.message === 'INITIAL_DELIVERY_STORAGE_FAILED' && error.code === 'XX000');
    assert.equal(queries[0], 'BEGIN');
    assert.equal(queries.at(-1), 'ROLLBACK');
    assert.equal(queries.includes('COMMIT'), false);
    assert.deepEqual(released, [rollbackFails ? rollbackError : undefined]);
  });
}
