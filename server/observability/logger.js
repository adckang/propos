/**
 * 구조화 로그 한 줄 — error_observability.md 7.3(8절 3번 "requestId·operation·업무 ID 최소 구조화").
 *
 * 한 줄 = JSON 하나: { timestamp, level, service, operation, requestId, ...업무 ID·결과, error }.
 * - 지금 있는 console 로그는 그대로 두고 함께 쓴다(병행 기간). 새로 붙이는 오류 경계·5xx 기록부터 이 형식을 쓴다.
 * - 값은 redactFields 로 가린다(7.4). 단 requestId·service·operation 같은 고정 칸은 검색어라 가리지 않는다.
 * - 부를 때마다 console 을 찾는다 — 시험이 console.error 를 잠시 바꿔도 따라간다.
 */
import { redactFields, summarizeError } from './redact.js';

const LEVELS = Object.freeze({ debug: 'DEBUG', info: 'INFO', warn: 'WARN', error: 'ERROR', fatal: 'FATAL' });
const TRUSTED_KEYS = new Set(['service', 'operation', 'requestId', 'method', 'status', 'durationMs', 'errorCode', 'outcome']);

function defaultSink(level, line) {
  if (level === 'error' || level === 'fatal') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

/**
 * @param {'debug'|'info'|'warn'|'error'|'fatal'} level
 * @param {object} fields   error 칸에 Error 를 넣으면 summarizeError 로 요약한다
 * @returns {object} 실제로 남긴 값(시험용)
 */
export function logStructured(level, fields = {}, { sink = defaultSink, now = () => new Date() } = {}) {
  const name = LEVELS[level] ? level : 'info';
  const { error, ...rest } = fields ?? {};
  const entry = { timestamp: now().toISOString(), level: LEVELS[name] };
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) continue;
    entry[key] = TRUSTED_KEYS.has(key) && (typeof value === 'string' || typeof value === 'number') ? value : redactFields(value, key);
  }
  if (error !== undefined) entry.error = summarizeError(error);
  sink(name, JSON.stringify(entry));
  return entry;
}

export const logger = Object.freeze({
  info: (fields, options) => logStructured('info', fields, options),
  warn: (fields, options) => logStructured('warn', fields, options),
  error: (fields, options) => logStructured('error', fields, options),
});
