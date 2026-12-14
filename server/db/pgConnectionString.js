/**
 * 운영 DB 접속 주소 — sslmode 를 verify-full 로 맞춰 넘긴다(DEC-38, error_observability.md 10.2).
 *
 * 지금 pg 8 은 require·prefer·verify-ca 를 verify-full(인증서·호스트 이름 확인)과 같게 다루면서 경고를 남기고,
 * pg 9 부터는 libpq 뜻(require = 암호화만)으로 바꾼다. 환경변수는 그대로 두고 그 값만 바꿔 지금 동작을 굳힌다.
 * libpq 호환을 직접 고른 주소(uselibpqcompat=true)와 그 밖의 값(disable·no-verify·없음)은 건드리지 않는다.
 * 의존성 없는 순수 함수 — api·server·scripts 가 같이 쓴다.
 */
const ALIASES_OF_VERIFY_FULL = new Set(['require', 'prefer', 'verify-ca']);

export function pgConnectionString(url = process.env.POSTGRES_URL) {
  if (!url) return url;
  const q = url.indexOf('?');
  if (q < 0) return url;
  const params = url.slice(q + 1).split('&');
  if (params.includes('uselibpqcompat=true')) return url;
  const next = params.map(p => (p.startsWith('sslmode=') && ALIASES_OF_VERIFY_FULL.has(p.slice(8)) ? 'sslmode=verify-full' : p));
  return `${url.slice(0, q + 1)}${next.join('&')}`;
}
