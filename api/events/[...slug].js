/**
 * /api/events/* — 이벤트 전체 API
 *
 * POST /api/events/write     Pi watcher → 모든 이벤트 저장(워처가 쓰는 유일한 수신 경로, Postgres만 — KV 없음)
 *                            뿌리 주소 POST /api/events 의 옛 수신 경로(eventService → Postgres·KV)는 2026-12-14에 지웠다
 *                            퇴실 기록(scheduled_checkout_reached)이면 그 숙소 워처에 지금 예약을 곧바로 보낸다(PREP-07)
 * GET  /api/events/history   기간별 이벤트 조회
 * GET  /api/events/:uuid     단일 이벤트 상세
 * POST /api/events/device-health    Pi watcher → 기기 점검 실행 저장 (docs/device_maintenance.md 11.3)
 * GET  /api/events/device-registry  Pi watcher → 기기 대장·사람 점검 날짜·사전 점검에 합류할 할 일 항목 읽기
 * GET  /api/events/device-maintenance        기기 관리 화면 — 로그인한 사람 몫의 숙소만 (docs/device_maintenance.md 10.5 ②)
 * POST /api/events/device-maintenance/:id    기기 관리 화면 — 정비 항목에 예정·조치함·보류 남기기(기기 제어 없음)
 * GET  /api/events/device-maintenance?view=monthly&month=YYYY-MM  월간 기기 점검(10.5 ③) — 달을 안 주면 지난달
 * POST /api/events/tunnel-alert     Cloudflare 터널 상태 알림 → 서버가 워처에 직접 묻고 감시 멈춤·다시 정상을 남긴다(DM-23,
 *                                   docs/device_maintenance.md 13절 11번). 비밀값 헤더 cf-webhook-auth = PROPOS_CF_WEBHOOK_SECRET
 * GET  /api/events/health?key=…      층별 살아 있음(DM-Q4, 13절 12번) — 외부 감시 서비스가 몇 분마다 묻는다. 웹 → 집 가는 길 → 워처
 *                                   → HA → 기기 점검 순으로 처음 끊긴 층을 답한다(끊기면 503). 바뀔 때만 DM-23 기록·Slack. key = PROPOS_HEALTH_KEY
 * POST /api/events/home-beacon       집 안 신호(DM-Q5, 13절 13번) — HA 본체가 5분마다 "살아 있음 + Cloudflared·SSH 애드온·워처 상태"를
 *                                   보낸다. Pi 마다 마지막 하나를 KV 에(DB 안 씀). 터널이 끊겼을 때 층별 확인·정기 작업이 이것으로 더 가른다.
 *                                   헤더 x-pi-secret = PROPOS_PI_SECRET(워처와 같은 공유키)
 */

import { console } from "../../server/observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { Pool } from "pg";
import { pgConnectionString } from "../../server/db/pgConnectionString.js"; // sslmode 를 verify-full 로(DEC-38)
import { randomUUID } from "node:crypto";
import { getPeriodRange } from "../../src/domain/reportingDomain.js";
import { periodCapabilities } from "../../src/domain/periodDomain.js";
import { queryEvents, insertEvent } from "../../src/infrastructure/eventRepository.js";
import { validateWriteEvent } from "../../src/domain/eventValidation.js";
import { notifyDeviceAlert, notifyEvent } from "../../server/cleaning/_slack.js"; // 서버 Slack 출구 하나 — 가린 뒤 보낸다(ALR.1.1)
import { hasWatcherSecret } from "../../server/watcherAuth.js";
import {
  checkWatchersNow, cloudflareAlertSummary, hasCloudflareWebhookSecret, hasHealthKey, homeBeaconUrl, homeSignalsFromEnv,
  livenessAnswer, livenessGateFromEnv, parseHomeBeacon,
} from "../../server/watcherLiveness.js"; // 감시 멈춤(DM-23)·층별 살아 있음(DM-Q4)·집 안 신호(DM-Q5)
import { pushReservationAfterCheckout } from "../../server/watcherReservationSync.js"; // 퇴실 기록 → 그 숙소 워처에 지금 예약(PREP-07)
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
import { markRetryRequest, sendInternalError, withErrorBoundary } from "../../server/observability/httpBoundary.js";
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
  const requestStartedAt = Date.now(); // 퇴실 뒤 예약 전달이 Pi 응답 마감을 이 시각부터 센다(PREP-07)
  const action = (req.query?.slug
    ? (Array.isArray(req.query.slug) ? req.query.slug[0] : req.query.slug)
    : (req.url || "").split("?")[0].split("/").filter(Boolean)[2]) || "";

  if (resolveServerDataProfile(process.env) === DATA_PROFILE.DEMO) {
    return sendJson(res, 403, { error: "demo profile is read-only", dataProfile: "demo" });
  }

  const db = new Pool({ connectionString: pgConnectionString() });

  try {
    // POST /api/events/tunnel-alert — Cloudflare 가 집 터널이 끊기거나 돌아왔다고 알린다(13절 11번).
    // 알림 내용은 믿지 않는다(형식이 문서에 없다) — 깨우는 신호로만 쓰고 서버가 워처에 직접 묻는다. 워처·HA 연결이 아직 켜지는
    // 중이면(502·504·HA 미연결 — 터널이 돌아온 직후) 8초 뒤 두 번 더 묻는다. 응답에는 주소 없이 Pi 마다 결과만.
    if (action === "tunnel-alert" && req.method === "POST") {
      if (!process.env.PROPOS_CF_WEBHOOK_SECRET) return sendJson(res, 503, { error: "Tunnel alert webhook not configured" });
      if (!hasCloudflareWebhookSecret(req.headers, process.env)) return sendJson(res, 401, { error: "Unauthorized" });
      req.actorType = "cloudflare";
      const body = await readBody(req);
      console.warn(`[tunnel-alert] Cloudflare 알림: ${cloudflareAlertSummary(body)}`);
      const { results } = await checkWatchersNow(db, { retries: 2, retryDelayMs: 8_000, label: "tunnel-alert" });
      return sendJson(res, 200, { ok: true, watchers: results.map(({ status, properties }) => ({ status, properties })) });
    }

    // GET /api/events/health?key=… — 층별 살아 있음(13절 12번). 외부 감시 서비스가 몇 분마다 부른다.
    // 이 주소가 답하면 1층(웹)은 산 것이고, 서버가 워처에 물어 아래층을 차례로 본다. 끊겨 보이면 5초 뒤 한 번 더 묻는다(흔들림).
    // 결과가 바뀔 때만 DM-23 기록·Slack(KV 에 지난 결과 하나) — 몇 분마다 DB 를 깨우지 않는다. 응답에 주소·숙소 이름은 없다.
    // HEAD 도 같은 답(상태 번호만) — UptimeRobot 이 HEAD 로 먼저 묻는다(405 를 받으면 GET 으로 다시 물어 요청이 둘이 됐다).
    if (action === "health" && (req.method === "GET" || req.method === "HEAD")) {
      res.setHeader("Cache-Control", "no-store");
      if (!process.env.PROPOS_HEALTH_KEY) return sendJson(res, 503, { error: "Health check not configured" });
      const key = typeof req.query?.key === "string" ? req.query.key
        : new URLSearchParams(String(req.url || "").split("?")[1] || "").get("key");
      if (!hasHealthKey(key, process.env)) return sendJson(res, 401, { error: "Unauthorized" });
      req.actorType = "monitor";
      const gate = await livenessGateFromEnv(process.env);
      const answer = livenessAnswer(await checkWatchersNow(db, { retries: 1, retryDelayMs: 5_000, retryAnyFailure: true, gate, label: "health" }));
      // 집에 물어 "집 쪽이 끊겼다"는 답은 서버 고장이 아니다 — 서버 오류 기록·밤 결산에 넣지 않는다(멈춤은 DM-23 이 알린다).
      // 묻지도 못한 것(워처 주소 없음·서버 안의 실패)은 사람이 고칠 일이라 그대로 남긴다.
      if (answer.homeDown) markRetryRequest(res);
      return sendJson(res, answer.status, answer.body);
    }

    // POST /api/events/home-beacon — 집 안 신호(DM-Q5). HA 본체가 보낸다(애드온과 따로 돌아 터널이 끊겨도 보낸다).
    // 마지막 하나만 KV 에 둔다 — DB 를 깨우지 않고 알림도 보내지 않는다. 판단은 층별 확인·정기 작업이 터널이 끊겼을 때 한다.
    if (action === "home-beacon" && req.method === "POST") {
      if (!hasWatcherSecret(req.headers, process.env)) return sendJson(res, 401, { error: "Unauthorized" });
      req.actorType = "pi"; // 같은 Pi 의 공유키 — HA 가 그 키로 보낸다
      const parsed = parseHomeBeacon(await readBody(req));
      if (!parsed.ok) return sendJson(res, 400, { error: "Invalid home beacon", issue: parsed.error });
      const url = homeBeaconUrl(parsed.beacon.property, process.env);
      if (!url) return sendJson(res, 404, { error: "No watcher for this property" });
      const signals = await homeSignalsFromEnv(process.env);
      if (signals.unavailable) return sendJson(res, 503, { error: "Home beacon store not configured" });
      await signals.put(url, parsed.beacon);
      return sendJson(res, 200, { ok: true });
    }

    // Pi machine routes share one credential; GET keeps its existing
    // operator/session scope below. Do not expose a new root route.
    const machineRoute = (req.method === "POST" && (action === "write" || action === "device-health"))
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
      // PREP-07: 퇴실을 받으면 그 숙소 워처에 곧바로 지금 예약(같은 날 교대면 다음 손님)과 그날 청소 일정을 보낸다 — 정기 작업은
      // 밤에야 보낸다. 다시 온 같은 기록(중복)에도 보낸다. 실패해도 저장 응답은 그대로 — 500이면 Pi가 같은 기록을 계속 다시 보낸다.
      // 기록의 시각(= 예정 퇴실 시각)은 Pi 시계가 조금 빠를 때 기준으로, 요청을 받은 시각은 Pi 응답 마감에 쓴다
      if (type === "scheduled_checkout_reached") {
        try { await pushReservationAfterCheckout(db, property_id, { checkoutAt: event.device_time, requestStartedAt }); }
        catch (err) { console.error("[events/write] 퇴실 뒤 워처 예약 전달 실패:", property_id, err?.message ?? err); }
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
