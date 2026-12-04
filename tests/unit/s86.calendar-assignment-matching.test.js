/**
 * s86 — Google Calendar 참석자 → 청소자 매칭 및 기존 ASSIGNED(NULL) 복구 계약
 *
 * 실제 운영 DB에서 파주201의 ASSIGNED 21건 모두 assigned_cleaner_id=NULL인 상태가
 * 확인되어 추가한 회귀 테스트다.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { attendeeEmailsForCleaner, matchCleanerAttendee } from '../../src/domain/calendarAssignmentDomain.js';

describe('Calendar 담당자 매칭 도메인', () => {
  test('주최자가 첫 번째 참석자여도 등록된 청소 담당자를 찾는다', () => {
    const attendees = [
      { email: 'bnb.paju@gmail.com' },
      { email: ' CLEANER@example.com ' },
    ];
    const cleaners = [
      { id: 'organizer', email: 'bnb.paju@gmail.com' },
      { id: 'c-1', email: 'cleaner@example.com', name: '김청소' },
    ];
    const result = matchCleanerAttendee(attendees, cleaners, 'bnb.paju@gmail.com');
    assert.equal(result?.email, 'cleaner@example.com');
    assert.equal(result?.cleaner.id, 'c-1');
  });

  test('주최자 이메일은 후보에서 제외하고 후보 순서를 보존한다', () => {
    const emails = attendeeEmailsForCleaner([
      { email: 'BNB.PAJU@GMAIL.COM' },
      { email: 'two@example.com' },
      { email: 'TWO@example.com' },
      { email: 'one@example.com' },
    ], 'bnb.paju@gmail.com');
    assert.deepEqual(emails, ['two@example.com', 'one@example.com']);
  });

  test('등록된 담당자가 없으면 null을 반환한다', () => {
    const result = matchCleanerAttendee(
      [{ email: 'bnb.paju@gmail.com' }, { email: 'unknown@example.com' }],
      [{ id: 'c-1', email: 'other@example.com' }],
      'bnb.paju@gmail.com',
    );
    assert.equal(result, null);
  });
});

// 웹훅·수동 스캔이 공용 담당자 매칭을 쓰고(첫 참석자만 보지 않음) 미등록 담당자를 배정으로 저장하지 않는 것은 s14·s89 가,
// 담당자 없이 "배정 완료"로 잘못 남은 작업을 캘린더 예약으로 복구하는 것은 tests/integration/s89 가 실제로 실행해 본다(TCR-05)
