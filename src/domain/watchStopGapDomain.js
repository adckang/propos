/**
 * 감시가 멈춘 동안의 빈칸 — 기기 DM-Q2(2027-01-01 사용자 결정, docs/device_maintenance.md 13절 15번).
 *
 * 레포트는 Pi 기록으로 문제를 센다. Pi가 통째로 멈춘 동안에는 기록할 주체가 없어 그사이의 입실·퇴실·청소가 아무 일 없던 날처럼 보였다
 * (2026-12-20 15:00 ~ 2027-01-01 17:27, 실제 예약 8건). 상태 기계 0절 "퇴실·입실 시각에 감시가 멈춰 있었으면 확인 불가"를 서버가 채운다 —
 * 멈춘 구간(Pi의 마지막 기록 뒤 ~ 워처가 돌아온 때)에 지나간 일정 시점 가운데 Pi 기록이 없는 것만 확인 불가(감시 멈춤)로 남긴다.
 * Pi가 같은 시점을 남겼으면(돌아온 뒤 Pi가 스스로 다시 남긴 입실 등) 건드리지 않는다.
 *
 * 일정 시점과 기록 시각은 Pi(suspicionTracker)와 같다 — 입실·퇴실은 그 시각, 청소는 배정된 청소의 끝 시각(같은 날 교대면 입실 1분 전).
 * 기록 모양도 Pi의 not_observed 와 같아 레포트·캘린더·상세 목록이 그대로 센다. 배정되지 않은 청소는 "청소 미배정"이 따로 맡아 넣지 않는다.
 * 같은 입력이면 같은 결과다(시계·DB 없음).
 */
import { ASSIGNED_STATUSES } from './cleaningAssignedStatus.js';
import { usableReservations } from './monitoringReservationDomain.js';

export const WATCH_GAP_EVENT = 'detection_unconfirmable';
export const WATCH_GAP_CAUSE = 'not_observed';
// 워처가 돌아온 뒤 이만큼 기다렸다 채운다 — 인터넷만 끊겼던 Pi는 쌓아 둔 기록을 다시 이어지면 보낸다(그 기록과 어긋나지 않게)
export const WATCH_GAP_SETTLE_MS = 60 * 60_000;
// 같은 날 교대에서 청소 끝을 입실보다 이만큼 앞에 둔다 — Pi(suspicionTracker TURNOVER_GAP_MS)와 같다
const TURNOVER_GAP_MS = 60_000;
const PHASE_LABEL = Object.freeze({ checkin: '입실', checkout: '퇴실', cleaning: '청소' });
/** Pi(suspicionTracker)의 not_observed 문장과 같다 */
export const watchGapReason = phase => `${PHASE_LABEL[phase]} 시각 전후에 감시가 멈춰 있어 확인할 수 없음`;

// Pi가 그 시점을 처리했다는 기록 — 입실·퇴실은 같은 시각, 청소는 같은 청소 번호
const CHECKIN_RECORDS = new Set(['scheduled_checkin_reached', 'checkin_not_detected', WATCH_GAP_EVENT]);
const CHECKOUT_RECORDS = new Set(['scheduled_checkout_reached', 'late_checkout_detected', WATCH_GAP_EVENT]);
const CLEANING_RECORDS = new Set(['scheduled_cleaning_started', 'scheduled_cleaning_finished', 'cleaning_not_detected', WATCH_GAP_EVENT]);
const PHASE_ORDER = Object.freeze({ checkout: 0, cleaning: 1, checkin: 2 });

const msOf = value => {
  if (value == null || value === '') return NaN;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : NaN;
};
const iso = ms => new Date(ms).toISOString();

/**
 * 멈춘 구간의 빈칸 — 남길 확인 불가 기록 목록.
 * @param {{ from: Date|string, to: Date|string }} window — Pi의 마지막 기록 ~ 워처가 돌아온 때. 두 끝 시각 자체는 넣지 않는다
 * @param {object} input
 * @param {{ uid?: string, checkIn, checkOut, status? }[]} [input.reservationRows] — 그 숙소의 예약(취소·차단은 여기서 뺀다)
 * @param {{ id, checkout_at, cleaning_start_at, cleaning_end_at, status }[]} [input.cleaningRows] — 그 숙소의 청소 작업
 * @param {{ type: string, deviceTime, jobId?: string|null }[]} [input.piRecords] — Pi가 남긴 기록(그 시점을 이미 남겼는지 보는 데만)
 * @param {number} [input.durationHours] — 끝 시각이 빈 청소의 소요 시간(숙소 설정, 기본 2.5)
 * @returns {{ events: { phase: 'checkin'|'checkout'|'cleaning', deviceTime: string, data: object }[], covered: number }}
 *   covered: 구간 안 시점 가운데 Pi 기록이 있어 건너뛴 수
 */
export function planWatchStopGaps({ from, to }, { reservationRows = [], cleaningRows = [], piRecords = [], durationHours = 2.5 } = {}) {
  const fromMs = msOf(from), toMs = msOf(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return { events: [], covered: 0 };
  const inside = ms => Number.isFinite(ms) && ms > fromMs && ms < toMs;
  const watchStop = { from: iso(fromMs), to: iso(toMs) };

  const piAt = new Set();
  const piJobs = new Set();
  for (const record of piRecords ?? []) {
    const at = msOf(record?.deviceTime);
    if (Number.isFinite(at)) piAt.add(`${record.type}|${at}`);
    if (record?.jobId && CLEANING_RECORDS.has(record.type)) piJobs.add(String(record.jobId));
  }
  const recordedAt = (types, ms) => [...types].some(type => piAt.has(`${type}|${ms}`));

  const stays = usableReservations(reservationRows);
  const points = [];
  let covered = 0;
  for (const stay of stays) {
    const uid = stay.uid ?? null;
    const checkInMs = stay.checkIn.getTime(), checkOutMs = stay.checkOut.getTime();
    if (inside(checkOutMs)) {
      if (recordedAt(CHECKOUT_RECORDS, checkOutMs)) covered += 1;
      else points.push({ phase: 'checkout', ms: checkOutMs, data: { reservationUid: uid, checkOut: iso(checkOutMs) } });
    }
    if (inside(checkInMs)) {
      if (recordedAt(CHECKIN_RECORDS, checkInMs)) covered += 1;
      else points.push({ phase: 'checkin', ms: checkInMs, data: { reservationUid: uid, checkIn: iso(checkInMs) } });
    }
  }

  // 청소 — 배정된 청소만(담당자를 봤는지가 기대한 일), 손님 퇴실에 딸린 것만(퇴실 없는 청소는 Pi도 일정으로 쓰지 않는다)
  const checkouts = new Set(stays.map(stay => stay.checkOut.getTime()));
  const checkIns = stays.map(stay => stay.checkIn.getTime()).sort((a, b) => a - b);
  for (const job of cleaningRows ?? []) {
    if (!job?.id || !ASSIGNED_STATUSES.has(job.status)) continue;
    const checkoutMs = msOf(job.checkout_at), startMs = msOf(job.cleaning_start_at);
    const endMs = Number.isFinite(msOf(job.cleaning_end_at)) ? msOf(job.cleaning_end_at) : startMs + Number(durationHours) * 3_600_000;
    if (!checkouts.has(checkoutMs) || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    const nextCheckIn = checkIns.find(ms => ms >= checkoutMs);
    const turnover = nextCheckIn != null && nextCheckIn - TURNOVER_GAP_MS > startMs && endMs > nextCheckIn - TURNOVER_GAP_MS;
    const finishMs = turnover ? nextCheckIn - TURNOVER_GAP_MS : endMs;
    if (!inside(finishMs)) continue;
    if (piJobs.has(String(job.id)) || recordedAt(CLEANING_RECORDS, finishMs)) { covered += 1; continue; }
    points.push({ phase: 'cleaning', ms: finishMs,
      data: { jobId: String(job.id), checkoutAt: iso(checkoutMs), startAt: iso(startMs), endAt: iso(endMs) } });
  }

  // 같은 시각은 하나만(DB 중복 방지가 숙소·종류·시각이다) — Airbnb 가 같은 숙박을 uid 만 바꿔 두 줄 준 경우도 여기서 하나가 된다
  points.sort((a, b) => (a.ms - b.ms) || (PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase]) || (JSON.stringify(a.data) < JSON.stringify(b.data) ? -1 : 1));
  const seen = new Set();
  const events = [];
  for (const point of points) {
    if (seen.has(point.ms)) continue;
    seen.add(point.ms);
    events.push({
      phase: point.phase,
      deviceTime: iso(point.ms),
      data: { ...point.data, phase: point.phase, cause: WATCH_GAP_CAUSE, reason: watchGapReason(point.phase), watchStop },
    });
  }
  return { events, covered };
}
