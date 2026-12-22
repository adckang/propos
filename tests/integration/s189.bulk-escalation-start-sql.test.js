// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s189.bulk-escalation-start-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·Slack·알림은 쓰지 않는다.
//
// s189 — 전체 요청 3시간이 지나면 "배정 실패"로 넘긴다. 3시간은 전체 요청을 처음 보낸 때부터 센다 (BUG-001).
//
// 사용자 상황: 1·2·3순위 담당자가 한 시간씩 답하지 않아 10시에 시작한 요청이 13시에 전체 요청으로 넘어갔다.
// 전체 담당자에게는 16시까지 답할 시간이 있어야 한다. 그런데 처음 알림(10시)부터 세면 13시에 바로 3시간이 지나
// 전체 요청이 나가자마자 배정 실패가 되고 운영자에게 "수동 처리 필요"가 간다(cleaning-scenario-matrix.md BUG-001).
// 같은 넘김이 두 곳에 있다 — 아침·저녁 정기 작업(api/cron cleaning-followup)과, 청소 일정 목록을 열어 두면
// 1분마다 도는 화면 후속 처리(api/cleaning runFollowupChecks). 두 곳 모두 실제 SQL로 같은 상황을 돌려 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { extractFunction } from '../helpers/sourceCode.js';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';
import { toKstDateKey } from '../../server/cleaning/_dispatch.js';
import { RUNBOOK } from '../../server/cleaning/_runbook.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);

/** 전체 요청 중인 청소 둘 — 하나는 전체 요청을 10분 전에(1순위는 4시간 전), 하나는 3시간 10분 전에 보냈다 */
async function scenario() {
  const f = await createCleaningSqlFixture();
  const bulkCleaner = randomUUID();
  await f.pool.query(`INSERT INTO cleaners(id,name,phone,email,tier,active) VALUES($1,'Bulk Cleaner','01000000009','bulk@example.invalid','BULK',true)`, [bulkCleaner]);
  const addJob = async start => {
    const id = randomUUID();
    await f.pool.query(`INSERT INTO cleaning_jobs(id,property_id,checkout_at,cleaning_start_at,source,data_origin,status)
      VALUES($1,'fixture-property',$2,$2,'SHORT_NOTICE','REAL','NOTIFYING_BULK')`, [id, start]);
    return id;
  };
  const notify = (jobId, cleanerId, tier, token, minutesAgo) => f.pool.query(
    `INSERT INTO cleaning_notifs(job_id,cleaner_id,tier,token,channel,sent_at) VALUES($1,$2,$3,$4,'FCM',NOW() - make_interval(mins => $5))`,
    [jobId, cleanerId, tier, token, minutesAgo]);
  const fresh = await addJob('2099-11-20T02:00:00Z');
  await notify(fresh, f.cleanerId, 'VIP_1', 'VIPA01', 240);
  await notify(fresh, bulkCleaner, 'BULK', 'BULKA1', 10);
  const expired = await addJob('2099-11-21T02:00:00Z');
  await notify(expired, f.cleanerId, 'VIP_1', 'VIPB01', 370);
  await notify(expired, bulkCleaner, 'BULK', 'BULKB1', 190);
  const statusOf = async id => (await f.pool.query('SELECT status FROM cleaning_jobs WHERE id=$1', [id])).rows[0].status;
  return { f, fresh, expired, statusOf };
}

test('화면 후속 처리 — 전체 요청 10분 뒤에는 넘기지 않고, 3시간 지나면 넘긴다(1순위 요청 시각으로 세지 않는다)', { skip: !enabled }, async t => {
  const { f, fresh, expired, statusOf } = await scenario();
  t.after(() => f.close());
  const slack = [];
  const runFollowupChecks = extractFunction('api/cleaning/[...slug].js', 'runFollowupChecks', {
    db: f.pool,
    recoverInitialDeliveries: async () => 0, getVipFollowupJobs: async () => ({ rows: [] }), advanceJob: async () => ({}),
    isCheckoutCancelled: async () => false, getPropertyConfig: async () => ({ name: 'Fixture Property' }),
    toKstDateKey, RUNBOOK, postSlack: async text => { slack.push(text); }, console,
  });
  await runFollowupChecks();
  assert.equal(await statusOf(fresh), 'NOTIFYING_BULK');
  assert.equal(await statusOf(expired), 'ESCALATED');
  assert.deepEqual(slack, ['[PROPOS] 🚨 Fixture Property 2099-11-21 청소 배정 실패. 수동 처리 필요.']);
});

test('정기 작업 — 같은 상황에서 같은 청소만 넘긴다', { skip: !enabled }, async t => {
  const { f, fresh, expired, statusOf } = await scenario();
  t.after(() => f.close());
  const { default: handler } = await actualCronModule();
  // 배정 실패 넘김(후보 고르기·상태 바꾸기)만 연습 DB 에서 실제로 돌린다. 나머지 단계는 이 시험과 무관해 빈 결과
  const escalationSql = sql => /JOIN LATERAL[\s\S]*first_sent/.test(sql) || /SET status='ESCALATED'/.test(sql);
  const fixture = installCronIO({ behavior: {
    'db.query': async (sql, params) => (escalationSql(sql) ? f.pool.query(sql, params) : { rows: [], rowCount: 0 }),
  } });
  t.after(() => fixture.restore());
  const res = cronResponse();
  await handler({ method: 'GET', url: '/api/cron/cleaning-followup', query: {}, headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
  assert.equal(res.body.escalated, 1);
  assert.equal(await statusOf(fresh), 'NOTIFYING_BULK');
  assert.equal(await statusOf(expired), 'ESCALATED');
});
