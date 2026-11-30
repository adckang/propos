// tests/live 의 시험이 자기 목적에 필요한 요청만 보내게 좁히는 장치(TCR-03).
// tests/live 는 운영 주소 차단 장치 없이 돈다 — 운영에 닿는 것이 목적이라서. 대신 파일마다 보낼 수 있는 요청을 정해 두고
// 그 밖의 요청은 보내기 전에 예외로 막는다(예: 구글 캘린더를 읽는 진단 시험이 일정을 만들거나 지우지 못하게).
export function restrictFetch(allow, label) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async function restrictedFetch(input, init = {}) {
    const url = new URL(String(input?.url ?? input));
    const method = String(init.method ?? input?.method ?? 'GET').toUpperCase();
    if (!allow(method, url)) throw new Error(`${label}: 이 시험에 허용하지 않은 요청 ${method} ${url.origin}${url.pathname}`);
    return realFetch.call(this, input, init);
  };
}

// 구글 토큰 발급(POST)과 캘린더 일정 읽기(GET)만
export function googleCalendarRead(method, url) {
  if (method === 'POST' && url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') return true;
  return method === 'GET' && url.origin === 'https://www.googleapis.com' && /^\/calendar\/v3\/calendars\/[^/]+\/events$/.test(url.pathname);
}

export const noRequests = () => false;
