/**
 * 서버 오류(5xx) 기록 — DEC-35(error_observability.md 10.2).
 *
 * 운영 로그는 Vercel 에 1시간만 남는다(2026-12-14 확인). 5xx 응답이 나가면 오류 경계(httpBoundary.js)가 KV 에 남긴다:
 *  - server_errors:recent  최근 200건 {at, requestId, status, code, operation, cause, repeats} — 마지막 오류 뒤 14일
 * cause 는 가린 원인 한 줄(로그와 같은 가리기)이고 사람 이름·전화·주소는 남지 않는다. 요청 번호로 Vercel 로그를 찾을 수 있으면 찾고,
 * 1시간이 지났으면 이 한 줄이 남는 전부다.
 * 같은 곳(operation)·같은 상태·code 는 인스턴스마다 10분에 한 번만 쓰고, 그 사이 반복은 세어 두었다가 다음 기록의 repeats 로 싣는다 —
 * 화면이 5초마다 묻는 워처 상태가 Pi 가 꺼진 동안 KV 를 채우지 않게. 그래서 건수는 대략이다(인스턴스가 내려가면 그 뒤 반복은 빠진다).
 * 밤 결산은 지난 결산 뒤에 쌓인 것을 곳별로 묶어 한 줄로 붙이고(serverErrorsSinceReport), Slack 이 받았을 때만 보고한 시각을 적는다.
 * KV 설정이 없으면(시험·로컬) 아무것도 하지 않는다. 기록하다 실패하거나 KV 가 늦어도 응답 내용은 그대로다(최대 1.5초 기다림).
 */
import { maskText } from './redact.js';
import { logStructured } from './logger.js';
import { ledgerLabelFor } from './errorCatalog.js';

export const SERVER_ERROR_KEYS = Object.freeze({
  recent: 'server_errors:recent',
  reportedAt: 'server_errors:reported_at',
});
const TTL_SEC = 14 * 24 * 3600;
const MAX_RECENT = 200;
const REPEAT_WINDOW_MS = 10 * 60_000;
const SHOWN_IN_SUMMARY = 3;

let kvOverride; // undefined → 환경변수로 판단, 그 밖 → 시험용 KV
const lastRecorded = new Map(); // 'operation|status|code' → { at, skipped } — 이 인스턴스에서 마지막으로 쓴 때와 그 뒤 건너뛴 수
/** 시험 전용 — undefined 를 주면 원래대로. 반복 세기도 비운다 */
export function _setServerErrorKvForTest(kv) { kvOverride = kv; lastRecorded.clear(); }

const ledgerConfigured = () => (kvOverride !== undefined
  ? kvOverride != null
  : Boolean(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN));

async function ledgerKv() {
  if (kvOverride !== undefined) return kvOverride;
  if (!ledgerConfigured()) return null;
  const { kv } = await import('@vercel/kv');
  return kv;
}

const warn = (message, error) => {
  try { logStructured('warn', { tag: 'server-errors', message, error }); } catch { /* 기록 실패를 알리다 실패해도 요청은 그대로 */ }
};

async function withTimeout(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('KV 응답 없음'), { code: 'KV_TIMEOUT' })), ms);
    })]);
  } finally { clearTimeout(timer); }
}

/** 오류 하나를 가린 원인 한 줄로 — `이름: 가린 문장` (160자) */
export function causeLine(error) {
  if (error == null) return undefined;
  if (typeof error !== 'object') return maskText(error, 160);
  const name = typeof error.name === 'string' ? error.name : 'Error';
  return maskText(`${name}: ${error.message ?? ''}`, 160);
}

/**
 * 오류 경계가 5xx 하나마다 부른다. 남기지 않을 때(KV 설정 없음, 같은 곳·상태·code 를 10분 안에 이미 씀)는 null —
 * 응답을 기다리게 하지 않는다. 남길 때는 recordServerError 의 약속(남겼으면 true)을 돌려준다.
 * @param {{ requestId: string, status: number, code?: string, operation?: string, cause?: string }} entry
 */
export function startServerErrorRecord(entry, { now = Date.now(), timeoutMs } = {}) {
  if (!ledgerConfigured()) return null;
  const key = `${entry.operation ?? '?'}|${entry.status}|${entry.code ?? ''}`;
  const last = lastRecorded.get(key);
  if (last && now - last.at < REPEAT_WINDOW_MS) { last.skipped++; return null; }
  lastRecorded.set(key, { at: now, skipped: 0 });
  return recordServerError(last?.skipped ? { ...entry, repeats: last.skipped } : entry, { now, timeoutMs });
}

/**
 * KV 에 한 줄 — 목록 앞에 넣고 200건으로 자르고 14일 유지를 한 번에(MULTI).
 * @returns {Promise<boolean>} 남겼으면 true
 */
export async function recordServerError(entry, { now = Date.now(), timeoutMs = 1_500 } = {}) {
  try {
    const kv = await ledgerKv();
    if (!kv) return false;
    const item = { at: new Date(now).toISOString(), ...entry };
    await withTimeout(kv.multi()
      .lpush(SERVER_ERROR_KEYS.recent, JSON.stringify(item))
      .ltrim(SERVER_ERROR_KEYS.recent, 0, MAX_RECENT - 1)
      .expire(SERVER_ERROR_KEYS.recent, TTL_SEC)
      .exec(), timeoutMs);
    return true;
  } catch (error) {
    warn('서버 오류를 KV 에 남기지 못했어요', error);
    return false;
  }
}

const parse = value => {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
};

/**
 * 밤 결산 한 줄 — 지난 결산(없으면 24시간) 뒤에 난 서버 오류. 없으면 line: null.
 * 곳(operation)·상태별로 묶어 예상 못 한 오류(500)를 먼저, 그다음 많은 순으로 세 곳까지 — 곳마다 가장 최근 요청 번호 하나.
 * 사람이 고쳐야 하는 4xx(code 목록의 ledger 칸)는 그 말을 붙여 따로 묶는다 — `events.write 422 이상 기준이 Pi와 달라요`(DEC-41).
 * markReported 는 Slack 이 결산을 받았을 때만 부른다 — 읽은 시각을 적어, 읽은 뒤에 난 오류는 다음 결산으로 간다.
 */
export async function serverErrorsSinceReport(kv, { now = Date.now() } = {}) {
  const none = { line: null, markReported: async () => {} };
  try {
    const since = Number(await kv.get(SERVER_ERROR_KEYS.reportedAt)) || now - 24 * 3_600_000;
    const recent = (await kv.lrange(SERVER_ERROR_KEYS.recent, 0, MAX_RECENT - 1) ?? []).map(parse).filter(Boolean);
    const fresh = recent.filter(e => Date.parse(e.at) > since && Date.parse(e.at) <= now);
    if (!fresh.length) return none;
    const groups = new Map(); // 목록은 최근 것이 앞 — 곳마다 처음 만난 요청 번호가 가장 최근
    for (const e of fresh) {
      const label = Number(e.status) < 500 ? ledgerLabelFor(e.code) : undefined;
      const where = `${e.operation ?? '?'} ${e.status}${label ? ` ${label}` : ''}`;
      if (!groups.has(where)) groups.set(where, { where, status: Number(e.status), count: 0, requestId: e.requestId });
      groups.get(where).count += 1 + (Number(e.repeats) || 0);
    }
    const total = [...groups.values()].reduce((sum, g) => sum + g.count, 0);
    // 남긴 목록 전부가 이 기간이면 그보다 오래된 것은 잘려 나갔을 수 있다
    const count = recent.length >= MAX_RECENT && fresh.length === recent.length ? `${total}건 이상` : `${total}건`;
    const ordered = [...groups.values()].sort((a, b) => (b.status === 500) - (a.status === 500) || b.count - a.count);
    const shown = ordered.slice(0, SHOWN_IN_SUMMARY)
      .map(g => `${g.where}${g.count > 1 ? ` ×${g.count}` : ''} (${g.requestId})`).join(' · ');
    const more = ordered.length > SHOWN_IN_SUMMARY ? ` 외 ${ordered.length - SHOWN_IN_SUMMARY}곳` : '';
    return {
      line: `⚠ 서버 오류 *${count}* — ${shown}${more}`,
      markReported: async () => {
        try { await kv.set(SERVER_ERROR_KEYS.reportedAt, now, { ex: TTL_SEC }); }
        catch (error) { warn('서버 오류 보고 시각을 남기지 못했어요', error); }
      },
    };
  } catch (error) {
    warn('서버 오류 기록을 읽지 못했어요', error);
    return none;
  }
}
