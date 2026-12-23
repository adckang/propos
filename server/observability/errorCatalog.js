/**
 * API 오류 응답 code 목록 — error_observability.md 8절 1번("현재 error code·status·응답 shape catalog 고정").
 *
 * 응답 모양(2026-12-06 사용자 결정 — "덧붙이기"): { error: "<사람이 읽는 문장>", code: "<아래 이름>", requestId: "req_…", ...경로별 칸 }
 * - error 는 지금처럼 문자열이다. 화면과 이미 설치된 담당자 앱이 body.error 를 문자열로 읽는다.
 * - 경로가 code 를 주지 않으면 오류 경계가 상태 코드로 기본 code 를 붙인다(DEFAULT_CODE_BY_STATUS).
 * - 경로가 새 code 를 쓰면 여기에 한 줄 더한다 — 시험(TC-RUNTIME-ERROR-CATALOG)이 등록되지 않은 code 를 찾아 실패한다.
 *
 * ledger 칸: 4xx 인데 보낸 쪽이 고칠 수 없고 사람이 고쳐야 하는 거절이면 서버 오류 기록(DEC-35)에 남기고 밤 결산에 이 말로 싣는다(DEC-41).
 *
 * 업무 결과의 errorCode(청소 발송 outcome 의 SMS_HTTP_429·FCM_RECEIPT_MISSING 등)는 응답 code 가 아니라
 * 업무 상태라 여기에 두지 않는다(error_observability.md 2.4·ERR-C05).
 */
export const DEFAULT_CODE_BY_STATUS = Object.freeze({
  400: 'VALIDATION_FAILED',
  401: 'AUTH_REQUIRED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  502: 'UPSTREAM_BAD_RESPONSE',
  503: 'DEPENDENCY_UNAVAILABLE',
  504: 'UPSTREAM_TIMEOUT',
});

/** code → { status, meaning } — status 는 그 code 가 쓰이는 HTTP 상태 */
export const ERROR_CATALOG = Object.freeze({
  // 상태 코드 기본값
  VALIDATION_FAILED:      { status: 400, meaning: '필수값·형식·범위 오류' },
  AUTH_REQUIRED:          { status: 401, meaning: '로그인·Pi 키·담당자 토큰이 없거나 틀림' },
  FORBIDDEN:              { status: 403, meaning: '역할·숙소 범위 밖, 데모 쓰기 차단' },
  NOT_FOUND:              { status: 404, meaning: '없거나, 범위 밖이라 없는 것처럼 숨김' },
  METHOD_NOT_ALLOWED:     { status: 405, meaning: '지원하지 않는 HTTP 메서드' },
  CONFLICT:               { status: 409, meaning: '중복·상태 충돌 — 다시 읽고 판단' },
  PAYLOAD_TOO_LARGE:      { status: 413, meaning: '본문이 너무 큼' },
  UNPROCESSABLE:          { status: 422, meaning: '형식은 맞지만 처리할 수 없음 — Pi 는 이 실행을 버린다' },
  RATE_LIMITED:           { status: 429, meaning: '시도 과다 — 기다린 뒤 다시' },
  INTERNAL_ERROR:         { status: 500, meaning: '서버 내부 오류 — 원인은 서버 로그(requestId)에만' },
  UPSTREAM_BAD_RESPONSE:  { status: 502, meaning: '워처·Google·iCal 등 바깥 서비스가 거절·이상 응답' },
  DEPENDENCY_UNAVAILABLE: { status: 503, meaning: 'DB·HA·워처 등에 닿지 못함·설정 없음' },
  UPSTREAM_TIMEOUT:       { status: 504, meaning: '바깥 서비스 응답 시간 초과' },

  // 인증·권한 (server/auth)
  AUTH_NOT_CONFIGURED:    { status: 503, meaning: '관리자 로그인이 설정되지 않음' },
  WATCHER_AUTH:           { status: 502, meaning: '워처가 서버 요청을 거절 — 공유키 확인' },
  HA_UNAVAILABLE:         { status: 503, meaning: '운영자 범위 확인에 필요한 HA 영역 조회 실패' },
  EMAIL_TAKEN:            { status: 409, meaning: '이미 등록된 운영자 이메일' },
  UNKNOWN_PROPERTY:       { status: 400, meaning: '없는 숙소를 배정하려 함' },

  // 숙소 이름 (ERR-C01 PropertyRenameError, 청소 API)
  INVALID:                { status: 400, meaning: '숙소 이름 변경 입력 오류' },
  TARGET_EXISTS:          { status: 409, meaning: '새 이름이 이미 다른 숙소' },
  NAME_TAKEN:             { status: 409, meaning: '이름이 이미 다른 숙소(DB 고유 제약)' },

  // 청소 수동 배정
  CLEANER_REQUIRED:       { status: 400, meaning: '실제 숙소 배정에 담당자가 없음' },
  CLEANER_NOT_FOUND:      { status: 400, meaning: '없는 담당자' },
  CLEANER_INACTIVE:       { status: 400, meaning: '활동 중지된 담당자' },

  // 기기 정비 화면 동작 (ERR-C06, server/deviceHealthStore.js ACTION_ERROR_STATUS)
  UNKNOWN_ACTION:         { status: 400, meaning: '모르는 정비 동작' },
  INVALID_INPUT:          { status: 400, meaning: '정비 동작 입력 오류(날짜·이유·원인)' },
  ITEM_CLOSED:            { status: 409, meaning: '이미 닫힌 정비 항목' },
  NOT_ALLOWED:            { status: 409, meaning: '그 상태에서 할 수 없는 정비 동작' },

  // Pi 이상 기록 (봇 지도 STA.4.1) — 기준을 바꾸면 서버는 바로 배포되고 Pi 는 파일을 옮길 때까지 옛 값으로 잰다.
  // Pi 는 422 를 따로 두고 다음 기록을 보낸다(500 이면 그 기록이 대기열을 막는다). 밤 결산 한 줄로 사람에게 넘긴다(DEC-41)
  ANOMALY_CRITERION_MISMATCH: { status: 422, meaning: 'Pi 와 서버의 이상 기준이 다름 — Pi 는 그 기록을 따로 둔다. Pi 파일을 옮긴다', ledger: '이상 기준이 Pi와 달라요' },

  // 저장·바깥 서비스 실패 (5xx — 응답 문장은 고정, 원인은 로그에)
  PERSISTENCE_FAILED:              { status: 500, meaning: 'DB 저장 실패(PersistenceError 기본값)' },
  FCM_TOKEN_STORAGE_FAILED:        { status: 500, meaning: '담당자 앱 토큰 저장 실패(ERR-C04)' },
  GOOGLE_AUTH_FAILED:              { status: 500, meaning: '구글 토큰 발급 실패 — 구글 연결 다시 하기' },
  CONFIG_MISSING:                  { status: 500, meaning: '서버 환경변수가 없음' },
});

export function defaultCodeForStatus(status) {
  return DEFAULT_CODE_BY_STATUS[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_FAILED');
}

export function isCatalogCode(code) {
  return Object.prototype.hasOwnProperty.call(ERROR_CATALOG, code);
}

/** 사람이 고쳐야 하는 4xx 면 밤 결산에 실을 말, 아니면 undefined (ledger 칸, DEC-41) */
export function ledgerLabelFor(code) {
  return isCatalogCode(code) ? ERROR_CATALOG[code].ledger : undefined;
}
