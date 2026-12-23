/**
 * 입실 준비를 할지·멈출지 — 상태봇(STA.6)의 규칙. 숙소 차원만 본다: 예약, 방 상태, 입실·퇴실 시각, 입장·퇴실·청소·정비.
 * 기기는 모른다 — HA·시계·저장·네트워크 없음. 기기봇(DEV.5, src/application/preStayDeviceController.js)과는
 * 준비 구간으로만 주고받는다(봇 지도 BND-02, PREP-07).
 */

// 입실 이 시간 전보다 일찍 준비 구간을 열지 않는다. 기기봇이 정하는 시작 시각(preparationLeadMs)도 이 안이다(PREP-07)
export const PREPARATION_MAX_LEAD_MS = 120 * 60_000;

// 이 일이 일어나면 그 방은 더 이상 준비할 수 없다 — 준비 중이면 멈춘다
export const PREPARATION_STOP_EVENTS = Object.freeze([
  'check_out_detected', 'scheduled_checkout_reached', 'cleaning_started', 'scheduled_cleaning_started', 'maintenance_required', 'maintenance_started',
]);

export function preparationReservationKey(config) {
  if (typeof config?.areaName !== 'string' || !config.areaName.trim()) return null;
  const r = config?.reservation;
  if (r?.status === 'CANCELLED') return null;
  const checkIn = Date.parse(r?.checkIn ?? '');
  if (!Number.isFinite(checkIn)) return null;
  return JSON.stringify([config.areaName, r.uid ?? null, checkIn]);
}

/** 이 방을 지금 준비할 수 있나 — 공실이고 정비 중이 아니거나, 입실 시각이 지나 체류(스케줄)여도 손님을 기다리는 중(DEC-10). 상태는 바꾸지 않는다. */
function roomReadyForPreparation(roomState, arrivalPending) {
  return roomState?.mainStatus === 'VACANT' ? roomState.subStatus !== 'MAINTENANCE' : roomState?.mainStatus === 'OCCUPIED' && arrivalPending;
}

/**
 * 이번 판단에서 상태봇이 정하는 것. run 은 기기봇이 가진 지금 준비의 요약(예약 키·상태·입실 시각·도착 시각)이다.
 *  stopReason — 지금 준비가 묶인 예약이 바뀌거나 취소됐거나 가상 숙소가 됐다: 멈춘다. 끝난 준비도 손님이 오기 전·입실 전이면 그 예약에 묶여 있다
 *  action — 'continue'(이 예약의 준비를 이어 간다) · 'open'(새 준비 구간 window 를 연다) · null(할 일 없음)
 * 멈추는 예약과 새로 여는 예약은 다르므로, 멈춘 뒤 같은 판단에서 새 구간을 열 수 있다.
 */
export function planPreparation({ config, roomState, arrivalPending = false, now }, run) {
  const key = preparationReservationKey(config);
  const simulated = config?.dataOrigin === 'SIMULATED';
  const unfinished = run?.status === 'PREPARING' || (run?.status === 'COMPLETED' && run.arrivedAt == null && now < run.checkIn);
  const stopReason = unfinished && (key !== run.reservationKey || simulated) ? (key ? 'reservation_rescheduled' : 'reservation_cancelled') : null;
  const none = { stopReason, action: null, window: null };
  if (!key || simulated) return none;
  if (run?.reservationKey === key) return run.status === 'PREPARING' ? { stopReason, action: 'continue', window: null } : none;
  if (!roomReadyForPreparation(roomState, arrivalPending)) return none;
  const checkIn = Date.parse(config.reservation.checkIn);
  // 입실 시각을 놓쳤다고 손님이 온 것은 아니다. 청소가 늦게 끝났으면 실제 입장이 보일 때까지 지금 예약을 준비한다 — 퇴실 전까지만
  const checkOut = Date.parse(config.reservation.checkOut ?? '');
  if (checkIn - now > PREPARATION_MAX_LEAD_MS || (now >= checkIn && (!Number.isFinite(checkOut) || now >= checkOut))) return none;
  return { stopReason, action: 'open', window: { reservationKey: key, propertyId: config.areaName, checkIn } };
}

/**
 * 입장·퇴실·청소·정비가 준비에 뜻하는 것.
 *  'arrived' — 이 예약의 손님이 왔다(도착 시각을 남긴다)
 *  'skip' — 준비 전에 손님이 왔다: 건너뜀을 window 예약으로 남긴다. 다른 예약을 준비하던 중이면 먼저 멈춘다(stopReason)
 *  'stop' — 퇴실·청소·정비로 방을 더 준비할 수 없다
 */
export function preparationOnLifecycle(type, config, run) {
  if (type === 'check_in_detected') {
    const key = preparationReservationKey(config);
    if (!key) return null;
    if (run?.reservationKey === key) return { action: 'arrived', stopReason: null };
    return {
      action: 'skip', stopReason: run?.status === 'PREPARING' ? 'next_guest_arrived' : null,
      window: { reservationKey: key, propertyId: config?.areaName }, reason: 'guest_arrived_before_preparation',
    };
  }
  if (PREPARATION_STOP_EVENTS.includes(type) && run?.status === 'PREPARING') return { action: 'stop', stopReason: 'room_no_longer_available_for_preparation' };
  return null;
}

/** Forecast bars stay forecasts; the current status uses the matching measured run. */
export function measuredPreparationState(property, areaName, preparation, roomState) {
  if (property?.dataOrigin === 'SIMULATED' || !preparation?.run || !roomState?.mainStatus) return null;
  const key = preparationReservationKey({ areaName, reservation: property?.reservation });
  return key && preparation.run.reservationKey === key ? { ...roomState } : null;
}
