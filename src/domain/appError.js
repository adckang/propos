/**
 * 공통 오류 타입 — error_observability.md 7.1(8절 5번).
 *
 * 요청 처리·기술 실패를 API 경계(server/observability/httpBoundary.js)까지 같은 모양으로 넘긴다.
 * - code: 고정 이름(server/observability/errorCatalog.js 에 등록). 응답 body 의 `code` 가 된다.
 * - status: HTTP 상태. 경계가 그대로 쓴다.
 * - message: 사람이 읽는 문장. 4xx 는 그대로 응답에 싣고, 5xx 는 응답에 싣지 않는다(서버 로그에만).
 * - publicMessage: 5xx 인데 운영자가 할 일을 알아야 할 때만 응답에 싣는 고정 문장(요청 번호가 뒤에 붙는다).
 * - retryable: 같은 요청을 잠시 뒤 다시 보내도 되는가(문서용·로그용; 자동 재시도를 하지 않는다).
 *
 * 업무 결과(청소 발송 outcome, 기기 정비 동작 결과, 예약 취소 같은 상태)는 이 타입이 아니다 —
 * 업무 상태로 보존해야 하므로 지금처럼 결과 객체로 둔다(7.1 BusinessResult).
 *
 * 브라우저에서도 import 할 수 있게 의존성이 없다.
 */
export class AppError extends Error {
  /**
   * @param {string} code
   * @param {string} [message]  생략하면 code
   * @param {{ status?: number, retryable?: boolean, publicMessage?: string, cause?: unknown, details?: object }} [options]
   */
  constructor(code, message, { status = 500, retryable = false, publicMessage, cause, details } = {}) {
    super(message || code, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    if (publicMessage) this.publicMessage = publicMessage;
    if (details) this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(code = 'VALIDATION_FAILED', message, options = {}) { super(code, message, { ...options, status: 400 }); }
}

export class AuthenticationError extends AppError {
  constructor(code = 'AUTH_REQUIRED', message, options = {}) { super(code, message, { ...options, status: 401 }); }
}

export class AuthorizationError extends AppError {
  constructor(code = 'FORBIDDEN', message, options = {}) { super(code, message, { ...options, status: 403 }); }
}

export class NotFoundError extends AppError {
  constructor(code = 'NOT_FOUND', message, options = {}) { super(code, message, { ...options, status: 404 }); }
}

export class ConflictError extends AppError {
  constructor(code = 'CONFLICT', message, options = {}) { super(code, message, { ...options, status: 409 }); }
}

export class RateLimitError extends AppError {
  constructor(code = 'RATE_LIMITED', message, options = {}) { super(code, message, { retryable: true, ...options, status: 429 }); }
}

/** 외부 의존성(HA·Google·FCM·Pi 등)에 닿지 못함 — 기본 503 */
export class DependencyError extends AppError {
  constructor(code = 'DEPENDENCY_UNAVAILABLE', message, options = {}) { super(code, message, { retryable: true, status: 503, ...options }); }
}

/** DB 저장 실패 — 기본 500. SQLSTATE·제약 이름만 details 로 남긴다(행 값이 든 DETAIL 은 버린다, 7.4) */
export class PersistenceError extends AppError {
  constructor(code = 'PERSISTENCE_FAILED', message, options = {}) { super(code, message, { status: 500, ...options }); }
}

export class InternalError extends AppError {
  constructor(code = 'INTERNAL_ERROR', message, options = {}) { super(code, message, { ...options, status: 500 }); }
}

export function isAppError(error) {
  return error instanceof AppError;
}

/** pg 오류에서 SQLSTATE·제약 이름만 꺼낸다 — DETAIL(행 값)·WHERE·매개변수는 남기지 않는다 */
export function dbErrorDetails(error) {
  const out = {};
  if (typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)) out.sqlstate = error.code;
  if (typeof error?.constraint === 'string') out.constraint = error.constraint;
  return out;
}
