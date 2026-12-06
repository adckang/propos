/**
 * /api/monitoring/config  — POST: Pi 워처로 설정 전달
 * /api/monitoring/state   — GET/POST/PUT: Pi 워처 roomState 중계
 * /api/monitoring/event   — POST: Pi가 청소·정비 전환과 센서 준비를 처리
 *
 * slug[0] = "config" | "state" | "event"
 */

import { console } from "../../server/observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { DATA_PROFILE, resolveServerDataProfile } from "../../src/config/dataProfile.js";

import { requireAdminSession, requireScope } from "../../server/auth/operatorAuth.js";
import { ADMIN_SCOPE, isAdminScope } from "../../server/auth/operatorAccounts.js";
import { createWatcherPropertyLookup, operatorMayUseWatcher, resolveWatcherUrl, sendWatcherFailure, sendWatcherUnreachable, watcherRequestHeaders, watcherRejectedServer, watcherResponseError, WATCHER_AUTH_REJECTED } from "../../server/auth/watcherScope.js";
import { _setAuthDbForTest, getAuthDb } from "../../server/auth/authDb.js";
import { withErrorBoundary } from "../../server/observability/httpBoundary.js";

let watcherLookup = createWatcherPropertyLookup();
/** 테스트 전용 주입 */
export function _setForTest({ db: fakeDb, lookup } = {}) { _setAuthDbForTest(fakeDb); watcherLookup = lookup ?? createWatcherPropertyLookup(); }

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
    try { return JSON.parse(req.body.toString()); } catch { return {}; }
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return {}; }
}

async function handler(req, res) {
  if (resolveServerDataProfile(process.env) === DATA_PROFILE.DEMO) {
    return sendJson(res, 403, { error: "demo profile cannot access the Pi watcher", dataProfile: "demo" });
  }
  const action = (req.query?.slug
    ? (Array.isArray(req.query.slug) ? req.query.slug[0] : req.query.slug)
    : (req.url || "").split("?")[0].split("/").filter(Boolean)[2]) || "";
  const doorEntityId = action === "state" && req.method === "GET" ? req.query?.doorEntityId : undefined;
  const wantsDoorObservation = doorEntityId !== undefined;

  // 도어 관측값에는 인증 전환 모드에서도 서명된 관리자 세션을 요구한다.
  let scope;
  if (wantsDoorObservation) {
    if (!requireAdminSession(req, res)) return;
    res.setHeader("Cache-Control", "private, no-store");
    if (typeof doorEntityId !== "string" || !/^binary_sensor\.[a-z0-9_]+$/.test(doorEntityId)) {
      return sendJson(res, 400, { error: "Invalid door entity ID" });
    }
    scope = ADMIN_SCOPE;
  } else {
    try { scope = await requireScope(req, res, getAuthDb); }
    catch (err) { console.error("[monitoring] 신원 확인 실패:", err.message); return sendJson(res, 503, { error: "잠시 후 다시 시도해주세요" }); }
    if (!scope) return;
  }

  if (!isAdminScope(scope)) {
    if (!(action === "state" && req.method === "GET")) return sendJson(res, 403, { error: "관리자만 할 수 있어요", code: "FORBIDDEN" });
    // 이름표(watcherId)만이 아니라, 우리가 실제로 호출할 주소가 "그 숙소를 보고한 워처"와 같아야 한다
    const wantedWatcher = req.query?.watcherId;
    // 값싼 형식 검사를 먼저 — 워처 id 가 없는 요청(5초마다 오는 폴링)이 워처 목록 조회까지 가지 않게
    if (typeof wantedWatcher !== "string" || !wantedWatcher || !operatorMayUseWatcher(scope, await watcherLookup(), wantedWatcher, resolveWatcherUrl)) {
      return sendJson(res, 403, { error: "이 숙소의 워처가 아니에요", code: "FORBIDDEN" });
    }
  }

  const watcherId = req.query?.watcherId ?? null;
  const watcherUrl = resolveWatcherUrl(watcherId);

  if (!watcherUrl) {
    sendJson(res, 503, { error: "PROPOS_WATCHER_URL not configured" });
    return;
  }

  try {
    if (action === "config" || action === "event") {
      if (req.method !== "POST") { sendJson(res, 405, { error: "Method not allowed" }); return; }
      const body = await readBody(req);
      const upstream = `${watcherUrl.replace(/\/$/, "")}/api/monitoring/${action}`;
      const r = await fetch(upstream, {
        method: "POST",
        headers: watcherRequestHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      if (watcherRejectedServer(r.status)) { sendJson(res, 502, WATCHER_AUTH_REJECTED); return; }
      const result = await r.json().catch(() => ({}));
      // 워처의 5xx 는 원문을 넘기지 않는다(RF-62) — 4xx 는 워처가 정한 입력 오류 문장이라 그대로
      if (r.status >= 500) return sendWatcherFailure(res, "워처가 요청을 처리하지 못했어요", watcherResponseError(r.status, result), r.status);
      sendJson(res, r.status, result);
      return;
    }

    if (action === "state") {
      const upstream = `${watcherUrl.replace(/\/$/, "")}/api/monitoring/state`
        + (wantsDoorObservation ? `?${new URLSearchParams({ doorEntityId })}` : "");
      const options = { method: req.method, headers: watcherRequestHeaders({ "Content-Type": "application/json" }) };
      if (req.method === "POST" || req.method === "PUT") {
        options.body = JSON.stringify(await readBody(req));
      }
      const r = await fetch(upstream, options);
      if (watcherRejectedServer(r.status) && isAdminScope(scope)) { sendJson(res, 502, WATCHER_AUTH_REJECTED); return; }
      const body = await r.json().catch(() => ({}));
      // 워처의 오류 문장은 넘기지 않는다 — 운영자에게는 어떤 실패든, 관리자에게는 5xx(RF-62). 원인은 서버 로그에만
      if (!r.ok && (r.status >= 500 || !isAdminScope(scope))) {
        return sendWatcherFailure(res, "워처에서 상태를 가져오지 못했어요", watcherResponseError(r.status, body), r.status);
      }
      if (!wantsDoorObservation && body && typeof body === "object") delete body.doorObservation;
      sendJson(res, r.status, body);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    // 연결 오류 문장에는 워처 주소가 섞일 수 있다 — 관리자에게도 고정 문장 + 요청 번호(503), 원인은 서버 로그에만(RF-62)
    sendWatcherUnreachable(res, err);
  }
}

export default withErrorBoundary("monitoring", handler);
