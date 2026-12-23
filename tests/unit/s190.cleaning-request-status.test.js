// node --test tests/unit/s190.cleaning-request-status.test.js
//
// MP-Q8 ② (2026-12-22 사용자 결정) — 청소 요청 상태 묶음의 정본 src/domain/cleaningRequestStatus.js.
// 시나리오: 누가 요청 단계를 하나 더하거나(4순위) 끝난 상태를 하나 더하면, 이 모듈의 두 목록과 DB 상태 제약을 같이 고쳐야 한다.
// 한쪽만 고치면 이 시험이 실패한다 — "요청 중"과 "끝난"이 DB가 허용하는 열 상태를 빠짐없이, 겹치지 않게 나눠야 한다.
// 나머지 묶음(아직 담당자가 없는 청소·요청이 나간 청소·열 개 전체)은 두 목록에서 만들어진다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import {
  REQUESTING_CLEANING_STATUSES, REQUEST_ENDED_STATUSES, CLEANING_JOB_STATUSES,
  UNASSIGNED_OPEN_STATUSES, REQUEST_SENT_STATUSES, toSqlList,
} from '../../src/domain/cleaningRequestStatus.js';

const DATA_DIR = new URL('../../data/', import.meta.url);

// data/ 의 SQL에서 청소 일정 상태 제약(CHECK (status IN (...)) 중 요청 단계가 든 것)을 모두 읽는다 — 새 스키마와 지난 마이그레이션
async function cleaningJobStatusConstraints() {
  const found = [];
  for (const name of (await readdir(DATA_DIR)).filter(file => file.endsWith('.sql')).sort()) {
    const text = await readFile(new URL(name, DATA_DIR), 'utf8');
    for (const [, body] of text.matchAll(/CHECK\s*\(\s*status\s+IN\s*\(([^)]*)\)\s*\)/g)) {
      if (!body.includes('NOTIFYING_VIP_1')) continue;
      found.push({ name, statuses: [...body.matchAll(/'([A-Z0-9_]+)'/g)].map(match => match[1]) });
    }
  }
  return found;
}

const sorted = list => [...list].sort();

test('[TC-WRK-REQUEST-STATUS-001] 요청 중 여섯과 끝난 넷은 겹치지 않고, 합치면 DB 상태 제약의 열 개다', async () => {
  const constraints = await cleaningJobStatusConstraints();
  assert.ok(constraints.some(c => c.name === 'schema-cleaning.sql'), '새 설치 스키마의 상태 제약을 찾아야 한다');
  const overlap = REQUESTING_CLEANING_STATUSES.filter(status => REQUEST_ENDED_STATUSES.includes(status));
  assert.deepEqual(overlap, [], '한 상태가 요청 중이면서 끝난 상태일 수 없다');
  for (const { name, statuses } of constraints) {
    assert.deepEqual(sorted([...REQUESTING_CLEANING_STATUSES, ...REQUEST_ENDED_STATUSES]), sorted(statuses), `${name}의 상태 제약과 다르다`);
  }
});

test('[TC-WRK-REQUEST-STATUS-002] 나머지 묶음은 두 목록에서 만든다', () => {
  assert.deepEqual(CLEANING_JOB_STATUSES, [...REQUESTING_CLEANING_STATUSES, ...REQUEST_ENDED_STATUSES]);
  // 아직 담당자가 없는 청소 = 요청 중 + 배정 실패 — 취소 버튼·캘린더 배정 대상
  assert.deepEqual(UNASSIGNED_OPEN_STATUSES, [...REQUESTING_CLEANING_STATUSES, 'ESCALATED']);
  // 요청이 나간 청소 = 요청 중 − 요청 전 + 배정 실패 — 절차 점검(칸이 열려 있어야 한다)
  assert.deepEqual(sorted(REQUEST_SENT_STATUSES),
    sorted(['NOTIFYING_VIP_1', 'NOTIFYING_VIP_2', 'NOTIFYING_VIP_3', 'NOTIFYING_BULK', 'BULK_REMINDED', 'ESCALATED']));
  for (const list of [REQUESTING_CLEANING_STATUSES, REQUEST_ENDED_STATUSES, CLEANING_JOB_STATUSES, UNASSIGNED_OPEN_STATUSES, REQUEST_SENT_STATUSES]) {
    assert.ok(Object.isFrozen(list), '다른 코드가 정본 목록을 바꿀 수 없다');
    assert.equal(new Set(list).size, list.length, '중복 없음');
  }
});

test('[TC-WRK-REQUEST-STATUS-003] SQL 꼴은 같은 목록을 따옴표로 감싸 쉼표로 잇는다', () => {
  assert.equal(toSqlList(REQUEST_ENDED_STATUSES), "('ASSIGNED','COMPLETED','ESCALATED','CANCELLED')");
  assert.equal(toSqlList(UNASSIGNED_OPEN_STATUSES),
    "('PENDING','NOTIFYING_VIP_1','NOTIFYING_VIP_2','NOTIFYING_VIP_3','NOTIFYING_BULK','BULK_REMINDED','ESCALATED')");
});
