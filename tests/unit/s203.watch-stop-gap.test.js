/**
 * 감시가 멈춘 동안의 빈칸 규칙 — 기기 DM-Q2(2027-01-01 사용자 결정, docs/device_maintenance.md 13절 15번).
 * src/domain/watchStopGapDomain.js 의 planWatchStopGaps 를 실제로 부른다. 장면은 2026-12-20 15:00 ~ 2027-01-01 17:27(한국 시각) 멈춤을 줄여 옮겼다.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WATCH_GAP_CAUSE, WATCH_GAP_EVENT, WATCH_GAP_SETTLE_MS, planWatchStopGaps, watchGapReason,
} from '../../src/domain/watchStopGapDomain.js';

// 한국 시각을 그대로 적는다(시험이 도는 곳의 시간대와 무관)
const kst = text => new Date(`${text}+09:00`);
const iso = text => kst(text).toISOString();
const WINDOW = { from: kst('2026-12-20T15:00:00'), to: kst('2027-01-01T17:27:00') };

const stay = (uid, checkIn, checkOut, status = 'ACTIVE') => ({ uid, checkIn: kst(checkIn), checkOut: kst(checkOut), status });
const job = (id, checkout, start, end, status = 'ASSIGNED') => ({
  id, checkout_at: kst(checkout), cleaning_start_at: kst(start), cleaning_end_at: end ? kst(end) : null, status,
});

const SCENE = {
  reservationRows: [
    stay('r-before', '2026-12-19T15:00:00', '2026-12-21T11:00:00'),  // 입실은 멈추기 전, 퇴실만 구간 안
    stay('r-24', '2026-12-24T15:00:00', '2026-12-25T11:00:00'),
    stay('r-25', '2026-12-25T15:00:00', '2026-12-26T11:00:00'),      // 12-25 같은 날 교대
    stay('r-cancel', '2026-12-27T15:00:00', '2026-12-28T11:00:00', 'CANCELLED'),
    stay('r-now', '2027-01-01T15:00:00', '2027-01-02T11:00:00'),     // 입실은 Pi가 돌아와 스스로 남겼다, 퇴실은 구간 뒤
  ],
  cleaningRows: [
    job('c-21', '2026-12-21T11:00:00', '2026-12-21T12:00:00', '2026-12-21T14:00:00'),
    job('c-25', '2026-12-25T11:00:00', '2026-12-25T12:00:00', '2026-12-25T16:00:00'),  // 입실을 넘김 → 입실 1분 전
    job('c-26', '2026-12-26T11:00:00', '2026-12-26T12:00:00', null, 'PENDING'),          // 배정 안 됨 → 청소 미배정이 맡음
    job('c-odd', '2026-12-29T11:00:00', '2026-12-29T12:00:00', '2026-12-29T14:00:00'),   // 어느 퇴실에도 딸리지 않음
  ],
  piRecords: [
    { type: 'scheduled_checkin_reached', deviceTime: iso('2027-01-01T15:00:00') },
    { type: 'precheck', deviceTime: iso('2026-12-24T15:00:00') },  // 다른 종류는 그 시점을 처리한 기록이 아니다
  ],
};

describe('L1 planWatchStopGaps — 감시가 멈춘 동안 지나간 일정 시점(기기 DM-Q2)', () => {
  it('1월 1일 장면 — Pi 기록이 없는 퇴실·입실·배정된 청소만 시각 순으로, Pi가 남긴 입실은 건너뛴다', () => {
    const { events, covered } = planWatchStopGaps(WINDOW, SCENE);
    assert.deepEqual(events.map(e => [e.phase, e.deviceTime]), [
      ['checkout', iso('2026-12-21T11:00:00')],
      ['cleaning', iso('2026-12-21T14:00:00')],
      ['checkin', iso('2026-12-24T15:00:00')],
      ['checkout', iso('2026-12-25T11:00:00')],
      ['cleaning', iso('2026-12-25T14:59:00')],
      ['checkin', iso('2026-12-25T15:00:00')],
      ['checkout', iso('2026-12-26T11:00:00')],
    ]);
    assert.equal(covered, 1, '돌아온 뒤 Pi가 남긴 01-01 입실');
  });

  it('기록 모양은 Pi의 not_observed 와 같다 — phase·cause·사유 문장 + 멈춘 구간', () => {
    const { events } = planWatchStopGaps(WINDOW, SCENE);
    const watchStop = { from: WINDOW.from.toISOString(), to: WINDOW.to.toISOString() };
    assert.equal(WATCH_GAP_EVENT, 'detection_unconfirmable');
    assert.equal(WATCH_GAP_CAUSE, 'not_observed');
    assert.deepEqual(events[0].data, {
      reservationUid: 'r-before', checkOut: iso('2026-12-21T11:00:00'),
      phase: 'checkout', cause: 'not_observed', reason: '퇴실 시각 전후에 감시가 멈춰 있어 확인할 수 없음', watchStop,
    });
    assert.deepEqual(events[2].data, {
      reservationUid: 'r-24', checkIn: iso('2026-12-24T15:00:00'),
      phase: 'checkin', cause: 'not_observed', reason: '입실 시각 전후에 감시가 멈춰 있어 확인할 수 없음', watchStop,
    });
    assert.deepEqual(events[4].data, {
      jobId: 'c-25', checkoutAt: iso('2026-12-25T11:00:00'), startAt: iso('2026-12-25T12:00:00'), endAt: iso('2026-12-25T16:00:00'),
      phase: 'cleaning', cause: 'not_observed', reason: '청소 시각 전후에 감시가 멈춰 있어 확인할 수 없음', watchStop,
    });
    assert.equal(watchGapReason('checkin'), '입실 시각 전후에 감시가 멈춰 있어 확인할 수 없음');
  });

  it('Pi가 그 시점을 처리했으면 건너뛴다 — 퇴실은 같은 시각의 늦은 퇴실, 청소는 같은 청소 번호', () => {
    const { events, covered } = planWatchStopGaps(WINDOW, {
      ...SCENE,
      piRecords: [
        ...SCENE.piRecords,
        { type: 'late_checkout_detected', deviceTime: iso('2026-12-21T11:00:00') },
        { type: 'scheduled_cleaning_started', deviceTime: iso('2026-12-25T12:05:00'), jobId: 'c-25' },
        { type: 'scheduled_checkout_reached', deviceTime: iso('2026-12-26T11:00:01') },  // 1초라도 다르면 다른 시점
      ],
    });
    assert.deepEqual(events.map(e => [e.phase, e.deviceTime]), [
      ['cleaning', iso('2026-12-21T14:00:00')],
      ['checkin', iso('2026-12-24T15:00:00')],
      ['checkout', iso('2026-12-25T11:00:00')],
      ['checkin', iso('2026-12-25T15:00:00')],
      ['checkout', iso('2026-12-26T11:00:00')],
    ]);
    assert.equal(covered, 3);
  });

  it('구간 끝 시각 자체와 바깥은 넣지 않는다 — Pi의 마지막 기록 시각·돌아온 시각', () => {
    const rows = [stay('edge', '2026-12-20T15:00:00', '2027-01-01T17:27:00')];
    assert.deepEqual(planWatchStopGaps(WINDOW, { reservationRows: rows }), { events: [], covered: 0 });
    const justInside = [stay('edge', '2026-12-20T15:00:01', '2027-01-01T17:26:59')];
    assert.deepEqual(planWatchStopGaps(WINDOW, { reservationRows: justInside }).events.map(e => e.phase), ['checkin', 'checkout']);
  });

  it('구간이 비었거나 거꾸로면 아무것도 없다', () => {
    assert.deepEqual(planWatchStopGaps({ from: WINDOW.to, to: WINDOW.from }, SCENE), { events: [], covered: 0 });
    assert.deepEqual(planWatchStopGaps({ from: null, to: WINDOW.to }, SCENE), { events: [], covered: 0 });
    assert.deepEqual(planWatchStopGaps({ from: WINDOW.from, to: WINDOW.from }, SCENE), { events: [], covered: 0 });
  });

  it('끝 시각이 빈 배정된 청소는 숙소 소요 시간으로 — 청소 완료(COMPLETED)도 배정된 청소', () => {
    const rows = [stay('r', '2026-12-22T15:00:00', '2026-12-23T11:00:00')];
    const { events } = planWatchStopGaps(WINDOW, {
      reservationRows: rows,
      cleaningRows: [job('c', '2026-12-23T11:00:00', '2026-12-23T12:00:00', null, 'COMPLETED')],
      durationHours: 3,
    });
    const cleaning = events.find(e => e.phase === 'cleaning');
    assert.equal(cleaning.deviceTime, iso('2026-12-23T15:00:00'));
    assert.equal(cleaning.data.endAt, iso('2026-12-23T15:00:00'));
  });

  it('같은 숙박이 uid 만 바꿔 두 줄이어도 같은 시각은 하나 — DB 중복 방지(숙소·종류·시각)와 같다', () => {
    const rows = [stay('a', '2026-12-22T15:00:00', '2026-12-23T11:00:00'), stay('b', '2026-12-22T15:00:00', '2026-12-23T11:00:00')];
    const { events } = planWatchStopGaps(WINDOW, { reservationRows: rows });
    assert.deepEqual(events.map(e => [e.phase, e.data.reservationUid]), [['checkin', 'a'], ['checkout', 'a']]);
  });

  it('같은 입력이면 같은 결과 — 입력 순서가 달라도', () => {
    const reversed = {
      ...SCENE,
      reservationRows: [...SCENE.reservationRows].reverse(),
      cleaningRows: [...SCENE.cleaningRows].reverse(),
    };
    assert.deepEqual(planWatchStopGaps(WINDOW, reversed), planWatchStopGaps(WINDOW, SCENE));
  });

  it('돌아온 뒤 한 시간 기다린다 — 인터넷만 끊겼던 Pi가 쌓아 둔 기록을 먼저 보내게', () => {
    assert.equal(WATCH_GAP_SETTLE_MS, 60 * 60_000);
  });
});
