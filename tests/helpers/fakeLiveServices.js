// s128 전용 — 자식 프로세스(운영 연결 시험)의 fetch 를 바꿔, 어디에 무엇을 보내려 했는지 stderr 에 남긴다.
// 진짜 네트워크로는 아무것도 나가지 않는다.
//
// S128_FETCH_MODE=answer 이면 가짜 서비스처럼 답한다(가짜 주소 127.0.0.1:1 의 KV·Slack, 운영 웹훅 2곳,
//   운영 로그인 단계 조회 — 이게 답해야 읽기 시험의 운영 API 묶음이 나머지 요청까지 보낸다).
//   - KV 는 실제로 값을 기억해, 지운 뒤 다시 읽으면 null 이 나온다.
//   - S128_KV_DEL_FAIL=1 이면 KV 지우기가 실패(500)한다.
//   - S128_THROW_ON=<주소 일부> 이면 그 요청은 보낸 뒤 연결이 끊긴 것처럼 예외를 던진다.
// 그 밖에는 모든 요청을 막고 종료 코드를 1로 만든다 — "요청 0건"을 확인하는 시험용.
const kv = new Map();

function answer(url, method) {
  if (url.host === '127.0.0.1:1' && url.pathname.startsWith('/kv/')) {
    const [command, key, value] = url.pathname.slice('/kv/'.length).split('/');
    if (command === 'set') { kv.set(key, decodeURIComponent(value)); return Response.json({ result: 'OK' }); }
    if (command === 'get') return Response.json({ result: kv.has(key) ? kv.get(key) : null });
    if (command === 'del') {
      if (process.env.S128_KV_DEL_FAIL === '1') return new Response('fail', { status: 500 });
      return Response.json({ result: kv.delete(key) ? 1 : 0 });
    }
  }
  if (url.host === '127.0.0.1:1' && url.pathname === '/slack' && method === 'POST') return new Response('ok');
  if (url.origin === 'https://www.proposonline.com' && url.pathname === '/api/auth/me' && method === 'GET') {
    return Response.json({ required: true, mode: 'enforce' });
  }
  if (url.origin === 'https://www.proposonline.com' && url.pathname.endsWith('/webhook') && method === 'POST') {
    return new Response('{}', { status: 200 });
  }
  return new Response('not faked', { status: 404 });
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input?.url ?? input));
  const method = String(init.method ?? input?.method ?? 'GET').toUpperCase();
  process.stderr.write(`FETCH_ATTEMPT ${method} ${url.href}\n`);
  if (process.env.S128_FETCH_MODE === 'answer') {
    if (process.env.S128_THROW_ON && url.href.includes(process.env.S128_THROW_ON)) throw new Error('connection reset (s128)');
    return answer(url, method);
  }
  process.exitCode = 1;
  throw new Error('blocked by s128');
};
