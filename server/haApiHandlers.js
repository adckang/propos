import { callHaService, getHaState, getHaStates, getHaAllStates, renderHaTemplate, getHaHistory } from "./haProxy.js";
import { DependencyError, ValidationError, isAppError } from "../src/domain/appError.js";
// 잡힌 오류는 공통 경계로 — 입력 오류(ValidationError)는 400 과 그 문장, 그 밖은 5xx 고정 문장 + 요청 번호(HA 응답 원문은 로그에만, 가려서)
import { sendInternalError } from "./observability/httpBoundary.js";

/**
 * HA 쪽 실패를 워처와 같은 규칙(RF-62)으로 — HA 가 실패로 답하면 502, 닿지 못하면(연결 실패·시간 초과) 503, 그 밖은 그대로(500).
 * haProxy.js 는 Pi 와 같이 쓰는 파일이라 일반 Error(`HA 530: …`·`HA template 530: …`)를 던진다 — 여기서 가른다.
 * 밤 결산의 500 은 "예상 못 한 오류"로 읽히므로, 집의 HA 터널이 끊긴 것(Cloudflare 530)을 500 으로 남기지 않는다.
 */
/** 집 터널이 끊겨(Cloudflare 530) HA 에 닿지 못한 것 — 감시 멈춤(DM-23)·층별 확인이 알리므로 서버 오류 기록(밤 결산)에서 뺀다 */
export const isHomeOutage = error => /^HA (?:template )?530:/.test(error?.message ?? "");
const homeOutage = error => ({ reportedElsewhere: isHomeOutage(error) });

function haFailure(error) {
  if (isAppError(error)) return error;
  const answered = /^HA (?:template )?(\d{3}):/.exec(error?.message ?? "");
  if (answered) return new DependencyError("UPSTREAM_BAD_RESPONSE", `HA answered ${answered[1]}`, { status: 502, cause: error });
  const unreachable = (error?.name === "TypeError" && error.message === "fetch failed") || ["AbortError", "TimeoutError"].includes(error?.name);
  return unreachable ? new DependencyError("DEPENDENCY_UNAVAILABLE", "HA unreachable", { cause: error }) : error;
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") {
    return req.body;
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  if (chunks.length === 0) return {};

  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

async function handleService(body) {
  const { domain, service, data } = body || {};
  if (!domain || !service) throw new ValidationError("VALIDATION_FAILED", "domain and service are required");
  await callHaService(domain, service, data || {});
  return { ok: true };
}

async function handleState(entityId) {
  if (!entityId) throw new ValidationError("VALIDATION_FAILED", "entityId is required");
  return { state: await getHaState(entityId) };
}

async function handleStates(body) {
  const { entityIds } = body || {};
  if (entityIds != null && !Array.isArray(entityIds)) throw new ValidationError("VALIDATION_FAILED", "entityIds must be an array");
  return { states: await getHaStates(entityIds || []) };
}

async function handleTemplate(body) {
  const { template } = body || {};
  if (!template) throw new ValidationError("VALIDATION_FAILED", "template is required");
  return { result: await renderHaTemplate(template) };
}

async function handleHistory(searchParams) {
  const entityId = searchParams.get('entityId');
  const start    = searchParams.get('start');
  if (!entityId || !start) throw new ValidationError("VALIDATION_FAILED", "entityId and start required");
  return { history: await getHaHistory(entityId, start) };
}

export async function handleNodeHaRequest(req, res) {
  try {
    const url = new URL(req.url, "http://localhost");

    if (req.method === "POST" && url.pathname === "/api/ha/service") {
      const payload = await handleService(await readJsonBody(req));
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/ha/state") {
      const payload = await handleState(url.searchParams.get("entityId"));
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/ha/states") {
      const payload = await handleStates(await readJsonBody(req));
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/ha/template") {
      const payload = await handleTemplate(await readJsonBody(req));
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/ha/history") {
      const payload = await handleHistory(url.searchParams);
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/ha/all-states") {
      const states = await getHaAllStates();
      sendJson(res, 200, { states });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendInternalError(res, haFailure(error), { service: "ha", ...homeOutage(error) });
  }
}

export async function handleVercelService(req, res) {
  try {
    sendJson(res, 200, await handleService(await readJsonBody(req)));
  } catch (error) {
    sendInternalError(res, haFailure(error), { service: "ha", ...homeOutage(error) });
  }
}

export async function handleVercelState(req, res) {
  try {
    sendJson(res, 200, await handleState(req.query?.entityId));
  } catch (error) {
    sendInternalError(res, haFailure(error), { service: "ha", ...homeOutage(error) });
  }
}

export async function handleVercelStates(req, res) {
  try {
    sendJson(res, 200, await handleStates(await readJsonBody(req)));
  } catch (error) {
    sendInternalError(res, haFailure(error), { service: "ha", ...homeOutage(error) });
  }
}

export async function handleVercelTemplate(req, res) {
  try {
    sendJson(res, 200, await handleTemplate(await readJsonBody(req)));
  } catch (error) {
    sendInternalError(res, haFailure(error), { service: "ha", ...homeOutage(error) });
  }
}

export async function handleVercelAllStates(req, res) {
  try {
    const states = await getHaAllStates();
    sendJson(res, 200, { states });
  } catch (error) {
    sendInternalError(res, haFailure(error), { service: "ha", ...homeOutage(error) });
  }
}

export async function handleVercelHistory(req, res) {
  try {
    // 쿼리 전체를 인코딩 없이 이어붙여 다시 파싱하면, 다른 파라미터 값에 섞인 "&entityId=…" 가 진짜 entityId 를 덮어쓴다
    // (운영자 검사가 본 값과 실제 조회 값이 달라지는 우회). entityId·start 두 개만 정확히 꺼내 인코딩해서 쓴다.
    const q = typeof req.query === 'object' && req.query ? req.query : {};
    const params = new URLSearchParams();
    if (typeof q.entityId === 'string') params.set('entityId', q.entityId);
    if (typeof q.start === 'string') params.set('start', q.start);
    sendJson(res, 200, await handleHistory(params));
  } catch (error) {
    sendInternalError(res, haFailure(error), { service: "ha", ...homeOutage(error) });
  }
}
