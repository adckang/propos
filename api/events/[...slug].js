/**
 * /api/events/* — 이벤트 전체 API
 *
 * POST /api/events           옛 수신 경로(eventService → Postgres·KV). 워처는 쓰지 않고, 운영에선 이 주소가
 *                            이 파일에 닿지 않는다(catch-all은 한 칸 이상만 받음 → 404)
 * POST /api/events/write     Pi watcher → 모든 이벤트 저장(워처가 쓰는 유일한 경로, Postgres만 — KV 없음)
 * GET  /api/events/history   기간별 이벤트 조회
 * GET  /api/events/:uuid     단일 이벤트 상세
 * POST /api/events/device-health    Pi watcher → 기기 점검 실행 저장 (docs/device_maintenance.md 11.3)
 * GET  /api/events/device-registry  Pi watcher → 기기 대장·사람 점검 날짜·사전 점검에 합류할 할 일 항목 읽기
 * GET  /api/events/device-maintenance        기기 관리 화면 — 로그인한 사람 몫의 숙소만 (docs/device_maintenance.md 10.5 ②)
 * POST /api/events/device-maintenance/:id    기기 관리 화면 — 정비 항목에 예정·조치함·보류 남기기(기기 제어 없음)
 * GET  /api/events/device-maintenance?view=monthly&month=YYYY-MM  월간 기기 점검(10.5 ③) — 달을 안 주면 지난달
 */

import { console } from "../../server/observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { Pool } from "pg";
import { kv } from "@vercel/kv";
import { randomUUID } from "node:crypto";
import { getPeriodRange } from "../../src/domain/reportingDomain.js";
import { periodCapabilities } from "../../src/domain/periodDomain.js";
import { queryEvents, insertEvent } from "../../src/infrastructure/eventRepository.js";
import { validateEvent, validateWriteEvent } from "../../src/domain/eventValidation.js";
import { processEvent } from "../../src/application/eventService.js";
import { notifyDeviceAlert, notifyEvent } from "../../server/slackNotifier.js";
import { hasWatcherSecret } from "../../server/watcherAuth.js";
import { DATA_PROFILE, resolveServerDataProfile } from "../../src/config/dataProfile.js";
import {
  DEVICE_OFFLINE_ANOMALY_EVENT_TYPES,
  GUEST_COMPLAINT_SENSOR_EVENT_TYPES,
  NOISE_ANOMALY_EVENT_TYPES,
  OPERATOR_ALERT_EVENT_TYPES,
  VACANT_ENERGY_ANOMALY_EVENT_TYPES,
} from "../../src/config/eventTypes.js";
import { reconcileNoiseSignal } from "../../server/noiseAnomalies.js";
import { reconcileVacantEnergySignal } from "../../server/vacantEnergyAnomalies.js";
import { reconcileDeviceOfflineSignal } from "../../server/deviceOfflineAnomalies.js";
import { reconcileGuestComplaintSensorSignal } from "../../server/guestComplaintAnomalies.js";
import { parseDeviceHealthPayload } from "../../src/domain/deviceCheckRunDomain.js";
import {
  applyOperatorAction, deviceMaintenanceOverview, deviceMonthlyReports, lastHumanCheckDates, listDeviceRegistry, listPrecheckItems,
  recordDeviceCheckRun, releaseImmediateAlert,
} from "../../server/deviceHealthStore.js";
import { kstMonthOf, kstMonthRange, previousKstMonth } from "../../src/domain/deviceMonthlyReportDomain.js";

import { requireScope } from "../../server/auth/operatorAuth.js";
import { canAccessProperty, scopeQueryIds } from "../../server/auth/operatorAccounts.js";
import { sendInternalError, withErrorBoundary } from "../../server/observability/httpBoundary.js";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 기기 넘기기 — 저장(커밋)이 끝난 뒤 지금 바로 1회 알림을 Slack 으로 보낸다(D-014 순서). 항목 이력에 이미 "알림"이 남아
// 다시 보내지 않으므로 한 번만 시도하고, 실패는 로그로 남긴다. 응답에는 Pi 가 HA 앱으로 보낼 제목·본문만 싣는다.
async function sendDeviceAlerts(db, alerts = []) {
  await Promise.all(alerts.map(async alert => {
    let failed = false;
    try {
      const { sent, skipped } = await notifyDeviceAlert(alert.text);
      failed = !sent && !skipped;
      if (!sent) console.error("[events/device-health] 기기 Slack 알림이 전달되지 않음:", alert.kind, alert.notificationId);
    } catch (err) {
      failed = true;
      console.error("[events/device-health] 기기 Slack 알림 실패:", alert.kind, alert.notificationId, err?.message ?? err);
    }
    // 보내기 실패는 "알림" 표시를 지워 다음 점검이 다시 보낸다(알림이 사라지지 않게)
    if (failed) {
      await releaseImmediateAlert(db, alert)
        .catch(err => console.error("[events/device-health] 알림 표시 되돌리기 실패:", alert.notificationId, err?.message ?? err));
    }
  }));
  return alerts.map(({ kind, title, message, notificationId }) => ({ kind, title, message, notificationId }));
}

function sendJson(res, status, body) {
  res.status(status).json(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return {}; }
}

async function ensureTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS events (
      id            UUID PRIMARY KEY,
      property_id   TEXT NOT NULL,
      type          TEXT NOT NULL,
      is_soft       BOOLEAN DEFAULT false,
      device_time   TIMESTAMPTZ NOT NULL,
      server_time   TIMESTAMPTZ DEFAULT NOW(),
      data          JSONB,
      status        TEXT DEFAULT 'pending',
      notified_at   TIMESTAMPTZ,
      UNIQUE (property_id, type, device_time)
    )
  `);
}

async function handler(req, res) {
  const action = (req.query?.slug
    ? (Array.isArray(req.query.slug) ? req.query.slug[0] : req.query.slug)
    : (req.url || "").split("?")[0].split("/").filter(Boolean)[2]) || "";

  if (resolveServerDataProfile(process.env) === DATA_PROFILE.DEMO) {
    return sendJson(res, 403, { error: "demo profile is read-only", dataProfile: "demo" });
  }

  const db = new Pool({ connectionString: process.env.POSTGRES_URL });

  try {
    // Both machine-ingestion branches use the same credential; GET keeps its
    // existing operator/session scope below. Do not expose a new root route.
    const machineRoute = (req.method === "POST" && (!action || action === "write" || action === "device-health"))
      || (req.method === "GET" && action === "device-registry");
    if (machineRoute) {
      // 워처와 같은 확인(RF-21) — 서버 값이 비면 거절, 비교 시간으로 키가 새지 않게 해시 비교
      if (!hasWatcherSecret(req.headers, process.env)) {
        return sendJson(res, 401, { error: "Unauthorized" });
      }
      req.actorType = "pi";
    }

    // POST /api/events/device-health — Pi 기기 점검 실행(결과·건강 기록) 저장 → 정비 항목 갱신 → 지금 바로 1회 알림(10.1).
    // 형식이 틀리면 400 — Pi 는 400·422 를 버리고 다음 실행을 보낸다(같은 실행을 영원히 다시 보내지 않게).
    if (action === "device-health" && req.method === "POST") {
      const parsed = parseDeviceHealthPayload(await readBody(req), Date.now());
      if (!parsed.ok) return sendJson(res, 400, { error: "Invalid device health run", issues: parsed.errors.slice(0, 20) });
      try {
        const stored = await recordDeviceCheckRun(db, parsed.value);
        const alerts = await sendDeviceAlerts(db, stored.alerts ?? []);
        return sendJson(res, stored.status === "duplicate" ? 200 : 201, { ...stored, alerts });
      } catch (err) {
        if (err?.code === "23503") return sendJson(res, 422, { error: "Unknown property" });
        throw err;
      }
    }

    // GET /api/events/device-registry?property_id= — Pi 가 점검에 쓸 기기 대장, 사람 점검을 마지막으로 한 날, 사전 점검에 합류할 할 일 항목
    if (action === "device-registry" && req.method === "GET") {
      const propertyId = typeof req.query?.property_id === "string" ? req.query.property_id.trim() : "";
      if (!propertyId || propertyId.length > 60) return sendJson(res, 400, { error: "property_id required" });
      const [entries, humanCheckDates, openItems] = await Promise.all([
        listDeviceRegistry(db, propertyId),
        lastHumanCheckDates(db, propertyId),
        listPrecheckItems(db, propertyId),
      ]);
      return sendJson(res, 200, { propertyId, entries, humanCheckDates, openItems });
    }

    // POST /api/events — 옛 수신 경로. 워처는 /write만 쓰고 운영에선 여기 닿지 않는다(머리말)
    if (!action && req.method === "POST") {
      const body = await readBody(req);
      const validation = validateEvent(body);
      if (!validation.success) {
        return sendJson(res, 400, {
          error: "Invalid event",
          issues: validation.error.issues.map((i) => i.message),
        });
      }
      const result = await processEvent(validation.data, { db, kv, notify: notifyEvent });
      if (result.status === "duplicate") return sendJson(res, 409, { status: "duplicate" });
      return sendJson(res, 201, { status: result.status, id: result.id });
    }

    // POST /api/events/write — Pi 워처의 모든 이벤트 저장
    if (action === "write" && req.method === "POST") {
      const body = await readBody(req);
      if (!body?.type || !body?.property_id || !body?.device_time) {
        return sendJson(res, 400, { error: "Missing required fields: type, property_id, device_time" });
      }
      const validation = validateWriteEvent(body);
      if (!validation.success) {
        return sendJson(res, 400, { error: "Invalid event", issues: validation.error.issues.map(i => i.message) });
      }
      const { type, is_soft, device_time, property_id, data, source_system, source_ref } = validation.data;
      await ensureTable(db);
      const event = {
        id:          randomUUID(),
        property_id,
        type,
        is_soft:     is_soft ?? false,
        device_time: new Date(device_time),
        data:        data ?? null,
        source_system,
        source_ref,
      };
      const result = await insertEvent(db, event, is_soft ?? false);
      let anomalyResult = null;
      let storedEventId = result.id;
      const isAnomalySignal = NOISE_ANOMALY_EVENT_TYPES.has(type)
        || VACANT_ENERGY_ANOMALY_EVENT_TYPES.has(type)
        || DEVICE_OFFLINE_ANOMALY_EVENT_TYPES.has(type)
        || GUEST_COMPLAINT_SENSOR_EVENT_TYPES.has(type);
      if (isAnomalySignal) {
        if (!storedEventId) {
          const { rows: [stored] } = await db.query(
            "SELECT id FROM events WHERE property_id=$1 AND type=$2 AND device_time=$3",
            [property_id, type, event.device_time],
          );
          storedEventId = stored?.id ?? null;
        }
        if (!storedEventId) throw new Error("저장된 이상 신호를 찾을 수 없습니다");
        const reconcile = NOISE_ANOMALY_EVENT_TYPES.has(type)
          ? reconcileNoiseSignal
          : VACANT_ENERGY_ANOMALY_EVENT_TYPES.has(type)
            ? reconcileVacantEnergySignal
            : DEVICE_OFFLINE_ANOMALY_EVENT_TYPES.has(type)
              ? reconcileDeviceOfflineSignal
              : reconcileGuestComplaintSensorSignal;
        anomalyResult = await reconcile(db, {
          eventId: storedEventId,
          propertyId: property_id,
          type,
          occurredAt: event.device_time,
          data,
        });
        if (anomalyResult.alertLabel) {
          try {
            const { sent } = await notifyEvent(storedEventId, property_id, type, {
              signal: AbortSignal.timeout(5_000),
              label: anomalyResult.alertLabel,
            });
            if (!sent) console.error("[events/write] 이상 Slack 알림이 전달되지 않음:", type, storedEventId);
          } catch (err) { console.error("[events/write] 이상 Slack 알림 실패:", type, storedEventId, err?.message ?? err); }
        }
      }
      // RF-28: 운영자 알림이 필요한 문제는 처음 저장될 때 한 번 Slack 링크 — 재전송은 DB 중복(inserted=false)이라 다시 보내지 않는다
      // 한 번만 시도한다(재전송은 중복이라 다시 오지 않는다) — 실패는 로그로 남긴다. 5초 제한: Pi의 요청 제한(10초) 안에 응답한다
      if (result.inserted && OPERATOR_ALERT_EVENT_TYPES.has(type)) {
        try {
          const { sent } = await notifyEvent(result.id, property_id, type, { signal: AbortSignal.timeout(5_000) });
          if (!sent) console.error("[events/write] 운영자 Slack 알림이 전달되지 않음:", type, result.id);
        } catch (err) { console.error("[events/write] 운영자 Slack 알림 실패:", type, result.id, err?.message ?? err); }
      }
      return sendJson(res, 200, anomalyResult ? { ...result, anomaly: anomalyResult } : result);
    }

    // POST /api/events/device-maintenance/:id — 기기 관리 화면에서 누른 예정·조치함·보류. 로그인한 사람 몫의 숙소만(D-034·D-035).
    // 기록만 바꾼다 — 기기를 켜고 끄지 않는다. 범위 밖·허브 항목(운영자)은 없는 것처럼 404.
    if (action === "device-maintenance" && req.method === "POST") {
      const scope = await requireScope(req, res, db);
      if (!scope) return;
      const slug = Array.isArray(req.query?.slug) ? req.query.slug : String(req.query?.slug ?? "").split("/");
      const itemId = typeof slug[1] === "string" ? slug[1] : "";
      const body = await readBody(req);
      const result = await applyOperatorAction(db, {
        itemId, action: typeof body?.action === "string" ? body.action : "", input: body?.input ?? {}, scope,
      });
      return sendJson(res, result.status, result.body);
    }

    // GET only beyond this point
    if (req.method !== "GET") return sendJson(res, 405, { error: "Method Not Allowed" });

    // D-033/D-034: 조회(GET)는 로그인한 사람만, 그리고 그 사람 몫의 숙소만.
    // (POST 수신·write 는 Pi 워처 같은 기계 호출이라 위에서 이미 처리 — 기존 PROPOS_PI_SECRET 방식 유지)
    const scope = await requireScope(req, res, db);
    if (!scope) return;

    // GET /api/events/history
    if (action === "history") {
      const { period = "this_week", property_id, limit = "50" } = req.query;
      // 기간 허용·범위는 레포트(/api/stats)와 같은 규칙 — 허용은 periodCapabilities 표, 범위는 KST 달력의 getPeriodRange.
      // "now"는 레포트처럼 오늘(KST) 하루다(예전엔 UTC 하루라 한국 오전 9시 전에는 어제 날짜를 줬다).
      if (typeof period !== "string" || !periodCapabilities(period).stats) {
        return sendJson(res, 400, { error: `invalid period: ${period}` });
      }
      const limitNum = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
      const range = getPeriodRange(period === "now" ? "today" : period);
      const events = await queryEvents(db, range, scopeQueryIds(scope, property_id ? [property_id] : null));
      return sendJson(res, 200, { events: events.slice(0, limitNum), total: events.length });
    }

    // GET /api/events/device-maintenance — 기기 관리 화면 값(안심 줄·정비 목록·기기 목록), 로그인한 사람 몫의 숙소만
    // ?view=monthly&month=YYYY-MM — 월간 기기 점검(10.5 ③). 달을 안 주면 지난달, 앞으로의 달은 400.
    if (action === "device-maintenance") {
      if (req.query?.view === "monthly") {
        const now = new Date();
        const month = req.query.month === undefined ? previousKstMonth(now) : req.query.month;
        if (typeof month !== "string" || !kstMonthRange(month) || month > kstMonthOf(now)) {
          return sendJson(res, 400, { error: "month 는 YYYY-MM(이번 달까지)이어야 해요" });
        }
        const properties = await deviceMonthlyReports(db, scope, { month, now });
        return sendJson(res, 200, { month, properties, generatedAt: now.toISOString() });
      }
      const properties = await deviceMaintenanceOverview(db, scope);
      return sendJson(res, 200, { properties, generatedAt: new Date().toISOString() });
    }

    // GET /api/events/:uuid
    if (UUID_RE.test(action)) {
      const result = await db.query("SELECT * FROM events WHERE id = $1", [action]);
      // 허용 밖 숙소의 이벤트는 "없는 것"과 똑같이 404 (존재 여부도 알려주지 않는다)
      if (result.rows.length === 0 || !canAccessProperty(scope, result.rows[0].property_id)) return sendJson(res, 404, { error: "Event not found" });
      return sendJson(res, 200, result.rows[0]);
    }

    return sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    return sendInternalError(res, err);
  } finally {
    await db.end();
  }
}

export default withErrorBoundary("events", handler);
