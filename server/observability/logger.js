/**
 * 구조화 로그 한 줄 — error_observability.md 7.3(8절 3번 "requestId·operation·업무 ID 최소 구조화").
 *
 * 한 줄 = JSON 하나: { timestamp, level, service, operation, requestId, actorType, ...업무 ID·결과, error }.
 * - 요청 안에서 부르면 그 요청의 service·operation·requestId·actorType 을 저절로 채운다(requestContext.js).
 *   부른 쪽이 준 값이 먼저다.
 * - 서버 전용 파일의 console.* 는 이 형식으로 바뀐다(console.js — 그 파일들은 console 을 거기서 가져온다).
 * - 값은 redactFields 로 가린다(7.4). 단 requestId·service·operation 같은 고정 칸은 검색어라 가리지 않는다.
 * - 부를 때마다 진짜 console 을 찾는다 — 시험이 console.error 를 잠시 바꿔도 따라간다.
 */
import { redactFields, summarizeError } from './redact.js';
import { currentRequestContext } from './requestContext.js';

const LEVELS = Object.freeze({ debug: 'DEBUG', info: 'INFO', warn: 'WARN', error: 'ERROR', fatal: 'FATAL' });
const TRUSTED_KEYS = new Set(['service', 'operation', 'requestId', 'actorType', 'tag', 'method', 'status', 'durationMs', 'errorCode', 'outcome']);
const CONTEXT_KEYS = ['service', 'operation', 'requestId', 'actorType'];

function defaultSink(level, line) {
  const out = globalThis.console;
  if (level === 'error' || level === 'fatal') out.error(line);
  else if (level === 'warn') out.warn(line);
  else out.log(line);
}

/**
 * @param {'debug'|'info'|'warn'|'error'|'fatal'} level
 * @param {object} fields   error 칸에 Error 를 넣으면 summarizeError 로 요약한다
 * @returns {object} 실제로 남긴 값(시험용)
 */
export function logStructured(level, fields = {}, { sink = defaultSink, now = () => new Date() } = {}) {
  const name = LEVELS[level] ? level : 'info';
  const ctx = currentRequestContext();
  let entry;
  let line;
  try {
    const { error, ...given } = fields ?? {};
    const rest = {};
    for (const key of CONTEXT_KEYS) if (given[key] === undefined && ctx?.[key] !== undefined) rest[key] = ctx[key];
    Object.assign(rest, given);
    entry = { timestamp: now().toISOString(), level: LEVELS[name] };
    for (const [key, value] of Object.entries(rest)) {
      if (value === undefined) continue;
      entry[key] = TRUSTED_KEYS.has(key) && (typeof value === 'string' || typeof value === 'number') ? value : redactFields(value, key);
    }
    if (error !== undefined) entry.error = summarizeError(error);
    line = JSON.stringify(entry);
  } catch {
    // 로그 때문에 요청이 실패하면 안 된다 — 값이 JSON 이 되지 않으면(BigInt·던지는 getter 등) 맥락 칸과 안내만 남긴다
    let at;
    try { at = now().toISOString(); } catch { at = new Date().toISOString(); }
    entry = { timestamp: at, level: LEVELS[name] };
    for (const key of CONTEXT_KEYS) {
      let value;
      try { value = fields?.[key]; } catch { value = undefined; }
      if (typeof value !== 'string') value = ctx?.[key];
      if (typeof value === 'string') entry[key] = value;
    }
    entry.message = '로그 한 줄을 만들지 못했어요(값을 JSON 으로 바꿀 수 없음)';
    line = JSON.stringify(entry);
  }
  sink(name, line);
  return entry;
}

export const logger = Object.freeze({
  info: (fields, options) => logStructured('info', fields, options),
  warn: (fields, options) => logStructured('warn', fields, options),
  error: (fields, options) => logStructured('error', fields, options),
});
