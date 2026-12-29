/**
 * API 오류 경계 — error_observability.md 8절 3·4번(요청 번호·오류 응답 어댑터), ERR-L02(중앙 오류 처리).
 *
 * api/* 의 default handler 를 withErrorBoundary(service, handler) 로 감싼다.
 * 1. 요청마다 요청 번호(requestId, `req_` + 12자리)를 만들고 응답 헤더 X-Request-Id 로 돌려준다.
 * 2. 오류 응답(4xx·5xx JSON 본문에 문자열 error 가 있을 때)에 code·requestId 를 덧붙인다 — error 문자열은 그대로
 *    (2026-12-06 사용자 결정 "덧붙이기"). res.status().json() 과 Node 방식 res.statusCode + res.end(JSON) 둘 다.
 * 3. 핸들러가 던진 오류는 sendInternalError 로 — 5xx 응답에는 고정 문장 + 요청 번호만 싣고(사용자 결정 "바꾼다"),
 *    원인은 가린 구조화 로그 한 줄에만 남긴다.
 * 4. 5xx 응답은 요청 번호로 찾을 수 있게 구조화 로그 한 줄을 남긴다(4xx 는 남기지 않는다 — 소음).
 * 5. 핸들러를 요청 맥락(requestContext.js) 안에서 실행한다 — 그 요청이 부르는 함수의 로그에 같은 요청 번호·호출자가 붙는다.
 * 6. 5xx 응답은 KV 에 한 번 남긴다(serverErrorLedger.js, DEC-35 — 운영 로그는 1시간만 남는다). 응답을 끝내기 전에 쓰기를 마친다 —
 *    응답이 나간 뒤의 일은 Vercel 이 멈출 수 있다(최대 1.5초, 같은 곳 반복은 쓰지 않으니 기다리지도 않는다).
 *    응답을 보낸 뒤에 난 오류(200 을 보내고 나서 실패)도 남긴다 — 이때는 응답이 이미 나가 최선만.
 *    고장이 아니라 "나중에 다시 보내 달라"고 일부러 답하는 5xx(markRetryRequest)는 남기지 않는다 — 밤 결산이 헛경고를 싣는다.
 *    거꾸로 4xx 라도 사람이 고쳐야 하는 거절(code 목록의 ledger 칸 — Pi·서버 이상 기준 어긋남)은 로그 한 줄과 함께 남긴다(DEC-41).
 *
 * HTML 페이지·빈 본문·이미지 같은 JSON 이 아닌 응답은 건드리지 않는다(헤더만 붙는다).
 */
import { randomBytes } from 'node:crypto';
import { isAppError } from '../../src/domain/appError.js';
import { defaultCodeForStatus, ledgerLabelFor } from './errorCatalog.js';
import { logStructured } from './logger.js';
import { actorTypeOf, currentRequestContext, runWithRequestContext } from './requestContext.js';
import { causeLine, startServerErrorRecord } from './serverErrorLedger.js';

const contexts = new WeakMap();
const OPERATION_SEGMENT = /^[a-z][a-z0-9-]{0,40}$/;
// 경로 이름처럼 보여도 UUID·긴 숫자 ID 는 :param 으로(로그 검색어가 요청마다 달라지지 않게, ID 를 남기지 않게)
const ID_LIKE_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-|\d{4,}/;

export function newRequestId() {
  return `req_${randomBytes(6).toString('hex')}`;
}

/** 5xx 응답에 싣는 고정 문장 — 화면이 body.error 를 그대로 보여 주므로 요청 번호를 문장에 넣는다 */
export function internalErrorMessage(requestId, lead = '서버에서 처리하지 못했어요') {
  return `${lead} (요청 번호 ${requestId})`;
}

/** 경로의 첫 칸만 operation 으로 — 토큰·이름이 든 뒤쪽 칸(/d/<거절 토큰>, /:id)은 로그에 남기지 않는다 */
export function operationOf(service, req) {
  const slug = req?.query?.slug;
  const first = Array.isArray(slug) ? slug[0] : typeof slug === 'string' ? slug.split('/')[0] : undefined;
  const fromUrl = String(req?.url ?? '').split('?')[0].split('/').filter(Boolean)[2];
  const segment = first ?? fromUrl;
  if (!segment) return service;
  return `${service}.${OPERATION_SEGMENT.test(segment) && !ID_LIKE_SEGMENT.test(segment) ? segment : ':param'}`;
}

export function requestContextOf(res) {
  return (res && contexts.get(res)) || null;
}

function statusOf(res, ctx) {
  const code = Number(res?.statusCode);
  if (Number.isInteger(code) && code >= 100) return code;
  return ctx.status ?? 200;
}

/** 오류 본문에 code·requestId 를 덧붙인다. 이미 붙어 있으면 같은 객체를 돌려준다(두 번 거쳐도 그대로) */
export function decorateErrorBody(body, status, requestId) {
  if (!(status >= 400) || !body || typeof body !== 'object' || Array.isArray(body)) return body;
  if (typeof body.error !== 'string') return body;
  const code = typeof body.code === 'string' && body.code ? body.code : defaultCodeForStatus(status);
  if (body.code === code && body.requestId === requestId) return body;
  return { ...body, code, requestId };
}

// 이 요청의 서버 오류를 한 번만 KV 에 남기기 시작한다(DEC-35) — res.end 와 경계가 ctx.recording 을 기다린다
function noteServerError(ctx, fields) {
  if (ctx.serverError) return;
  ctx.serverError = { requestId: ctx.requestId, operation: ctx.operation, ...fields, ...(ctx.cause ? { cause: ctx.cause } : {}) };
  ctx.recording = startServerErrorRecord(ctx.serverError);
}

// 5xx 와 사람이 고쳐야 하는 4xx(ledger 칸, DEC-41)를 서버 오류 기록에 남기고 로그 한 줄 — 그 밖의 4xx 는 남기지 않는다(소음)
function noteFiveHundred(ctx, status, body) {
  const operatorFix = status >= 400 && status < 500 && Boolean(ledgerLabelFor(body?.code));
  if (status < 500 && !operatorFix) return;
  if (operatorFix) noteServerError(ctx, { status, code: body.code, ...(typeof body.error === 'string' ? { cause: causeLine(body.error) } : {}) });
  else if (!ctx.retryRequested) noteServerError(ctx, { status, code: body?.code ?? defaultCodeForStatus(status) });
  if (ctx.logged) return;
  ctx.logged = true;
  logStructured('warn', {
    service: ctx.service, operation: ctx.operation, requestId: ctx.requestId, actorType: ctx.actorType, method: ctx.method, status,
    durationMs: Date.now() - ctx.startedAt, errorCode: body?.code, message: typeof body?.error === 'string' ? body.error : undefined,
  });
}

function wrapJson(target, res, ctx) {
  const original = target.json;
  if (typeof original !== 'function' || original.__proposBoundary) return;
  const json = function json(body) {
    ctx.responded = true;
    const status = statusOf(res, ctx);
    const next = decorateErrorBody(body, status, ctx.requestId);
    noteFiveHundred(ctx, status, next);
    return original.call(this, next);
  };
  json.__proposBoundary = true;
  target.json = json;
}

function instrument(res, ctx) {
  const originalStatus = res.status;
  if (typeof originalStatus === 'function') {
    res.status = function status(code) {
      ctx.status = code;
      const result = originalStatus.call(this, code);
      // 시험의 가짜 res 처럼 status() 가 다른 객체를 돌려주면 그 객체의 json 도 같은 규칙으로
      if (result && result !== res && typeof result === 'object') wrapJson(result, res, ctx);
      return result;
    };
  }
  wrapJson(res, res, ctx);
  const originalEnd = res.end;
  if (typeof originalEnd === 'function') {
    res.end = function end(chunk, ...rest) {
      ctx.responded = true;
      const status = statusOf(res, ctx);
      let next = null;
      if (status >= 400 && typeof chunk === 'string' && chunk.startsWith('{')) {
        let parsed = null;
        try { parsed = JSON.parse(chunk); } catch { parsed = null; }
        next = parsed && decorateErrorBody(parsed, status, ctx.requestId);
        if (next && next !== parsed) {
          chunk = JSON.stringify(next);
          // res.json → send 가 이미 길이를 정했으면 맞춘다(보통은 json 에서 먼저 붙어 여기서는 바뀌지 않는다)
          if (!res.headersSent && res.getHeader?.('content-length') != null) res.setHeader('Content-Length', Buffer.byteLength(chunk));
        }
      }
      // JSON 이 아니거나 깨진 본문이어도 5xx 는 요청 번호로 찾을 수 있게 남긴다(사람이 고쳐야 하는 4xx 도 — 함수 안에서 가른다)
      if (status >= 400) noteFiveHundred(ctx, status, next);
      // 서버 오류 기록(DEC-35)을 쓰는 중이면 끝난 뒤에 응답을 끝낸다 — 응답이 나간 뒤의 일은 멈출 수 있다
      // (경계는 이 끝내기까지 기다린다 — ctx.recording 을 끝낸 뒤로 바꿔 둔다)
      if (ctx.recording) {
        ctx.recording = ctx.recording.then(() => { originalEnd.call(this, chunk, ...rest); })
          .catch(error => logStructured('error', { tag: 'server-errors', message: '응답을 끝내지 못했어요', requestId: ctx.requestId, error }));
        return this;
      }
      return originalEnd.call(this, chunk, ...rest);
    };
  }
}

function writeJson(res, status, body) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const target = res.status(status);
    return (target && typeof target.json === 'function' ? target : res).json(body);
  }
  res.statusCode = status;
  res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
  return res.end?.(JSON.stringify(body));
}

function contextFor(res, options) {
  const own = requestContextOf(res);
  if (own) return own;
  // 경계의 res 가 아닌 응답 객체(크론 하위 단계의 가짜 응답 등) — 요청 번호·이름만 빌리고 기록·응답 상태(logged·responded)는 따로 둔다
  const current = currentRequestContext();
  if (current) {
    return {
      requestId: current.requestId, service: current.service, operation: current.operation,
      actorType: current.actorType, method: current.method, startedAt: Date.now(),
    };
  }
  return { requestId: newRequestId(), service: options.service ?? 'server', operation: options.operation, startedAt: Date.now() };
}

function logError(ctx, error, { status, code, operation, fields }) {
  logStructured('error', {
    ...(fields && typeof fields === 'object' ? fields : {}),
    service: ctx.service, operation: operation ?? ctx.operation, requestId: ctx.requestId, actorType: ctx.actorType, method: ctx.method,
    status, durationMs: Date.now() - ctx.startedAt, errorCode: code, error,
  });
}

/**
 * 응답은 핸들러가 정하고(업무 결과 200 안의 실패 등) 원인만 가린 로그 한 줄로 남긴다 — 그 요청 번호를 돌려준다.
 * 응답 문장은 internalErrorMessage(요청 번호)로 만든다(RF-62: 원문은 화면에 싣지 않는다).
 * @param {{ code?: string, operation?: string, service?: string, fields?: object }} [options]
 *   fields: 숙소 이름 같은 업무 칸(가린 뒤 남는다)
 */
export function logHandledError(res, error, options = {}) {
  const ctx = contextFor(res, options);
  ctx.cause ??= causeLine(error); // 핸들러가 이어서 5xx 로 답하면 서버 오류 기록(DEC-35)에 남는다
  logError(ctx, error, { code: options.code ?? 'INTERNAL_ERROR', operation: options.operation, fields: options.fields });
  return ctx.requestId;
}

/**
 * 이 요청의 5xx 응답은 고장이 아니라 보낸 쪽에 "나중에 다시 보내 달라"는 대답이다(Gmail 알림이 겹쳤을 때의 503,
 * 층별 살아 있음이 "집 쪽이 끊겼다"고 답하는 503 — 그 멈춤은 DM-23 이 알린다).
 * 로그 한 줄은 그대로 남고 서버 오류 기록(DEC-35)에서만 빠진다. 이 요청이 던진 오류는 표시와 관계없이 기록된다.
 */
export function markRetryRequest(res) {
  const ctx = requestContextOf(res);
  if (ctx) ctx.retryRequested = true;
}

/**
 * 잡힌 오류를 응답으로 — 경계 안팎(로컬 개발 서버의 공용 핸들러)에서 모두 쓴다.
 * - AppError 4xx: 그 상태·code·문장 그대로(로그 없음)
 * - AppError 5xx: 그 상태·code, 문장은 publicMessage(있으면) 또는 고정 문장 + 요청 번호
 * - 그 밖의 오류: 500 INTERNAL_ERROR, 고정 문장 + 요청 번호
 * 5xx 는 가린 오류 요약을 ERROR 로그 한 줄로 남긴다.
 * @param {{ code?: string, publicMessage?: string, operation?: string, service?: string, reportedElsewhere?: boolean }} [options]
 *   AppError 가 아닌 오류에 code·안내 문장을 붙일 때(예: 구글 토큰 실패).
 *   reportedElsewhere: 이 5xx 는 다른 곳이 이미 알린다(집 터널이 끊겨 HA 에 닿지 못함 — 감시 멈춤 DM-23·층별 확인) —
 *   로그 한 줄은 그대로 남기고 서버 오류 기록(밤 결산)에서만 뺀다. 같은 멈춤이 결산에 두 번 나오지 않게.
 */
export function sendInternalError(res, error, options = {}) {
  const ctx = contextFor(res, options);
  const app = isAppError(error) ? error : null;
  const status = app?.status ?? 500;
  const code = app?.code ?? options.code ?? 'INTERNAL_ERROR';
  if (status >= 500) {
    ctx.logged = true;
    ctx.retryRequested = options.reportedElsewhere === true; // 진짜 오류다 — 다시 보내 달라던 표시로 가리지 않는다(다른 곳이 알리는 멈춤만 뺀다)
    ctx.cause ??= causeLine(error); // 서버 오류 기록(DEC-35)에 남길 가린 원인 한 줄
    logError(ctx, error, { status, code, operation: options.operation });
    // 응답을 이미 보낸 뒤의 실패도 서버 오류로 남긴다(경계 안의 응답만 — 크론 하위 단계의 가짜 응답은 크론이 따로 알린다)
    if ((res?.headersSent || ctx.responded) && contexts.get(res) === ctx) noteServerError(ctx, { status, code, afterResponse: true });
  }
  if (res?.headersSent || ctx.responded) return undefined;
  const lead = app?.publicMessage ?? options.publicMessage;
  const message = status >= 500 ? internalErrorMessage(ctx.requestId, lead) : app.message;
  return writeJson(res, status, { error: message, code, requestId: ctx.requestId });
}

/**
 * @param {string} service  로그의 service 칸(cleaning·events·cron …)
 * @param {(req, res) => any} handler
 */
export function withErrorBoundary(service, handler) {
  const boundary = async function boundary(req, res) {
    const ctx = {
      requestId: newRequestId(), service, operation: operationOf(service, req), method: req?.method,
      startedAt: Date.now(), status: undefined, responded: false, logged: false,
      get actorType() { return actorTypeOf(req); }, // 자격을 확인한 곳이 req.actorType 에 적는다(requestContext.js)
    };
    contexts.set(res, ctx);
    try { res.setHeader?.('X-Request-Id', ctx.requestId); } catch { /* 헤더를 못 붙여도 요청은 처리한다 */ }
    instrument(res, ctx);
    try {
      return await runWithRequestContext(ctx, () => handler(req, res));
    } catch (error) {
      // 요청 맥락 안에서 — 서버 오류 기록이 실패를 알리는 로그에도 요청 번호가 붙게
      return runWithRequestContext(ctx, () => sendInternalError(res, error));
    } finally {
      // 응답을 끝내지 않은 기록(시험의 가짜 응답·응답 뒤 실패)도 요청이 끝나기 전에 마친다
      if (ctx.recording) await ctx.recording;
    }
  };
  boundary.errorBoundary = service;
  return boundary;
}
