/**
 * /api/cleaning/* — 청소 전체 API (관리 + 웹훅 + 단축링크)
 */

import { console } from "../../server/observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { Pool } from "pg";
import { pgConnectionString } from "../../server/db/pgConnectionString.js"; // sslmode 를 verify-full 로(DEC-38)
import { kv } from "@vercel/kv";
import {
  advanceJob,
  getVipFollowupJobs,
  recoverInitialDeliveries,
  getPropertyConfig,
  calcCleaningTimes,
  planJobDispatch,
  toKstDateKey,
  sendCompletionSmsToRest,
  postSlack,
} from "../../server/cleaning/_dispatch.js";
import {
  getGoogleToken,
  getGmailToken,
  createBlockerEvent,
  deleteBlockerEvent,
  getNextMonthDates,
  openCleaningSlot,
  cleaningDaysToKeepOpen,
  saveCalendarWatchExpiration,
  googleApiReason,
} from "../../server/cleaning/_calendar.js";
import { canReachInitially, notify } from "../../server/cleaning/_notify.js";
import { pushTag } from "../../server/cleaning/_pushTag.js";
import { cleanerLabel } from "../../server/cleaning/_cleanerLabel.js";
import { RUNBOOK } from "../../server/cleaning/_runbook.js";
import { APP_REQUEST_SQL, CAN_DECLINE_REQUEST_SQL } from "../../server/cleaning/_workerRequests.js";
import { syncAllPropertiesIcal } from "../../server/cleaning/_icalSync.js";
import { describeSlotChange, moveFutureJobsToSlot, sameDayJobAtOtherTime } from "../../server/cleaning/_slotChange.js";
import { assignFromCalendarEvents } from "../../server/cleaning/_calendarAssign.js";
import { isCheckoutCancelled, jobCheckoutGoneColumn, postAssignmentSlack } from "../../server/cleaning/_reservationSync.js";
import { handleGmailNotification, isHistoryId, rememberGmailStart } from "../../server/cleaning/_gmailHistory.js";
import { markRenewed, reportTokenSuccess } from "../../server/cleaning/_tokenHealth.js";
import { calendarWatchLabel, calendarWatchName, listWatchedCalendars } from "../../server/cleaning/_calendarWatch.js";
import { canCancelCleaningJob } from "../../src/domain/cleaningCancelDomain.js";
import { ASSIGNED_STATUSES } from "../../src/domain/cleaningStatsDomain.js";
import { periodToRemainingRange } from "../../src/domain/periodDomain.js";
import { validatePropertyName } from "../../src/domain/propertyIdentityDomain.js";
import { renamePropertyId, PropertyRenameError } from "../../src/infrastructure/propertyRenameRepository.js";
import { attendeeEmailsForCleaner, matchCleanerAttendee, calendarCleaningTimes } from "../../src/domain/calendarAssignmentDomain.js";
import { getDemoCleaningStats, getDemoPropertyConfigs } from "../../src/application/demoReportingService.js";
import { DATA_PROFILE, resolveServerDataProfile } from "../../src/config/dataProfile.js";
import { getAnomalyPolicySettings, saveAnomalyPolicySettings } from "../../server/anomalyPolicySettings.js";
import { extractAirbnbGuestComplaint } from "../../src/domain/guestComplaintEmailDomain.js";
import { recordGuestComplaintEmail } from "../../server/guestComplaintAnomalies.js";

import { requireAdminSession, requireScope } from "../../server/auth/operatorAuth.js";
import { createOperator, listOperators, updateOperator } from "../../server/auth/operatorAdmin.js";
import { canAccessProperty, isAdminScope, scopeQueryIds } from "../../server/auth/operatorAccounts.js";
import { secretMatches } from "../../server/auth/secretMatch.js";
import { internalErrorMessage, logHandledError, markRetryRequest, sendInternalError, withErrorBoundary } from "../../server/observability/httpBoundary.js";
import { DependencyError } from "../../src/domain/appError.js";

// 구글 토큰 발급 실패 — 응답에는 운영자가 할 일만, 구글이 준 사유는 서버 로그와 토큰 상태 Slack(_tokenHealth)에만
const GOOGLE_AUTH_FAILED = Object.freeze({ code: "GOOGLE_AUTH_FAILED", publicMessage: "구글 연결에 실패했어요 — 구글 연결 상태를 확인해 주세요" });
/** 구글이 Watch 등록을 받아 주지 않았을 때(RF-62) — 화면에는 고정 문장 + 요청 번호, 구글 응답은 정해진 칸만 서버 로그에 */
function googleRejection(what, status, body) {
  return new DependencyError("UPSTREAM_BAD_RESPONSE", undefined, {
    status: 502, publicMessage: "구글에서 등록하지 못했어요", cause: new Error(`${what} ${status}: ${googleApiReason(body)}`),
  });
}
let db = new Pool({ connectionString: pgConnectionString() });
/** 테스트 전용: 핸들러를 가짜 DB 로 실행해 숙소 범위 제한을 검증한다 */
export function _setDbForTest(fake) { db = fake; }

const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
const GMAIL_API    = "https://gmail.googleapis.com/gmail/v1";
// 담당자 번호(cleaners.id UUID) 형식 — DB 형식 오류(22P02) 대신 "없는 담당자"로 답하려고 미리 본다
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE_URL     =
  process.env.PROPOS_BASE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : null) ||
  "https://www.proposonline.com";

function parseSlug(req) {
  const raw = req.query?.slug;
  if (raw) return Array.isArray(raw) ? raw : [raw];
  // URL 파싱 폴백 (Vercel 런타임에서 query slug 미주입 시)
  const path = (req.url || "").split("?")[0];
  const parts = path.split("/").filter(Boolean);
  const idx = parts.indexOf("cleaning");
  return idx >= 0 ? parts.slice(idx + 1) : [];
}
function sendJson(res, status, body) { res.status(status).json(body); }
function normalizePhone(raw) {
  const digits = raw.replace(/\D/g, "").replace(/^82/, "0");
  const m = digits.match(/^(\d{3})(\d{4})(\d{4})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : raw;
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return {}; }
}
function htmlPage(title, body) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f5f5f5}.box{background:#fff;border-radius:12px;padding:40px 32px;max-width:360px;text-align:center;box-shadow:0 2px 16px rgba(0,0,0,.1)}h2{margin:0 0 12px;font-size:1.2rem;color:#111}p{margin:0;color:#555;font-size:.95rem;line-height:1.6}</style></head><body><div class="box"><h2>${title}</h2><p>${body}</p></div></body></html>`;
}

async function listCleaners(res, scope) {
  const order = `ORDER BY CASE tier WHEN 'VIP_1' THEN 1 WHEN 'VIP_2' THEN 2 WHEN 'VIP_3' THEN 3 ELSE 4 END, name`;
  if (isAdminScope(scope)) {
    const { rows } = await db.query(`SELECT * FROM cleaners ${order}`);
    return sendJson(res, 200, rows);
  }
  // D-034: 운영자에게는 "내 숙소 일정에 배정되었거나 알림이 나간" 담당자만, 연락처 중심으로(푸시 토큰·이메일·관리자 메모 제외)
  const { rows } = await db.query(
    `SELECT id, name, phone, tier, active FROM cleaners
      WHERE id IN (
        SELECT assigned_cleaner_id FROM cleaning_jobs WHERE property_id = ANY($1::text[]) AND assigned_cleaner_id IS NOT NULL
        UNION
        SELECT n.cleaner_id FROM cleaning_notifs n JOIN cleaning_jobs j ON j.id = n.job_id WHERE j.property_id = ANY($1::text[])
      ) ${order}`,
    [scopeQueryIds(scope)]
  );
  return sendJson(res, 200, rows);
}

async function resolveCalendarCleaner(evt) {
  const organizerEmail = evt.organizer?.email ?? "bnb.paju@gmail.com";
  const candidateEmails = attendeeEmailsForCleaner(evt.attendees, organizerEmail);
  if (!candidateEmails.length) return { attendeeEmail: null, cleaner: null };
  const { rows: cleaners } = await db.query(
    `SELECT * FROM cleaners WHERE lower(trim(email)) = ANY($1::text[])`,
    [candidateEmails],
  );
  const matched = matchCleanerAttendee(evt.attendees, cleaners, organizerEmail);
  return {
    attendeeEmail: matched?.email ?? candidateEmails[0],
    cleaner: matched?.cleaner ?? null,
  };
}

async function createCleaner(req, res) {
  const b = await readBody(req);
  const { name, phone, email, tier, notes } = b;
  if (!name || !phone || !email || !tier) return sendJson(res, 400, { error: "name, phone, email, tier 필수" });
  const validTiers = ["VIP_1", "VIP_2", "VIP_3", "BULK"];
  if (!validTiers.includes(tier)) return sendJson(res, 400, { error: `tier는 ${validTiers.join("/")} 중 하나` });
  const normPhone = normalizePhone(phone);
  const normEmail = email.toLowerCase().trim();
  try {
    const { rows } = await db.query(
      `INSERT INTO cleaners (name, phone, email, tier, notes) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [name, normPhone, normEmail, tier, notes ?? null]
    );
    return sendJson(res, 201, rows[0]);
  } catch (e) {
    if (e.code !== "23505") throw e;
    // 비활성 레코드와 충돌 → 재활성화 후 반환
    const { rows: existing } = await db.query(
      `SELECT id, active FROM cleaners WHERE phone=$1 OR email=$2 LIMIT 1`,
      [normPhone, normEmail]
    );
    if (existing.length && !existing[0].active) {
      // ACT-11 ①(사용자 결정, 2026-11-26): 삭제 후 다시 추가하면 저장된 앱 연결도 비운다 — 자동 복구가 안 될 때(옛 휴대폰 토큰이
      // 살아 있어 보이는 등) 관리자가 쓰는 초기화 방법. 담당자가 앱을 다시 열어 같은 번호·이메일로 연결하면 새 휴대폰이 붙는다
      const { rows: reactivated } = await db.query(
        `UPDATE cleaners SET name=$1,phone=$2,email=$3,tier=$4,notes=$5,active=true,
           fcm_token=NULL, fcm_status='uninstalled', fcm_token_at=NULL, app_installed_at=NULL
         WHERE id=$6 RETURNING *`,
        [name, normPhone, normEmail, tier, notes ?? null, existing[0].id]
      );
      return sendJson(res, 200, reactivated[0]);
    }
    return sendJson(res, 409, { error: "전화번호 또는 이메일이 이미 활성 청소자와 중복됩니다" });
  }
}

async function updateCleaner(req, res, id) {
  const b = await readBody(req);
  const fields = [], vals = [];
  let i = 1;
  for (const k of ["name", "email", "tier", "notes", "active"]) {
    if (k in b) { fields.push(`${k}=$${i++}`); vals.push(k === "email" ? b[k].toLowerCase().trim() : b[k]); }
  }
  if ("phone" in b) { fields.push(`phone=$${i++}`); vals.push(normalizePhone(b.phone)); }
  if (!fields.length) return sendJson(res, 400, { error: "수정할 필드 없음" });
  vals.push(id);
  const { rows } = await db.query(`UPDATE cleaners SET ${fields.join(",")} WHERE id=$${i} RETURNING *`, vals);
  if (!rows.length) return sendJson(res, 404, { error: "청소자 없음" });
  return sendJson(res, 200, rows[0]);
}

async function deleteCleaner(res, id) {
  const { rows } = await db.query(`UPDATE cleaners SET active=false WHERE id=$1 RETURNING id`, [id]);
  if (!rows.length) return sendJson(res, 404, { error: "청소자 없음" });
  return sendJson(res, 200, { ok: true });
}

async function listProperties(res, scope, req) {
  const restrict = !isAdminScope(scope);
  // ?view=names: 계정 관리 화면의 체크박스처럼 이름만 필요할 때 — 예약·캘린더 주소를 싣지 않는 가벼운 목록
  if (req?.query?.view === "names") {
    const { rows } = await db.query(
      `SELECT property_id, name, data_origin FROM property_cleaning_config ${restrict ? "WHERE property_id = ANY($1::text[])" : ""} ORDER BY name`,
      restrict ? [scopeQueryIds(scope)] : []
    );
    return sendJson(res, 200, rows);
  }
  const { rows } = await db.query(`
    SELECT p.*,
           (p.ical_url IS NOT NULL AND p.ical_url <> '') AS ical_configured, -- 운영자에겐 주소 대신 설정 여부만 알려준다
           COALESCE((
             SELECT json_agg(json_build_object(
               'uid', r.reservation_uid,
               'guestName', r.guest_name,
               'platform', r.platform,
               'checkIn', r.check_in,
               'checkOut', r.check_out,
               'status', r.status,
               'dataOrigin', r.data_origin,
               'cleaningStatus', j.status,
               'cleanerName', c.name,
               'cleaningAt', j.cleaning_start_at,
               'cleaningEnd', j.cleaning_end_at
             ) ORDER BY r.check_in)
             FROM property_reservations r
             LEFT JOIN LATERAL (
               -- reservation_uid가 아니라 체크아웃 "한국 날짜"로 매칭한다(캘린더 배정·예약 동기화·
               -- iCal 동기화와 같은 규칙) — Airbnb iCal이 같은 예약을 다른 uid로 다시 내보내
               -- property_reservations에 중복 행이 생겨도(실사용 중 발견, 2026-10-30) 실제로는 하나뿐인
               -- cleaning_jobs를 양쪽 다 찾는다. RF-33: 숙소 체크아웃 시각을 바꾸면 예약 퇴실과 기존 일정의
               -- 시각이 달라져 UTC 날짜가 갈릴 수 있으므로 UTC 가 아니라 한국 날짜로 비교한다.
               SELECT * FROM cleaning_jobs cj
                WHERE cj.property_id = r.property_id
                  AND to_char(cj.checkout_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD')
                    = to_char(r.check_out AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD')
                ORDER BY cj.updated_at DESC
                LIMIT 1
             ) j ON true
             LEFT JOIN cleaners c ON c.id = j.assigned_cleaner_id
            WHERE r.property_id = p.property_id
           ), '[]'::json) AS reservations
      FROM property_cleaning_config p
     ${restrict ? "WHERE p.property_id = ANY($1::text[])" : ""}
     ORDER BY p.name
  `, restrict ? [scopeQueryIds(scope)] : []);
  // D-034: 운영자에게는 숙소 설정값(호스트 전화·캘린더 주소·구글 캘린더)을 내려주지 않는다 — 관리자만 수정·열람
  const visible = restrict
    ? rows.map(({ host_phone, ical_url, google_calendar_id, google_calendar_booking_url, ...safe }) => safe)
    : rows;
  return sendJson(res, 200, visible);
}

async function upsertProperty(req, res) {
  const b = await readBody(req);
  const { property_id, name, previous_property_id, dry_run, checkout_hour, cleaning_duration_hours, google_calendar_id, google_calendar_booking_url, host_phone, ical_url } = b;
  if (!property_id || !name) return sendJson(res, 400, { error: "property_id, name 필수" });
  // 이미 이 이름으로 저장된 숙소는 HA 템플릿 금지 문자 규칙을 적용하지 않는다(규칙이 생기기 전 숙소의 다른 설정 저장까지 막지 않도록).
  // 새로 만들거나 이름을 바꿀 때(저장된 이름과 다를 때)만 적용된다.
  const { rows: [savedRow] } = await db.query(`SELECT name, checkout_hour, cleaning_duration_hours FROM property_cleaning_config WHERE property_id = $1`, [property_id]);
  const nameCheck = validatePropertyName(name, { unchangedFrom: savedRow?.name });
  if (!nameCheck.ok) return sendJson(res, 400, { error: nameCheck.reason });

  // 식별자 = 이름 (D-016): 같은 이름을 다른 property_id 가 쓰면 중복 등록 — 이전 트랜잭션 전에 검사
  const selfIds = [property_id, previous_property_id].filter(Boolean);
  const { rows: dup } = await db.query(
    `SELECT property_id FROM property_cleaning_config WHERE name = $1 AND property_id <> ALL($2::text[]) LIMIT 1`,
    [name, selfIds]
  );
  if (dup.length) return sendJson(res, 409, { error: `이미 같은 이름의 숙소가 있어요 (${dup[0].property_id})`, code: "NAME_TAKEN" });

  // 이름을 바꾸며 저장할 때 청소 시간대 비교용으로 바꾸기 전 이름의 값을 읽어 둔다(DEC-28)
  let previousSlot = null;
  if (!savedRow && previous_property_id && previous_property_id !== property_id && dry_run !== true) {
    ({ rows: [previousSlot] } = await db.query(
      `SELECT checkout_hour, cleaning_duration_hours FROM property_cleaning_config WHERE property_id = $1`, [previous_property_id]));
  }

  // 이름이 바뀌었거나 레거시 id(prop_…)면 이력을 새 이름으로 함께 이전 (전체 트랜잭션, 재실행 안전)
  let migration = null;
  if (previous_property_id && previous_property_id !== property_id) {
    try {
      migration = await renamePropertyId(db, previous_property_id, property_id, { dryRun: dry_run === true });
    } catch (err) {
      if (err instanceof PropertyRenameError) {
        return sendJson(res, err.status, { error: err.message, code: err.code });
      }
      throw err;
    }
    if (dry_run === true) return sendJson(res, 200, migration);
  } else if (dry_run === true) {
    return sendJson(res, 400, { error: "dry_run 은 previous_property_id 와 함께 사용해요" });
  }

  let rows;
  try {
    ({ rows } = await db.query(
    `INSERT INTO property_cleaning_config (property_id,name,checkout_hour,cleaning_duration_hours,google_calendar_id,google_calendar_booking_url,host_phone,ical_url,source_system,source_updated_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE((SELECT source_system FROM property_cleaning_config WHERE property_id=$1),'MANUAL'),NOW(),NOW())
     ON CONFLICT (property_id) DO UPDATE SET
         name=COALESCE($2,property_cleaning_config.name),
         checkout_hour=COALESCE($3,property_cleaning_config.checkout_hour),
         cleaning_duration_hours=COALESCE($4,property_cleaning_config.cleaning_duration_hours),
         google_calendar_id=COALESCE($5,property_cleaning_config.google_calendar_id),
         google_calendar_booking_url=COALESCE($6,property_cleaning_config.google_calendar_booking_url),
         host_phone=COALESCE($7,property_cleaning_config.host_phone),
       ical_url=COALESCE($8,property_cleaning_config.ical_url),
       source_updated_at=NOW(),
       updated_at=NOW()
       RETURNING *`,
      [property_id, name ?? null, checkout_hour ?? null, cleaning_duration_hours ?? null, google_calendar_id ?? null, google_calendar_booking_url ?? null, host_phone ?? null, ical_url ?? null]
    ));
  } catch (err) {
    // 위 SELECT 중복 검사는 check-then-act라 동시 요청이 그 틈을 비집고 들어올 수 있다 —
    // DB의 UNIQUE(name) 제약(마지막 방어선)이 그 경쟁 상태를 막아주면 여기서 받는다.
    // RF-34: 제약 이름은 `_name_unique`(운영 DB·지금 스키마 파일). 2026-11-19 이전 스키마 파일로 만든 DB는
    // Postgres 기본 이름 `_name_key`라 그것도 같은 이름 중복으로 받는다.
    if (err.code === "23505" && ["property_cleaning_config_name_unique", "property_cleaning_config_name_key"].includes(err.constraint)) {
      return sendJson(res, 409, { error: `이미 같은 이름의 숙소가 있어요`, code: "NAME_TAKEN" });
    }
    throw err;
  }
  // 이름을 바꾸며 저장하면 새 이름의 저장된 행이 없다 — 바꾸기 전 이름의 값과 비교한다
  const slotBefore = savedRow ?? previousSlot;
  const slotChange = await followSlotChange(slotBefore, rows[0]);
  const body = migration && !migration.alreadyMigrated ? { ...rows[0], migrated: migration.moved } : rows[0];
  return sendJson(res, 200, slotChange ? { ...body, slot_change: slotChange } : body);
}

// 체크아웃 시각·청소 시간이 바뀌었으면 앞으로의 청소 일정을 새 시간에 맞추고 운영자에게 알린다(DEC-28) — 요청 전 일정은 옮기고, 요청·배정된
// 일정은 그대로 두고 목록을 Slack 으로. 설정 저장은 이미 끝났으므로 실패해도 저장을 되돌리지 않고 알린다(같은 날 일정이 새로 생기지는 않는다 —
// 일정을 만드는 곳이 그날 다른 시각의 일정이 있으면 만들지 않는다). 새 숙소(저장된 값 없음)는 옮길 일정이 없다
async function followSlotChange(before, after) {
  if (!before || !after) return null;
  const changed = Number(before.checkout_hour) !== Number(after.checkout_hour)
    || Number(before.cleaning_duration_hours) !== Number(after.cleaning_duration_hours);
  if (!changed) return null;
  const slot = { checkoutHour: Number(after.checkout_hour), durationHours: Number(after.cleaning_duration_hours) };
  const name = after.name ?? after.property_id;
  const real = (after.data_origin ?? "REAL") === "REAL"; // 가상 숙소는 운영자 Slack 을 보내지 않는다
  let result;
  try {
    result = await moveFutureJobsToSlot(db, { propertyId: after.property_id, ...slot });
  } catch (e) {
    console.error(`[properties] 청소 일정 시간 맞추기 실패 (${after.property_id}):`, e.code ?? e.message);
    if (real) {
      await postSlack(`[PROPOS] ⚠️ ${name} 청소 시간대를 바꿨지만 앞으로의 청소 일정을 새 시간으로 옮기지 못했어요 — 일정은 옛 시간 그대로예요(같은 날 일정이 새로 생기지는 않아요). 청소 일정 화면에서 확인해 주세요`,
        { runbook: RUNBOOK.slotChangeFailed })
        .catch(err => console.error("[properties] Slack 실패:", err.message));
    }
    return { error: true };
  }
  if (real) await postSlack(describeSlotChange(name, result, slot)).catch(err => console.error("[properties] Slack 실패:", err.message));
  return { moved: result.moved, kept: result.kept.length, ...(result.failed ? { failed: result.failed } : {}) };
}

async function handleAnomalyPolicy(req, res) {
  const body = req.method === "POST" ? await readBody(req) : null;
  const propertyId = req.method === "GET" ? req.query?.property_id : body?.property_id;
  if (typeof propertyId !== "string" || !propertyId.trim()) {
    return sendJson(res, 400, { error: "property_id 필수" });
  }
  try {
    if (req.method === "GET") {
      return sendJson(res, 200, await getAnomalyPolicySettings(db, { propertyId }));
    }
    if (req.method === "POST") {
      return sendJson(res, 200, await saveAnomalyPolicySettings(db, {
        propertyId,
        masterValues: body.master_values,
        propertyValues: body.property_values,
      }));
    }
    return sendJson(res, 405, { error: "Method Not Allowed" });
  } catch (error) {
    if (error.status === 404) return sendJson(res, 404, { error: error.message });
    // 입력 검증 오류는 저장 전에 발생한다. PostgreSQL 오류는 운영 원인을 숨기지 않고 바깥 공통 처리로 보낸다.
    if (!error.code) return sendJson(res, 400, { error: error.message });
    throw error;
  }
}

async function runFollowupChecks() {
  await recoverInitialDeliveries(db);
  // VIP 1시간 창 만료 → 다음 단계로
  const { rows: vipJobs } = await getVipFollowupJobs(db);
  for (const job of vipJobs) {
    await advanceJob(db, job).catch(e => console.error("[followup] VIP advance 실패:", e.message));
  }

  // BULK 3시간 경과 → ESCALATED + Slack
  const { rows: bulkJobs } = await db.query(
    `SELECT j.id, j.property_id, j.cleaning_start_at, j.checkout_at, j.reservation_uid FROM cleaning_jobs j
     JOIN LATERAL (
       SELECT MIN(sent_at) AS first_sent FROM cleaning_notifs WHERE job_id=j.id
     ) n ON true
     WHERE j.status IN ('NOTIFYING_BULK','BULK_REMINDED')
       AND j.data_origin = 'REAL'
       AND n.first_sent < NOW() - INTERVAL '3 hours'`
  );
  for (const job of bulkJobs) {
    // RF-16: 그날 퇴실이 없어졌으면 "배정 실패 — 수동 처리"로 넘기지 않는다(크론·거절 링크와 같은 규칙). 운영자 알림은 동기화가 보낸다
    if (await isCheckoutCancelled(db, job)) continue;
    const { rows } = await db.query(
      `UPDATE cleaning_jobs SET status='ESCALATED', updated_at=NOW()
       WHERE id=$1 AND status IN ('NOTIFYING_BULK','BULK_REMINDED') RETURNING id`,
      [job.id]
    );
    if (!rows.length) continue;
    const cfg = await getPropertyConfig(db, job.property_id).catch(() => null);
    const date = toKstDateKey(job.cleaning_start_at);
    await postSlack(
      `[PROPOS] 🚨 ${cfg?.name ?? job.property_id} ${date} 청소 배정 실패. 수동 처리 필요.`, { runbook: RUNBOOK.assignFailed }
    ).catch(() => {});
  }
}

async function listJobs(req, res, scope) {
  // jobs 조회 시 타임아웃 체크 편승 실행 (외부 크론 불필요)
  runFollowupChecks().catch(e => console.error("[listJobs] followup:", e.message));

  const status = req.query?.status ?? null;
  const limit  = Math.min(parseInt(req.query?.limit) || 50, 200);
  const vals = [];
  const conds = [];
  if (status) { vals.push(status); conds.push(`j.status=$${vals.length}`); }
  // 숙소 하나·날짜부터(절차 점검) — 여러 숙소·먼 일정이 많아도 그 숙소의 가까운 일정이 200건 제한에 잘리지 않게 서버에서 거른다
  const propertyId = typeof req.query?.property_id === "string" ? req.query.property_id : null;
  if (propertyId) { vals.push(propertyId); conds.push(`j.property_id=$${vals.length}`); }
  const fromDay = typeof req.query?.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : null;
  if (fromDay) { vals.push(fromDay); conds.push(`(j.checkout_at AT TIME ZONE 'Asia/Seoul')::date >= $${vals.length}::date`); }
  // 날짜부터 볼 때는 가까운 순서로 — 일정이 아주 많아도 가까운 일정이 200건 제한에 잘리지 않게(기존 목록은 최근순 그대로)
  const order = fromDay ? "ASC" : "DESC";
  const scoped = scopeQueryIds(scope); // D-034: 관리자=null(전체), 운영자=배정된 숙소만
  if (scoped) { vals.push(scoped); conds.push(`j.property_id = ANY($${vals.length}::text[])`); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  // "퇴실이 없어졌는지" 열은 숙소 하나를 볼 때(절차 점검)만 붙인다 — 전체 목록 폴링마다 예약 하위 질의를 돌리지 않게
  const goneColumn = propertyId ? `, ${jobCheckoutGoneColumn()}` : "";
  const { rows } = await db.query(
    `SELECT j.*, p.name AS property_name, c.name AS cleaner_name${goneColumn}
     FROM cleaning_jobs j
     LEFT JOIN property_cleaning_config p ON p.property_id = j.property_id
     LEFT JOIN cleaners c ON c.id = j.assigned_cleaner_id
     ${where} ORDER BY j.cleaning_start_at ${order} LIMIT ${limit}`,
    vals
  );
  return sendJson(res, 200, rows);
}

async function getJob(res, id, scope) {
  // cleaner_channel: 알림이 닿는지 판단할 값만(전화·토큰은 있는지만) — 응답에는 판단 결과(cleaner_reachable)만 싣는다
  const { rows: [row] } = await db.query(
    `SELECT j.*, p.name AS property_name, c.name AS cleaner_name, ${jobCheckoutGoneColumn()},
       CASE WHEN c.id IS NOT NULL THEN json_build_object('fcm_status', c.fcm_status,
         'fcm_token', COALESCE(c.fcm_token, '') <> '', 'phone', COALESCE(c.phone, '') <> '') END AS cleaner_channel
     FROM cleaning_jobs j
     LEFT JOIN property_cleaning_config p ON p.property_id = j.property_id
     LEFT JOIN cleaners c ON c.id = j.assigned_cleaner_id WHERE j.id=$1`,
    [id]
  );
  if (!row || !canAccessProperty(scope, row.property_id)) return sendJson(res, 404, { error: "일정 없음" });
  const { cleaner_channel: channel, ...job } = row;
  // 배정된 담당자에게 알림(취소 등)이 닿는가 — 청소 요청과 같은 판단(RF-56). 배정 취소 확인 칸이 "알림이 가요"를 사실대로 쓰게(DEC-39)
  job.cleaner_reachable = channel ? canReachInitially(channel) : null;
  // token 은 공개 링크(/d/:token)로 담당자를 대신해 거절할 수 있는 자격증명이라 운영자에게는 내려주지 않는다
  const notifColumns = isAdminScope(scope)
    ? "n.*"
    : "n.id, n.job_id, n.cleaner_id, n.tier, n.sent_at, n.reminded_at, n.response, n.response_at, n.channel";
  // Preserve the legacy public projection; execution snapshots stay server-only.
  const visibleNotifColumns = isAdminScope(scope)
    ? "n.id, n.job_id, n.cleaner_id, n.tier, n.token, n.sent_at, n.reminded_at, n.response, n.response_at, n.channel, n.data_origin"
    : notifColumns;
  const { rows: notifs } = await db.query(
    `SELECT ${notifColumns}, cl.name AS cleaner_name, cl.phone FROM (
       SELECT ${visibleNotifColumns} FROM cleaning_notifs n
     ) n
     JOIN cleaners cl ON cl.id = n.cleaner_id WHERE n.job_id=$1 ORDER BY n.sent_at`,
    [id]
  );
  return sendJson(res, 200, { ...job, notifs });
}

async function syncJobs(req, res) {
  const b = await readBody(req);
  const { property_id, checkouts } = b;
  if (!property_id || !Array.isArray(checkouts) || !checkouts.length)
    return sendJson(res, 400, { error: "property_id와 checkouts[] 필수" });
  const cfg = await getPropertyConfig(db, property_id);
  if (!cfg) return sendJson(res, 404, { error: `숙소 설정 없음: ${property_id}` });
  const now = Date.now();
  let created = 0, skipped = 0;
  for (const { date, uid } of checkouts) {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { skipped++; continue; }
    const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes(date, cfg.checkout_hour, cfg.cleaning_duration_hours);
    // 지난 퇴실은 만들지 않는다(동기화와 같음) — 지난 날짜에 "요청 전" 작업이 남거나 그날 블로커를 지우지 않게
    if (cleaning_start_at.getTime() < now) { skipped++; continue; }
    // 동기화와 같은 규칙으로 첫 요청 시각을 저장한다 — 비워 두면 DB 기본값(지금)이라 먼 퇴실도 다음 크론이 바로 요청한다(RF-12)
    const { source, dispatchAfter } = planJobDispatch(cleaning_start_at, now);
    const checkoutAt = cleaning_start_at.toISOString();
    // 그날 다른 시각의 일정이 이미 있으면(체크아웃 시각을 바꾼 경우) 같은 퇴실이므로 만들지 않는다 — 퇴실 하나에 일정 하나(DEC-28)
    if (await sameDayJobAtOtherTime(db, { propertyId: property_id, checkoutAt, reservationUid: uid ?? null })) { skipped++; continue; }
    const { rowCount } = await db.query(
      `INSERT INTO cleaning_jobs
         (property_id,reservation_uid,checkout_at,cleaning_start_at,cleaning_end_at,source,data_origin,source_ref,dispatch_after)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (property_id,checkout_at) DO NOTHING`,
      [property_id, uid ?? null, checkoutAt, checkoutAt, cleaning_end_at.toISOString(), source, cfg.data_origin ?? "REAL", `api:syncJobs:${uid ?? checkoutAt}`, dispatchAfter.toISOString()]
    );
    if (rowCount > 0) {
      created++;
      // 청소가 있는 날은 열려 있다(DEC-26) — 새 일정의 날 칸을 바로 연다(동기화와 같음). 요청은 따로 청소 2주 전.
      // 가상 숙소는 실제 캘린더 칸을 건드리지 않는다(RF-11)
      if ((cfg.data_origin ?? "REAL") === "REAL") {
        await openCleaningSlot(db, { propertyId: property_id, date, kv }).catch(e =>
          console.error(`[syncJobs] 칸 열기 실패 (${property_id}/${date}):`, e.message));
      }
    } else {
      skipped++;
    }
  }
  return sendJson(res, 200, { ok: true, created, skipped });
}

async function dispatchJob(res, jobId, scope) {
  const { rows: [job] } = await db.query(`SELECT * FROM cleaning_jobs WHERE id=$1`, [jobId]);
  if (!job || !canAccessProperty(scope, job.property_id)) return sendJson(res, 404, { error: "일정 없음" });
  if (job.data_origin === "SIMULATED") {
    return sendJson(res, 409, { error: "시뮬레이션 일정은 외부 배정 발송을 하지 않습니다.", data_origin: "SIMULATED" });
  }
  if (job.status !== "PENDING") return sendJson(res, 409, { error: `PENDING 상태가 아님 (현재: ${job.status})` });
  const result = await advanceJob(db, job, { deleteBlocker: makeBlockerDeleter() });
  if (result?.ok === false) {
    if (result.state === 'SENDING') return sendJson(res, 202, { ok: true, deliveryState: 'SENDING' });
    // RF-16: 운영자 화면은 error 를 그대로 보여 주므로 내부 코드 대신 문장으로(코드는 errorCode 로 따로)
    if (result.errorCode === 'RESERVATION_CANCELLED') {
      return sendJson(res, 409, { ok: false, error: '그날 퇴실 예약이 없어 청소 요청을 보내지 않았어요. 예약을 확인해 주세요.',
        errorCode: result.errorCode, deliveryState: result.state });
    }
    return sendJson(res, 409, { ok: false, error: result.errorCode ?? 'DELIVERY_NOT_ACCEPTED', deliveryState: result.state });
  }
  return sendJson(res, 200, { ok: true });
}

// 수동 발송도 첫 요청과 함께 그날 칸을 연다(매일 요청 작업과 같은 함수)
function makeBlockerDeleter() {
  return async (job) => {
    await openCleaningSlot(db, { propertyId: job.property_id, date: toKstDateKey(job.checkout_at), kv }); // 칸 날짜는 한국 날짜
  };
}

async function handleConfirmRedirect(req, res, propertyId) {
  if (req.method !== "GET") return res.status(405).end();
  const { rows: [cfg] } = await db.query(
    `SELECT google_calendar_booking_url FROM property_cleaning_config WHERE property_id=$1`, [propertyId]
  );
  if (!cfg?.google_calendar_booking_url) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(404).send(htmlPage("링크 오류", "해당 숙소의 예약 캘린더가 설정되지 않았습니다."));
  }
  res.setHeader("Cache-Control", "no-store");
  return res.redirect(302, cfg.google_calendar_booking_url);
}

async function handleDecline(req, res, token) {
  if (req.method !== "GET") return res.status(405).end();
  const isApi = req.query?.format === "api";
  const fromHistory = isApi && req.query?.source === "history";
  if (fromHistory) res.setHeader("Cache-Control", "private, no-store");
  const respond = (status, title, message) => {
    if (isApi) return res.status(status).json({ ok: status < 400, message });
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(status).send(htmlPage(title, message));
  };

  // RF-31: 같은 키가 두 번 오면 값이 배열이 된다 — 문자열이 아니면 잘못된 링크로(이전엔 500)
  const t = typeof token === "string" ? token.toUpperCase() : "";
  if (!t || !/^[A-Z0-9]{6}$/.test(t)) return respond(404, "링크 오류", "유효하지 않은 링크입니다.");
  const { rows: [notif] } = await db.query(
    `SELECT n.id, n.job_id, n.cleaner_id, n.token, n.response,
            j.status AS job_status, j.data_origin, j.property_id, j.cleaning_start_at, j.checkout_at, j.reservation_uid
     FROM cleaning_notifs n JOIN cleaning_jobs j ON j.id=n.job_id WHERE n.token=$1`,
    [t]
  );
  if (!notif) return respond(404, "링크 오류", "링크를 찾을 수 없습니다.");
  if (notif.data_origin === "SIMULATED") return respond(409, "시뮬레이션 일정", "시뮬레이션 일정은 외부 배정 처리를 하지 않습니다.");
  if (fromHistory) {
    // 목록을 열어 둔 동안 다음 단계로 넘어간 요청은 다시 응답할 수 없다.
    const { rows: [current] } = await db.query(`WITH current_request AS (
      SELECT j.id, j.status FROM cleaning_jobs j JOIN cleaning_notifs n ON n.job_id=j.id
      WHERE n.token=$1 AND ${APP_REQUEST_SQL} AND ${CAN_DECLINE_REQUEST_SQL}
      FOR UPDATE OF j
    ) UPDATE cleaning_notifs n SET response='DECLINED',response_at=NOW()
      FROM current_request WHERE n.token=$1 AND n.job_id=current_request.id AND n.response IS NULL
      RETURNING current_request.status`, [t]);
    if (!current) return respond(409, "응답 종료", "현재 응답할 수 없는 요청입니다.");
    notif.job_status = current.status;
  } else {
    if (notif.response) return respond(200, "이미 처리됨", "이미 처리된 링크입니다.");
    if (notif.job_status === "CANCELLED")
      return respond(200, "취소된 일정", "해당 청소 일정은 이미 취소됐습니다. 감사합니다.");
    if (ASSIGNED_STATUSES.has(notif.job_status)) {
      await db.query(`UPDATE cleaning_notifs SET response='DECLINED_AFTER_ASSIGNED',response_at=NOW() WHERE token=$1`, [t]);
      return respond(200, "배정 완료", "이미 배정 완료된 건입니다. 감사합니다.");
    }
    await db.query(`UPDATE cleaning_notifs SET response='DECLINED',response_at=NOW() WHERE token=$1`, [t]);
  }
  if (["NOTIFYING_VIP_1","NOTIFYING_VIP_2","NOTIFYING_VIP_3"].includes(notif.job_status)) {
    const { rows: [job] } = await db.query(`SELECT * FROM cleaning_jobs WHERE id=$1`, [notif.job_id]);
    if (job && (!fromHistory || job.status === notif.job_status)) await advanceJob(db, job);
  } else if (["NOTIFYING_BULK","BULK_REMINDED"].includes(notif.job_status)) {
    const { rows } = await db.query(
      `SELECT COUNT(*) AS total, COUNT(CASE WHEN response='DECLINED' THEN 1 END) AS declined FROM cleaning_notifs WHERE job_id=$1`,
      [notif.job_id]
    );
    const { total, declined } = rows[0];
    // RF-16: 그날 퇴실이 없어졌으면 "배정 실패 — 수동 처리"로 넘기지 않는다(크론의 넘김과 같은 규칙). 운영자 알림은 동기화가 보낸다
    if (parseInt(total) === parseInt(declined) && !(await isCheckoutCancelled(db, notif))) {
      const stillNotifying = fromHistory ? " AND status IN ('NOTIFYING_BULK','BULK_REMINDED')" : "";
      const { rowCount } = await db.query(`UPDATE cleaning_jobs SET status='ESCALATED',updated_at=NOW() WHERE id=$1${stillNotifying}`,
        [notif.job_id]);
      if (!fromHistory || rowCount) {
        const date = toKstDateKey(notif.cleaning_start_at);
        await postSlack(`[PROPOS] 🚨 ${notif.property_id} ${date} 청소 배정 실패 (전원 거절). 수동 처리 필요.`, { runbook: RUNBOOK.assignFailed });
      }
    }
  }
  return respond(200, "거절 처리 완료", "거절 처리됐습니다. 감사합니다.");
}

// ── 청소 배정 통계 ───────────────────────────────────────────────────────────
// 레포트 [예정] 섹션(FutureMatrixPanel)의 청소 배정 4분류·드릴다운에 사용

async function getCleaningStats(req, res, scope) {
  if (req.method !== "GET") return sendJson(res, 405, { error: "Method Not Allowed" });
  const period    = req.query?.period;
  const withItems = req.query?.items === "true";
  // 예정 구간: 미래 기간은 전체, 진행 중 기간(this_week/this_month)은 지금 ~ 기간 끝
  const range     = periodToRemainingRange(period);
  if (!range) return sendJson(res, 400, { error: `지원하지 않는 period: ${period}` });

  // 선택 숙소 필터 — null=전체, 배열=부분 선택
  const rawIds = req.query?.property_ids ?? "";
  // D-034: 요청한 숙소와 허용된 숙소의 교집합 (관리자는 요청 그대로, 요청이 없으면 전체)
  const filterIds = scopeQueryIds(scope, rawIds ? rawIds.split(",").map(s => s.trim()).filter(Boolean) : null);

  // 기본 필터 조건 (날짜 범위 + 선택 숙소)
  let baseWhere = "checkout_at >= $1 AND checkout_at < $2";
  const baseVals = [range.from.toISOString(), range.to.toISOString()];
  if (filterIds) {
    baseWhere += ` AND property_id = ANY($3::text[])`;
    baseVals.push(filterIds);
  }

  const { rows } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE status NOT IN ('CANCELLED'))          AS total,
       COUNT(*) FILTER (WHERE status IN ('ASSIGNED','COMPLETED'))   AS assigned,
       COUNT(*) FILTER (WHERE status IN ('PENDING','NOTIFYING_VIP_1','NOTIFYING_VIP_2','NOTIFYING_VIP_3','NOTIFYING_BULK','BULK_REMINDED')) AS requesting,
       COUNT(*) FILTER (WHERE status = 'ESCALATED')                 AS failed,
       COUNT(*) FILTER (WHERE status = 'CANCELLED')                 AS needs_request
     FROM cleaning_jobs
     WHERE ${baseWhere}`,
    baseVals
  );
  const total        = parseInt(rows[0].total,        10);
  const assigned     = parseInt(rows[0].assigned,     10);
  const requesting   = parseInt(rows[0].requesting,   10);
  const failed       = parseInt(rows[0].failed,       10);
  const needsRequest = parseInt(rows[0].needs_request, 10);

  if (!withItems) {
    return sendJson(res, 200, { total, assigned, requesting, failed, needsRequest, unassigned: total - assigned, dataProfile: resolveServerDataProfile(process.env) });
  }

  // items=true: 드릴다운용 개별 잡 목록 포함
  let itemWhere = "j.checkout_at >= $1 AND j.checkout_at < $2";
  if (filterIds) itemWhere += " AND j.property_id = ANY($3::text[])";
  const [failedResult, needsRequestResult, itemResult] = await Promise.all([
    // 배정 실패: 청소자에게 몇 번 요청했고 몇 명이 거절했는지까지 (목록에서 "요청 5명 · 거절 2명 · 무응답 3명")
    db.query(
      `SELECT j.property_id, j.checkout_at, j.updated_at, j.data_origin, p.name AS property_name,
              COALESCE(n.notified_count, 0) AS notified_count,
              COALESCE(n.declined_count, 0) AS declined_count
         FROM cleaning_jobs j
         LEFT JOIN property_cleaning_config p ON p.property_id = j.property_id
         LEFT JOIN (
           SELECT job_id,
                  COUNT(*) AS notified_count,
                  COUNT(*) FILTER (WHERE response IN ('DECLINED','DECLINED_AFTER_ASSIGNED')) AS declined_count
             FROM cleaning_notifs
            GROUP BY job_id
         ) n ON n.job_id = j.id
        WHERE ${itemWhere} AND j.status = 'ESCALATED'
        ORDER BY j.checkout_at`,
      baseVals
    ),
    // 배정 요청 필요(취소된 청소): 언제 취소됐는지(updated_at)
    db.query(
      `SELECT j.property_id, j.checkout_at, j.updated_at, j.data_origin, p.name AS property_name
         FROM cleaning_jobs j
         LEFT JOIN property_cleaning_config p ON p.property_id = j.property_id
        WHERE ${itemWhere} AND j.status = 'CANCELLED'
        ORDER BY j.checkout_at`,
      baseVals
    ),
    // cleaner_name: 배정완료 건을 "숙소별 청소 담당자" 목록으로 보여줄 때 씀 (대시보드 캘린더)
    db.query(
      `SELECT j.property_id, j.checkout_at, j.status, j.data_origin, p.name AS property_name, c.name AS cleaner_name
         FROM cleaning_jobs j
         LEFT JOIN property_cleaning_config p ON p.property_id = j.property_id
         LEFT JOIN cleaners c ON c.id = j.assigned_cleaner_id
        WHERE ${itemWhere}
        ORDER BY j.checkout_at`,
      baseVals
    ),
  ]);
  const items = itemResult.rows;

  return sendJson(res, 200, {
    total, assigned, requesting, failed, needsRequest, unassigned: total - assigned,
    items,
    dataProfile: resolveServerDataProfile(process.env),
    // COUNT(*) 는 pg 가 문자열로 돌려주므로 숫자로 바꿔 보낸다
    failedItems:       failedResult.rows.map(r => ({
      ...r,
      notified_count: Number(r.notified_count) || 0,
      declined_count: Number(r.declined_count) || 0,
      data_origin: r.data_origin,
    })),
    needsRequestItems: needsRequestResult.rows,
  });
}

async function handleCalendarWebhook(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const webhookSecret = process.env.GOOGLE_WEBHOOK_SECRET;
  if (webhookSecret && !secretMatches(req.headers["x-goog-channel-token"], webhookSecret)) {
    console.warn("[calendar-webhook] 비밀값이 맞지 않는 알림 — 무시"); // RF-38: 비밀값 전환 뒤 확인용
    return res.status(200).end();
  }
  if (webhookSecret) req.actorType = "google";
  if (req.headers["x-goog-resource-state"] === "sync") return res.status(200).end();
  const resourceUri = req.headers["x-goog-resource-uri"] ?? "";
  const uriMatch = resourceUri.match(/\/calendars\/([^/?]+)\//);
  const calendarId = uriMatch ? decodeURIComponent(uriMatch[1]) : "";
  if (!calendarId) return res.status(400).json({ error: "calendarId 없음" });
  let token;
  try { token = await getGoogleToken(kv); }
  catch (e) { console.error("[calendar-webhook] OAuth:", e.message); return res.status(500).end(); }
  const { rows: [propCfg] } = await db.query(
    `SELECT * FROM property_cleaning_config WHERE google_calendar_id=$1 AND data_origin='REAL'`, [calendarId]
  );
  if (!propCfg) return res.status(200).end();
  // updatedMin: 최근 30분 이내에 생성/수정된 이벤트만 — 신규 예약 감지용
  // timeMin 제거: 청소 종료 후 Webhook 지연 도착 시 이벤트 누락 방지 (BUG-003 fix)
  // 끝까지(여러 쪽) 읽는다 — 예전엔 오래된 것부터 10개만 읽어, 15일 작업이 블로커 30개를 만든 직후의 담당자 예약이 빠질 수 있었다(RF-14)
  const since = new Date(Date.now() - 30 * 60_000).toISOString();
  const events = await listCalendarEvents(calendarId, token, { updatedMin: since, orderBy: "updated" }, { label: propCfg.property_id });
  if (!events) return res.status(200).end();
  await assignFromCalendarEvents(db, { property: propCfg, events }, calendarAssignDeps);
  return res.status(200).end();
}

const RESERVATION_SUBJECTS = ["reservation confirmed", "예약 확정", "booking confirmed"];

async function handleGmailWebhook(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const webhookSecret = process.env.GOOGLE_WEBHOOK_SECRET;
  if (webhookSecret) {
    const qs = new URL(req.url, "http://localhost").searchParams;
    if (!secretMatches(qs.get("secret"), webhookSecret)) {
      console.warn("[gmail-webhook] 비밀값이 맞지 않는 알림 — 무시"); // RF-38: 비밀값 전환 뒤 확인용
      return res.status(200).end();
    }
    req.actorType = "google";
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return res.status(400).end(); }
  const b64 = body?.message?.data;
  if (!b64) return res.status(200).end();
  let payload;
  try { payload = JSON.parse(Buffer.from(b64, "base64").toString("utf8")); }
  catch { return res.status(200).end(); }
  const { historyId } = payload;
  if (!isHistoryId(historyId)) return res.status(200).end(); // 번호가 아니면 Gmail을 읽지 않는다
  // RF-39: 마지막으로 처리한 기록 번호부터 읽는다(알림의 번호부터 읽으면 새 메일을 늘 놓친다) — 규칙은 _gmailHistory.js
  let outcome = null;
  try {
    const token = await getGmailToken(kv);
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const messageMetadata = new Map();
    const resync = () => syncAllPropertiesIcal(db, { kv }).catch((e) => console.error("[gmail-webhook] iCal 재폴링 실패:", e.message));
    outcome = await handleGmailNotification(historyId, {
      kv,
      listHistory: async (startId, pageToken) => {
        const r = await fetch(`${GMAIL_API}/users/me/history?startHistoryId=${startId}&historyTypes=messageAdded${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`, auth);
        return { status: r.status, body: r.ok ? await r.json() : null };
      },
      getSubject: async (id) => {
        const msg = await (await fetch(`${GMAIL_API}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`, auth)).json();
        const headers = Object.fromEntries((msg.payload?.headers ?? []).map(hdr => [hdr.name.toLowerCase(), hdr.value]));
        messageMetadata.set(id, headers);
        return headers.subject ?? "";
      },
      getCurrentHistoryId: async () => (await (await fetch(`${GMAIL_API}/users/me/profile`, auth)).json())?.historyId ?? null,
      isReservation: (subject) => RESERVATION_SUBJECTS.some((s) => subject.toLowerCase().includes(s)),
      onReservation: async () => {
        await postSlack("[PROPOS] 📬 에어비앤비 신규 예약 이메일 감지. iCal 재폴링 트리거.");
        await resync();
      },
      onMessage: async (id, { subject }) => {
        const metadata = messageMetadata.get(id) ?? {};
        if (!/^\s*re\s*:/i.test(subject) || !/airbnb/i.test(metadata.from ?? "")) return;
        const response = await fetch(`${GMAIL_API}/users/me/messages/${encodeURIComponent(id)}?format=full`, auth);
        if (!response.ok) throw new Error(`Gmail message API ${response.status}`);
        const complaint = extractAirbnbGuestComplaint(await response.json());
        if (!complaint) return;
        const recorded = await recordGuestComplaintEmail(db, complaint);
        for (const label of recorded.alerts ?? []) {
          await postSlack(`[PROPOS] ⚠️ ${recorded.propertyId} ${label}`, { runbook: RUNBOOK.guestComplaint });
        }
      },
      onCatchUp: resync, // 놓쳤을 수 있을 때(처음·번호 만료) — 예약 동기화는 같은 예약을 두 번 만들지 않는다
    });
  } catch (e) { console.error("[gmail-webhook]", e.message); }
  // 다른 알림이 같은 범위를 처리 중이면 Pub/Sub에 나중에 다시 보내 달라고 한다(그 사이 온 메일을 놓치지 않게)
  if (outcome?.result === "busy") {
    markRetryRequest(res); // 고장이 아니다 — 서버 오류 기록·밤 결산에 넣지 않는다
    return res.status(503).end();
  }
  return res.status(200).end();
}

// ── 공통: 전체 숙소 iCal 재폴링 + 신규 예약 처리 ──────────────

// RF-16 퇴실이 없어진 청소 작업 알림 — 알린 기록은 KV(숙소마다 하나), 보내기는 운영자 Slack. 규칙은 _reservationSync.js
const goneAlertDeps = { store: kv, send: postSlack };

// 성공한 "미등록 담당자" 경고만 하루 동안 억제한다. 전송 중 표시는 1분 뒤 저절로 사라져,
// 실패·프로세스 중단을 하루짜리 성공으로 남기지 않는다. KV 장애 때는 기존대로 경고 전송을 시도한다.
async function alertUnregisteredCleanerOnce(eventId, text) {
  const key = `cleaning:unregistered-cleaner-alert:${eventId}`;
  try {
    if (await kv.get(key)) return;
    if (!await kv.set(`${key}:pending`, 1, { nx: true, ex: 60 })) return;
    // 선점하는 동안 앞선 호출이 전송을 마쳤을 수도 있다.
    if (await kv.get(key)) return;
  } catch {
    console.error("[calendar] 미등록 담당자 경고의 중복 방지 확인 실패");
  }
  if (await postSlack(text, { runbook: RUNBOOK.unregisteredCleaner })) {
    await kv.set(key, 1, { ex: 86_400 }).catch(() => {
      console.error("[calendar] 미등록 담당자 경고의 전송 성공 기록 실패");
    });
  }
}

// 캘린더 예약 → 청소 배정(캘린더 알림·수동 스캔 공용) 에 넘기는 동작 — 테스트는 가짜를 끼운다
const calendarAssignDeps = {
  calendarCleaningTimes, resolveCalendarCleaner, sendCompletionSmsToRest, postAssignmentSlack, goneAlertDeps,
  alertUnregisteredCleaner: alertUnregisteredCleanerOnce,
};

/**
 * 구글 캘린더 일정을 끝까지(여러 쪽) 읽는다. 조회가 실패하면 null(호출한 쪽이 판단).
 * @param {Record<string,string>} query  updatedMin·timeMin·timeMax·orderBy 등
 * @param {{ maxPages?: number, label?: string }} [options]  label: 실패 로그에 남길 숙소 이름 — 캘린더 주소는 이메일 모양이라 로그에서 가려진다
 */
async function listCalendarEvents(calendarId, token, query, { maxPages = 10, label = calendarId } = {}) {
  const items = [];
  let pageToken;
  try {
    for (let page = 0; page < maxPages; page++) {
      const params = new URLSearchParams({ singleEvents: "true", showDeleted: "false", maxResults: "250", ...query });
      if (pageToken) params.set("pageToken", pageToken);
      const response = await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
        { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) {
        // 구글이 알려 준 이유(날짜 형식·권한 등)를 기록에 남긴다
        const reason = await response.text().catch(() => "");
        console.error(`[calendar] 일정 조회 실패 (${label}, ${response.status}): ${reason.slice(0, 300)}`);
        return null;
      }
      const body = await response.json();
      items.push(...(body.items ?? []));
      pageToken = body.nextPageToken;
      if (!pageToken) return items;
    }
    console.error(`[calendar] 일정이 ${maxPages}쪽을 넘어 전체 조회 실패 (${label})`);
    return null;
  } catch (e) {
    // 네트워크 오류·응답 해석 실패도 "조회 실패"로(호출한 쪽이 판단)
    console.error(`[calendar] 일정 조회 실패 (${label}): ${e.message}`);
    return null;
  }
}


// ── iCal 수동 동기화 트리거 ───────────────────────────────────────

async function repairCalendarAssignments(propertyId) {
  const { rows: [property] } = await db.query(
    `SELECT property_id, google_calendar_id FROM property_cleaning_config
      WHERE property_id=$1 AND data_origin='REAL'`,
    [propertyId],
  );
  if (!property?.google_calendar_id) return { scanned: 0, repaired: 0 };

  const { rows: jobs } = await db.query(
    `SELECT id, checkout_at, assigned_cleaner_id, google_event_id, cleaning_start_at, cleaning_end_at FROM cleaning_jobs
      WHERE property_id=$1 AND data_origin='REAL'
        AND status='ASSIGNED'
      ORDER BY checkout_at`,
    [property.property_id],
  );
  if (!jobs.length) return { scanned: 0, repaired: 0 };

  const timestamps = jobs.map((job) => new Date(job.checkout_at).getTime());
  const timeMin = new Date(Math.min(...timestamps) - 24 * 3600_000).toISOString();
  const timeMax = new Date(Math.max(...timestamps) + 24 * 3600_000).toISOString();
  const token = await getGoogleToken(kv);
  // 캘린더 알림·수동 스캔과 같은 여러 쪽 읽기(배정된 일정 전체 기간이라 쪽 수를 넉넉히)
  const items = await listCalendarEvents(property.google_calendar_id, token, { timeMin, timeMax }, { maxPages: 40, label: property.property_id });
  if (!items) throw new Error("Calendar 조회 실패");
  const { rows: cleaners } = await db.query(
    `SELECT id, name, email FROM cleaners WHERE email IS NOT NULL AND email <> ''`,
  );
  const candidates = items.flatMap(event => {
    const times = calendarCleaningTimes(event);
    if (!times || !Array.isArray(event.attendees) || !event.attendees.length) return [];
    const matched = matchCleanerAttendee(event.attendees, cleaners, event.organizer?.email ?? 'bnb.paju@gmail.com');
    return matched ? [{ event, times, cleaner: matched.cleaner }] : [];
  });
  let repaired = 0;
  for (const job of jobs) {
    const matches = candidates.filter(({ event, times, cleaner }) => (
      times.date === toKstDateKey(job.checkout_at)
      && (!job.assigned_cleaner_id || (event.id === job.google_event_id && cleaner.id === job.assigned_cleaner_id))
      && calendarCleaningTimes(event, job.checkout_at)
    ));
    if (matches.length !== 1) continue;
    const { event, times, cleaner } = matches[0];
    if (job.assigned_cleaner_id === cleaner.id && job.google_event_id === event.id
        && new Date(job.cleaning_start_at).getTime() === Date.parse(times.cleaning_start_at)
        && new Date(job.cleaning_end_at).getTime() === Date.parse(times.cleaning_end_at)) continue;
    const updateResult = await db.query(
      `WITH updated AS (
         UPDATE cleaning_jobs
            SET assigned_cleaner_id=$1, google_event_id=$2, cleaning_start_at=$4, cleaning_end_at=$5, updated_at=NOW()
          WHERE id=$3 AND data_origin='REAL' AND status='ASSIGNED'
            AND (assigned_cleaner_id IS NULL OR (assigned_cleaner_id=$1 AND google_event_id=$2))
            AND checkout_at <= $4::timestamptz
            AND (assigned_cleaner_id IS DISTINCT FROM $1 OR google_event_id IS DISTINCT FROM $2
                 OR cleaning_start_at IS DISTINCT FROM $4::timestamptz OR cleaning_end_at IS DISTINCT FROM $5::timestamptz)
          RETURNING id,property_id,cleaning_obligation_id,assigned_cleaner_id,updated_at
       )
       SELECT u.id,record_cleaning_assignment_history(
         u.property_id,u.cleaning_obligation_id,u.id,'ASSIGNED',u.assigned_cleaner_id,
         'SYSTEM','CALENDAR_REPAIR',
         'calendar-repair:'||u.id::text||':'||$2||':'||u.updated_at::text,u.updated_at,
         jsonb_build_object('calendarEventId',$2)
       ) AS assignment_history_recorded FROM updated u`,
      [cleaner.id, event.id, job.id, times.cleaning_start_at, times.cleaning_end_at],
    );
    repaired += Array.isArray(updateResult.rows) ? updateResult.rows.length : (updateResult.rowCount ?? 0);
  }
  return { scanned: items.length, repaired };
}

async function handleIcalSync(req, res, scope) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method Not Allowed" });
  const b = await readBody(req);
  const { property_id } = b;
  // D-034: 운영자는 자기 숙소만 동기화한다 (숙소 지정 없는 "전체 동기화"는 관리자 전용)
  if (!isAdminScope(scope) && (!property_id || !canAccessProperty(scope, property_id))) {
    return sendJson(res, 404, { error: "숙소 없음" });
  }

  if (property_id) {
    const { rows: [prop] } = await db.query(
      `SELECT * FROM property_cleaning_config WHERE property_id=$1 AND data_origin='REAL'`, [property_id]
    );
    if (!prop) return sendJson(res, 404, { error: "숙소 없음" });
    if (!prop.ical_url) return sendJson(res, 400, { error: "ical_url 미설정 — 설정 저장 후 다시 시도하세요" });
  }

  // syncAllPropertiesIcal이 ical_url IS NOT NULL인 숙소만 처리
  let created = 0;
  // 연결 하나를 빌리는 connect 도 꼭 넘긴다 — 예약 저장이 트랜잭션을 쓴다. pg Pool 의 connect 는 클래스에 붙어 있어 { ...db } 복사로는
  // 빠진다(2026-11-24~12-15 화면 동기화가 매번 실패한 원인)
  const countingDb = {
    connect: () => db.connect(),
    query: async (sql, params) => {
      const result = await db.query(sql, params);
      if (sql.includes("INSERT INTO cleaning_jobs") && result.rowCount > 0) created += result.rowCount;
      return result;
    },
  };

  const { failed } = await syncAllPropertiesIcal(countingDb, { kv, filterPropertyId: property_id ?? null });
  // 예약을 가져오지 못했으면 "완료"라고 답하지 않는다 — 원인은 가린 서버 로그에, 화면에는 고정 문장 + 요청 번호(RF-62)
  let importFailure = {};
  for (const { propertyId, error } of failed) {
    const requestId = logHandledError(res, error, { operation: "cleaning.ical-sync.import", fields: { propertyId } });
    importFailure = { importError: internalErrorMessage(requestId, "예약을 가져오지 못했어요"), requestId };
  }
  let assignmentRepair = { scanned: 0, repaired: 0 };
  if (property_id) {
    try {
      assignmentRepair = await repairCalendarAssignments(property_id);
    } catch (e) {
      // 동기화 자체는 됐으므로 200 — 실패 원인(구글·DB 오류 문장, 캘린더 주소가 섞일 수 있다)은 가린 서버 로그에만,
      // 화면에는 고정 문장 + 요청 번호(RF-62)
      const requestId = logHandledError(res, e, { operation: "cleaning.ical-sync.assignment-repair", fields: { propertyId: property_id } });
      assignmentRepair = { scanned: 0, repaired: 0, error: internalErrorMessage(requestId), requestId };
    }
  }
  return sendJson(res, 200, { ok: true, property_id: property_id ?? "all", created, assignmentRepair, ...importFailure });
}

// ── 막힌 칸 목록(읽기 전용) — 청소 관리 › 절차 점검의 "날짜별 칸 상태" ─────────
// 시스템이 막아 둔 날(한국 날짜)만 돌려준다. 관리자 전용(OPERATOR_ALLOWED 에 없음).
async function listBlockers(req, res) {
  const { property_id: propertyId, from, to } = req.query ?? {};
  const isDay = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (typeof propertyId !== "string" || !propertyId || !isDay(from) || !isDay(to)) {
    return sendJson(res, 400, { error: "property_id, from, to(YYYY-MM-DD) 필수" });
  }
  const { rows } = await db.query(
    `SELECT block_date::text AS day FROM property_calendar_blockers
      WHERE property_id=$1 AND block_date BETWEEN $2::date AND $3::date ORDER BY block_date`,
    [propertyId, from, to]
  );
  return sendJson(res, 200, { property_id: propertyId, days: rows.map(row => row.day) });
}

// ── 부트스트랩: 현재 달(또는 지정 월) 블로커 일괄 생성 ────────────

async function bootstrapBlockers(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method Not Allowed" });
  const b = await readBody(req);
  const { property_id, month, force } = b; // month: "YYYY-MM" (없으면 현재 달)

  const query = property_id
    ? `SELECT * FROM property_cleaning_config WHERE property_id=$1 AND data_origin='REAL' AND google_calendar_id IS NOT NULL`
    : `SELECT * FROM property_cleaning_config WHERE data_origin='REAL' AND google_calendar_id IS NOT NULL`;
  const { rows: properties } = await db.query(query, property_id ? [property_id] : []);
  if (!properties.length)
    return sendJson(res, 404, { error: "숙소 없음 또는 google_calendar_id 미설정" });

  let targetDates;
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split("-").map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const pad = (n) => String(n).padStart(2, "0");
    targetDates = Array.from({ length: days }, (_, i) => `${month}-${pad(i + 1)}`);
  } else {
    const kst = new Date(Date.now() + 9 * 3_600_000);
    const y = kst.getUTCFullYear();
    const m = kst.getUTCMonth() + 1;
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const pad = (n) => String(n).padStart(2, "0");
    targetDates = Array.from({ length: days }, (_, i) => `${y}-${pad(m)}-${pad(i + 1)}`);
  }

  let gToken;
  try { gToken = await getGoogleToken(kv); }
  catch (e) { return sendInternalError(res, e, GOOGLE_AUTH_FAILED); }

  // force: Google Calendar 이벤트 삭제 → DB 레코드 삭제 → 재생성
  if (force && property_id) {
    const monthPrefix = targetDates[0].slice(0, 7);
    const { rows: oldBlockers } = await db.query(
      `SELECT event_id, property_id FROM property_calendar_blockers
       WHERE property_id=$1 AND block_date::text LIKE $2 AND event_id IS NOT NULL`,
      [property_id, `${monthPrefix}%`]
    );
    for (const prop of properties) {
      for (const b of oldBlockers) {
        await deleteBlockerEvent(prop.google_calendar_id, b.event_id, gToken).catch(() => {});
      }
    }
    await db.query(
      `DELETE FROM property_calendar_blockers WHERE property_id=$1 AND block_date::text LIKE $2`,
      [property_id, `${monthPrefix}%`]
    );
  }

  let created = 0, skipped = 0;
  const errors = [];
  for (const prop of properties) {
    // 청소가 있는 날은 막지 않는다(15일 월간 작업과 같은 판단 — 막으면 담당자가 그날을 예약할 수 없다, DEC-26).
    // 못 읽으면 이 숙소는 막지 않고(청소 날을 막지 않게) 다음 숙소로 — 응답에 실패를 남긴다
    let keepOpen;
    try { keepOpen = await cleaningDaysToKeepOpen(db, prop.property_id, targetDates); }
    catch (e) {
      console.error(`[bootstrap] 청소 있는 날 조회 실패 — 칸을 막지 않음 (${prop.property_id}):`, e.code ?? e.message);
      if (!errors.length) errors.push(`청소 있는 날 조회 실패 (${prop.property_id})`);
      continue;
    }
    for (const date of targetDates) {
      if (keepOpen.has(date)) { skipped++; continue; }
      const { rows: existing } = await db.query(
        `SELECT 1 FROM property_calendar_blockers WHERE property_id=$1 AND block_date=$2`,
        [prop.property_id, date]
      );
      if (existing.length) { skipped++; continue; }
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
        created++;
      } catch (e) {
        // 원인(구글·DB 오류 문장)은 가린 서버 로그에만 — 응답에는 날짜와 고정 문장 + 요청 번호(RF-62). 첫 번째 실패만 응답에
        const requestId = logHandledError(res, e, { operation: "cleaning.bootstrap.blocker", fields: { propertyId: prop.property_id, date } });
        if (!errors.length) errors.push(`블로커 생성 실패 (${date}) — ${internalErrorMessage(requestId)}`);
        skipped++;
      }
    }
  }
  return sendJson(res, 200, { ok: !errors.length, created, skipped, ...(errors.length ? { firstError: errors[0] } : {}) });
}

// ── 예약 취소: 상태 CANCELLED + 블로커 재생성 ────────────────────

async function cancelJob(req, res, jobId, scope) {
  if (req.method !== "PATCH") return sendJson(res, 405, { error: "Method Not Allowed" });
  const { rows: [job] } = await db.query(
    `SELECT j.*, p.google_calendar_id, p.checkout_hour, p.cleaning_duration_hours
     FROM cleaning_jobs j
     LEFT JOIN property_cleaning_config p ON p.property_id = j.property_id
     WHERE j.id=$1`,
    [jobId]
  );
  if (!job || !canAccessProperty(scope, job.property_id)) return sendJson(res, 404, { error: "일정 없음" });
  if (job.data_origin === "SIMULATED") {
    return sendJson(res, 409, { error: "시뮬레이션 일정은 외부 취소 처리를 하지 않습니다.", data_origin: "SIMULATED" });
  }
  if (["COMPLETED", "CANCELLED"].includes(job.status))
    return sendJson(res, 409, { error: `이미 ${job.status} 상태` });
  // 배정된 청소는 시작 전까지만(DEC-39) — 시작한 뒤에는 담당자가 이미 와 있거나 청소를 마쳤을 수 있다. 화면도 같은 규칙으로 버튼을 숨긴다
  if (job.status === "ASSIGNED" && !canCancelCleaningJob(job))
    return sendJson(res, 409, { error: "청소 시작 시각이 지난 배정 청소는 취소할 수 없어요" });

  // 읽어 둔 상태일 때만 취소한다 — 그사이 배정되면(담당자 구글 일정이 생김) 0행이라 409로 끝나고, 일정을 남긴 채 취소하지 않는다
  const { rows: updated } = await db.query(
    `WITH updated AS (
       UPDATE cleaning_jobs SET status='CANCELLED', updated_at=NOW() WHERE id=$1 AND status=$2
        RETURNING id,property_id,cleaning_obligation_id,updated_at
     )
     SELECT u.id,record_cleaning_assignment_history(
       u.property_id,u.cleaning_obligation_id,u.id,'UNASSIGNED',NULL,$3,'JOB_CANCELLED',
       'job:'||u.id::text||':cancel:'||u.updated_at::text,u.updated_at,
       jsonb_build_object('previousStatus',$2)
     ) AS assignment_history_recorded
       FROM updated u`,
    [jobId, job.status, isAdminScope(scope) ? 'ADMIN' : 'OPERATOR']
  );
  if (!updated.length) return sendJson(res, 409, { error: "업데이트 실패" });

  // 취소 알림 (GAP-003 fix) — 담당자가 배정된 청소는 그 담당자에게만(DEC-39): 구글 예약으로 배정돼도 요청 답 칸은 비어 있고, 요청을
  // 받았던 나머지는 이미 "배정 완료" 안내를 받아 오지 않는다. 그 밖에는 요청에 답하지 않은 사람 모두
  const assignedCleanerId = job.status === "ASSIGNED" ? job.assigned_cleaner_id ?? null : null;
  const { rows: cancelNotifs } = assignedCleanerId
    ? await db.query(
      `SELECT c.id AS cleaner_id, c.phone, c.name AS cleaner_name, c.fcm_token, c.fcm_status FROM cleaners c WHERE c.id = $1`,
      [assignedCleanerId])
    : await db.query(
      `SELECT n.*, c.phone, c.name AS cleaner_name, c.fcm_token, c.fcm_status FROM cleaning_notifs n
       JOIN cleaners c ON c.id = n.cleaner_id
       WHERE n.job_id = $1 AND n.response IS NULL`,
      [jobId]
    );
  if (cancelNotifs.length) {
    const cfg = await getPropertyConfig(db, job.property_id);
    const propName = cfg?.name ?? job.property_id;
    const date = toKstDateKey(job.cleaning_start_at);
    const unreached = [];
    for (const n of cancelNotifs) {
      const cleaner = { id: n.cleaner_id, name: n.cleaner_name, fcm_token: n.fcm_token, fcm_status: n.fcm_status, phone: n.phone };
      const result = await notify(db, cleaner, {
        title: "[PROPOS] 청소 일정 취소",
        body: `${propName} ${date} 청소가 취소됐습니다`,
        data: {},
        tag: pushTag(job.id, 'cancelled'),
        smsText: `[PROPOS] ${propName} ${date} 청소 일정이 취소됐습니다.`,
      }).catch((e) => { console.error(`[cancelJob] 취소 알림 실패 (${n.cleaner_id}):`, e.message); return null; });
      // 배정된 담당자, 요청을 받았거나(channel) 받았을 수 있는(최초 요청의 응답 잃음) 사람만 이 청소를 안다 — 못 받은 사람은 연락할 필요가 없다
      const knewAboutJob = assignedCleanerId != null || n.channel != null || ["SENDING", "UNKNOWN"].includes(n.initial_delivery_state);
      if (!result?.ok && knewAboutJob) unreached.push(cleaner);
    }
    // 취소 알림을 못 보낸 담당자는 운영자에게 한 번 넘긴다 — 담당자가 모르고 취소된 청소에 갈 수 있다(2026-12-14 사용자 결정,
    // error_observability.md 10.2 DEC-38). 이름만 싣는다(RF-57·60)
    if (unreached.length && !await postSlack(`[PROPOS] ⚠️ ${propName} ${date} 청소 취소 — 담당자 ${unreached.map(cleanerLabel).join(", ")}에게 취소 알림을 보내지 못했어요. 직접 연락해 주세요.`,
      { runbook: RUNBOOK.cleaningCancelled })) {
      console.error(`[cancelJob] 운영자 Slack 실패 — 취소 알림 못 받은 담당자 ${unreached.length}명 (${job.id})`);
    }
  }

  // 취소된 청소는 배정되지 않은 청소로 남는다 — 퇴실 전에는 미래 레포트의 미배정, 퇴실 뒤에는 "청소 미배정(취소)" 문제 1건(DEC-14·15).
  // 아래 외부 작업이 실패해도 취소는 그대로 둔다.

  // ASSIGNED 상태 취소 시 청소자 구글 캘린더 이벤트 삭제 (GAP-003 fix)
  if (job.status === "ASSIGNED" && job.google_event_id && job.google_calendar_id) {
    let deleted = false;
    try {
      const gTok = await getGoogleToken(kv);
      const response = await fetch(
        `${CALENDAR_API}/calendars/${encodeURIComponent(job.google_calendar_id)}/events/${encodeURIComponent(job.google_event_id)}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${gTok}` } }
      );
      // fetch는 거절(권한·서버 오류)에도 예외를 던지지 않는다. 404·410은 이미 지워진 것
      deleted = response.ok || [404, 410].includes(response.status);
      if (!deleted) console.error(`[cancelJob] 캘린더 이벤트 삭제 실패 (${jobId}):`, `HTTP ${response.status}`);
    } catch (e) {
      console.error(`[cancelJob] 캘린더 이벤트 삭제 실패 (${jobId}):`, e.message);
    }
    // 담당자 달력에 청소가 남아 그 사람이 올 수 있다 — 운영자에게 한 줄로 넘긴다(DEC-15, 새 문제 종류는 두지 않음)
    if (!deleted) {
      await postSlack(`[PROPOS] ⚠️ ${job.property_id} ${toKstDateKey(job.cleaning_start_at)} 청소 취소 — 담당자 구글 일정을 지우지 못했어요. 담당자에게 직접 알려 주세요.`,
        { runbook: RUNBOOK.cleaningCancelled })
        .catch(() => {});
    }
  }

  // 블로커 재생성 → 슬롯 다시 잠금
  let newBlockerEventId = null;
  if (job.google_calendar_id) {
    let eventId = null;
    try {
      const gTok = await getGoogleToken(kv);
      const date = toKstDateKey(job.cleaning_start_at);
      eventId = await createBlockerEvent(
        job.google_calendar_id, date,
        job.checkout_hour, job.cleaning_duration_hours,
        job.property_id, gTok
      );
      await db.query(
        `INSERT INTO property_calendar_blockers (property_id, block_date, event_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (property_id, block_date) DO UPDATE SET event_id=$3, created_at=NOW()`,
        [job.property_id, date, eventId]
      );
      await db.query(
        `UPDATE cleaning_jobs SET google_blocker_event_id=$1 WHERE id=$2`,
        [eventId, jobId]
      );
      newBlockerEventId = eventId;
    } catch (e) {
      // 구글에 만든 뒤 저장이 실패하면 그 막힘 일정은 구글에만 있다 — 찾아 정리할 수 있게 번호를 함께 남긴다
      console.error(`[cancelJob] 블로커 재생성 실패 (${jobId}${eventId ? `, 구글에만 남은 막힘 일정 ${eventId}` : ""}):`, e.message);
    }
  }
  return sendJson(res, 200, { ok: true, newBlockerEventId });
}

// ── Calendar Watch 등록 ─────────────────────────────────────

async function registerCalendarWatch(req, res) {
  // GET: 저장된 만료일 반환 (Gmail Watch와 같은 패턴). 캘린더가 여러 개일 수 있어
  // calendar_id별로 저장 — registerGmailWatch는 메일함이 하나뿐이라 전역 키 하나로 충분하지만
  // 캘린더는 숙소마다 다를 수 있다(크론의 전체 캘린더 루프와 같은 전제).
  if (req.method === "GET") {
    const calendarId = req.query?.calendar_id;
    if (!calendarId) return sendJson(res, 200, { ok: true, status: "unknown" });
    try {
      const exp = await kv.get(`calendar_watch_expiration:${calendarId}`);
      if (!exp) return sendJson(res, 200, { ok: true, status: "unknown" });
      const expired = Date.now() > Number(exp);
      return sendJson(res, 200, { ok: true, status: expired ? "expired" : "active", expiration: exp });
    } catch (e) {
      return sendJson(res, 200, { ok: true, status: "unknown" });
    }
  }
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method Not Allowed" });
  const body = await readBody(req);
  const calendarId = body.calendar_id;
  if (!calendarId) return sendJson(res, 400, { error: "calendar_id 필수" });
  let token;
  try { token = await getGoogleToken(kv); }
  catch (e) { return sendInternalError(res, e, GOOGLE_AUTH_FAILED); }
  const webhookUrl = `${BASE_URL}/api/cleaning/calendar-webhook`;
  const channelId = `propos-cal-${calendarId.replace(/[^a-z0-9]/gi, "-")}-${Date.now()}`;
  const secret = process.env.GOOGLE_WEBHOOK_SECRET ?? "";
  const r = await fetch(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/watch`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        id: channelId,
        type: "web_hook",
        address: webhookUrl,
        token: secret,
        params: { ttl: "604800" }, // 7일
      }),
    }
  );
  const result = await r.json();
  if (!r.ok) return sendInternalError(res, googleRejection("Google Calendar watch", r.status, result));
  // 만료 시각 기록 — 아침 자동 갱신(5일 반이 지나면)과 같은 함수(절차 점검이 이 기록으로 자동 배정 구독 상태를 본다)
  await saveCalendarWatchExpiration(kv, calendarId, result.expiration);
  // 수동 재등록도 "성공 갱신"으로 기록 — 안 하면 자동 갱신(isRenewalDue)이 몇 주 끊겨 있던 동안의
  // staleness 경고(checkStaleness)가 이 수동 복구 이후에도 다음 날까지 계속 오탐으로 남는다. 캘린더마다 따로(DEC-37) —
  // "복구됨"에는 그 캘린더를 쓰는 숙소 이름(목록을 못 읽으면 이름 없이)
  await markRenewed(kv, calendarWatchName(calendarId));
  const [watched] = await listWatchedCalendars(db, { calendarId }).catch(() => []);
  await reportTokenSuccess(kv, calendarWatchName(calendarId), calendarWatchLabel(watched?.properties));
  return sendJson(res, 200, { ok: true, channelId: result.id, expiration: result.expiration, webhookUrl });
}

// ── 고아 블로커 이벤트 정리 ──────────────────────────────────────
// DB에 없는 Google Calendar 블로커 이벤트(propos=blocker) 삭제.
// force bootstrap 이전에 생성된 이벤트가 남아있을 때 사용.

async function handleBlockerCleanup(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method Not Allowed" });
  const { calendar_id, month } = await readBody(req);
  if (!calendar_id) return sendJson(res, 400, { error: "calendar_id 필수" });
  let gToken;
  try { gToken = await getGoogleToken(kv); }
  catch (e) { return sendInternalError(res, e, GOOGLE_AUTH_FAILED); }

  const ym = month && /^\d{4}-\d{2}$/.test(month) ? month : null;
  const timeMin = ym ? `${ym}-01T00:00:00+09:00` : null;
  const [y, m] = ym ? ym.split("-").map(Number) : [null, null];
  const lastDay = ym ? new Date(Date.UTC(y, m, 0)).getUTCDate() : null;
  const timeMax = ym ? `${ym}-${String(lastDay).padStart(2, "0")}T23:59:59+09:00` : null;

  // 여러 쪽 읽기(예전엔 250개까지만 — 여러 달치 블로커면 뒤쪽 고아 블로커를 못 지웠다)
  const items = await listCalendarEvents(calendar_id, gToken, {
    privateExtendedProperty: "propos=blocker",
    ...(timeMin && { timeMin, timeMax }),
  }, { maxPages: 40 });
  if (!items) return sendJson(res, 502, { error: "이벤트 목록 조회 실패" });

  // DB에 있는 event_id 목록 조회
  const { rows: dbBlockers } = await db.query(
    `SELECT event_id FROM property_calendar_blockers WHERE event_id IS NOT NULL`
  );
  const dbIds = new Set(dbBlockers.map((b) => b.event_id));

  // DB에 없는 것 = 고아 이벤트 → 삭제
  const orphans = items.filter((ev) => !dbIds.has(ev.id));
  let deleted = 0;
  for (const ev of orphans) {
    await deleteBlockerEvent(calendar_id, ev.id, gToken).catch(() => {});
    deleted++;
  }
  return sendJson(res, 200, { ok: true, scanned: items.length, deleted, dbTracked: items.length - orphans.length });
}

// ── 캘린더 수동 스캔 (웹훅 미수신 시 복구용) ──────────────────────────
// GET: 이벤트 목록만 반환 (디버그). POST: 매칭해서 ASSIGNED 업데이트.

async function handleCalendarScan(req, res) {
  const { calendar_id, date, hours = 72, property_id: scanPropertyId } = req.method === "POST"
    ? await readBody(req) : req.query ?? {};
  if (!calendar_id) return sendJson(res, 400, { error: "calendar_id 필수" });
  let gToken;
  try { gToken = await getGoogleToken(kv); }
  catch (e) { return sendInternalError(res, e, GOOGLE_AUTH_FAILED); }

  // date 지정 시 해당 날짜 범위로, 아니면 최근 hours 시간 안에 바뀐 일정 — 끝까지(여러 쪽) 읽는다
  const items = await listCalendarEvents(calendar_id, gToken, date
    ? { timeMin: `${date}T00:00:00+09:00`, timeMax: `${date}T23:59:59+09:00` }
    : { updatedMin: new Date(Date.now() - Number(hours) * 3_600_000).toISOString(), orderBy: "updated" },
    scanPropertyId ? { label: String(scanPropertyId) } : {});
  if (!items) return sendJson(res, 502, { error: "캘린더 조회 실패" });

  const filtered = items.filter(
    (ev) => ev.extendedProperties?.private?.propos !== "blocker" && ev.attendees?.length
  );

  if (req.method !== "POST") {
    // 읽기 전용 — 절차 점검이 "구글 캘린더에서 실제로 막혀 있는지"를 보도록 PROPOS 블로커 수도 함께 돌려준다
    // 캘린더를 여러 숙소가 같이 쓸 수 있어 숙소가 주어지면 그 숙소의 블로커만 센다
    const blockers = items.filter((ev) => ev.extendedProperties?.private?.propos === "blocker"
      && (!scanPropertyId || ev.extendedProperties?.private?.property_id === scanPropertyId)).length;
    return sendJson(res, 200, { total: items.length, blockers, bookings: filtered.map((ev) => ({
      id: ev.id, summary: ev.summary,
      start: ev.start?.dateTime ?? ev.start?.date,
      attendees: ev.attendees?.map((a) => a.email),
      extPrivate: ev.extendedProperties?.private,
    })) });
  }

  // POST: 배정 — 캘린더 알림과 같은 함수(요청 받은 나머지 담당자에게 "배정 완료" 안내 + 운영자 Slack, 시나리오 S22)
  const { rows: [propCfg] } = await db.query(
    `SELECT * FROM property_cleaning_config WHERE google_calendar_id=$1 AND data_origin='REAL'`, [calendar_id]
  );
  if (!propCfg) return sendJson(res, 404, { error: "숙소 미등록" });
  const results = await assignFromCalendarEvents(db, { property: propCfg, events: items, onlyDate: date ?? null,
    actorType: 'ADMIN', changeReason: 'CALENDAR_RECHECK',
  }, calendarAssignDeps);
  return sendJson(res, 200, { ok: true, results });
}

// ── Gmail Watch 등록 ─────────────────────────────────────────

async function registerGmailWatch(req, res) {
  // GET: 저장된 만료일 반환
  if (req.method === "GET") {
    try {
      const exp = await kv.get("gmail_watch_expiration");
      if (!exp) return sendJson(res, 200, { ok: true, status: "unknown" });
      const expired = Date.now() > Number(exp);
      return sendJson(res, 200, { ok: true, status: expired ? "expired" : "active", expiration: exp });
    } catch (e) {
      return sendJson(res, 200, { ok: true, status: "unknown" });
    }
  }
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method Not Allowed" });
  const topicName = process.env.GOOGLE_PUBSUB_TOPIC;
  if (!topicName) return sendJson(res, 500, { error: "GOOGLE_PUBSUB_TOPIC 환경변수 없음", code: "CONFIG_MISSING" });
  let token;
  try { token = await getGmailToken(kv); }
  catch (e) { return sendInternalError(res, e, GOOGLE_AUTH_FAILED); }
  const r = await fetch(`${GMAIL_API}/users/me/watch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ topicName, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }),
  });
  const result = await r.json();
  if (!r.ok) return sendInternalError(res, googleRejection("Gmail watch", r.status, result));
  // 만료일 KV에 저장 (7일 + 1시간 여유로 TTL 설정)
  if (result.expiration) {
    const ttlSec = Math.floor((Number(result.expiration) - Date.now()) / 1000) + 3600;
    await kv.set("gmail_watch_expiration", result.expiration, { ex: ttlSec }).catch(() => {});
  }
  // RF-39: 아직 시작점이 없으면 구독 응답의 번호부터 읽는다(이미 있으면 그대로 — 그 사이 메일을 건너뛰지 않게)
  await rememberGmailStart(kv, result.historyId).catch(() => {});
  // 수동 재등록도 "성공 갱신"으로 기록 — registerCalendarWatch와 같은 이유.
  await markRenewed(kv, "gmail_watch");
  await reportTokenSuccess(kv, "gmail_watch", "Gmail Watch 갱신");
  return sendJson(res, 200, { ok: true, historyId: result.historyId, expiration: result.expiration });
}

export const PUBLIC_CLEANING_RESOURCES = new Set(["c", "d", "calendar-webhook", "gmail-webhook"]);

// 운영자(숙소 제한 계정)에게 열어 주는 경로 — 여기에 없으면 관리자 전용(새 경로를 깜빡해도 새지 않는다).
// 숙소 범위는 각 핸들러가 scope 로 제한한다. PATCH jobs 는 취소만(수동 배정은 관리자 — 담당자 전체 목록이 필요하므로).
export const OPERATOR_ALLOWED = new Set([
  "GET properties", "GET jobs", "GET stats", "GET cleaners",
  "POST dispatch", "PATCH jobs", "POST ical-sync",
]);

async function handler(req, res) {
  const slug = parseSlug(req);
  const [resource] = slug;
  // id/token은 쿼리 파라미터 우선. 없으면 slug[1]이 UUID 형식일 때 폴백 (UI 경로 파라미터 호환)
  const slugId = slug.length > 1 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slug[1])
    ? slug[1] : null;
  const id    = req.query?.id    ?? slugId ?? null;
  const token = req.query?.token ?? null;
  const dataProfile = resolveServerDataProfile(process.env);

  // demo 프로필은 운영 DB·Google Calendar·알림 채널을 절대 건드리지 않는다.
  if (dataProfile === DATA_PROFILE.DEMO) {
    if (resource === "properties" && req.method === "GET") {
      return sendJson(res, 200, getDemoPropertyConfigs());
    }
    if (resource === "stats" && req.method === "GET") {
      const rawIds = req.query?.property_ids ?? "";
      const propertyIds = rawIds ? rawIds.split(",").map(value => value.trim()).filter(Boolean) : null;
      const period = req.query?.period; // 운영과 같이 기간이 없으면 400(기본값 없음, QA-06)
      const withItems = req.query?.items === "true";
      try {
        return sendJson(res, 200, getDemoCleaningStats(period, { propertyIds, withItems }));
      } catch (error) {
        return sendJson(res, 400, { error: error.message, dataProfile: "demo" });
      }
    }
    return sendJson(res, 403, { error: "demo profile is read-only", dataProfile: "demo" });
  }

  try {
    // D-033/D-034: 먼저 "누구인지" 확인한다. 로그인 없이 열어 두는 곳은 사람이 아닌/링크 호출자뿐 —
    //   c·d(청소 담당자 문자 링크, 토큰으로 보호), calendar-webhook·gmail-webhook(구글, 자체 시크릿)
    let scope = null;
    if (!PUBLIC_CLEANING_RESOURCES.has(resource)) {
      scope = await requireScope(req, res, db);
      if (!scope) return;
      // 기본 거부: 운영자(숙소 제한 계정)는 OPERATOR_ALLOWED 에 적힌 것만 가능, 나머지는 관리자 전용
      if (!isAdminScope(scope) && !OPERATOR_ALLOWED.has(`${req.method} ${resource}`)) {
        return sendJson(res, 403, { error: "관리자만 할 수 있어요", code: "FORBIDDEN" });
      }
    }
    if (resource === "cleaners") {
      if (!id) {
        if (req.method === "GET")  return await listCleaners(res, scope);
        if (req.method === "POST") return await createCleaner(req, res);
      } else {
        if (req.method === "PATCH")  return await updateCleaner(req, res, id);
        if (req.method === "DELETE") return await deleteCleaner(res, id);
      }
    }
    if (resource === "operators") {
      // 계정 관리: 인증 모드(off/log)와 무관하게 **진짜 관리자 세션**이 있어야 한다 — 로그인을 켜기 전에
      // 누구나 영구 계정을 만들거나 남의 비밀번호를 재설정하는 일을 막는다. (운영자는 OPERATOR_ALLOWED 에 없어 위에서 403)
      if (!requireAdminSession(req, res)) return;
      if (!id) {
        if (req.method === "GET")  return await listOperators(db, res);
        if (req.method === "POST") return await createOperator(db, await readBody(req), res);
      } else if (req.method === "PATCH") {
        return await updateOperator(db, await readBody(req), res, id);
      }
    }
    if (resource === "properties") {
      if (req.method === "GET")  return await listProperties(res, scope, req);
      if (req.method === "POST") return await upsertProperty(req, res);
    }
    if (resource === "anomaly-policy") return await handleAnomalyPolicy(req, res);
    if (resource === "jobs") {
      if (!id) {
        if (req.method === "GET")  return await listJobs(req, res, scope);
        if (req.method === "POST") return await syncJobs(req, res);
      } else {
        if (req.method === "GET") return await getJob(res, id, scope);
      }
    }
    if (resource === "dispatch") {
      const jobId = id ?? (await readBody(req)).job_id;
      if (req.method === "POST" && jobId) return await dispatchJob(res, jobId, scope);
    }
    if (resource === "jobs" && id && req.method === "PATCH") {
      const b = await readBody(req);
      // 기본 거부: 운영자는 취소(CANCELLED)만 가능. 그 밖의 모든 상태 변경(수동 배정·초기화 등)은 관리자 전용
      if (!isAdminScope(scope) && b.status !== "CANCELLED") {
        return sendJson(res, 403, { error: "관리자만 할 수 있어요", code: "FORBIDDEN" });
      }
      if (b.status === "CANCELLED") return await cancelJob(req, res, id, scope);
      if (b.status === "ASSIGNED") {
        const { rows: [targetJob] } = await db.query(`SELECT data_origin FROM cleaning_jobs WHERE id=$1`, [id]);
        if (!targetJob) return sendJson(res, 404, { error: "일정 없음" });
        if (targetJob.data_origin === "SIMULATED") {
          return sendJson(res, 409, { error: "시뮬레이션 일정은 외부 배정 처리를 하지 않습니다.", data_origin: "SIMULATED" });
        }
        // RF-22: 실제 숙소의 배정 완료는 활동 중인 담당자가 있어야 한다(RF-05.4 검사와 같은 규칙).
        // 비우거나, 없는 번호거나, 활동을 멈춘(삭제는 active=false) 담당자면 저장하지 않는다.
        const cleanerId = typeof b.assigned_cleaner_id === "string" ? b.assigned_cleaner_id.trim() : "";
        if (!cleanerId) return sendJson(res, 400, { error: "실제 숙소 배정에는 담당자가 필요해요", code: "CLEANER_REQUIRED" });
        const { rows: [cleaner] } = UUID_PATTERN.test(cleanerId)
          ? await db.query(`SELECT active FROM cleaners WHERE id=$1`, [cleanerId])
          : { rows: [] };
        if (!cleaner) return sendJson(res, 400, { error: "없는 담당자예요", code: "CLEANER_NOT_FOUND" });
        if (!cleaner.active) return sendJson(res, 400, { error: "활동하지 않는 담당자예요", code: "CLEANER_INACTIVE" });
        const { rows } = await db.query(
          `WITH updated AS (
             UPDATE cleaning_jobs SET status='ASSIGNED', assigned_cleaner_id=$1, google_event_id=$2, updated_at=NOW()
              WHERE id=$3 AND data_origin='REAL' AND status!='ASSIGNED'
              RETURNING id,status,property_id,cleaning_obligation_id,assigned_cleaner_id,updated_at
           )
           SELECT u.id,u.status,record_cleaning_assignment_history(
             u.property_id,u.cleaning_obligation_id,u.id,'ASSIGNED',u.assigned_cleaner_id,
             'ADMIN','MANUAL_ASSIGNMENT','job:'||u.id::text||':manual-assignment:'||u.updated_at::text,
             u.updated_at,jsonb_build_object('googleEventId',$2)
           ) AS assignment_history_recorded
             FROM updated u`,
          [cleanerId, b.google_event_id ?? null, id]
        );
        if (!rows.length) return sendJson(res, 409, { error: "이미 ASSIGNED 상태" });
        // 배정 완료 알림 발송 (GAP-004 fix) — 위에서 담당자를 확인했으므로 항상 보낸다
        await sendCompletionSmsToRest(db, id, cleanerId).catch((e) =>
          console.error(`[PATCH ASSIGNED] 완료 알림 실패:`, e.message)
        );
        return sendJson(res, 200, { ok: true, job: rows[0] });
      }
      if (b.status === "PENDING" && b._test_reset) {
        if (process.env.PROPOS_ENABLE_TEST_MUTATIONS !== "true") {
          return sendJson(res, 403, { error: "test mutation is disabled" });
        }
        // 테스트 전용: 잡을 PENDING으로 초기화 + 발송 내역 삭제
        await db.query(`DELETE FROM cleaning_notifs WHERE job_id=$1`, [id]);
        const { rows } = await db.query(
          `WITH updated AS (
             UPDATE cleaning_jobs
                SET status='PENDING',assigned_cleaner_id=NULL,
                    dispatch_after=NOW(),updated_at=NOW()
              WHERE id=$1
              RETURNING id,status,property_id,cleaning_obligation_id,updated_at
           )
           SELECT u.id,u.status,record_cleaning_assignment_history(
             u.property_id,u.cleaning_obligation_id,u.id,'UNASSIGNED',NULL,
             'SYSTEM','TEST_RESET','job:'||u.id::text||':test-reset:'||u.updated_at::text,
             u.updated_at,'{}'::jsonb
           ) AS assignment_history_recorded
             FROM updated u`,
          [id]
        );
        if (!rows.length) return sendJson(res, 404, { error: "잡 없음" });
        return sendJson(res, 200, { ok: true, job: rows[0] });
      }
    }
    if (resource === "stats")     return await getCleaningStats(req, res, scope);
    if (resource === "bootstrap") return await bootstrapBlockers(req, res);
    if (resource === "blockers" && req.method === "GET") return await listBlockers(req, res);
    if (resource === "ical-sync")    return await handleIcalSync(req, res, scope);
    if (resource === "gmail-watch")      return await registerGmailWatch(req, res);
    if (resource === "calendar-watch")   return await registerCalendarWatch(req, res);
    if (resource === "blocker-cleanup")  return await handleBlockerCleanup(req, res);
    if (resource === "calendar-scan")    return await handleCalendarScan(req, res);
    if (resource === "c") {
      req.actorType = "cleaner-link";
      const propId = id ?? req.query?.property_id;
      if (propId) return await handleConfirmRedirect(req, res, propId);
    }
    if (resource === "d") {
      req.actorType = "cleaner-link";
      const tok = token ?? id;
      if (tok) return await handleDecline(req, res, tok);
    }
    if (resource === "calendar-webhook") return await handleCalendarWebhook(req, res);
    if (resource === "gmail-webhook")    return await handleGmailWebhook(req, res);
    return sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    // 경로 전체(slug)는 남기지 않는다 — /d/<거절 토큰> 처럼 자격정보가 들어 있다. operation 은 첫 칸만(경계가 정함)
    return sendInternalError(res, err);
  }
}

export default withErrorBoundary("cleaning", handler);
