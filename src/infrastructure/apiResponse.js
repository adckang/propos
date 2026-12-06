/**
 * 화면이 띄울 서버 오류 문장(DEC-34) — 우리 서버의 오류는 JSON 이고 error 문장을 그대로 쓴다. 함수 시간 초과처럼 Vercel 이
 * 직접 답한 오류는 JSON 이 아니라서(영어 원문·빈 본문) 고정 문장 + HTTP 번호로 바꾼다.
 */
export function responseErrorMessage(status, body) {
  if (typeof body?.error === 'string' && body.error) return body.error;
  return status >= 400 ? `서버가 응답하지 못했어요 (HTTP ${status})` : `서버 응답을 읽지 못했어요 (HTTP ${status})`;
}

/** 응답 본문을 돌려준다(JSON 이면 객체, 아니면 글자). 오류 응답이면 위 문장으로 던진다. */
export async function readApiResponse(response) {
  const unreadable = () => { throw new Error(responseErrorMessage(response.status, null)); };
  if (!response.ok) throw new Error(responseErrorMessage(response.status, await response.json().catch(() => null)));
  return (response.headers.get('content-type') ?? '').includes('json') ? response.json().catch(unreadable) : response.text();
}
