/**
 * RF-49 (DEC-14) — 사람에게 보이는 청소 날짜는 한국 날짜 하나의 규칙.
 * 국제 표준시(UTC) 날짜를 자르면 한국 시각 0~9시에 시작하는 청소가 하루 앞 날짜로 보인다.
 * 동작은 s11·s13·s30이 확인하고, 이 파일은 화면이 열릴 때 도는 후속 처리(runFollowupChecks)처럼 동작 시험이 없는 곳까지 막는다.
 * 담당자가 "그날" 다른 청소가 있는지 비교하는 세 곳은 양쪽이 같은 기준이어야 해서 따로 다룬다(RF-51).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractFunction } from '../helpers/sourceCode.js';
import { toKstDateKey } from '../../src/domain/monthlyCalendarDomain.js';
import { RUNBOOK } from '../../server/cleaning/_runbook.js';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

for (const path of ['api/cleaning/[...slug].js', 'api/cron/[...slug].js', 'server/cleaning/_dispatch.js']) {
  test(`${path}: 청소 시작 날짜를 UTC로 자르지 않는다`, () => {
    assert.doesNotMatch(read(path), /(?:cleaning_start_at|expiration\s*\))\s*\)\s*\.\s*toISOString\s*\(\s*\)\s*\.\s*(?:slice|substring|split)\s*\(/);
  });
}

test('화면이 열릴 때 도는 후속 처리의 "배정 실패" 알림도 한국 날짜', async () => {
  const job = { id: 'fixture-job', property_id: 'fixture-property', cleaning_start_at: '2026-12-02T15:30:00.000Z' };
  const messages = [], runbooks = [];
  const runFollowupChecks = extractFunction('api/cleaning/[...slug].js', 'runFollowupChecks', {
    db: { async query(sql) {
      if (/FROM cleaning_jobs j\s+JOIN LATERAL/.test(sql)) return { rows: [job] };
      if (/SET status='ESCALATED'/.test(sql)) return { rows: [{ id: job.id }] };
      throw new Error('Unexpected query');
    } },
    recoverInitialDeliveries: async () => 0,
    getVipFollowupJobs: async () => ({ rows: [] }),
    isCheckoutCancelled: async () => false,
    getPropertyConfig: async () => ({ name: '시험 숙소' }),
    toKstDateKey, RUNBOOK,
    postSlack: async (text, options) => { messages.push(text); runbooks.push(options?.runbook); },
    console,
  });
  await runFollowupChecks();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /시험 숙소 2026-12-03 청소 배정 실패/);
  assert.deepEqual(runbooks, ['assign-failed'], '사람이 움직일 알림이라 안내 링크를 붙인다(DEC-36)');
});
