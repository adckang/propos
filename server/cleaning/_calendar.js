/**
 * Google Calendar 블로커 이벤트 관리.
 * Appointment Schedule 슬롯 제어: opaque 이벤트로 예약 불가 표시.
 * Vercel 함수 수에 포함되지 않도록 server/ 아래에 둔다.
 */

import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { reportTokenFailure, reportTokenSuccess } from "./_tokenHealth.js";
import { RUNBOOK } from "./_runbook.js";
import { checkoutGoneSql } from "./_reservationSync.js";
import { BLOCK_AHEAD_MONTHS } from "../../src/domain/cleaningDispatchRule.js";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const CALENDAR_API = "https://www.googleapis.com/calendar/v3";

let _gToken = null, _gExpiry = 0;
let _gmailToken = null, _gmailExpiry = 0;

/** 구글 토큰 오류 응답에서 error·error_description 만 꺼낸다(짧게). 둘 다 없으면 "알 수 없는 응답" */
export function googleOAuthReason(body) {
  const pick = value => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "");
  const error = pick(body?.error);
  const description = pick(body?.error_description);
  if (error && description) return `${error} — ${description}`;
  return error || description || "알 수 없는 응답";
}

/**
 * 구글 API(Calendar·Gmail) 오류 응답에서 정해진 칸만 — error.status·첫 errors[].reason, OAuth 식이면 error 문자열.
 * error.message 는 싣지 않는다(캘린더 주소·웹훅 주소가 섞인다, error_observability.md 7.4). 서버 로그용.
 */
export function googleApiReason(body) {
  const pick = value => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 100) : "");
  const error = body?.error;
  if (typeof error === "string") return pick(error) || "알 수 없는 응답";
  const parts = [...new Set([pick(error?.status), pick(error?.errors?.[0]?.reason)].filter(Boolean))];
  return parts.length ? parts.join(" · ") : "알 수 없는 응답";
}

async function fetchGoogleToken(refreshToken) {
  const r = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id:     process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type:    "refresh_token",
    }),
  });
  const d = await r.json();
  // 구글 응답 원문을 통째로 싣지 않는다 — 정해진 두 칸(error·error_description)만(error_observability.md 7.4).
  // 이 문장은 토큰 상태 Slack(_tokenHealth "사유:")과 서버 로그에 쓰인다.
  if (!d.access_token) throw new Error(`Google OAuth 실패: ${googleOAuthReason(d)}`);
  return { token: d.access_token, expiry: Date.now() + (d.expires_in ?? 3600) * 1000 };
}

// Calendar 전용 (bnb.paju — GOOGLE_CALENDAR_REFRESH_TOKEN)
// kv: 호출부가 넘겨주는 @vercel/kv 인스턴스(토큰 상태 추적용, _tokenHealth.js로 전달만 함).
// fresh: 받아 둔 토큰이 있어도 구글에 다시 묻는다 — 연결이 지금 되는지 확인할 때(아침 브리핑)
export async function getGoogleToken(kv, { fresh = false } = {}) {
  if (!fresh && _gToken && Date.now() < _gExpiry - 60_000) return _gToken;
  try {
    const { token, expiry } = await fetchGoogleToken(
      process.env.GOOGLE_CALENDAR_REFRESH_TOKEN ?? process.env.GOOGLE_REFRESH_TOKEN
    );
    _gToken = token; _gExpiry = expiry;
    await reportTokenSuccess(kv, "google_calendar", "Google Calendar 토큰");
    return _gToken;
  } catch (e) {
    await reportTokenFailure(kv, "google_calendar", "Google Calendar 토큰 발급", e, { runbook: RUNBOOK.googleToken });
    throw e;
  }
}

// Gmail Watch 전용 (nam5821 — GOOGLE_REFRESH_TOKEN)
export async function getGmailToken(kv, { fresh = false } = {}) {
  if (!fresh && _gmailToken && Date.now() < _gmailExpiry - 60_000) return _gmailToken;
  try {
    const { token, expiry } = await fetchGoogleToken(
      process.env.GOOGLE_REFRESH_TOKEN ?? process.env.GOOGLE_CALENDAR_REFRESH_TOKEN
    );
    _gmailToken = token; _gmailExpiry = expiry;
    await reportTokenSuccess(kv, "google_gmail", "Gmail 토큰");
    return _gmailToken;
  } catch (e) {
    await reportTokenFailure(kv, "google_gmail", "Gmail 토큰 발급", e, { runbook: RUNBOOK.googleToken });
    throw e;
  }
}

/**
 * 블로커 이벤트 생성. 반환값: Google Calendar event.id
 * startHour + durationHours 시간 동안 opaque 이벤트를 삽입해 예약 슬롯 차단.
 */
export async function createBlockerEvent(calendarId, date, startHour, durationHours, propertyId, googleToken) {
  const pad = (n) => String(n).padStart(2, "0");
  const totalMin = Math.round(durationHours * 60);
  const endH = Math.floor((startHour * 60 + totalMin) / 60);
  const endM = (startHour * 60 + totalMin) % 60;
  // goo.createdByAvailId: bnb.paju@gmail.com 계정의 appointment calendar ID.
  // 이 속성이 있어야 Google Appointment Schedule에서 "이미 예약됨"으로 표시됨.
  const AVAIL_ID = "6l42efisiehi77mscb5qoh295f";
  const body = {
    summary: "청소 예약 차단",
    start: { dateTime: `${date}T${pad(startHour)}:00:00+09:00` },
    end:   { dateTime: `${date}T${pad(endH)}:${pad(endM)}:00+09:00` },
    transparency: "opaque",
    visibility: "private",
    extendedProperties: {
      private: { propos: "blocker", property_id: propertyId },
      shared: { "goo.createdByAvailId": AVAIL_ID, "goo.createdBySet": "default_cita" },
    },
  };
  const r = await fetch(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${googleToken}` },
      body: JSON.stringify(body),
    }
  );
  if (!r.ok) {
    // 구글 응답 본문은 통째로 싣지 않는다 — 정해진 칸만(7.4). 이 문장은 서버 로그에만 간다
    const body = await r.json().catch(() => null);
    throw new Error(`Blocker 생성 실패 (${date}): ${r.status} ${googleApiReason(body)}`);
  }
  const evt = await r.json();
  return evt.id;
}

/**
 * 블로커 이벤트 삭제.
 * 404 / 410: 이미 삭제됨 → 정상 처리 (멱등성).
 */
export async function deleteBlockerEvent(calendarId, eventId, googleToken) {
  const r = await fetch(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${googleToken}` } }
  );
  if (!r.ok && r.status !== 404 && r.status !== 410) {
    throw new Error(`Blocker 삭제 실패 (${eventId}): ${r.status}`);
  }
}

/**
 * 그날 청소 칸을 연다(블로커 삭제) — 새 청소 일정이 생기는 곳(예약 가져오기·관리자 일괄 등록), 청소가 있는데 막힌 날을 여는 매일 요청
 * 작업, 첫 요청을 보내는 곳(매일 요청 작업·수동 발송)이 같이 쓴다(청소가 있는 날은 열려 있다, DEC-26).
 * 구글 캘린더에서 실제로 지워졌을 때만 기록도 지운다: 구글 연결이 실패하면 기록이 남아 다음 요청 작업이 다시 연다.
 * (예전엔 기록을 먼저 지워, 구글 실패 시 칸은 막힌 채 아무도 다시 열지 않았다 — 담당자가 그날을 예약할 수 없음, 2026-11-12)
 * 숙소에 구글 캘린더가 설정돼 있지 않으면 열 칸이 없으므로 기록만 지운다. 구글에 없는 칸(404/410)은 이미 열린 것으로 본다.
 *
 * @param {{ query: Function }} db
 * @param {{ propertyId: string, date: string, kv: object }} options  date = 한국 날짜 'YYYY-MM-DD'
 * @returns {Promise<boolean>} 이번에 막힌 기록을 지웠으면 true(막힌 기록이 없었으면 false)
 */
export async function openCleaningSlot(db, { propertyId, date, kv }) {
  const { rows: [blocker] } = await db.query(
    `SELECT event_id FROM property_calendar_blockers WHERE property_id=$1 AND block_date=$2`, [propertyId, date]);
  if (!blocker) return false;
  const { rows: [cfg] } = await db.query(
    `SELECT google_calendar_id FROM property_cleaning_config WHERE property_id=$1`, [propertyId]);
  if (cfg?.google_calendar_id) {
    const token = await getGoogleToken(kv);
    await deleteBlockerEvent(cfg.google_calendar_id, blocker.event_id, token);
  }
  await db.query(
    `DELETE FROM property_calendar_blockers WHERE property_id=$1 AND block_date=$2 AND event_id=$3`,
    [propertyId, date, blocker.event_id]);
  return true;
}

/**
 * 캘린더 알림(담당자 예약 → 자동 배정) 구독의 만료 시각을 남긴다 — 수동 등록과 6일마다 아침 자동 갱신이 같이 쓴다.
 * 청소 관리 › 절차 점검이 이 기록으로 "자동 배정이 살아 있는지"를 본다. 만료 뒤에도 2주 동안 남겨 "만료됨"이 보이게 한다
 * (예전엔 만료 1시간 뒤 기록이 사라져 끊긴 구독이 "기록 없음"으로만 보였다).
 */
export async function saveCalendarWatchExpiration(kv, calendarId, expiration) {
  const expiresAt = Number(expiration);
  if (!expiration || !Number.isFinite(expiresAt)) {
    if (expiration) console.error(`[calendar-watch] 만료 시각 형식이 이상해 기록하지 못함 (${calendarId})`);
    return;
  }
  const ttlSec = Math.max(60, Math.floor((expiresAt - Date.now()) / 1000) + 14 * 86_400);
  await kv.set(`calendar_watch_expiration:${calendarId}`, expiration, { ex: ttlSec }).catch(() => {});
}

/**
 * 청소가 있는 날 = 칸(블로커)을 열어 두는 날(DEC-26, 2026-11-29) — 취소되지 않은 청소 일정이 있는 날. 막는 건 청소가 없는 날뿐이다.
 * 배정은 담당자가 예약 캘린더에서 직접 하고 요청은 알림일 뿐이라, 요청 날(청소 2주 전)을 기다리지 않고 처음부터 연다
 * (예전 DEC-07 은 요청 날 열어, 12월을 앞두고 요청 전인 퇴실 날이 막혀 보였다).
 * 단 요청 전인데 퇴실이 없어진 일정(손님 취소·날짜 변경, RF-16)은 청소가 없는 날로 본다 — 새로 열지 않고, 다음 15일 작업이 그 날을 막는다
 * (15일 작업은 매달 다음 달부터 1년 앞까지를 다시 보고 기록 없는 청소 없는 날을 막는다, DEC-27). 15일 작업 범위를 지난 날(이번 달)에서
 * 먼저 열린 칸은 자동으로 다시 막지 않는다 — 운영자가 그 일정을 취소하면 막힌다(RF-16: 운영자에게 Slack). 요청이 이미 나간 날은 운영자가
 * 정리할 때까지 그대로 연다.
 * 칸을 일괄로 막는 곳(15일 월간 작업·수동 일괄 생성)과 막힌 칸을 다시 여는 매일 요청 작업이 이 한 규칙을 쓴다.
 */
function keepOpenJobSql(j) {
  const gone = checkoutGoneSql({ property: j + '.property_id', checkout: j + '.checkout_at', uid: j + '.reservation_uid' });
  return `${j}.status <> 'CANCELLED'
        AND (${j}.status <> 'PENDING' OR NOT (${gone}))`;
}

/**
 * 칸을 막으면 안 되는 날 — 청소가 있는 날(한국 날짜, 위 규칙).
 * @returns {Promise<Set<string>>} 'YYYY-MM-DD' 집합
 */
export async function cleaningDaysToKeepOpen(db, propertyId, dates) {
  const { rows } = await db.query(
    `SELECT DISTINCT to_char(j.checkout_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS day FROM cleaning_jobs j
      WHERE j.property_id=$1
        AND to_char(j.checkout_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') = ANY($2::text[])
        AND ${keepOpenJobSql('j')}`,
    [propertyId, dates]);
  return new Set(rows.map(row => row.day));
}

/**
 * 청소가 있는데 칸이 아직 막힌 앞으로의 날(실제 숙소) — 매일 요청 작업이 연다. 칸 열기가 구글 실패로 남았거나, 칸을 막은 뒤 청소
 * 일정이 생긴 날(예: DEC-26 전에 막힌 날)을 푼다.
 * @returns {Promise<Array<{ property_id: string, day: string }>>}
 */
export async function listBlockedCleaningDays(db) {
  const { rows } = await db.query(
    `SELECT DISTINCT j.property_id, b.block_date::text AS day FROM cleaning_jobs j
       JOIN property_calendar_blockers b
         ON b.property_id = j.property_id AND b.block_date = (j.checkout_at AT TIME ZONE 'Asia/Seoul')::date
      WHERE j.data_origin = 'REAL' AND j.checkout_at > NOW()
        AND ${keepOpenJobSql('j')}
      ORDER BY j.property_id, day`);
  return rows;
}

/**
 * 다음 달 날짜 전체를 "YYYY-MM-DD" 문자열 배열로 반환.
 * now는 테스트 주입용 (기본값: 현재 시각).
 */
export function getNextMonthDates(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 3_600_000);
  const curYear = kst.getUTCFullYear();
  const curMonthIdx = kst.getUTCMonth(); // 0-11
  const nmIdx = (curMonthIdx + 1) % 12;  // 0-11
  const nmYear = curMonthIdx === 11 ? curYear + 1 : curYear;
  const nmNum = nmIdx + 1;               // 1-12
  const days = new Date(Date.UTC(nmYear, nmIdx + 1, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, "0");
  return Array.from({ length: days }, (_, i) => `${nmYear}-${pad(nmNum)}-${pad(i + 1)}`);
}

// 매월 15일 작업이 칸(블로커)을 막는 범위 — 다음 달부터 12개월(DEC-27). 예: 12/15 → 다음 해 1월~12월. 값은 화면과 공용 규칙 파일에 있다
export { BLOCK_AHEAD_MONTHS };

/**
 * 15일 칸 막기의 시간 한도 — 아침 정기 작업 시작부터 잰다(앞 단계가 쓴 시간 포함). 처음 연결한 숙소는 1년 치(약 365개)를 만들어야 해
 * 한 번에 다 못 끝낼 수 있다 — 가까운 날부터 막고, 남은 먼 날은 다음 달 15일 작업이 이어서 막는다(뒤의 요청 보내기·막힌 청소 날 열기가
 * 플랫폼 제한 시간에 잘리지 않게). 평소엔 15일마다 새 달 하나(숙소당 ~31칸)라 한도 안에서 끝난다
 */
export const MONTHLY_BLOCK_BUDGET_MS = 40_000;

/**
 * 15일 작업이 막을 날짜 — 다음 달 1일부터 months 개월 뒤 달의 말일까지 "YYYY-MM-DD" 배열(한국 날짜).
 * now는 테스트 주입용 (기본값: 현재 시각).
 */
export function getBlockAheadDates(now = new Date(), months = BLOCK_AHEAD_MONTHS) {
  const kst = new Date(now.getTime() + 9 * 3_600_000);
  const pad = (n) => String(n).padStart(2, "0");
  const dates = [];
  for (let i = 1; i <= months; i++) {
    const first = new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth() + i, 1));
    const year = first.getUTCFullYear(), monthIdx = first.getUTCMonth();
    const days = new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
    for (let d = 1; d <= days; d++) dates.push(`${year}-${pad(monthIdx + 1)}-${pad(d)}`);
  }
  return dates;
}

// ── iCal 파싱 ─────────────────────────────────────────────

function parseIcalCheckouts(icalText, datePredicate) {
  const results = new Map();
  for (const block of icalText.split("BEGIN:VEVENT").slice(1)) {
    const uidM   = block.match(/UID:([^\r\n]+)/);
    const dtendM = block.match(/DTEND(?:;[^:]*)?:(\d{8})/);
    if (!dtendM) continue;
    const raw  = dtendM[1];
    const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    if (!datePredicate(date)) continue;
    const uid = uidM?.[1]?.trim() ?? null;
    const key = uid ?? date;
    if (!results.has(key)) results.set(key, { date, uid });
  }
  return [...results.values()];
}

/**
 * Airbnb iCal → 특정 달 체크아웃 날짜 추출.
 * targetYM: "YYYY-MM" (월간 배치용).
 */
export function parseCheckoutsFromIcal(icalText, targetYM) {
  return parseIcalCheckouts(icalText, (d) => d.startsWith(targetYM));
}

/**
 * Airbnb iCal → 오늘 이후 모든 체크아웃 날짜 추출.
 * Gmail 웹훅 즉시 재폴링용 (월 필터 없음).
 */
export function parseAllFutureCheckouts(icalText, nowMs = Date.now()) {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  return parseIcalCheckouts(icalText, (d) => d >= today);
}
