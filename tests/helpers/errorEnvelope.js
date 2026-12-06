/**
 * errorEnvelope — 오류 경계(server/observability/httpBoundary.js)가 붙이는 요청 번호를 확인하고 떼는 시험 도우미.
 *
 * 오류 응답은 { error, code, requestId, ...경로별 칸 } 이다(2026-12-06 사용자 결정 "덧붙이기").
 * requestId 는 요청마다 달라 본문을 통째로 비교할 수 없으므로, 응답을 받는 공용 도우미가
 *   ① 형식(req_ + 12자리 16진수)  ② 응답 헤더 X-Request-Id 와 같은지  ③ 5xx 문장 속 번호와 같은지
 * 를 확인한 뒤 requestId 칸을 빼고, 문장 속 번호는 REQUEST_ID_MARK 로 바꿔 돌려준다.
 * 시험은 error·code 와 경로별 칸만 비교하면 된다.
 */
import assert from 'node:assert/strict';

export const REQUEST_ID_PATTERN = /^req_[0-9a-f]{12}$/;
export const REQUEST_ID_MARK = 'req_…';

/** 5xx 응답이 싣는 고정 문장(요청 번호 자리는 REQUEST_ID_MARK) */
export function internalErrorBody(code = 'INTERNAL_ERROR', lead = '서버에서 처리하지 못했어요') {
  return { error: `${lead} (요청 번호 ${REQUEST_ID_MARK})`, code };
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  const key = Object.keys(headers).find(k => k.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

/**
 * @param {unknown} body     응답 본문
 * @param {object} [headers] 응답 헤더(키 대소문자 무관) — 있으면 X-Request-Id 와 맞춰 본다
 * @returns 요청 번호를 뗀 본문(requestId 가 없으면 받은 그대로)
 */
export function takeRequestId(body, headers) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, 'requestId')) return body;
  const { requestId, ...rest } = body;
  assert.match(requestId, REQUEST_ID_PATTERN, 'requestId 형식');
  const header = headerValue(headers, 'x-request-id');
  if (header !== undefined) assert.equal(header, requestId, '본문 requestId 와 X-Request-Id 헤더가 같아야 한다');
  if (typeof rest.error === 'string' && rest.error.includes(requestId)) rest.error = rest.error.split(requestId).join(REQUEST_ID_MARK);
  return rest;
}
