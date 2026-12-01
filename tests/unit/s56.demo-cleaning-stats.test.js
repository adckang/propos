import { after, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';

// 실행일이 바뀌어도 9월 기준 조회에 9월 기준 예약 fixture를 사용한다.
mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-24T03:00:00Z') });
after(() => mock.timers.reset());
const { getDemoCleaningStats } = await import('../../src/application/demoReportingService.js');

describe('데모 청소 통계 — 상세 목록과 집계', () => {
  test('dev 스텁도 배정완료 항목에 cleaner_name을 채운다', () => {
    const result = getDemoCleaningStats('next_month', { withItems: true, now: new Date('2026-09-24T03:00:00Z') });
    const assigned = result.items.filter(item => item.status === 'ASSIGNED');
    assert.ok(assigned.length > 0);
    assert.ok(assigned.every(item => item.cleaner_name));
  });

  test('dev 스텁 — 목업 숙소도 상태가 다양하다 (80% 배정완료, 나머지 20%는 요청중/실패/재요청)', () => {
    const result = getDemoCleaningStats('next_month', { withItems: true, now: new Date('2026-09-24T03:00:00Z') });
    assert.deepEqual(new Set(result.items.map(item => item.status)), new Set(['ASSIGNED', 'PENDING', 'ESCALATED', 'CANCELLED']));
  });

  test('dev 스텁 — 같은 숙소·체크아웃이면 새로고침해도 항상 같은 상태 (결정적, 진짜 무작위 아님)', () => {
    const options = { withItems: true, now: new Date('2026-09-24T03:00:00Z') };
    assert.deepEqual(
      getDemoCleaningStats('next_month', options),
      getDemoCleaningStats('next_month', options),
    );
  });

  test('dev 스텁 — 한 숙소가 그 기간에 여러 번 체크아웃하면 각각 잡을 만든다 (한 건도 빠지지 않게)', () => {
    const result = getDemoCleaningStats('next_month', { withItems: true, now: new Date('2026-09-24T03:00:00Z') });
    const counts = new Map();
    for (const item of result.items) counts.set(item.property_id, (counts.get(item.property_id) ?? 0) + 1);
    assert.ok([...counts.values()].some(count => count > 1));
  });

  test('dev 스텁 — 배정완료/요청중/실패/요청필요 숫자는 items에서 그대로 센다 (합계가 항상 일치)', () => {
    const result = getDemoCleaningStats('next_month', { withItems: true, now: new Date('2026-09-24T03:00:00Z') });
    const count = status => result.items.filter(item => item.status === status).length;
    assert.equal(result.assigned, count('ASSIGNED'));
    assert.equal(result.requesting, count('PENDING'));
    assert.equal(result.failed, count('ESCALATED'));
    assert.equal(result.needsRequest, count('CANCELLED'));
    assert.equal(result.total, result.assigned + result.requesting + result.failed);
    assert.equal(result.items.length, result.total + result.needsRequest);
    assert.equal(result.unassigned, result.requesting + result.failed);
  });
});

describe('demo 청소 배정 분포 — 실제 API 결과 기준', () => {
  test('많은 표본에서 배정완료 비율이 대략 80%에 가깝다 (±10%p)', () => {
    const result = getDemoCleaningStats('next_month', { withItems: true, now: new Date('2026-09-24T03:00:00Z') });
    const ratio = result.assigned / result.items.length;
    assert.ok(ratio > 0.70 && ratio < 0.90, `배정완료 비율이 80%와 너무 다름: ${(ratio * 100).toFixed(1)}%`);
  });
});
