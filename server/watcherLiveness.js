/**
 * 감시 멈춤 — 서버가 워처(Pi)에 직접 묻는다 (기기 DM-Q1·DM-Q3, 2026-12-29 사용자 결정 — docs/device_maintenance.md 13절 10·11번)
 *
 * 멈춘 Pi 는 자기가 멈췄다고 말하지 못한다. 그래서 Pi 바깥에서 묻는다 — 지금 Pi 에도 있는 상태 조회(GET /api/monitoring/state)만 쓴다.
 * 묻는 때는 둘이다.
 *   - 아침·밤 정기 작업(하루 두 번): 브리핑·결산 맨 위에 멈춘 숙소마다 한 줄(DEC-40 과 같은 방식 — 돌아오면 사라진다).
 *   - Cloudflare 터널 상태 알림(몇 분 안, POST /api/events/tunnel-alert): 집 터널이 끊기거나 돌아오면 Cloudflare 가 서버를 깨운다.
 *     알림 내용은 믿지 않는다(형식이 문서에 없다) — 깨우는 신호로만 쓰고, 판단은 서버가 직접 물은 결과로 한다.
 * 두 경우 모두 결과를 숙소의 정비 항목(DM-23 워처 응답)에 남긴다 — 멈추면 감시 멈춤 지금 바로 1회(13절 7번), 돌아오면 "다시 정상"
 * 한 번과 왜 멈췄는지(Pi 가 다시 켜진 시각으로 가른다). 같은 항목은 한 번만 알린다(항목 이력).
 *
 * 끊긴 곳을 가른다(Cloudflare 터널 뒤의 워처): 530 = 집 터널 연결 없음(Pi 꺼짐·집 인터넷·터널 프로그램), 502·504 = 터널은 살아 있음
 * (= Pi·집 인터넷 정상) 워처 프로그램만 응답 없음, 응답하는데 HA 연결 값이 false = HA. 그 밖의 실패는 "응답 없음".
 *
 * 어느 숙소인가: 그 Pi 가 기록을 보낸 적 있는 숙소(events 의 실제 숙소·Pi 출처)와 숙소별 주소(PROPOS_WATCHER_URLS)에 적힌 숙소.
 * 숙소별 주소가 없으면 기본 주소(PROPOS_WATCHER_URL)의 Pi 가 맡는다 — 워처 숙소 목록 조회와 같은 규칙.
 * 던지지 않는다 — 감시 확인이 실패해도 브리핑·결산과 웹훅 응답은 나가야 한다.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { console } from './observability/console.js'; // 가린 구조화 로그 한 줄(error_observability 10절)
import { parseWatcherUrls, watcherRejectedServer, watcherRequestHeaders } from './auth/watcherScope.js';
import { WATCHER_RESPONSE } from '../src/domain/deviceHealthDomain.js';
import { recordWatcherResponse, releaseImmediateAlert } from './deviceHealthStore.js';
import { notifyDeviceAlert } from './cleaning/_slack.js'; // 서버 Slack 출구 하나 — 가린 뒤 보낸다(ALR.1.1)
import { RUNBOOK } from './cleaning/_runbook.js';

const STATE_TIMEOUT_MS = 5_000;
const PI_SOURCE = 'HA_WATCHER'; // Pi 워처가 보내는 기록의 출처(서버가 쓴 문제 기록은 다른 출처다)
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const UPCOMING_HOURS = 72; // 멈춘 동안 사람이 챙겨야 할 일정 — 앞으로 사흘
const UPCOMING_MAX = 3;
const REBOOT_MARGIN_MS = 15 * 60 * 1000; // 서버가 멈춤을 확인하기 조금 전에 다시 켜진 것도 "멈춘 동안 켜짐"으로 본다

/** Cloudflare 웹훅 비밀값 헤더 — 값 그대로 온다(서명 아님) */
export const CLOUDFLARE_WEBHOOK_HEADER = 'cf-webhook-auth';

const STOPPED = '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요';
const LINE = Object.freeze({
  [WATCHER_RESPONSE.tunnelDown]: { what: '집 터널 연결이 끊겼어요(Pi 꺼짐·집 인터넷·터널 프로그램 중 하나)', ask: 'Pi 전원·집 인터넷을 확인해 주세요' },
  [WATCHER_RESPONSE.watcherDown]: { what: 'Pi와 집 인터넷은 살아 있는데 워처 프로그램이 응답하지 않아요', ask: 'Pi에서 워처를 다시 시작해 주세요' },
  [WATCHER_RESPONSE.unreachable]: { what: 'Pi가 응답하지 않아요', ask: 'Pi 전원·집 인터넷을 확인해 주세요' },
  [WATCHER_RESPONSE.haDisconnected]: { what: 'Pi가 HA에 붙어 있지 않아요', ask: 'HA와 집 인터넷을 확인해 주세요' },
  [WATCHER_RESPONSE.rejected]: { what: 'Pi가 서버 요청을 거절했어요', ask: '서버와 Pi의 공유키를 확인해 주세요', unknown: true },
});

const normUrl = url => (typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '');
const timeMs = value => {
  if (value == null || value === '') return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
};

/** 12-20 15:00 (한국 시각) */
function kstMinute(value) {
  const ms = timeMs(value);
  if (ms == null) return null;
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(5, 16).replace('T', ' ');
}

const isoField = value => (typeof value === 'string' && timeMs(value) != null ? value : null);

/** Pi 한 대의 지금 상태 — { status: WATCHER_RESPONSE 값, state: 다시 켜진 시각 { hostBootedAt, watcherStartedAt } | null } */
async function probeWatcher(url, { env, fetchImpl, timeoutMs }) {
  let response;
  try {
    response = await fetchImpl(`${url}/api/monitoring/state`, {
      headers: watcherRequestHeaders({}, env),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { return { status: WATCHER_RESPONSE.unreachable, state: null }; }
  const code = response?.status;
  if (watcherRejectedServer(code)) return { status: WATCHER_RESPONSE.rejected, state: null };
  if (code === 530) return { status: WATCHER_RESPONSE.tunnelDown, state: null };
  if (code === 502 || code === 504) return { status: WATCHER_RESPONSE.watcherDown, state: null };
  if (!response?.ok) return { status: WATCHER_RESPONSE.unreachable, state: null };
  let body;
  try { body = await response.json(); } catch { return { status: WATCHER_RESPONSE.unreachable, state: null }; }
  if (!body || typeof body !== 'object') return { status: WATCHER_RESPONSE.unreachable, state: null };
  const state = { hostBootedAt: isoField(body.hostBootedAt), watcherStartedAt: isoField(body.watcherStartedAt) };
  // HA 연결 값이 없으면(모르면) 멈췄다고 단정하지 않는다
  return { status: body.wsConnected === false ? WATCHER_RESPONSE.haDisconnected : WATCHER_RESPONSE.ok, state };
}

/** 터널은 살아 있는데 워처·HA 연결이 아직 켜지는 중일 수 있는 결과 — 막 켜진 Pi. 터널 끊김·거절·응답 없음은 기다려도 그대로다 */
const STARTING_UP = new Set([WATCHER_RESPONSE.watcherDown, WATCHER_RESPONSE.haDisconnected]);

/** 켜지는 중이면 조금 기다렸다가 다시 묻는다 — 터널이 돌아온 직후 워처가 아직 켜지는 중일 수 있다(웹훅만) */
async function probeWithRetries(url, options) {
  const { retries = 0, retryDelayMs, sleep } = options;
  let probe = await probeWatcher(url, options);
  for (let i = 0; i < retries && STARTING_UP.has(probe.status); i += 1) {
    await sleep(retryDelayMs);
    probe = await probeWatcher(url, options);
  }
  return probe;
}

/** 숙소마다 마지막 Pi 기록 시각 — 읽지 못하면 null(그래도 Pi 는 묻는다) */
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

/** 멈춘 동안 지나갈 일정(실제 예약의 퇴실·입실) — 사람이 챙겨야 할 것. 읽지 못하면 빈 목록 */
async function upcomingSchedule(db, propertyId, now) {
  try {
    const from = new Date(now);
    const to = new Date(from.getTime() + UPCOMING_HOURS * 3_600_000);
    const { rows } = await db.query(
      `SELECT check_in, check_out FROM property_reservations
        WHERE property_id=$1 AND status='ACTIVE' AND data_origin='REAL'
          AND ((check_out > $2 AND check_out <= $3) OR (check_in > $2 AND check_in <= $3))`,
      [propertyId, from.toISOString(), to.toISOString()],
    );
    const inWindow = value => { const ms = timeMs(value); return ms != null && ms > from.getTime() && ms <= to.getTime() ? ms : null; };
    const points = [];
    for (const row of rows ?? []) {
      const out = inWindow(row.check_out);
      const inn = inWindow(row.check_in);
      if (out != null) points.push({ ms: out, label: '퇴실' });
      if (inn != null) points.push({ ms: inn, label: '입실' });
    }
    return points.sort((a, b) => a.ms - b.ms).slice(0, UPCOMING_MAX).map(p => `${kstMinute(p.ms)} ${p.label}`);
  } catch { return []; }
}

/**
 * 돌아온 Pi 가 왜 멈췄었는지 — 서버가 멈춤을 처음 확인한 시각과 Pi 가 알려 준 켜진 시각으로 가른다. 모르면 null(옛 워처).
 * 서버가 멈춤을 늦게 확인했으면(정기 작업만 있을 때) 그사이 다시 켜진 것은 가르지 못한다 — 그래서 "보여요"로 쓴다.
 */
export function recoveryCause(state, stoppedSince) {
  const stopMs = timeMs(stoppedSince);
  const bootMs = timeMs(state?.hostBootedAt);
  const startMs = timeMs(state?.watcherStartedAt);
  if (stopMs == null || (bootMs == null && startMs == null)) return null;
  if (bootMs != null && bootMs > stopMs - REBOOT_MARGIN_MS) return `Pi가 ${kstMinute(bootMs)}에 다시 켜졌어요 — 멈춘 동안 전원이 꺼졌던 것으로 보여요`;
  if (startMs != null && startMs > stopMs - REBOOT_MARGIN_MS) return `Pi는 켜져 있었고 워처 프로그램이 ${kstMinute(startMs)}에 다시 시작됐어요`;
  return 'Pi와 워처는 계속 켜져 있었어요 — 집 인터넷이나 터널이 끊겼던 것으로 보여요';
}

/** 브리핑·결산 한 줄 */
function stopLine(status, { name = null, stoppedSince = null, lastRecord = null, recordsKnown = true, upcoming = [] } = {}) {
  const line = LINE[status];
  const head = name ? `${name} ` : '';
  const since = kstMinute(stoppedSince);
  const parts = [];
  if (since) parts.push(`${since}에 처음 확인`);
  if (name && recordsKnown) {
    const minute = lastRecord == null ? null : kstMinute(lastRecord);
    if (lastRecord == null) parts.push('Pi 기록이 아직 없어요');
    else if (minute) parts.push(`마지막 Pi 기록 ${minute}`);
  }
  const when = parts.length ? `(${parts.join(' · ')})` : '';
  if (line.unknown) return `⚠ ${head}감시 상태를 확인하지 못했어요 — ${line.what}${when}. ${line.ask}`;
  const next = upcoming.length ? ` — 다음 일정 ${upcoming.join(' · ')}` : '';
  return `⚠ ${head}감시가 멈춰 있어요 — ${line.what}${when}. ${STOPPED}${next}. ${line.ask}`;
}

/** 지금 바로 1회 — DM-23 멈춤엔 지나갈 일정과 조치 안내를, 다시 정상엔 왜 멈췄는지를 붙인다. 못 보내면 표시를 지워 다음 확인이 다시 보낸다 */
async function sendAlert(db, alert, { outcome, upcoming, notify, release, label, log }) {
  const watcherStop = alert.checkId === 'DM-23';
  let text = alert.text;
  if (watcherStop && alert.kind === 'watch_stopped' && upcoming.length) text += ` · 사람이 챙길 다음 일정: ${upcoming.join(' · ')}`;
  if (watcherStop && alert.kind === 'watch_recovered' && outcome?.recovery?.cause) text += ` · ${outcome.recovery.cause}`;
  const runbook = watcherStop && alert.kind === 'watch_stopped' ? RUNBOOK.watcherStopped : undefined;
  let failed = false;
  try {
    const { sent, skipped } = await notify(text, { runbook });
    failed = !sent && !skipped;
  } catch { failed = true; }
  if (!failed) return;
  log(`[${label}] 감시 알림이 전달되지 않음: ${alert.kind} ${alert.notificationId}`);
  await release(db, alert).catch(err => log(`[${label}] 알림 표시 되돌리기 실패: ${alert.notificationId} ${err?.message ?? err}`));
}

/**
 * 워처에 묻고, 숙소마다 DM-23 을 남기고, 지금 바로 1회 알림을 보낸다.
 * @param {{ connect?: Function, query: Function }} db  정비 항목은 트랜잭션이 필요하다(Pool)
 * @param {object} [options]
 *   retries·retryDelayMs: 응답이 없을 때 다시 묻기(웹훅) · label: 로그 태그 · now: 판정 시각
 *   env·fetchImpl·timeoutMs·sleep·record·notify·release·log: 시험용 주입
 * @returns {Promise<{ lines: string[], results: { status: string, properties: number }[] }>}
 *   lines: 멈춘 Pi 의 숙소마다 브리핑·결산 한 줄 · results: 주소 없이 Pi 마다 결과(웹훅 응답)
 */
export async function checkWatchersNow(db, options = {}) {
  const {
    env = process.env, fetchImpl = (...args) => fetch(...args), timeoutMs = STATE_TIMEOUT_MS,
    retries = 0, retryDelayMs = 8_000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    now = () => new Date(), record = recordWatcherResponse, notify = notifyDeviceAlert, release = releaseImmediateAlert,
    label = 'watcher-liveness', log = (...args) => console.warn(...args),
  } = options;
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

    const probes = await Promise.all([...byUrl].map(async ([url, properties]) =>
      ({ properties, ...await probeWithRetries(url, { env, fetchImpl, timeoutMs, retries, retryDelayMs, sleep }) })));

    const lines = [];
    const results = [];
    for (const { properties, status, state } of probes) {
      const names = [...properties.keys()].sort();
      results.push({ status, properties: names.length });
      const stopped = status !== WATCHER_RESPONSE.ok;
      if (stopped) log(`[${label}] 감시 멈춤: ${names.join('·') || '숙소 모름'} ${status}`);
      if (!names.length) { if (stopped) lines.push(stopLine(status)); continue; }
      for (const name of names) {
        const at = now();
        let outcome = null;
        try {
          outcome = await record(db, { propertyId: name, response: status, explainRecovery: since => recoveryCause(state, since) }, { now: at });
        } catch (err) {
          log(`[${label}] 워처 응답을 남기지 못함 (${name}): ${err?.message ?? err}`);
        }
        const upcoming = stopped ? await upcomingSchedule(db, name, at) : [];
        for (const alert of outcome?.alerts ?? []) await sendAlert(db, alert, { outcome, upcoming, notify, release, label, log });
        if (stopped) {
          lines.push(stopLine(status, {
            name, stoppedSince: outcome?.stoppedSince ?? null, lastRecord: properties.get(name), recordsKnown: Boolean(records), upcoming,
          }));
        }
      }
    }
    return { lines, results };
  } catch (err) {
    log(`[${label}] 감시 상태를 확인하지 못함: ${err?.message ?? err}`);
    return { lines: [], results: [] };
  }
}

/** 브리핑·결산 한 줄만 — 정기 작업이 부른다(묻고·남기고·알리는 일은 checkWatchersNow 와 같다) */
export async function watcherStopLines(db, options = {}) {
  return (await checkWatchersNow(db, options)).lines;
}

// 두 값을 같은 길이(해시)로 바꿔 비교한다 — 비교 시간으로 비밀값의 내용·길이가 새지 않게(워처 공유키와 같은 방식)
const digest = value => createHash('sha256').update(value, 'utf8').digest();

/** Cloudflare 알림 요청에 우리가 정한 비밀값이 있는가 — 서버 값이 없으면 거절 */
export function hasCloudflareWebhookSecret(headers, env = process.env) {
  const expected = env.PROPOS_CF_WEBHOOK_SECRET;
  const given = headers?.[CLOUDFLARE_WEBHOOK_HEADER];
  if (typeof expected !== 'string' || !expected || typeof given !== 'string' || !given) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

/** 로그에 남길 알림 요약 — 종류·시작/끝만(영문·숫자·밑줄), 계정·정책 번호와 본문은 남기지 않는다 */
export function cloudflareAlertSummary(body) {
  const word = value => (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(value) ? value : null);
  return [word(body?.alert_type), word(body?.alert_event)].filter(Boolean).join(' ') || '종류 모름(시험 알림일 수 있음)';
}
