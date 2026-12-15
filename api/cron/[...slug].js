// GET /api/cron/daily-plan        — 오전 8시 KST 브리핑
// GET /api/cron/daily-result      — 저녁 10시 KST 결산
// GET /api/cron/monthly-cleaning  — 매월 15일 청소 배치. 별도 크론 없음 — 아침 정기 작업(morning, KST 08:00) 안에서 15일에만 돈다
// GET /api/cron/cleaning-followup — 리마인드·에스컬레이션. 별도 크론 없음 — 아침·저녁 정기 작업 안에서(+ 청소 일정 목록을 열어 두면 1분마다)

import { console } from "../../server/observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { rememberGmailStart } from "../../server/cleaning/_gmailHistory.js";
import { Pool } from "pg";
import { pgConnectionString } from "../../server/db/pgConnectionString.js"; // sslmode 를 verify-full 로(DEC-38)
import { kv } from "@vercel/kv";
import {
  advanceJob,
  getVipFollowupJobs,
  recoverInitialDeliveries,
  buildSmsRemind,
  calcCleaningTimes,
  planJobDispatch,
  toKstDateKey,
  postSlack,
  getPropertyConfig,
} from "../../server/cleaning/_dispatch.js";
import { notify } from "../../server/cleaning/_notify.js";
import { pushTag } from "../../server/cleaning/_pushTag.js";
import { serverErrorsSinceReport } from "../../server/observability/serverErrorLedger.js";
import { RUNBOOK } from "../../server/cleaning/_runbook.js";
import { CALENDAR_WATCH_LIST, CALENDAR_WATCH_UNREADABLE, calendarWatchLabel, calendarWatchName, listWatchedCalendars } from "../../server/cleaning/_calendarWatch.js";
import { cleanerLabel } from "../../server/cleaning/_cleanerLabel.js";
import { syncAllPropertiesIcal } from "../../server/cleaning/_icalSync.js";
import { pushCurrentReservationsToWatchers } from "../../server/watcherReservationSync.js";
import { isCheckoutCancelled, reservationUidOf } from "../../server/cleaning/_reservationSync.js";
import { sameDayJobAtOtherTime } from "../../server/cleaning/_slotChange.js";
import { recordUnassignedAtStart } from "../../server/cleaning/_problems.js";
import { reconcileCleaningUnassignedAnomalies } from "../../server/cleaning/_unassignedAnomalies.js";
import { remindTomorrowCleanings } from "../../server/cleaning/_dayBeforeReminder.js";
import { parseVEvents, airbnbEventsToReservations } from "../../src/domain/room-state/icalParser.js";
import { DATA_PROFILE, resolveServerDataProfile } from "../../src/config/dataProfile.js";
import {
  getGoogleToken,
  getGmailToken,
  createBlockerEvent,
  getNextMonthDates,
  getBlockAheadDates,
  MONTHLY_BLOCK_BUDGET_MS,
  openCleaningSlot,
  cleaningDaysToKeepOpen,
  listBlockedCleaningDays,
  saveCalendarWatchExpiration,
  googleApiReason,
} from "../../server/cleaning/_calendar.js";
import { getStatsForPeriod } from "../../src/application/reportingService.js";
import { countPeriodEvents } from "../../src/domain/reportingDomain.js";
import { queryEvents } from "../../src/infrastructure/eventRepository.js";
import { reportTokenFailure, reportTokenSuccess, markRenewed, checkStaleness, isRenewalDue, googleBriefingLines } from "../../server/cleaning/_tokenHealth.js";
import { secretMatches } from "../../server/auth/secretMatch.js";
import { deviceBriefingInputs, releaseImmediateAlert, runDeviceWatchdog } from "../../server/deviceHealthStore.js";
import { DEVICE_BRIEFING_UNREADABLE, deviceBriefingLines } from "../../src/domain/deviceHandoffDomain.js";
import { sendInternalError, withErrorBoundary } from "../../server/observability/httpBoundary.js";

// RF-27 결과를 로그에 남긴다 — 워처 주소는 남기지 않고 숙소·결과·HTTP 상태만
function logWatcherReservationPush(label, results) {
  for (const r of results ?? []) {
    console.log(`[${label}] watcher-reservation: ${r.propertyId ?? "-"} ${r.result}${r.httpStatus ? ` (HTTP ${r.httpStatus})` : ""}`);
  }
}

// Watch 는 등록 7일 뒤 끝난다. 아침 작업은 08:00 예정이지만 Vercel Hobby 는 그 한 시간 안 아무 때나 돈다 — 기준이 6일이면 6일째 아침이
// 지난 갱신보다 이르게 돌 때 7일째로 밀리고, 7일째가 늦게 돌면 그 사이 끊긴다(2026-12-15 발견). 5일 반이면 아침 자동 갱신 뒤엔 늘 6일째 아침,
// 저녁에 손으로 재등록했으면 7일째 아침에 갱신한다 — 어느 쪽도 만료 전이다
const WATCH_STALE_MS = 5.5 * 24 * 60 * 60 * 1000;

const DASHBOARD_URL =
  process.env.PROPOS_BASE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : null) ||
  (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:5173");

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

// 첫 요청과 함께 그날 칸이 열려 있는지 한 번 더 확인한다 — 청소가 있는 날은 이미 열려 있어야 하지만(DEC-26), 막혀 있으면 연다.
// 구글에서 지워졌을 때만 기록을 지워, 실패하면 아래 "다시 열기"가 재시도한다
function makeCronBlockerDeleter(db) {
  return async (job) => {
    await openCleaningSlot(db, { propertyId: job.property_id, date: toKstDateKey(job.checkout_at), kv }); // 칸 날짜는 한국 날짜
  };
}

// 기기 유지보수 감시의 감시(DM-18, docs/device_maintenance.md 11.4) — Pi 점검 실행을 2시간 넘게 못 받았으면 정비 항목(조치 필요).
// 지금 바로 1회 알림(감시 멈춤 등, 10.1)은 저장이 끝난 뒤 Slack 으로 한 번 — 항목 이력에 "알림"이 남아 다음 정기 작업은 다시 보내지 않는다.
// 실패해도 나머지 정기 작업은 그대로 돈다.
async function checkDeviceWatchdog(db, label) {
  try {
    const outcomes = await runDeviceWatchdog(db);
    for (const o of outcomes) {
      if (o.verdict === "error") console.error(`[${label}] device-watchdog ${o.propertyId} 실패: ${o.reason}`);
      else if (o.verdict !== "ok") console.warn(`[${label}] 기기 점검 감시: ${o.propertyId} ${o.reason}`);
      for (const alert of o.alerts ?? []) {
        if (await postSlack(alert.text)) continue;
        console.error(`[${label}] 기기 알림이 전달되지 않음: ${alert.kind} ${alert.notificationId}`);
        // 웹훅이 있는데 실패했으면 "알림" 표시를 지워 다음 점검이 다시 보낸다(감시 멈춤 알림이 사라지지 않게)
        if (process.env.PROPOS_SLACK_WEBHOOK) {
          await releaseImmediateAlert(db, alert)
            .catch(err => console.error(`[${label}] 알림 표시 되돌리기 실패: ${alert.notificationId} ${err?.message ?? err}`));
        }
      }
    }
    return outcomes.every(o => o.verdict !== "error");
  } catch (e) {
    console.error(`[${label}] device-watchdog 실패:`, e.message);
    return false;
  }
}

/**
 * Airbnb 예약 가져오기 — 실패해도 나머지 정기 작업은 그대로 돈다(예전 예약 기준). 가져오지 못한 숙소가 있으면 그날 브리핑·결산에 붙일
 * 한 줄을 돌려준다(없으면 null, DEC-40) — 예전엔 로그(1시간)에만 남아 새 예약·취소가 빠진 채 브리핑이 평소와 같아 보였다.
 * 원인은 로그에만 — 줄에는 숙소 이름만 싣는다.
 */
async function importReservations(db, label) {
  let failedNames;
  try {
    const { failed } = await syncAllPropertiesIcal(db, { kv }); // 숙소마다의 원인은 가져오기가 로그로 남긴다
    if (!failed.length) return null;
    failedNames = failed.map(f => f.propertyId).join("·");
  } catch (e) {
    console.error(`[${label}] ical-sync 실패:`, e.message); // 숙소 목록도 못 읽음 — 어느 숙소인지 모른다
    failedNames = "Airbnb";
  }
  return `⚠ ${failedNames} 예약을 가져오지 못했어요 — 새 예약·취소가 아직 반영되지 않았을 수 있어요`;
}

function kstDateString() {
  const kst = new Date(Date.now() + KST_OFFSET_MS);
  return {
    date: kst.toISOString().slice(0, 10),
    weekday: WEEKDAYS[kst.getUTCDay()],
  };
}

function getKSTTodayRangeUTC() {
  const kstNow = new Date(Date.now() + KST_OFFSET_MS);
  const y = kstNow.getUTCFullYear();
  const m = kstNow.getUTCMonth();
  const d = kstNow.getUTCDate();
  const from = new Date(Date.UTC(y, m, d)     - KST_OFFSET_MS);
  const to   = new Date(Date.UTC(y, m, d + 1) - KST_OFFSET_MS - 1);
  return { from, to };
}

// importLine: 이번 정기 작업이 예약을 가져오지 못했을 때의 한 줄(importReservations)
async function handleDailyPlan(db, res, { importLine = null } = {}) {
  const [nowResult, weekResult] = await Promise.all([
    getStatsForPeriod("now",       { db, kv }),
    getStatsForPeriod("this_week", { db, kv }),
  ]);

  const { date, weekday } = kstDateString();
  const s = nowResult.stats;
  const w = weekResult.stats;

  const anomalyAlert = s.anomalyCount > 0 ? ` ⚠ 이상 ${s.anomalyCount}건` : "";
  const weekAnomaly  = w.anomalies  > 0 ? ` · 이상감지 ${w.anomalies}건` : "";

  // 기기 점검 한 줄(docs/device_maintenance.md 10.5 ①) — 정상이어도 한 줄. 못 읽으면 줄을 빼지 않고 못 읽었다고 적는다(11.4)
  let deviceLines;
  try { deviceLines = deviceBriefingLines(await deviceBriefingInputs(db), Date.now()); }
  catch (e) {
    console.error("[daily-plan] 기기 점검 줄 실패:", e.message);
    deviceLines = [DEVICE_BRIEFING_UNREADABLE];
  }

  // 구글 연결이 끊긴 동안 한 줄(DEC-33) — 실패 알림은 처음 한 번뿐이라 고칠 때까지 여기서 보인다. 정상이면 줄이 없다.
  // Calendar Watch 는 캘린더마다(DEC-37) — 목록을 못 읽으면 끊긴 캘린더가 있어도 모르므로 "확인하지 못했어요" 한 줄(목록 실패 알림은 아침 갱신이 따로)
  const calendarWatches = await listWatchedCalendars(db)
    .then(list => list.map(c => ({ name: calendarWatchName(c.calendarId), label: calendarWatchLabel(c.properties) })))
    .catch(e => { console.error("[daily-plan] 캘린더 목록을 읽지 못함 — 브리핑의 Calendar Watch 줄 대신 안내:", e.message); return null; });
  const googleLines = await googleBriefingLines(kv, {
    google_calendar: () => getGoogleToken(kv, { fresh: true }),
    google_gmail: () => getGmailToken(kv, { fresh: true }),
  }, { calendarWatches: calendarWatches ?? [] });
  if (!calendarWatches) googleLines.push(CALENDAR_WATCH_UNREADABLE);

  const text = [
    `🌅 *PROPOS 일일 브리핑 — ${date} (${weekday})*`,
    `입실 중 *${s.occupied}* | 입실 준비 *${s.preStayReady}* | 공실 *${s.vacant}* | 청소 중 *${s.cleaning}*${anomalyAlert}`,
    `이번 주 체크인 ${w.checkIns}건 · 체크아웃 ${w.checkOuts}건${weekAnomaly}`,
    importLine,
    ...deviceLines,
    ...googleLines,
    `→ ${DASHBOARD_URL}`,
  ].filter(Boolean).join("\n");

  await postSlack(text, importLine ? { runbook: [RUNBOOK.reservationImport] } : undefined);
  return res.status(200).json({ ok: true, date });
}

async function handleDailyResult(db, res, { importLine = null } = {}) {
  const todayRange = getKSTTodayRangeUTC();
  const [todayEvents, nowResult] = await Promise.all([
    queryEvents(db, todayRange, null),
    getStatsForPeriod("now", { db, kv }),
  ]);

  const t = countPeriodEvents(todayEvents);
  const s = nowResult.stats;
  const { date, weekday } = kstDateString();

  const anomalyLine = t.anomalies > 0
    ? `⚠ 이상감지 *${t.anomalies}건* (에너지 낭비 ${t.energyWaste}건 포함)`
    : "이상 없음 ✓";
  const anomalyNow = s.anomalyCount > 0 ? ` · 미해결 이상 *${s.anomalyCount}건*` : "";
  // DEC-35: 지난 결산 뒤에 난 서버 오류(5xx) — 있을 때만 한 줄. Slack 이 받았을 때만 보고한 것으로 적는다
  const serverErrors = await serverErrorsSinceReport(kv);

  const text = [
    `🌙 *PROPOS 일일 결산 — ${date} (${weekday})*`,
    `체크인 *${t.checkIns}건* · 체크아웃 *${t.checkOuts}건*`,
    anomalyLine,
    `현재: 입실 중 ${s.occupied} · 공실 ${s.vacant} · 청소 중 ${s.cleaning}${anomalyNow}`,
    importLine,
    serverErrors.line,
    `→ ${DASHBOARD_URL}`,
  ].filter(Boolean).join("\n");

  // 문제 줄마다 조치 안내(DEC-36) — 없으면 붙지 않는다
  const runbook = [importLine && RUNBOOK.reservationImport, serverErrors.line && RUNBOOK.serverErrors].filter(Boolean);
  if (await postSlack(text, { runbook })) await serverErrors.markReported();
  return res.status(200).json({ ok: true, date, stats: t });
}

// ── 월간 청소 배치 ─────────────────────────────────────────

// startedAt: 칸 막기 시간 한도를 재는 기준 — 아침 정기 작업은 자기가 시작한 시각을 넘긴다(앞 단계가 쓴 시간까지 셈해, 뒤의 요청 작업이 밀리지 않게)
async function handleMonthlyClean(db, res, { startedAt = null } = {}) {
  // Google OAuth 실패해도 iCal 파트(cleaning_jobs 생성)는 계속 진행한다.
  // 실패 시 알림은 getGoogleToken(kv) 내부(_tokenHealth.js)가 Slack으로 일괄 처리한다.
  const batchNow = Date.now(); // 이번 배치의 요청 시각 계산 기준([2]·[4]가 같은 "지금"을 쓴다)
  let gToken = null;
  try { gToken = await getGoogleToken(kv); }
  catch (e) { console.error("[monthly-clean] Google OAuth 실패:", e.message); }

  const nextMonthDates = getNextMonthDates();
  const targetYM = nextMonthDates[0].slice(0, 7); // "YYYY-MM" — 청소 일정 만들기([1]·[2])·요청 시각([4])은 다음 달만
  // 칸 막기([3])는 다음 달부터 1년 앞까지(DEC-27) — 처음 온 담당자도 예약 캘린더에서 청소가 있는 날만 열려 보이게.
  // 몇 달 뒤 청소 날도 매일 예약 가져오기가 앞으로의 예약 전부에 일정을 미리 만들어 두므로 열린 채로 남는다
  const blockDates = getBlockAheadDates();
  const blockUntilYM = blockDates[blockDates.length - 1].slice(0, 7);

  const { rows: properties } = await db.query(
    `SELECT * FROM property_cleaning_config WHERE data_origin = 'REAL'`
  );

  let blockersCreated = 0, blockersSkipped = 0, blockersLeft = 0, blockersFailed = 0, jobsCreated = 0, jobsSkipped = 0, jobsFailed = 0;
  const blockFailedProperties = [];
  const toBlock = []; // [3]에서 숙소마다 고른 막을 날 — 모든 숙소를 고른 뒤 가까운 날부터 막는다

  for (const prop of properties) {
    // [1] iCal 폴링 → 다음 달 퇴실마다 청소 일정 (ical_url 있을 때만) — 칸을 막기 전에 만든다: 청소가 있는 날은 막지 않으므로(DEC-26)
    if (prop.ical_url) {
      let icalText = null;
      try {
        const r = await fetch(prop.ical_url);
        if (!r.ok) throw new Error(`iCal HTTP ${r.status}`);
        icalText = await r.text();
      } catch (e) {
        // 피드를 못 받아도 아래 칸 막기는 한다 — 매일 예약 가져오기(아침·밤)가 이미 만든 일정의 날은 그대로 열어 둔다
        console.error(`[monthly-clean] iCal 폴링 실패 (${prop.property_id}):`, e.message);
      }

      // 예약 불가 표시·줄 접힌 UID·한국 시각을 예약 동기화와 같은 파서로 판별한다.
      const reservations = icalText === null ? [] : airbnbEventsToReservations(
        parseVEvents(icalText), prop.checkin_hour ?? 15, prop.checkout_hour ?? 11,
      ).filter(reservation => toKstDateKey(reservation.checkOut).startsWith(targetYM));

      // [2] checkout_at마다 cleaning_job 생성 — 칸은 따로 열지 않는다: 아래 [3]이 청소가 있는 날을 빼고 막는다
      for (const reservation of reservations) {
        const date = toKstDateKey(reservation.checkOut);
        const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes(
          date, prop.checkout_hour, prop.cleaning_duration_hours
        );
        // 요청 시각은 만들 때부터 저장한다(시나리오 S01: 청소 2주 전) — 아래 [4]가 실패해도 DB 기본값(지금)으로 바로 나가지 않게
        const { source, dispatchAfter } = planJobDispatch(cleaning_start_at, batchNow);
        try {
          // 그날 다른 시각의 일정이 이미 있으면(설정의 체크아웃 시각을 바꾼 경우) 같은 퇴실이므로 만들지 않는다 — 퇴실 하나에 일정 하나(DEC-28)
          if (await sameDayJobAtOtherTime(db, { propertyId: prop.property_id, checkoutAt: cleaning_start_at,
            reservationUid: reservationUidOf(prop.property_id, reservation) })) { jobsSkipped++; continue; }
          const { rowCount } = await db.query(
            `INSERT INTO cleaning_jobs
               (property_id,reservation_uid,checkout_at,cleaning_start_at,cleaning_end_at,source,source_ref,data_origin,dispatch_after)
             VALUES ($1,$2,$3,$4,$5,$6,$2,'REAL',$7)
             ON CONFLICT (property_id,checkout_at) DO NOTHING`,
            [
              prop.property_id,
              reservationUidOf(prop.property_id, reservation),
              cleaning_start_at.toISOString(),
              cleaning_start_at.toISOString(),
              cleaning_end_at.toISOString(),
              source,
              dispatchAfter.toISOString(),
            ]
          );
          if (rowCount > 0) jobsCreated++; else jobsSkipped++;
        } catch (e) {
          // 예: 예약 목록에 아직 없는 새 예약은(청소 일정은 실제 예약에 연결돼야 한다) 저장이 거절된다 — 이 날짜만 건너뛰고
          // (다음 예약 동기화가 일정을 만들며 칸을 연다) 나머지 날짜는 계속한다. 아침 작업은 이 단계 전에 예약을 먼저 가져오므로(RF-20) 드물다.
          // 실패 건수는 아래 Slack 요약에 따로 보여 조용히 묻히지 않게 한다
          jobsFailed++;
          console.error(`[monthly-clean] 청소 일정 생성 실패 (${prop.property_id}/${date}):`, e.code ?? e.message);
        }
      }
    }

    // [3] 다음 달부터 1년 앞까지 날짜 중 청소가 없는 날만 고른다 (google_calendar_id 있을 때만) — 청소가 있는 날(취소되지 않은 일정)은 막지 않는다.
    // 배정은 담당자가 예약 캘린더에서 직접 하고 요청(청소 2주 전)은 알림이라, 청소가 필요한 날은 처음부터 열려 있어야 한다(DEC-26 —
    // 예전 DEC-07 은 퇴실 날도 막고 요청 날 열어, 다음 달을 앞두고 요청 전인 퇴실 날이 막혀 보였다). 이미 막힌 날은 건너뛴다
    if (gToken && prop.google_calendar_id) {
      // 청소 있는 날·막힌 날을 못 읽으면 이 숙소는 막지 않는다(청소 날을 막는 것보다 안전) — 다른 숙소·[4]는 계속하고, 운영자에게 Slack 요약으로 넘긴다
      let keepOpen, alreadyBlocked;
      try {
        keepOpen = await cleaningDaysToKeepOpen(db, prop.property_id, blockDates);
        const { rows: blockedRows } = await db.query(
          `SELECT block_date::text AS day FROM property_calendar_blockers WHERE property_id=$1 AND block_date = ANY($2::date[])`,
          [prop.property_id, blockDates]
        );
        alreadyBlocked = new Set(blockedRows.map(row => row.day));
      } catch (e) {
        console.error(`[monthly-clean] 청소 있는 날·막힌 날 조회 실패 — 칸을 막지 않음 (${prop.property_id}):`, e.code ?? e.message);
        blockFailedProperties.push(prop.name ?? prop.property_id);
        continue;
      }
      for (const date of blockDates) {
        if (keepOpen.has(date) || alreadyBlocked.has(date)) { blockersSkipped++; continue; }
        toBlock.push({ prop, date });
      }
    }
  }

  // [3] 고른 날을 가까운 날부터 막는다. 다음 달은 한도 없이 다 막는다(예전 15일 작업과 같다) — 다음 15일엔 그 달이 이번 달이라 범위 밖이 돼
  // 남기면 다시 막을 기회가 없다. 그 뒤 달은 시간 한도를 넘기면 남기고 다음 달 15일 작업이 이어서 막는다(그 날도 1년 범위 안이다).
  // 남은 개수는 Slack 요약에 남긴다. 한도를 두는 건 처음 연결한 숙소의 1년 치가 아침 정기 작업의 요청 보내기를 밀어내지 않게
  toBlock.sort((a, b) => a.date.localeCompare(b.date));
  const budgetFrom = startedAt ?? batchNow;
  for (let i = 0; i < toBlock.length; i++) {
    const farMonth = !toBlock[i].date.startsWith(targetYM);
    if (farMonth && Date.now() - budgetFrom > MONTHLY_BLOCK_BUDGET_MS) { blockersLeft = toBlock.length - i; break; }
    const { prop, date } = toBlock[i];
    try {
      const eventId = await createBlockerEvent(
        prop.google_calendar_id, date,
        prop.checkout_hour, prop.cleaning_duration_hours,
        prop.property_id, gToken
      );
      await db.query(
        `INSERT INTO property_calendar_blockers (property_id, block_date, event_id)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [prop.property_id, date, eventId]
      );
      blockersCreated++;
    } catch (e) {
      // 기록을 남기지 않는다 — 그 뒤 달은 다음 15일 작업이 다시 시도하지만 다음 달 날은 범위를 벗어나므로, 실패 수를 Slack 요약에 따로 남겨
      // 운영자가 절차 점검 화면에서 열린 날을 확인하게 한다(조용히 묻히지 않게)
      console.error(`[monthly-clean] 블로커 생성 실패 (${prop.property_id}/${date}):`, e.message);
      blockersFailed++;
    }
  }

  // [4] 다음 달 PENDING job → dispatch_after 설정 — 시나리오 S01(cleaning-scenario-matrix.md): 청소 2주 전, 같은 날 여러 건은 10분 간격.
  // (예전엔 "지금"으로 덮어써 다음 달 요청이 15일에 한꺼번에 나갔다 — 10/15 배치가 11월 요청을 한 달 일찍 보냄, RF-19)
  const KST_MS = 9 * 3_600_000;
  const kstNow = new Date(batchNow + KST_MS);
  // 다음 달 범위는 한국 시간 자정 기준(날짜 묶음도 한국 날짜라 같은 달력으로)
  const nextMonthStart = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth() + 1, 1) - KST_MS);
  const nextMonthEnd   = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth() + 2, 1) - KST_MS);

  const { rows: pendingJobs } = await db.query(
    `SELECT * FROM cleaning_jobs
     WHERE data_origin = 'REAL'
       AND status = 'PENDING'
       AND cleaning_start_at >= $1
       AND cleaning_start_at < $2
     ORDER BY cleaning_start_at ASC`,
    [nextMonthStart.toISOString(), nextMonthEnd.toISOString()]
  );

  const dateCount = {};
  let scheduled = 0;
  for (const job of pendingJobs) {
    const dateKey = toKstDateKey(job.cleaning_start_at);
    const seq = dateCount[dateKey] ?? 0;
    dateCount[dateKey] = seq + 1;
    const { dispatchAfter } = planJobDispatch(job.cleaning_start_at, batchNow);
    const { rowCount } = await db.query(
      `UPDATE cleaning_jobs SET dispatch_after=$1 WHERE id=$2 AND status='PENDING'`,
      [new Date(dispatchAfter.getTime() + seq * 10 * 60_000).toISOString(), job.id]
    );
    scheduled += rowCount ?? 0;
  }

  await postSlack(
    `[PROPOS] 🗓 월간 청소 배치 완료 — 블로커 ${blockersCreated}건 생성(${blockUntilYM}까지 청소 없는 날) · 일정 ${jobsCreated}건 생성 · 발송 스케줄링 ${scheduled}건`
    + (jobsFailed ? ` · ⚠️ 일정 생성 실패 ${jobsFailed}건(로그 확인 — 다음 예약 동기화 때 다시 만들어짐)` : "")
    + (blockFailedProperties.length ? ` · ⚠️ 칸 막기 못 함: ${blockFailedProperties.join(", ")}(청소 없는 날이 열려 있어요 — 절차 점검에서 확인)` : "")
    + (blockersFailed ? ` · ⚠️ 칸 막기 실패 ${blockersFailed}칸(로그 확인 — 절차 점검 화면에서 열린 날을 확인해 주세요)` : "")
    + (blockersLeft ? ` · ⚠️ 시간이 모자라 먼 날 ${blockersLeft}칸은 아직 못 막았어요(다음 달 15일 작업이 이어서 막아요)` : ""),
    // 사람이 볼 실패가 있을 때만 안내 링크(DEC-36) — 남은 칸은 다음 달 작업이 이어서 막는다
    jobsFailed || blockFailedProperties.length || blockersFailed ? { runbook: RUNBOOK.monthlyBatch } : undefined
  );
  return res.status(200).json({ ok: true, blockersCreated, blockersLeft, blockersFailed, jobsCreated, jobsFailed, scheduled });
}

// ── 후속 처리 (아침·저녁 정기 작업 안에서) ─────────────────

async function handleCleaningFollowup(db, res) {
  // RF-25: 다음 체크인 12시간 전부터의 미배정 구간을 배정 이력으로 재생한다.
  // 관련 알림에는 이 사건에 실제 적용된 해결 기준도 함께 보낸다.
  try {
    // 이상 생명주기 저장은 여러 쿼리를 한 연결의 트랜잭션으로 묶어야 한다. 이 핸들러의 운영 입력은 pg.Pool이다.
    if (typeof db.connect === 'function') {
      const anomalies = await reconcileCleaningUnassignedAnomalies(db, { sendAlert: text => postSlack(text, { runbook: RUNBOOK.assignFailed }) });
      if (anomalies.opened || anomalies.resumed || anomalies.ended) {
        console.log(`[followup] 체크인 임박 청소 미배정: 발생 ${anomalies.opened} · 재발 ${anomalies.resumed} · 종료 ${anomalies.ended}`);
      }
    }
  } catch (e) { console.error("[followup] 체크인 임박 미배정 감지 실패:", e.message); }

  // RF-32: 청소 시작 예정 시각에 담당자가 없는 청소를 문제로 남긴다(청소 1건에 1번). 맨 앞에서 따로 — 뒤 단계가 실패해도 기록은 되고,
  // 이 기록이 실패해도 후속 처리는 그대로(응답 모양도 그대로)
  try {
    const recorded = await recordUnassignedAtStart(db);
    if (recorded) console.log(`[followup] 청소 시작 시 담당자 없음 ${recorded}건 기록`);
  } catch (e) { console.error("[followup] 시작 시 미배정 기록 실패:", e.message); }

  let advanced = await recoverInitialDeliveries(db);
  let reminded = 0;
  let escalated = 0;

  // dispatch_after 도래한 PENDING job 즉시 발동 — 청소 시작이 이미 지난 작업에는 첫 요청을 보내지 않는다(RF-12: 작업은 앞으로의
  // 퇴실에만 만들지만, 어떤 경로로든 지난 작업이 "요청 전"으로 남아 있으면 지난 청소 요청이 담당자에게 나가지 않게. 운영자 수동 발송은
  // 그대로 가능. 이미 진행 중인 요청(VIP 다음 단계·단체 재안내)을 시작 시각에 멈출지는 별도 판단이라 바꾸지 않았다)
  const { rows: readyJobs } = await db.query(
    `SELECT * FROM cleaning_jobs
     WHERE data_origin = 'REAL'
       AND status = 'PENDING' AND dispatch_after <= NOW()
       AND cleaning_start_at > NOW()
     ORDER BY dispatch_after ASC`
  );
  for (const job of readyJobs) {
    try {
      const result = await advanceJob(db, job, { deleteBlocker: makeCronBlockerDeleter(db) });
      if (result?.ok !== false) advanced++;
    }
    catch (e) { console.error(`[followup] PENDING advance 실패 (${job.id}):`, e.message); }
  }

  // 청소가 있는데 그날 칸이 아직 막혀 있으면 연다(DEC-26: 청소가 있는 날은 열려 있다) — 칸 열기 때 구글 연결이 실패했거나(실패하면
  // 막힌 기록을 남겨 두므로 여기서 다시 시도), 칸을 막은 뒤 일정이 생긴 날. 칸이 막혀 있으면 담당자가 그날을 예약할 수 없다.
  // 찾기가 실패해도 아래 다음 순서 요청·재안내·넘기기는 그대로 돈다(다음 정기 작업이 다시 찾는다)
  try {
    for (const { property_id, day } of await listBlockedCleaningDays(db)) {
      await openCleaningSlot(db, { propertyId: property_id, date: day, kv })
        .catch(e => console.error(`[followup] 칸 다시 열기 실패 (${property_id}/${day}):`, e.message));
    }
  } catch (e) { console.error("[followup] 막힌 청소 날 찾기 실패:", e.message); }

  // VIP 타임아웃 체크 (1시간 창)
  const { rows: vipJobs } = await getVipFollowupJobs(db);

  for (const job of vipJobs) {
    try {
      const result = await advanceJob(db, job);
      if (result?.ok !== false) advanced++;
    } catch (e) {
      console.error(`[followup] VIP advance 실패 (${job.id}):`, e.message);
    }
  }

  // BULK 리마인드 (1시간 경과 + reminded_at IS NULL)
  const { rows: bulkNotifs } = await db.query(
    `SELECT n.*, j.property_id, j.cleaning_start_at, j.id AS job_id,
            j.checkout_at AS job_checkout_at, j.reservation_uid AS job_reservation_uid,
            c.phone, c.fcm_token, c.fcm_status, c.name AS cleaner_name
     FROM cleaning_notifs n
     JOIN cleaning_jobs j ON j.id = n.job_id
     JOIN cleaners c ON c.id = n.cleaner_id
     WHERE j.data_origin = 'REAL'
       AND j.status = 'NOTIFYING_BULK'
       AND n.reminded_at IS NULL
       AND n.response IS NULL
       AND n.sent_at < NOW() - INTERVAL '1 hour'`
  );

  for (const notif of bulkNotifs) {
    // RF-16: 그날 퇴실이 없어졌으면(예약 취소·같은 예약의 날짜 변경) 재안내를 보내지 않는다 — 운영자 알림은 동기화가 보낸다
    if (await isCheckoutCancelled(db, { property_id: notif.property_id, checkout_at: notif.job_checkout_at, reservation_uid: notif.job_reservation_uid })) continue;
    const cfg = await getPropertyConfig(db, notif.property_id);
    const propName = cfg?.name ?? notif.property_id;
    const smsText = buildSmsRemind(
      { property_id: notif.property_id, cleaning_start_at: notif.cleaning_start_at },
      propName,
      notif.token
    );
    const cleaner = { id: notif.cleaner_id, fcm_token: notif.fcm_token, fcm_status: notif.fcm_status, phone: notif.phone, name: notif.cleaner_name };
    const calendarUrl = cfg?.google_calendar_booking_url ?? `${DASHBOARD_URL}/c/${notif.property_id}`;
    await notify(db, cleaner, {
      title: "[PROPOS] 청소 재안내",
      body: `${propName} 청소 일정 아직 미확정입니다`,
      data: { jobId: String(notif.job_id), token: notif.token, calendarUrl, hostPhone: cfg?.host_phone ?? "" },
      tag: pushTag(notif.job_id, 'remind'),
      smsText,
      notifId: notif.id,
    }).catch((e) => console.error(`[followup] 리마인드 발송 실패 (${notif.cleaner_id}):`, e.message));
    await db.query(
      `UPDATE cleaning_notifs SET reminded_at=NOW() WHERE id=$1`,
      [notif.id]
    );
    // job 상태 → BULK_REMINDED
    await db.query(
      `UPDATE cleaning_jobs SET status='BULK_REMINDED', updated_at=NOW()
       WHERE id=$1 AND status='NOTIFYING_BULK'`,
      [notif.job_id]
    );
    reminded++;
  }

  // 에스컬레이션: BULK 발송 3시간 경과
  const { rows: bulkJobs } = await db.query(
    `SELECT j.id, j.property_id, j.cleaning_start_at, j.checkout_at, j.reservation_uid
     FROM cleaning_jobs j
     JOIN LATERAL (
       SELECT MIN(sent_at) AS first_sent FROM cleaning_notifs WHERE job_id = j.id AND tier = 'BULK'
     ) n ON true
     WHERE j.data_origin = 'REAL'
       AND j.status IN ('NOTIFYING_BULK','BULK_REMINDED')
       AND n.first_sent < NOW() - INTERVAL '3 hours'`
  );

  for (const job of bulkJobs) {
    // RF-16: 그날 퇴실이 없어졌으면 "배정 실패 — 수동 처리" 로 넘기지 않는다(없는 퇴실에 사람을 구하지 않게). 운영자 알림은 동기화가 보낸다
    if (await isCheckoutCancelled(db, job)) continue;
    const { rows } = await db.query(
      `UPDATE cleaning_jobs SET status='ESCALATED', updated_at=NOW()
       WHERE id=$1 AND status IN ('NOTIFYING_BULK','BULK_REMINDED')
       RETURNING id`,
      [job.id]
    );
    if (!rows.length) continue;

    const cfg = await getPropertyConfig(db, job.property_id);
    const propName = cfg?.name ?? job.property_id;
    const date = toKstDateKey(job.cleaning_start_at);
    await postSlack(
      `[PROPOS] 🚨 ${propName} ${date} 청소 배정 실패. 수동 처리 필요.`, { runbook: RUNBOOK.assignFailed }
    );
    escalated++;
  }

  return res.status(200).json({ ok: true, advanced, reminded, escalated });
}

// ── Worker 앱 헬스체크 크론 ─────────────────────────────────

// 담당자마다 "이 접속 시각 뒤로 7일 넘게 안 들어왔다"를 한 번만 알린다(DEC-32). 다시 접속하면 시각이 바뀌어 다음 미접속은 새로 알린다.
// 30일이면 비활성으로 바뀌어 목록에서 빠지므로 40일이면 충분하다
const WORKER_INACTIVE_ALERT_TTL_SEC = 40 * 86_400;
const workerInactiveAlertKey = worker => `worker_inactive_alert:${worker.id}`;
const lastSeenKey = worker => new Date(worker.last_seen_at).toISOString();

async function alreadyAlertedInactive(worker) {
  try { return await kv.get(workerInactiveAlertKey(worker)) === lastSeenKey(worker); }
  catch (e) {
    console.error("[worker-health] 알린 기록 확인 실패:", e.message);
    return false; // 모르면 알린다 — 빠뜨리는 것보다 한 번 더가 낫다
  }
}

async function handleWorkerHealthCheck(db, res) {
  // 30일 미접속 active → inactive 전환
  const { rowCount: deactivated } = await db.query(`
    UPDATE cleaners
    SET fcm_status = 'inactive'
    WHERE fcm_status = 'active'
      AND last_seen_at < NOW() - INTERVAL '30 days'
  `);

  // 7일 초과 active → Slack 경고 목록
  const { rows: stale } = await db.query(`
    SELECT id, name, last_seen_at
    FROM cleaners
    WHERE fcm_status = 'active'
      AND last_seen_at < NOW() - INTERVAL '7 days'
    ORDER BY last_seen_at ASC
  `);

  const alerted = await Promise.all(stale.map(alreadyAlertedInactive));
  const fresh = stale.filter((_, i) => !alerted[i]);
  if (fresh.length > 0) {
    const lines = fresh.map((w) => {
      const days = Math.floor((Date.now() - new Date(w.last_seen_at)) / 86_400_000);
      return `  • ${cleanerLabel(w)} — ${days}일 미접속`;
    });
    // 보냈을 때만 알린 것으로 남긴다 — 못 보냈으면 내일 다시
    if (await postSlack(
      `[PROPOS] 🟡 Worker 앱 장기 미접속 (${fresh.length}명)\n${lines.join("\n")}`, { runbook: RUNBOOK.workerApp }
    )) {
      for (const w of fresh) {
        await kv.set(workerInactiveAlertKey(w), lastSeenKey(w), { ex: WORKER_INACTIVE_ALERT_TTL_SEC })
          .catch((e) => console.error("[worker-health] 알린 기록 저장 실패:", e.message));
      }
    }
  }

  if (deactivated > 0) {
    await postSlack(
      `[PROPOS] 🟠 Worker 앱 비활성 전환 — ${deactivated}명 (30일 미접속)`, { runbook: RUNBOOK.workerApp }
    );
  }

  return res.status(200).json({ ok: true, deactivated, stale: stale.length });
}

// ── 라우터 ──────────────────────────────────────────────────

async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();

  if (resolveServerDataProfile(process.env) === DATA_PROFILE.DEMO) {
    return res.status(403).json({ error: "demo profile is read-only", dataProfile: "demo" });
  }

  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && !secretMatches(req.headers.authorization, `Bearer ${cronSecret}`)) {
    return res.status(401).end();
  }
  if (cronSecret) req.actorType = "cron";

  const action = (req.query?.slug
    ? (Array.isArray(req.query.slug) ? req.query.slug[0] : req.query.slug)
    : (req.url || "").split("?")[0].split("/").filter(Boolean)[2]) || "";

  const db = new Pool({ connectionString: pgConnectionString() });
  try {
    if (action === "daily-plan")          return await handleDailyPlan(db, res);
    if (action === "daily-result")        return await handleDailyResult(db, res);
    if (action === "monthly-cleaning")    return await handleMonthlyClean(db, res);
    if (action === "cleaning-followup")   return await handleCleaningFollowup(db, res);
    if (action === "worker-health-check") return await handleWorkerHealthCheck(db, res);

    // Vercel Hobby 크론: /api/cron/morning (UTC 23:00 = KST 08:00)
    if (action === "morning") {
      const morningStartedAt = Date.now(); // 15일 칸 막기의 시간 한도는 아침 작업 시작부터 잰다
      const kstNow = new Date(Date.now() + 9 * 3600000);
      const kstDay = kstNow.getUTCDate();
      const nullRes = { status: () => ({ json: () => {} }), json: () => {} };
      const ran = [];

      // 각 단계를 개별 try/catch로 격리한다 — 하나가 실패해도 나머지(특히 아래 매일
      // 돌아가야 하는 staleness 사전경고)가 계속 실행되게 하기 위함. 예전엔 여기서 하나가
      // throw하면 전체가 바깥 catch로 빠져서 그날 staleness 점검 자체가 아예 안 돌았다.
      // RF-20: 다른 일보다 먼저 Airbnb 예약을 가져온다 — 화면을 열지 않아도 새 예약·취소·날짜 변경이 반영되고, 아래 브리핑·요청
      // 작업·15일 월간 작업이 최신 예약으로 돈다. 실패해도 나머지는 그대로 돈다(예전 예약 기준)
      const importLine = await importReservations(db, "morning");
      if (!importLine) ran.push("ical-sync");

      // RF-27: 가져온 최신 예약을 Pi 워처에 보낸다 — 대시보드를 열지 않아도 Pi 예약이 낡지 않게. 실패해도 나머지는 그대로 돈다
      try {
        const pushed = await pushCurrentReservationsToWatchers(db);
        logWatcherReservationPush("morning", pushed);
        if (pushed.some(r => r.sent)) ran.push("watcher-reservation"); // 실제로 보낸 워처가 있을 때만 "했음"으로 적는다
      }
      catch (e) { console.error("[morning] watcher-reservation 실패:", e.message); }

      try { await handleDailyPlan(db, nullRes, { importLine }); ran.push("daily-plan"); }
      catch (e) { console.error("[morning] daily-plan 실패:", e.message); }

      try { await handleWorkerHealthCheck(db, nullRes); ran.push("worker-health-check"); }
      catch (e) { console.error("[morning] worker-health-check 실패:", e.message); }

      // 15일엔 월간 작업(다음 달 일정 만들기·1년 앞까지 청소 없는 날 칸 막기)을 요청 작업보다 먼저 — 바로 뒤 요청 작업이 요청 시각이 된 일정을
      // 보내고, 청소가 있는데 막힌 날이 남았으면 연다(DEC-26)
      if (kstDay === 15) {
        try { await handleMonthlyClean(db, nullRes, { startedAt: morningStartedAt }); ran.push("monthly-cleaning"); }
        catch (e) { console.error("[morning] monthly-cleaning 실패:", e.message); }
      }

      try { await handleCleaningFollowup(db, nullRes); ran.push("cleaning-followup"); }
      catch (e) { console.error("[morning] cleaning-followup 실패:", e.message); }

      if (await checkDeviceWatchdog(db, "morning")) ran.push("device-watchdog");

      // Gmail Watch 7일 만료 → 마지막 성공 갱신으로부터 WATCH_STALE_MS 이상 지났으면 매일 재시도.
      // (예전엔 "매주 월요일에만" 시도했는데, 그 월요일 시도가 하필 OAuth 리프레시 토큰 장애와
      //  겹쳐 실패하면 다음 시도가 꼬박 일주일 뒤라 그 사이 채널이 완전히 만료되고도 아무도
      //  자동으로 재시도하지 않았다 — 실제로 겪은 사고. 요일 대신 "경과 시간"으로 판단하면
      //  평소엔 주 1회꼴로 돌지만, 한 번 실패해도 다음 날부터 매일 재시도해 토큰이 복구되는
      //  즉시 스스로 다시 구독된다 — 수동 재등록이 더는 필요 없다.)
      if (await isRenewalDue(kv, "gmail_watch", WATCH_STALE_MS)) {
        try {
          const GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
          const topicName = process.env.GOOGLE_PUBSUB_TOPIC;
          if (topicName) {
            const gToken = await getGmailToken(kv);
            const r = await fetch(`${GMAIL_API}/users/me/watch`, {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${gToken}` },
              body: JSON.stringify({ topicName, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }),
            });
            if (!r.ok) throw new Error(`Gmail watch API ${r.status}`);
            const w = await r.json();
            if (w.expiration) {
              const ttlSec = Math.floor((Number(w.expiration) - Date.now()) / 1000) + 3600;
              await kv.set("gmail_watch_expiration", w.expiration, { ex: ttlSec }).catch(() => {});
            }
            // RF-39: 아직 시작점이 없으면 이 번호부터 새 메일을 읽는다(이미 있으면 그대로 — 그 사이 메일을 건너뛰지 않게)
            await rememberGmailStart(kv, w.historyId).catch(() => {});
            // 갱신 자체(API 응답 ok)는 성공했으므로, 이후 메시지 포맷팅이 실패해도 markRenewed는 지킨다.
            await markRenewed(kv, "gmail_watch");
            await reportTokenSuccess(kv, "gmail_watch", "Gmail Watch 갱신");
            const expLabel = w.expiration ? toKstDateKey(Number(w.expiration)) : "알 수 없음"; // 한국 날짜(RF-49)
            await postSlack(`[PROPOS] 📬 Gmail Watch 자동 갱신 완료 (만료: ${expLabel})`);
            ran.push("gmail-watch-renewed");
          }
        } catch (e) {
          console.error("[morning] Gmail Watch 갱신 실패:", e.message);
          await reportTokenFailure(kv, "gmail_watch", "Gmail Watch 갱신", e, { runbook: RUNBOOK.googleWatch });
        }
      }

      // Calendar Watch — 같은 이유로 경과 시간 기준 재시도(GAP-001, 요일 의존 제거). 캘린더마다 따로(DEC-37): 갱신 날짜·실패·복구를
      // 캘린더마다 적고, 알림·브리핑은 그 캘린더를 쓰는 숙소 이름으로. 한 캘린더가 끊기면 그 숙소로 처음 한 번, 되면 그 캘린더만 "복구됨"
      // (예전 RF-59 는 하나라도 성공하면 전체를 갱신으로 봐서, 둘 다 끊긴 뒤 하나만 살아나면 나머지가 브리핑에서 사라졌다).
      // 캘린더 목록을 못 읽으면 어느 캘린더인지 모르므로 하나로 묶어 처음 한 번 알리고, 목록이 다시 읽히면 "복구됨"
      let calendars = [];
      try {
        calendars = await listWatchedCalendars(db);
        await reportTokenSuccess(kv, CALENDAR_WATCH_LIST.name, CALENDAR_WATCH_LIST.label);
      } catch (e) {
        console.error("[morning] Calendar Watch 캘린더 목록 실패:", e.message);
        await reportTokenFailure(kv, CALENDAR_WATCH_LIST.name, CALENDAR_WATCH_LIST.label, e,
          { text: "[PROPOS] ⚠️ Calendar Watch 갱신 실패 — 캘린더 목록을 읽지 못했어요. 아침마다 다시 시도해요", runbook: RUNBOOK.googleWatch });
      }
      const due = [];
      for (const c of calendars) {
        if (await isRenewalDue(kv, calendarWatchName(c.calendarId), WATCH_STALE_MS)) due.push(c);
      }
      if (due.length) {
        let calToken = null;
        try { calToken = await getGoogleToken(kv); }
        catch (e) {
          // 토큰 실패는 발급 함수가 사유와 함께 따로 알린다 — 구독은 캘린더마다 처음 한 번, 짧게
          console.error("[morning] Calendar Watch 갱신 실패 — 토큰:", e.message);
          for (const c of due) {
            const label = calendarWatchLabel(c.properties);
            await reportTokenFailure(kv, calendarWatchName(c.calendarId), label, e,
              { text: `[PROPOS] ⚠️ ${label} 실패 — 구글 토큰을 받지 못했어요. 아침마다 다시 시도해요`, runbook: RUNBOOK.googleToken });
          }
        }
        if (calToken) {
          const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
          const webhookUrl = `${DASHBOARD_URL}/api/cleaning/calendar-webhook`;
          const calSecret = process.env.GOOGLE_WEBHOOK_SECRET ?? "";
          const renewed = [];
          for (const c of due) {
            const name = calendarWatchName(c.calendarId), label = calendarWatchLabel(c.properties);
            try {
              const channelId = `propos-cal-${c.calendarId.replace(/[^a-z0-9]/gi, "-")}-${Date.now()}`;
              const r = await fetch(
                `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(c.calendarId)}/events/watch`,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json", Authorization: `Bearer ${calToken}` },
                  body: JSON.stringify({
                    id: channelId, type: "web_hook", address: webhookUrl,
                    token: calSecret, params: { ttl: "604800" },
                  }),
                }
              );
              if (!r.ok) throw new Error(`HTTP ${r.status} ${googleApiReason(await r.json().catch(() => null))}`);
              // 수동 등록과 같은 자리에 만료 시각을 남긴다 — 청소 관리 › 절차 점검이 "자동 배정 알림 구독"이 살아 있는지 본다
              const watched = await r.json().catch(() => null);
              await saveCalendarWatchExpiration(kv, c.calendarId, watched?.expiration);
              await markRenewed(kv, name);
              await reportTokenSuccess(kv, name, label);
              renewed.push(c.properties.join("·"));
            } catch (e) {
              // 아침마다 다시 시도하므로 처음 한 번만 알린다 — 그 뒤는 브리핑 한 줄, 되면 "복구됨"(DEC-33). 구글 사유는 로그에만
              console.error(`[morning] Calendar Watch 갱신 실패 (${c.properties.join("·")}):`, e.message);
              await reportTokenFailure(kv, name, label, e, { text: `[PROPOS] ⚠️ ${label} 실패 — 아침마다 다시 시도해요`, runbook: RUNBOOK.googleWatch });
            }
          }
          if (renewed.length) {
            await postSlack(`[PROPOS] 📅 Calendar Watch 자동 갱신 완료 (${renewed.join(", ")})`);
            ran.push("calendar-watch-renewed");
          }
        }
      }

      // 매일: 위 블록이 갱신을 시도조차 못 한 채(설정 빠짐 등) 5일 반(WATCH_STALE_MS)이 지났으면 7일 만료 전에 미리 알리기.
      // 시도했다가 실패한 것은 위의 갱신 실패 알림과 브리핑 한 줄이 맡는다(DEC-33)
      await checkStaleness(kv, "gmail_watch", "Gmail Watch", WATCH_STALE_MS);
      for (const c of calendars) {
        await checkStaleness(kv, calendarWatchName(c.calendarId), `${c.properties.join("·")} Calendar Watch`, WATCH_STALE_MS);
      }

      return res.status(200).json({ ok: true, ran });
    }

    // Vercel Hobby 크론: /api/cron/evening (UTC 13:00 = KST 22:00)
    if (action === "evening") {
      const nullRes = { status: () => ({ json: () => {} }), json: () => {} };
      // RF-20: 밤 요청 작업 전에도 예약을 가져온다 — 취소는 "두 번 연속 안 보여야" 확정이라 하루 두 번 돌아야 반나절~하루 안에 반영된다
      const importLine = await importReservations(db, "evening");
      // RF-27: 밤에도 가져온 예약을 Pi 워처에 보낸다(실패해도 결산은 그대로)
      try { logWatcherReservationPush("evening", await pushCurrentReservationsToWatchers(db)); }
      catch (e) { console.error("[evening] watcher-reservation 실패:", e.message); }
      await checkDeviceWatchdog(db, "evening");
      await handleCleaningFollowup(db, nullRes);
      // ACT-18 (DEC-13): 내일 배정된 청소를 담당자에게 하루 전 알림 — 실패해도 결산은 그대로, 운영자에게 알린다
      try { await remindTomorrowCleanings(db, { kv }); }
      catch (e) {
        console.error("[evening] day-before 실패:", e.message);
        await postSlack("[PROPOS] ⚠️ 내일 청소 담당자 알림을 확인하지 못했어요. 내일 청소 담당자에게 직접 연락해 주세요.",
          { runbook: RUNBOOK.dayBeforeFailed }).catch(() => {});
      }
      return await handleDailyResult(db, res, { importLine });
    }

    return res.status(404).json({ error: "Not found" });
  } catch (err) {
    return sendInternalError(res, err);
  } finally {
    await db.end();
  }
}

export default withErrorBoundary("cron", handler);
