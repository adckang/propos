/**
 * s180 — 청소 관리 › 청소 일정의 "취소" 버튼(DEC-39, 2026-12-15).
 * 배정된 청소도 시작 전이면 취소할 수 있고, 바로 보내지 않고 한 번 더 묻는다. 확인 문장은 퇴실이 없어진 날인지에 따라 달라진다.
 * 실제 화면 코드(JobsPanel)가 이 함수들을 쓰는지도 본다 — 화면에 따로 상태 목록을 두면 서버·문서와 갈라진다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assignedCancelConfirm, canCancelCleaningJob, needsCancelConfirm } from '../../src/domain/cleaningCancelDomain.js';

const NOW = Date.parse('2026-12-15T06:00:00.000Z');
const HOUR = 3_600_000;
const job = (status, startMs = NOW + 24 * HOUR, extra = {}) => ({ status, cleaning_start_at: new Date(startMs).toISOString(), ...extra });

describe('취소할 수 있는 일정', () => {
  for (const status of ['PENDING', 'NOTIFYING_VIP_1', 'NOTIFYING_VIP_2', 'NOTIFYING_VIP_3', 'NOTIFYING_BULK', 'BULK_REMINDED', 'ESCALATED']) {
    test(`${status}: 시작 시각과 상관없이 취소할 수 있다(지금과 같다)`, () => {
      assert.equal(canCancelCleaningJob(job(status), NOW), true);
      assert.equal(canCancelCleaningJob(job(status, NOW - HOUR), NOW), true);
      assert.equal(needsCancelConfirm(job(status)), false, '배정 전 일정은 지금처럼 바로 취소');
    });
  }
  test('배정된 청소는 시작 전까지만 — 시작했거나 시각을 모르면 버튼이 없다', () => {
    assert.equal(canCancelCleaningJob(job('ASSIGNED', NOW + 60_000), NOW), true);
    assert.equal(canCancelCleaningJob(job('ASSIGNED', NOW), NOW), false, '시작 시각이 된 청소');
    assert.equal(canCancelCleaningJob(job('ASSIGNED', NOW - HOUR), NOW), false);
    assert.equal(canCancelCleaningJob({ status: 'ASSIGNED', cleaning_start_at: null }, NOW), false);
    assert.equal(needsCancelConfirm(job('ASSIGNED')), true, '배정된 청소는 한 번 더 묻는다');
  });
  test('서버가 넘기는 DB 시각(Date 객체)도 같은 판단 — 서버 취소가 이 함수로 시작한 배정 청소를 거절한다', () => {
    assert.equal(canCancelCleaningJob({ status: 'ASSIGNED', cleaning_start_at: new Date(NOW + 60_000) }, NOW), true);
    assert.equal(canCancelCleaningJob({ status: 'ASSIGNED', cleaning_start_at: new Date(NOW - 60_000) }, NOW), false);
  });
  for (const status of ['COMPLETED', 'CANCELLED', undefined]) test(`${status}: 취소 버튼이 없다`, () => {
    assert.equal(canCancelCleaningJob(job(status), NOW), false);
  });
});

describe('배정된 청소 취소 확인 문장', () => {
  test('퇴실이 없어진 날 — 누구에게 무엇이 가는지만', () => {
    assert.deepEqual(assignedCancelConfirm({ cleaner_name: '김청소', google_event_id: 'evt-1' }, true), {
      title: '김청소님 배정을 취소할까요?',
      effect: '김청소님에게 취소 알림이 가고 구글 예약이 지워져요.',
      warning: null,
    });
  });
  test('퇴실이 없어지지 않은 날(예약이 살아 있거나 예약 기록이 없음) — 퇴실이 있다고 단정하지 않고, 취소하면 그날 청소할 사람이 없다고 먼저 알린다', () => {
    assert.equal(assignedCancelConfirm({ cleaner_name: '김청소' }, false).warning, '이 날 퇴실은 없어지지 않았어요 — 취소하면 이 날 청소할 사람이 없어요.');
  });
  for (const unknown of [null, undefined]) test(`퇴실 여부를 모르면(${unknown}) 확인하지 못했다고 알린다`, () => {
    assert.match(assignedCancelConfirm({ cleaner_name: '김청소' }, unknown).warning, /^이 날 퇴실이 남아 있는지 확인하지 못했어요/);
  });
  test('구글 예약 번호가 없는 배정(관리자 수동 배정 등)은 지운다고 말하지 않는다 — 서버도 지우지 않는다', () => {
    assert.equal(assignedCancelConfirm({ cleaner_name: '김청소', google_event_id: null }, true).effect, '김청소님에게 취소 알림이 가요.');
  });
  test('담당자 이름이 없으면 "담당자"', () => {
    assert.equal(assignedCancelConfirm({ cleaner_name: null }, true).title, '담당자 배정을 취소할까요?');
  });
  test('담당자 앱이 끊겨 알림이 닿지 않으면 "알림이 가요"라고 하지 않는다 — 직접 연락하라고 먼저 알린다', () => {
    assert.equal(assignedCancelConfirm({ cleaner_name: '김청소', google_event_id: 'evt-1', cleaner_reachable: false }, true).effect,
      '김청소님 앱이 연결돼 있지 않아 취소 알림이 가지 않아요. 직접 연락해 주세요. 구글 예약은 지워져요.');
    assert.equal(assignedCancelConfirm({ cleaner_name: null, cleaner_reachable: false }, true).effect,
      '담당자 앱이 연결돼 있지 않아 취소 알림이 가지 않아요. 직접 연락해 주세요.');
    assert.equal(assignedCancelConfirm({ cleaner_name: '김청소', cleaner_reachable: true }, true).effect, '김청소님에게 취소 알림이 가요.');
  });
});

describe('화면 연결', () => {
  const source = readFileSync(new URL('../../src/components/v2/CleaningManager.jsx', import.meta.url), 'utf8');
  test('청소 일정 목록은 이 함수들로 버튼·확인을 정한다 — 화면에 따로 상태 목록을 두지 않는다', () => {
    assert.match(source, /from '\.\.\/\.\.\/domain\/cleaningCancelDomain\.js'/);
    assert.match(source, /canCancelCleaningJob\(j\b/);
    assert.match(source, /needsCancelConfirm\(/);
    assert.match(source, /assignedCancelConfirm\(/);
    assert.doesNotMatch(source, /const CANCELLABLE\b/);
  });
  test('확인 칸은 마지막으로 누른 일정만, 그리고 지금도 취소할 수 있을 때만 보인다(목록을 다시 읽어 상태가 바뀌면 사라진다)', () => {
    assert.match(source, /confirmCancel\?\.id === j\.id && canCancelCleaningJob\(j\)/);
    assert.match(source, /if \(ticket !== cancelTicket\.current\) return;/);
  });
  test('확인은 브라우저 confirm()이 아니라 화면 안에서 — 버튼은 배경·테두리·글자', () => {
    assert.doesNotMatch(source, /\bconfirm\(/);
    assert.match(source, />배정 취소</);
    assert.match(source, />그대로 두기</);
  });
});
