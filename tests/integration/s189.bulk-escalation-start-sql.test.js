// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s189.bulk-escalation-start-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·Slack·알림은 쓰지 않는다.
//
// s189 — 전체 요청 3시간이 지나면 "배정 실패"로 넘긴다. 3시간은 전체 요청을 처음 보낸 때부터 센다 (BUG-001).
//
// 사용자 상황: 1·2·3순위 담당자가 한 시간씩 답하지 않아 10시에 시작한 요청이 13시에 전체 요청으로 넘어갔다.
// 전체 담당자에게는 16시까지 답할 시간이 있어야 한다. 그런데 처음 알림(10시)부터 세면 13시에 바로 3시간이 지나
// 전체 요청이 나가자마자 배정 실패가 되고 운영자에게 "수동 처리 필요"가 간다(cleaning-scenario-matrix.md BUG-001).
// 넘김은 공용 함수 하나(server/cleaning/_dispatch.js escalateExpiredBulkRequests, MP-7 K1)이고 두 곳이 부른다 —
// 아침·저녁 정기 작업(api/cron cleaning-followup)과, 청소 일정 목록을 열어 두면 1분마다 도는 화면 후속 처리
// (api/cleaning runFollowupChecks). 공용 함수를 실제 SQL로 돌리고, 두 곳이 그것을 부르는지도 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { actualCleaningModule, createCleaningSqlFixture, installDeliveryIO } from '../helpers/cleaningDeliveryFixture.js';
import { extractFunction } from '../helpers/sourceCode.js';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const dispatch = await actualCleaningModule('server/cleaning/_dispatch.js');
const FAILED = date => `[PROPOS] 🚨 Fixture Property ${date} 청소 배정 실패. 수동 처리 필요.`;

/** 전체 요청 중인 청소 둘 — 하나는 전체 요청을 10분 전에(1순위는 4시간 전), 하나는 3시간 10분 전에 보냈다 */
async function scenario(t) {
  const io = installDeliveryIO();
  const f = await createCleaningSqlFixture();
  t.after(async () => { try { await f.close(); } finally { io.restore(); } });
  const bulkCleaner = randomUUID();
  await f.pool.query(`INSERT INTO cleaners(id,name,phone,email,tier,active) VALUES($1,'Bulk Cleaner','01000000009','bulk@example.invalid','BULK',true)`, [bulkCleaner]);
  let tokens = 0;
  const addJob = async (start, { status = 'NOTIFYING_BULK', bulkMinutesAgo, vipMinutesAgo }) => {
    const id = randomUUID();
    await f.pool.query(`INSERT INTO cleaning_jobs(id,property_id,checkout_at,cleaning_start_at,source,data_origin,status)
      VALUES($1,'fixture-property',$2,$2,'SHORT_NOTICE','REAL',$3)`, [id, start, status]);
    const notify = (cleanerId, tier, minutesAgo) => f.pool.query(
      `INSERT INTO cleaning_notifs(job_id,cleaner_id,tier,token,channel,sent_at) VALUES($1,$2,$3,$4,'FCM',NOW() - make_interval(mins => $5))`,
      [id, cleanerId, tier, `TOKEN${++tokens}`, minutesAgo]);
    await notify(f.cleanerId, 'VIP_1', vipMinutesAgo);
    await notify(bulkCleaner, 'BULK', bulkMinutesAgo);
    return id;
  };
  const fresh = await addJob('2099-11-20T02:00:00Z', { vipMinutesAgo: 240, bulkMinutesAgo: 10 });
  const expired = await addJob('2099-11-21T02:00:00Z', { vipMinutesAgo: 370, bulkMinutesAgo: 190 });
  const statusOf = async id => (await f.pool.query('SELECT status FROM cleaning_jobs WHERE id=$1', [id])).rows[0].status;
  const slack = () => io.calls.slack.map(([text]) => text);
  return { f, io, fresh, expired, statusOf, slack, addJob };
}

test('공용 넘김 — 전체 요청 10분 뒤에는 넘기지 않고, 3시간 지나면 넘긴다(1순위 요청 시각으로 세지 않는다)', { skip: !enabled }, async t => {
  const { f, io, fresh, expired, statusOf } = await scenario(t);
  assert.equal(await dispatch.escalateExpiredBulkRequests(f.pool), 1);
  assert.equal(await statusOf(fresh), 'NOTIFYING_BULK');
  assert.equal(await statusOf(expired), 'ESCALATED');
  assert.deepEqual(io.calls.slack, [[FAILED('2099-11-21'), { runbook: 'assign-failed' }]]);
  assert.equal(await dispatch.escalateExpiredBulkRequests(f.pool), 0, '이미 넘긴 청소는 다시 넘기거나 알리지 않는다');
  assert.equal(io.calls.slack.length, 1);
});

test('공용 넘김 — 재알림까지 보낸 청소(BULK_REMINDED)도 3시간이 지나면 넘긴다', { skip: !enabled }, async t => {
  const { f, statusOf, slack, addJob } = await scenario(t);
  const reminded = await addJob('2099-11-22T02:00:00Z', { status: 'BULK_REMINDED', vipMinutesAgo: 400, bulkMinutesAgo: 200 });
  assert.equal(await dispatch.escalateExpiredBulkRequests(f.pool), 2);
  assert.equal(await statusOf(reminded), 'ESCALATED');
  assert.deepEqual(slack(), [FAILED('2099-11-21'), FAILED('2099-11-22')]);
});

test('공용 넘김 — 고른 뒤 넘기기 전에 담당자가 받았으면 배정을 덮지 않고 알리지도 않는다', { skip: !enabled }, async t => {
  const { f, expired, statusOf, slack } = await scenario(t);
  const query = f.pool.query.bind(f.pool);
  const raced = { ...f.pool, query: async (sql, params) => {
    // 넘기기 바로 전에 담당자가 링크로 수락했다
    if (/SET status='ESCALATED'/.test(sql)) await query(`UPDATE cleaning_jobs SET status='ASSIGNED' WHERE id=$1`, [params[0]]);
    return query(sql, params);
  } };
  assert.equal(await dispatch.escalateExpiredBulkRequests(raced), 0);
  assert.equal(await statusOf(expired), 'ASSIGNED');
  assert.deepEqual(slack(), []);
});

test('공용 넘김 — 숙소 설정 읽기나 알림이 실패해도 남은 청소는 계속 넘긴다', { skip: !enabled }, async t => {
  const { f, io, statusOf, slack, addJob } = await scenario(t);
  const later = await addJob('2099-11-22T02:00:00Z', { vipMinutesAgo: 400, bulkMinutesAgo: 200 });
  const query = f.pool.query.bind(f.pool);
  let configReads = 0;
  const flaky = { ...f.pool, query: async (sql, params) => {
    if (/FROM property_cleaning_config WHERE property_id/.test(sql) && ++configReads === 1) throw new Error('Fixture config unavailable');
    return query(sql, params);
  } };
  let sends = 0;
  const send = io.calls.slack.push.bind(io.calls.slack);
  globalThis.__cleaningDeliveryIO.slack = async (...args) => { send(args); if (++sends === 2) throw new Error('Fixture Slack down'); };
  assert.equal(await dispatch.escalateExpiredBulkRequests(flaky), 2);
  assert.equal(await statusOf(later), 'ESCALATED');
  // 숙소 이름을 못 읽은 첫 알림은 숙소 번호로 보낸다
  assert.deepEqual(slack(), [FAILED('2099-11-21').replace('Fixture Property', 'fixture-property'), FAILED('2099-11-22')]);
});

test('화면 후속 처리 — 공용 넘김을 부른다', { skip: !enabled }, async t => {
  const { f, fresh, expired, statusOf, slack } = await scenario(t);
  const runFollowupChecks = extractFunction('api/cleaning/[...slug].js', 'runFollowupChecks', {
    db: f.pool, console,
    recoverInitialDeliveries: async () => 0, getVipFollowupJobs: async () => ({ rows: [] }), advanceJob: async () => ({}),
    escalateExpiredBulkRequests: dispatch.escalateExpiredBulkRequests,
  });
  await runFollowupChecks();
  assert.equal(await statusOf(fresh), 'NOTIFYING_BULK');
  assert.equal(await statusOf(expired), 'ESCALATED');
  assert.deepEqual(slack(), [FAILED('2099-11-21')]);
});

test('정기 작업 — 공용 넘김을 부르고 넘긴 수를 응답에 더한다', { skip: !enabled }, async t => {
  const { f, fresh, expired, statusOf } = await scenario(t);
  const { default: handler } = await actualCronModule();
  // 넘김만 연습 DB 에서 실제로 돌린다. 나머지 단계는 이 시험과 무관해 빈 결과
  const fixture = installCronIO({ behavior: { escalateExpiredBulkRequests: () => dispatch.escalateExpiredBulkRequests(f.pool) } });
  t.after(() => fixture.restore());
  const res = cronResponse();
  await handler({ method: 'GET', url: '/api/cron/cleaning-followup', query: {}, headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.escalated, 1);
  assert.equal(await statusOf(fresh), 'NOTIFYING_BULK');
  assert.equal(await statusOf(expired), 'ESCALATED');
});
