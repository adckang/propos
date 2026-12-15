// ACT-08 단계 ⑥-2·⑥-9 — 실제 청소 후속 처리 크론의 요청·재안내·배정 실패 계약.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';

async function actualFollowup(t, { dbQuery, behavior = {} } = {}) {
  const { default: handler } = await actualCronModule();
  const fixture = installCronIO({ behavior: { 'db.query': dbQuery, ...behavior } });
  t.after(() => fixture.restore());
  const res = cronResponse();
  await handler({ method: 'GET', url: '/api/cron/cleaning-followup', query: {},
    headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
  return { fixture, res };
}

function followupDb({ bulkNotifs = [], bulkJobs = [], escalationRows = [] } = {}) {
  return async (sql) => {
    if (/status = 'PENDING' AND dispatch_after/.test(sql)) return { rows: [] };
    if (/SELECT DISTINCT j\.property_id, b\.block_date/.test(sql)) return { rows: [] };
    if (/FROM cleaning_notifs n[\s\S]*n\.reminded_at IS NULL/.test(sql)) return { rows: bulkNotifs };
    if (/SELECT j\.id, j\.property_id[\s\S]*JOIN LATERAL/.test(sql)) return { rows: bulkJobs };
    if (/UPDATE cleaning_jobs SET status='ESCALATED'/.test(sql)) return { rows: escalationRows };
    if (/^\s*UPDATE cleaning_(?:notifs|jobs)/.test(sql)) return { rows: [], rowCount: 1 };
    throw new Error(`Unexpected followup SQL: ${sql}`);
  };
}

describe('actual cleaning-followup handler — reminder and escalation', () => {
  test('uses strict one-hour reminder eligibility and excludes answered or already-reminded rows', async t => {
    const { fixture, res } = await actualFollowup(t, { dbQuery: followupDb() });
    assert.deepEqual(res.body, { ok: true, advanced: 0, reminded: 0, escalated: 0 });
    const sql = fixture.calls.find(call => call.name === 'db.query'
      && /FROM cleaning_notifs n/.test(call.args[0]))?.args[0];
    assert.match(sql, /n\.reminded_at IS NULL/);
    assert.match(sql, /n\.response IS NULL/);
    assert.match(sql, /n\.sent_at < NOW\(\) - INTERVAL '1 hour'/);
  });

  test('sends an eligible reminder and persists both reminder and job state', async t => {
    const notif = { id: 'fixture-notif', job_id: 'fixture-job', cleaner_id: 'fixture-cleaner',
      property_id: 'fixture-property', cleaning_start_at: '2026-11-20T02:00:00.000Z',
      job_checkout_at: '2026-11-20T02:00:00.000Z', job_reservation_uid: 'fixture-reservation',
      token: 'fixture-token', phone: '01000000000', fcm_token: null, fcm_status: 'uninstalled' };
    const { fixture, res } = await actualFollowup(t, { dbQuery: followupDb({ bulkNotifs: [notif] }) });
    assert.deepEqual(res.body, { ok: true, advanced: 0, reminded: 1, escalated: 0 });
    const notify = fixture.calls.find(call => call.name === 'notify');
    assert.equal(fixture.calls.filter(call => call.name === 'notify').length, 1);
    assert.deepEqual(notify.args[1], {
      id: 'fixture-cleaner', fcm_token: null, fcm_status: 'uninstalled', phone: '01000000000', name: undefined,
    });
    assert.deepEqual(notify.args[2], {
      title: '[PROPOS] 청소 재안내', body: 'fixture-property 청소 일정 아직 미확정입니다',
      data: {
        jobId: 'fixture-job', token: 'fixture-token',
        calendarUrl: 'http://localhost:5173/c/fixture-property', hostPhone: '',
      },
      tag: 'propos-job-fixture-job-remind',
      smsText: 'fixture reminder',
      notifId: 'fixture-notif',
    });
    const [reminderUpdate, jobUpdate] = fixture.calls.filter(call => call.name === 'db.query' && /^\s*UPDATE cleaning_/.test(call.args[0]));
    assert.match(reminderUpdate.args[0], /UPDATE cleaning_notifs SET reminded_at=NOW\(\) WHERE id=\$1/);
    assert.deepEqual(reminderUpdate.args[1], ['fixture-notif']);
    assert.match(jobUpdate.args[0], /SET status='BULK_REMINDED'[\s\S]*WHERE id=\$1 AND status='NOTIFYING_BULK'/);
    assert.deepEqual(jobUpdate.args[1], ['fixture-job']);
  });

  test('escalates only the actual three-hour BULK candidates and sends the production Slack text', async t => {
    const job = { id: 'fixture-job', property_id: 'fixture-property',
      cleaning_start_at: '2026-11-20T02:00:00.000Z', checkout_at: '2026-11-20T02:00:00.000Z',
      reservation_uid: 'fixture-reservation' };
    const { fixture, res } = await actualFollowup(t, {
      dbQuery: followupDb({ bulkJobs: [job], escalationRows: [{ id: job.id }] }),
    });
    assert.deepEqual(res.body, { ok: true, advanced: 0, reminded: 0, escalated: 1 });
    const dbCalls = fixture.calls.filter(call => call.name === 'db.query');
    const candidates = dbCalls.find(call => call.args[0].includes('MIN(sent_at)'));
    assert.match(candidates.args[0], /tier = 'BULK'[\s\S]*status IN \('NOTIFYING_BULK','BULK_REMINDED'\)[\s\S]*first_sent < NOW\(\) - INTERVAL '3 hours'/);
    const update = dbCalls.find(call => call.args[0].includes("SET status='ESCALATED'"));
    assert.match(update.args[0], /WHERE id=\$1 AND status IN \('NOTIFYING_BULK','BULK_REMINDED'\)[\s\S]*RETURNING id/);
    assert.deepEqual(update.args[1], ['fixture-job']);
    assert.deepEqual(fixture.calls.filter(call => call.name === 'postSlack').map(call => call.args),
      [['[PROPOS] 🚨 fixture-property 2026-11-20 청소 배정 실패. 수동 처리 필요.', { runbook: 'assign-failed' }]]);
  });

  test('the escalation Slack names the Korean date — 08:30 KST on 11-20 is 11-20 (RF-49)', async t => {
    const job = { id: 'fixture-job', property_id: 'fixture-property',
      cleaning_start_at: '2026-11-19T23:30:00.000Z', checkout_at: '2026-11-19T23:30:00.000Z', reservation_uid: 'fixture-reservation' };
    const { fixture } = await actualFollowup(t, { dbQuery: followupDb({ bulkJobs: [job], escalationRows: [{ id: job.id }] }) });
    assert.deepEqual(fixture.calls.find(call => call.name === 'postSlack').args, ['[PROPOS] 🚨 fixture-property 2026-11-20 청소 배정 실패. 수동 처리 필요.', { runbook: 'assign-failed' }]);
  });

  test('does not announce escalation when the conditional update loses a race', async t => {
    const job = { id: 'fixture-job', property_id: 'fixture-property',
      cleaning_start_at: '2026-11-20T02:00:00.000Z', checkout_at: '2026-11-20T02:00:00.000Z' };
    const { fixture, res } = await actualFollowup(t, { dbQuery: followupDb({ bulkJobs: [job] }) });
    assert.equal(res.body.escalated, 0);
    assert.ok(!fixture.names().includes('postSlack'));
    assert.deepEqual(fixture.calls.filter(call => call.name === 'db.query' && call.args[0].includes("SET status='ESCALATED'"))
      .map(call => call.args[1]), [['fixture-job']]);
  });

  test('skips escalation when the reservation cancellation guard fires', async t => {
    const job = { id: 'fixture-job', property_id: 'fixture-property',
      cleaning_start_at: '2026-11-20T02:00:00.000Z', checkout_at: '2026-11-20T02:00:00.000Z' };
    const { fixture, res } = await actualFollowup(t, { dbQuery: followupDb({ bulkJobs: [job] }),
      behavior: { isCheckoutCancelled: async () => true } });
    assert.equal(res.body.escalated, 0);
    assert.ok(!fixture.names().includes('postSlack'));
    assert.deepEqual(fixture.calls.filter(call => call.name === 'isCheckoutCancelled').map(call => call.args[1]), [job]);
    assert.equal(fixture.calls.filter(call => call.name === 'db.query'
      && /UPDATE cleaning_jobs SET status='ESCALATED'/.test(call.args[0])).length, 0);
  });
});

// ── 정기 후속 작업 — 요청 대기·VIP 시간 초과 일정 넘기기 ───────────────────────

const READY_SQL = /status = 'PENDING' AND dispatch_after <= NOW\(\)/;

async function followup(t, { ready = [], vip = [], recovered = 0, advance = async () => ({ ok: true }) } = {}) {
  const { default: handler } = await actualCronModule();
  const fixture = installCronIO({ behavior: {
    'db.query': async sql => ({ rows: READY_SQL.test(sql) ? ready : [] }),
    getVipFollowupJobs: async () => ({ rows: vip }),
    recoverInitialDeliveries: async () => recovered,
    advanceJob: advance,
  } });
  t.after(() => fixture.restore());
  const res = cronResponse();
  await handler({ method: 'GET', url: '/api/cron/cleaning-followup', query: {},
    headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
  const advances = fixture.calls.filter(c => c.name === 'advanceJob').map(c => c.args);
  return { fixture, res, advances };
}

describe('actual cleaning-followup — pending and VIP timeout jobs', () => {
  test('due REAL pending jobs are advanced in order with a slot-opening deleter', async t => {
    const jobs = [{ id: 'j1', property_id: 'p1', checkout_at: '2026-12-01T02:00:00.000Z' }, { id: 'j2', property_id: 'p2', checkout_at: '2026-12-02T02:00:00.000Z' }];
    const { fixture, res, advances } = await followup(t, { ready: jobs });
    assert.deepEqual(res.body, { ok: true, advanced: 2, reminded: 0, escalated: 0 });
    assert.deepEqual(advances.map(a => a[1].id), ['j1', 'j2']);
    assert.ok(advances.every(a => typeof a[2]?.deleteBlocker === 'function'));
    const readySql = fixture.calls.find(c => c.name === 'db.query' && READY_SQL.test(c.args[0])).args[0];
    assert.match(readySql, /data_origin = 'REAL'/);
    assert.match(readySql, /cleaning_start_at > NOW\(\)/);
    assert.match(readySql, /ORDER BY dispatch_after ASC/);

    await advances[0][2].deleteBlocker(jobs[0]);
    const slot = fixture.calls.find(c => c.name === 'openCleaningSlot');
    assert.equal(slot.args[1].propertyId, 'p1');
    assert.equal(slot.args[1].date, '2026-12-01');
    assert.ok(fixture.calls.some(c => c.name === 'toKstDateKey' && c.args[0] === jobs[0].checkout_at));
  });

  test('one failing pending job does not stop the next one', async t => {
    const { res, advances } = await followup(t, {
      ready: [{ id: 'j1' }, { id: 'j2' }],
      advance: async (_db, job) => { if (job.id === 'j1') throw new Error('fixture advance failure'); return { ok: true }; },
    });
    assert.deepEqual(advances.map(a => a[1].id), ['j1', 'j2']);
    assert.equal(res.body.advanced, 1);
  });

  test('an advance that reports ok:false is attempted but not counted', async t => {
    const { res, advances } = await followup(t, { ready: [{ id: 'j1' }], advance: async () => ({ ok: false, state: 'SENDING' }) });
    assert.equal(advances.length, 1);
    assert.equal(res.body.advanced, 0);
  });

  test('VIP timeout jobs are advanced after pending jobs and counted with recovered deliveries', async t => {
    const { res, advances, fixture } = await followup(t, { ready: [{ id: 'j1' }], vip: [{ id: 'v1' }, { id: 'v2' }], recovered: 3 });
    assert.deepEqual(advances.map(a => a[1].id), ['j1', 'v1', 'v2']);
    assert.equal(advances[1].length, 2, 'VIP advance gets no deleter option');
    assert.equal(res.body.advanced, 3 + 3);
    assert.ok(fixture.names().indexOf('recoverInitialDeliveries') < fixture.names().indexOf('getVipFollowupJobs'));
  });

  test('a failing VIP advance is isolated from the next VIP job', async t => {
    const { res, advances } = await followup(t, {
      vip: [{ id: 'v1' }, { id: 'v2' }],
      advance: async (_db, job) => { if (job.id === 'v1') throw new Error('fixture VIP failure'); return { ok: true }; },
    });
    assert.deepEqual(advances.map(a => a[1].id), ['v1', 'v2']);
    assert.equal(res.body.advanced, 1);
  });
});
