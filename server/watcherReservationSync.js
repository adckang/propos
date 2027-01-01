/**
 * RF-27 — 대시보드 없이 Pi 워처에 최신 예약을 보낸다.
 *
 * 예전엔 대시보드(RoomStateApp)를 브라우저에서 열어 둘 때만 Pi로 예약이 갔다. 아무도 화면을 열지 않으면 Pi 예약이 낡아
 * 입실 준비·입실·퇴실 판단이 지난 예약을 기준으로 돌았다(DEC-04, 2026-11-17). 서버 정기 작업이 iCal 동기화 직후 이 함수를 불러
 * DB의 최신 예약을 그 숙소를 맡은 Pi에 보낸다 — 대시보드가 보내던 것과 같은 경로(`/api/monitoring/config`)·같은 예약 모양.
 * Pi가 퇴실 기록을 보낼 때도 그 숙소 워처에 곧바로 보낸다(pushReservationAfterCheckout, PREP-07 — 같은 날 교대).
 * 워처가 멈췄다 돌아올 때도 곧바로 보낸다(pushReservationAfterRecovery, 기기 DM-Q8 — 멈춘 동안 바뀐 예약).
 * 보내는 것은 예약 하나와 청소 일정 하나(DEC-17, 없으면 null)다 — 지난 퇴실의 청소가 아직 끝나지 않았으면 그것, 아니면
 * 보내는 예약의 퇴실 청소. 이름(areaName)·기기 설정은 건드리지 않는다(워처는 받은 값만 덮어쓴다).
 *
 * 하지 않는 것(사용자 지시): Pi 상태(roomState)를 바꾸지 않는다.
 *  - 보낼 예약이 없으면 보내지 않는다 — 워처는 예약이 있다가 빈 값이 오면 "예약 취소"로 보고 상태를 바꾼다.
 *  - 워처 하나가 숙소 여러 개를 맡으면 보내지 않는다 — 워처 설정은 숙소 하나뿐이라 서로 덮어쓴다(D-035 한계와 같음).
 * 실패해도 던지지 않는다 — 정기 작업의 다른 단계가 계속 돌게 결과만 돌려준다.
 */
import { console } from './observability/console.js'; // 가린 구조화 로그 한 줄(error_observability 10절)
import { createWatcherPropertyLookup, parseWatcherUrls, watcherRequestHeaders } from './auth/watcherScope.js';
import { pickCurrentCleaning, pickCurrentReservation, toMonitoringReservation, usableReservations } from '../src/domain/monitoringReservationDomain.js';
import { DATA_PROFILE, resolveServerDataProfile } from '../src/config/dataProfile.js';

const PUSH_TIMEOUT_MS = 5_000;
// 퇴실 기록을 받은 요청 안에서 보낼 때 — Pi는 저장 응답을 10초 기다린다(PREPARATION_POLICY.requestTimeoutMs, s193).
// 워처 숙소 목록·보내기 각각의 제한 시간과, 요청을 받은 때부터의 전체 마감(넘으면 기다리지 않고 저장 응답을 돌려준다)
export const CHECKOUT_PUSH_TIMEOUT_MS = 3_000;
export const CHECKOUT_REPLY_BUDGET_MS = 7_000;
// Pi 시계가 서버보다 조금 빠르면 퇴실 기록이 퇴실 시각 전에 닿는다 — 이만큼 안이면 기록의 퇴실 시각을 지금으로 본다
export const CHECKOUT_CLOCK_SLACK_MS = 5 * 60_000;
// 워처가 돌아온 순간에 보낼 때 — 층별 확인(외부 감시 서비스가 응답을 기다린다)·정기 작업 안에서 돈다. 목록·보내기 각각의 제한 시간과 전체 마감
export const RECOVERY_PUSH_TIMEOUT_MS = 3_000;
export const RECOVERY_PUSH_BUDGET_MS = 6_000;

/**
 * @param {{ query: Function }} db
 * @param {{ lookup?: () => Promise<object[]>, fetchImpl?: Function, now?: Date, env?: object, log?: Function,
 *   propertyId?: string|null, timeoutMs?: number }} [options] — propertyId 를 주면 그 숙소를 맡은 워처에만 보낸다
 * @returns {Promise<{ propertyId: string|null, watcherUrl: string|null, sent: boolean, result: string, httpStatus?: number }[]>}
 */
export async function pushCurrentReservationsToWatchers(db, options = {}) {
  const {
    lookup = createWatcherPropertyLookup(),
    fetchImpl = (...args) => fetch(...args),
    now = new Date(),
    env = process.env,
    log = (...args) => console.log(...args),
    propertyId: onlyPropertyId = null,
    timeoutMs = PUSH_TIMEOUT_MS,
  } = options;

  const skip = (propertyId, watcherUrl, result) => ({ propertyId, watcherUrl, sent: false, result });
  if (resolveServerDataProfile(env) === DATA_PROFILE.DEMO) return [skip(null, null, 'demo 프로필 — 보내지 않음')];

  let watcherProperties;
  try { watcherProperties = await lookup(); }
  catch (err) {
    log(`[watcher-reservation] 워처 숙소 목록 조회 실패: ${err.message}`);
    return [skip(null, null, '워처 숙소 목록 조회 실패')];
  }

  // 워처(주소)별로 숙소를 모은다 — 워처 하나가 숙소 하나를 맡을 때만 보낸다
  const byWatcher = new Map();
  for (const p of Array.isArray(watcherProperties) ? watcherProperties : []) {
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.sourceUrl !== 'string' || !p.sourceUrl) continue;
    if (!byWatcher.has(p.sourceUrl)) byWatcher.set(p.sourceUrl, []);
    byWatcher.get(p.sourceUrl).push(p);
  }

  // 워처 목록이 비면(워처가 꺼졌거나 키가 맞지 않아 조회기가 빈 목록을 돌려준 경우 포함) 정기 작업 로그에 남게 결과를 하나 둔다
  if (byWatcher.size === 0) return [skip(null, null, '워처 숙소 목록 없음 — 보내지 않음')];
  const targets = onlyPropertyId == null ? [...byWatcher]
    : [...byWatcher].filter(([, properties]) => properties.some(p => p.id === onlyPropertyId));
  if (targets.length === 0) return [skip(onlyPropertyId, null, '그 숙소를 맡은 워처 없음 — 보내지 않음')];

  // 워처마다 따로 — 한 워처가 느려도 다른 워처를 기다리게 하지 않는다
  return Promise.all(targets.map(async ([watcherUrl, properties]) => {
    if (properties.length !== 1) return skip(null, watcherUrl, `워처가 숙소 ${properties.length}개를 맡아 보내지 않음`);
    const propertyId = properties[0].id;
    try {
      const { rows: [config] } = await db.query(
        `SELECT property_id, cleaning_duration_hours FROM property_cleaning_config WHERE property_id=$1 AND data_origin='REAL'`, [propertyId]);
      if (!config) return skip(propertyId, watcherUrl, '운영 DB의 실제 숙소가 아님 — 보내지 않음');

      const { rows } = await db.query(
        `SELECT reservation_uid AS uid, stay_id AS "stayId", check_in AS "checkIn", check_out AS "checkOut", status
           FROM property_reservations WHERE property_id=$1 AND data_origin='REAL'`, [propertyId]);
      const usable = usableReservations(rows);
      const reservation = toMonitoringReservation(pickCurrentReservation(usable, now));
      if (!reservation) return skip(propertyId, watcherUrl, '현재·다음 예약 없음 — 빈 예약은 보내지 않음');
      // Pi가 마지막으로 처리했을 퇴실 = 지금까지 지난 퇴실 중 가장 늦은 것
      const passedCheckout = usable.reduce((latest, r) => (r.checkOut <= now && (!latest || r.checkOut > latest) ? r.checkOut : latest), null)
        ?.toISOString() ?? null;
      const checkouts = [...new Set([passedCheckout, reservation.checkOut].filter(Boolean))];
      const { rows: jobs } = await db.query(
        `SELECT id, checkout_at, cleaning_start_at, cleaning_end_at, status FROM cleaning_jobs
          WHERE property_id=$1 AND data_origin='REAL' AND checkout_at = ANY($2::timestamptz[])
          ORDER BY cleaning_start_at`, [propertyId, checkouts]);
      // 지난 퇴실의 청소가 아직 끝나지 않았으면 그것 — 같은 날 교대에서 퇴실 때 다음 예약을 보내도 Pi가 그날 청소 일정을 잃지 않게(PREP-07).
      // 아니면 보내는 예약의 퇴실에 딸린 청소. 없으면 null — 지난 일정이 남아 있지 않게(워처는 일정이 없으면 예전처럼 감지로 전환한다)
      const durationHours = config.cleaning_duration_hours ?? 2.5;
      const cleaning = (passedCheckout && pickCurrentCleaning(jobs, now, durationHours, passedCheckout))
        ?? pickCurrentCleaning(jobs, now, durationHours, reservation.checkOut);

      const response = await fetchImpl(`${watcherUrl.replace(/\/$/, '')}/api/monitoring/config`, {
        method: 'POST',
        headers: watcherRequestHeaders({ 'Content-Type': 'application/json' }, env),
        body: JSON.stringify({ reservation, cleaning }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) log(`[watcher-reservation] ${propertyId} 예약 전달 실패: HTTP ${response.status}`);
      return { propertyId, watcherUrl, sent: response.ok, result: response.ok ? '보냄' : '워처가 거절', httpStatus: response.status };
    } catch (err) {
      log(`[watcher-reservation] ${propertyId} 예약 전달 실패: ${err.message}`);
      return skip(propertyId, watcherUrl, '전달 실패');
    }
  }));
}

/**
 * PREP-07(2026-12-26 사용자 결정) — Pi가 퇴실 기록을 보내면 그 숙소의 워처에 곧바로 지금 예약을 보낸다.
 * 같은 날 교대(11시 퇴실 → 15시 입실)에서 정기 작업은 아침엔 앞 손님 예약을, 다음 손님 예약은 밤 22:44에야 보냈다 —
 * 그 사이 Pi는 손님이 든 방을 빈방으로 보고 입실 전환·입실 준비가 밤에 시작했다(12-11·12-13·12-19 운영 기록).
 * 퇴실 기록을 받은 요청 안에서 돈다 — 요청을 받은 때부터 CHECKOUT_REPLY_BUDGET_MS 안에 끝내고, 못 끝내면 기다리지 않는다.
 * 기록의 퇴실 시각(checkoutAt)이 서버 시각보다 조금(CHECKOUT_CLOCK_SLACK_MS 안) 앞이면 그 시각을 지금으로 본다 — Pi 시계가
 * 빨라 퇴실 전에 닿은 기록에 앞 손님 예약을 다시 보내지 않게. 던지지 않는다.
 * @param {{ query: Function }} db
 * @param {string} propertyId — 퇴실한 숙소
 * @param {{ checkoutAt?: Date|string|number|null, requestStartedAt?: number, now?: Date } & object} [options]
 *   — 나머지는 pushCurrentReservationsToWatchers 와 같다(시험용). now 는 서버 시각
 */
export async function pushReservationAfterCheckout(db, propertyId, options = {}) {
  const {
    log = (...args) => console.log(...args),
    checkoutAt = null,
    requestStartedAt = Date.now(),
    now: serverNow = new Date(),
  } = options;
  const recorded = checkoutAt == null ? null : new Date(checkoutAt);
  const ahead = recorded ? recorded.getTime() - serverNow.getTime() : NaN;
  const now = ahead > 0 && ahead <= CHECKOUT_CLOCK_SLACK_MS ? recorded : serverNow;
  const results = await pushWithinBudget(db, propertyId, {
    ...options, log, now, deadlineAt: requestStartedAt + CHECKOUT_REPLY_BUDGET_MS, timeoutMs: options.timeoutMs ?? CHECKOUT_PUSH_TIMEOUT_MS,
    late: 'Pi 응답 마감',
  });
  // 기록에는 숙소·결과·HTTP 상태만 — 워처 주소는 남기지 않는다(정기 작업 기록과 같다)
  log(`[watcher-reservation] 퇴실 뒤 예약 전달 — ${propertyId}: ${resultText(results)}`);
  return results;
}

/**
 * 기기 DM-Q8(2027-01-01 사용자 결정) — 워처가 멈췄다 돌아오면(워처 응답 DM-23 이 닫힐 때) 그 숙소의 지금 예약을 곧바로 보낸다.
 * 서버는 정기 작업(아침·밤)과 퇴실 기록 때만 보냈다 — 2027-01-01 17:27 돌아온 Pi는 12-20에 받은 지난 예약으로 돌다가 22:44 밤 작업에서야
 * 그날 손님(15:00 입실)을 알고 놓친 시점을 몰아서 남겼다. Pi는 받자마자 그 예약 일정대로 움직인다(입실 준비·웰컴 등 — 사용자 확인).
 * 부른 때부터 RECOVERY_PUSH_BUDGET_MS 안에 끝내고, 못 끝내면 기다리지 않는다(다음 정기 작업이 다시 보낸다). 던지지 않는다.
 * @param {{ query: Function }} db
 * @param {string} propertyId — 워처가 돌아온 숙소
 * @param {{ now?: Date, env?: object, fetchImpl?: Function, log?: Function } & object} [options] — 나머지는 pushCurrentReservationsToWatchers 와 같다
 */
export async function pushReservationAfterRecovery(db, propertyId, options = {}) {
  const { log = (...args) => console.log(...args), now = new Date() } = options;
  const results = await pushWithinBudget(db, propertyId, {
    ...options, log, now, deadlineAt: Date.now() + RECOVERY_PUSH_BUDGET_MS, timeoutMs: options.timeoutMs ?? RECOVERY_PUSH_TIMEOUT_MS,
    late: '마감',
  });
  log(`[watcher-reservation] 워처가 돌아온 뒤 예약 전달 — ${propertyId}: ${resultText(results)}`);
  return results;
}

// 기록에는 숙소·결과·HTTP 상태만 — 워처 주소는 남기지 않는다(정기 작업 기록과 같다)
const resultText = results => results.map(r => `${r.result}${r.httpStatus ? ` (HTTP ${r.httpStatus})` : ''}`).join(', ');

/**
 * 숙소 하나의 워처에 지금 예약을 보내되 deadlineAt 까지만 기다린다 — 워처 목록·보내기에 timeoutMs(남은 시간보다 길지 않게)를 둔다.
 * 시험이 lookup 을 주지 않으면 주어진 env·fetchImpl 로 워처 목록을 묻는다. late: 마감을 넘겼을 때 결과 문장 앞머리
 */
async function pushWithinBudget(db, propertyId, { deadlineAt, timeoutMs: wantTimeoutMs, late, ...options }) {
  const missed = result => [{ propertyId, watcherUrl: null, sent: false, result }];
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return missed(`${late}이 지나 보내지 않음`);
  const timeoutMs = Math.min(wantTimeoutMs, remaining);
  const lookup = options.lookup ?? createWatcherPropertyLookup({
    timeoutMs,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.env ? { getUrls: () => parseWatcherUrls(options.env).all } : {}),
  });
  const work = pushCurrentReservationsToWatchers(db, { ...options, lookup, timeoutMs, propertyId });
  let timer;
  const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(null), remaining); });
  try {
    return (await Promise.race([work, deadline])) ?? missed(`${late} 안에 끝나지 않음 — 보내는 중일 수 있음`);
  } catch (err) {
    return missed(`전달 실패: ${err?.message ?? err}`);
  } finally {
    clearTimeout(timer);
    work.catch(() => {}); // 마감 뒤에 실패해도 처리되지 않은 거절로 남지 않게
  }
}
