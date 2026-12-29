/**
 * 감시 멈춤 한 줄 (기기 DM-Q1, 2026-12-29 사용자 결정 — docs/device_maintenance.md 13절)
 *
 * 아침·밤 정기 작업이 워처(Pi)에 지금 상태를 묻고, 응답이 없거나 HA에 붙어 있지 않으면 그 브리핑·결산 맨 위에 숙소마다
 * 한 줄을 붙인다. 계속 멈춰 있으면 하루 두 번 남고, 돌아오면 사라진다 — 예약 가져오기 실패 한 줄(DEC-40)과 같은 방식이다.
 * Pi 반영 전에도 돈다: 지금 Pi에도 있는 상태 조회(GET /api/monitoring/state)만 쓴다.
 *
 * 왜: 2026-12-21쯤 Pi가 멈췄는데 8일 동안 아무도 몰랐다. 정기 작업은 워처가 응답하지 않으면 숙소 목록을 빈 목록으로 받아
 * "보낼 곳 없음"으로 조용히 넘어갔고, 감시 멈춤 알림(DM-17·DM-18·외부 하트비트)은 Pi 반영 뒤에만 돈다.
 *
 * 어느 숙소인가: 그 Pi가 기록을 보낸 적 있는 숙소(events 의 실제 숙소·Pi 출처)와 숙소별 주소(PROPOS_WATCHER_URLS)에 적힌 숙소.
 * 숙소별 주소가 없으면 기본 주소(PROPOS_WATCHER_URL)의 Pi가 맡는다 — 워처 숙소 목록 조회와 같은 규칙.
 * 던지지 않는다 — 감시 확인이 실패해도 브리핑·결산은 나가야 한다.
 */
import { console } from './observability/console.js'; // 가린 구조화 로그 한 줄(error_observability 10절)
import { parseWatcherUrls, watcherRejectedServer, watcherRequestHeaders } from './auth/watcherScope.js';

const STATE_TIMEOUT_MS = 5_000;
const PI_SOURCE = 'HA_WATCHER'; // Pi 워처가 보내는 기록의 출처(서버가 쓴 문제 기록은 다른 출처다)
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

const STOPPED = '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요.';
const LINE = {
  unreachable: (head, when) => `⚠ ${head}감시가 멈춰 있어요 — Pi가 응답하지 않아요${when}. ${STOPPED} Pi 전원·집 인터넷을 확인해 주세요`,
  haDisconnected: (head, when) => `⚠ ${head}감시가 멈춰 있어요 — Pi가 HA에 붙어 있지 않아요${when}. ${STOPPED} HA와 집 인터넷을 확인해 주세요`,
  rejected: (head, when) => `⚠ ${head}감시 상태를 확인하지 못했어요 — Pi가 서버 요청을 거절했어요${when}. 서버와 Pi의 공유키를 확인해 주세요`,
};

const normUrl = url => (typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '');

/** 12-20 15:00 (한국 시각) */
function kstMinute(value) {
  const ms = new Date(value).getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(5, 16).replace('T', ' ');
}

/** Pi 한 대의 지금 상태 — 'ok' | 'unreachable' | 'haDisconnected' | 'rejected' */
async function probeWatcher(url, { env, fetchImpl, timeoutMs }) {
  let response;
  try {
    response = await fetchImpl(`${url}/api/monitoring/state`, {
      headers: watcherRequestHeaders({}, env),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { return 'unreachable'; }
  if (watcherRejectedServer(response?.status)) return 'rejected';
  if (!response?.ok) return 'unreachable';
  let body;
  try { body = await response.json(); } catch { return 'unreachable'; }
  // HA 연결 값이 없으면(모르면) 멈췄다고 단정하지 않는다
  return body?.wsConnected === false ? 'haDisconnected' : 'ok';
}

/** 숙소마다 마지막 Pi 기록 시각 — 읽지 못하면 null(그래도 Pi는 묻는다) */
async function lastPiRecords(db) {
  try {
    const { rows } = await db.query(
      `SELECT property_id, MAX(server_time) AS last_at FROM events
        WHERE data_origin = 'REAL' AND source_system = $1
        GROUP BY property_id ORDER BY property_id`,
      [PI_SOURCE],
    );
    return new Map(rows.map(row => [row.property_id, row.last_at ?? null]));
  } catch { return null; }
}

/**
 * @param {{ query: Function }} db
 * @param {{ env?: object, fetchImpl?: Function, timeoutMs?: number, log?: Function }} [options]
 * @returns {Promise<string[]>} 멈춘 Pi의 숙소마다 한 줄(없으면 빈 목록)
 */
export async function watcherStopLines(db, options = {}) {
  const { env = process.env, fetchImpl = (...args) => fetch(...args), timeoutMs = STATE_TIMEOUT_MS, log = (...args) => console.warn(...args) } = options;
  try {
    const { byId, defaultUrl } = parseWatcherUrls(env);
    const urlOf = propertyId => normUrl(byId[propertyId] ?? defaultUrl);
    const records = await lastPiRecords(db);

    // Pi(주소)마다 맡은 숙소 — 기록이 있는 숙소와 숙소별 주소에 적힌 숙소
    const byUrl = new Map();
    for (const url of [...Object.values(byId), defaultUrl].map(normUrl).filter(Boolean)) byUrl.set(url, new Map());
    for (const propertyId of [...(records?.keys() ?? []), ...Object.keys(byId)]) {
      const url = urlOf(propertyId);
      if (url && byUrl.has(url)) byUrl.get(url).set(propertyId, records?.get(propertyId) ?? null);
    }

    const results = await Promise.all([...byUrl].map(async ([url, properties]) =>
      ({ properties, status: await probeWatcher(url, { env, fetchImpl, timeoutMs }) })));

    const lines = [];
    for (const { properties, status } of results) {
      if (status === 'ok') continue;
      const names = [...properties.keys()].sort();
      log(`[watcher-liveness] 감시 멈춤: ${names.join('·') || '숙소 모름'} ${status}`);
      if (!names.length) { lines.push(LINE[status]('', '')); continue; }
      for (const name of names) {
        // DB를 읽지 못했으면 시각 없이. 기록이 없는 숙소(숙소별 주소에만 있음)는 그렇다고 적는다
        const at = properties.get(name);
        const minute = at == null ? null : kstMinute(at);
        const when = !records || (at != null && !minute) ? '' : minute ? `(마지막 Pi 기록 ${minute})` : '(Pi 기록이 아직 없어요)';
        lines.push(LINE[status](`${name} `, when));
      }
    }
    return lines;
  } catch (err) {
    log(`[watcher-liveness] 감시 상태를 확인하지 못함: ${err?.message ?? err}`);
    return [];
  }
}
