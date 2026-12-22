/**
 * 로그·Slack 에 남기기 전에 개인정보·자격정보를 가린다 — error_observability.md 7.4(2026-12-06 사용자 승인).
 *
 * | 데이터 | 규칙 |
 * | 비밀번호·쿠키·토큰·웹훅·Pi 키 | 절대 남기지 않는다 → [REDACTED] (있는지 여부 boolean·개수 number 는 남긴다) |
 * | iCal·예약·임의 URL | 출처(origin)만 — 경로·query·fragment 에 비밀이 들어 있을 수 있다 |
 * | 전화번호 | 끝 4자리만 |
 * | 이메일 | 첫 글자 + 도메인 |
 * | provider 응답 본문 | 통째로 남기지 않는다 — 호출하는 쪽이 정해진 칸만 꺼낸다 |
 * | DB 오류 | SQLSTATE·제약 이름만 — DETAIL(행 값)·WHERE 는 버린다 |
 *
 * 손님 이름·메시지는 운영 로그에 넣지 않는 것이 규칙이다 — 글자 모양으로 가릴 수 없으므로 부르는 쪽이 넣지 않는다.
 */
export const REDACTED = '[REDACTED]';

const SECRET_KEY = /(pass(word)?|secret|token|cookie|authori[sz]ation|api[-_]?key|session|credential|signature|webhook)/i;
const PHONE_KEY = /(phone|^tel$|mobile)/i;
const EMAIL_KEY = /e-?mail/i;
const URL_KEY = /(url|uri|href|link|ical)$/i;

// http·webcal 뿐 아니라 postgres://user:pw@host 같은 접속 문자열도 — 출처만 남기면 사용자·비밀번호가 빠진다.
// file:// 은 뺀다 — 호출 위치(at handler (file:///var/task/api/x.js:12:3))가 사라지면 5xx 를 찾을 수 없다. 괄호에서 끊는다.
const URL_RE = /\b(?!file:\/\/)[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>`()]+/gi;
// 이메일 = 앞부분 글자([A-Za-z0-9._%+-]) 한 줄 + @ + 도메인. 한 정규식(앞부분+@+도메인)으로 찾으면 @ 없이 이어진
// 긴 글자 줄에서 시작 자리마다 줄 끝까지 다시 읽어 글자 수의 제곱만큼 걸린다 — maskEmails 가 @ 에서 거슬러 찾는다
const EMAIL_LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const EMAIL_DOMAIN_RE = /[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/y;
const AUTH_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
// 한국 휴대전화·지역번호·+82 형식. 날짜(2026-12-06)·시각·UUID 는 0 이나 +82 로 시작하지 않아 걸리지 않는다.
const PHONE_RE = /(?<![\d-])(?:\+?82[-\s]?0?|0)(?:1[016789]|[2-6]\d?)[-\s.]?\d{3,4}[-\s.]?\d{4}(?![\d-])/g;

const MAX_TEXT = 500;
const MAX_DEPTH = 4;
const MAX_KEYS = 50;
const MAX_ITEMS = 20;

export function maskPhone(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? `***-${digits.slice(-4)}` : '***';
}

export function maskEmail(value) {
  const text = String(value ?? '');
  const at = text.lastIndexOf('@');
  if (at <= 0 || at === text.length - 1) return '***';
  return `${text[0]}***@${text.slice(at + 1)}`;
}

/** URL 은 출처만. 경로가 있으면 "/…" 를 붙여 잘렸다는 것만 알린다 */
export function safeUrl(value) {
  try {
    const url = new URL(String(value));
    if (!url.host) return '[URL]';
    const origin = `${url.protocol}//${url.host}`;
    return url.pathname && url.pathname !== '/' ? `${origin}/…` : origin;
  } catch {
    return '[URL]';
  }
}

/**
 * 문장 안의 이메일을 maskEmail 로 가린다. @ 마다 바로 앞의 앞부분 글자 줄을 (앞에서 가린 자리까지만) 거슬러 읽고,
 * 뒤에 도메인이 이어지면 그 줄 전체를 가린다 — 앞부분이 아무리 길어도 통째로 가리고, 글자 수에 비례해 끝난다.
 */
function maskEmails(text) {
  let out = '';
  let done = 0;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    let start = at;
    while (start > done && EMAIL_LOCAL_CHAR.test(text[start - 1])) start -= 1;
    if (start === at) continue;
    EMAIL_DOMAIN_RE.lastIndex = at + 1;
    if (!EMAIL_DOMAIN_RE.test(text)) continue;
    out += text.slice(done, start) + maskEmail(text.slice(start, EMAIL_DOMAIN_RE.lastIndex));
    done = EMAIL_DOMAIN_RE.lastIndex;
    at = done - 1;
  }
  return out + text.slice(done);
}

/** 자유 문장(오류 message 등) 안의 URL·이메일·인증 헤더 값·전화번호를 가린다. */
export function maskText(value, maxLength = MAX_TEXT) {
  const unmasked = String(value ?? '')
    .replace(URL_RE, match => safeUrl(match))
    .replace(AUTH_RE, (_, scheme) => `${scheme} ${REDACTED}`);
  const text = maskEmails(unmasked).replace(PHONE_RE, match => maskPhone(match));
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/**
 * 오류 하나를 로그용 요약으로 — 이름·가린 message·고정 code·SQLSTATE·제약 이름·호출 위치(최대 8줄).
 * pg 오류의 detail·where·매개변수, provider 응답 원문은 담지 않는다.
 */
export function summarizeError(error, depth = 0) {
  if (error == null) return null;
  if (typeof error !== 'object') return { message: maskText(error) };
  const out = { name: typeof error.name === 'string' ? error.name : 'Error', message: maskText(error.message ?? '') };
  if (typeof error.code === 'string' || typeof error.code === 'number') out.code = String(error.code);
  if (typeof error.status === 'number') out.status = error.status;
  const sqlstate = error.details?.sqlstate ?? (typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) && error.severity ? error.code : undefined);
  if (sqlstate) out.sqlstate = sqlstate;
  const constraint = error.details?.constraint ?? error.constraint;
  if (typeof constraint === 'string') out.constraint = constraint;
  if (typeof error.stack === 'string') {
    const frames = error.stack.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 8).map(line => maskText(line.trim(), 300));
    if (frames.length) out.stack = frames;
  }
  if (error.cause !== undefined && depth < 2) out.cause = summarizeError(error.cause, depth + 1);
  return out;
}

/** 로그에 실을 값 전체를 가린다 — 칸 이름으로 비밀·전화·이메일·URL 을 알아보고, 나머지 문자열은 maskText */
export function redactFields(value, key = '', depth = 0) {
  if (value == null) return value;
  // 비밀은 글자·객체다 — 개수·여부(tokenCount: 3, hasToken: true)는 남긴다
  if (key && SECRET_KEY.test(key) && typeof value !== 'boolean' && typeof value !== 'number') return REDACTED;
  if (typeof value === 'string') {
    if (key && PHONE_KEY.test(key)) return maskPhone(value);
    if (key && EMAIL_KEY.test(key)) return maskEmail(value);
    if (key && URL_KEY.test(key)) return safeUrl(value);
    return maskText(value);
  }
  if (typeof value === 'bigint') return String(value); // JSON 이 BigInt 를 못 싣는다
  if (typeof value !== 'object') return value;
  if (value instanceof Error) return summarizeError(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (depth >= MAX_DEPTH) return '[…]';
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map(item => redactFields(item, key, depth + 1));
  const out = {};
  for (const [childKey, child] of Object.entries(value).slice(0, MAX_KEYS)) out[childKey] = redactFields(child, childKey, depth + 1);
  return out;
}
