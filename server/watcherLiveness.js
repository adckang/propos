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
 *
 * 집 안 신호(2027-01-01 DM-Q5, 7.8·13절 13번): 터널이 끊기면 집 안이 모두 안 보인다. HA 본체가 5분마다 보낸 마지막 신호(KV, Pi 마다 하나)로
 * 530·응답 없음을 "Pi·HA·집 인터넷은 살아 있음 — 애드온 꺼짐"과 "Pi 전원이나 집 인터넷"으로 더 가른다. 새 알림은 없고 문장만 정확해진다.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { console } from './observability/console.js'; // 가린 구조화 로그 한 줄(error_observability 10절)
import { parseWatcherUrls, watcherRejectedServer, watcherRequestHeaders } from './auth/watcherScope.js';
import {
  HOME_BEACON_FRESH_MS, HOME_SIGNAL, RECOVERY_ACTOR, WATCHDOG_STALE_HOURS, WATCHER_PROBE, WATCHER_RESPONSE, homeSplit, runDeviceCheck,
} from '../src/domain/deviceHealthDomain.js';
import { recordWatcherResponse, releaseImmediateAlert } from './deviceHealthStore.js';
import { pushReservationAfterRecovery } from './watcherReservationSync.js';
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

/** 워처가 이미 한 기기 점검의 마지막 결과(5층) — 옛 워처면 null */
function deviceCheckOf(body) {
  const run = body?.deviceHealth?.lastRun;
  if (!run || typeof run !== 'object') return null;
  const action = Number(run.counts?.action);
  return { at: isoField(run.at), action: Number.isFinite(action) && action > 0 ? action : 0 };
}

/**
 * Pi 한 대의 지금 상태 — { status: WATCHER_RESPONSE 값, state: 다시 켜진 시각 { hostBootedAt, watcherStartedAt } | null,
 *   devices: 워처가 이미 한 기기 점검의 마지막 결과 { at, action } | null }
 */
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
  return { status: body.wsConnected === false ? WATCHER_RESPONSE.haDisconnected : WATCHER_RESPONSE.ok, state, devices: deviceCheckOf(body) };
}

/** 터널은 살아 있는데 워처·HA 연결이 아직 켜지는 중일 수 있는 결과 — 막 켜진 Pi. 터널 끊김·거절·응답 없음은 기다려도 그대로다 */
const STARTING_UP = new Set([WATCHER_RESPONSE.watcherDown, WATCHER_RESPONSE.haDisconnected]);

/**
 * 끊겨 보이면 조금 기다렸다가 다시 묻는다. 웹훅: 켜지는 중일 때만(터널이 돌아온 직후 워처가 아직 켜지는 중일 수 있다).
 * 층별 확인(retryAnyFailure): 거절만 빼고 끊김마다 한 번 더 — 몇 초짜리 흔들림을 멈춤으로 알리지 않게.
 */
async function probeWithRetries(url, options) {
  const { retries = 0, retryDelayMs, sleep, retryAnyFailure = false } = options;
  const again = status => (retryAnyFailure
    ? status !== WATCHER_RESPONSE.ok && status !== WATCHER_RESPONSE.rejected
    : STARTING_UP.has(status));
  let probe = await probeWatcher(url, options);
  for (let i = 0; i < retries && again(probe.status); i += 1) {
    await sleep(retryDelayMs);
    probe = await probeWatcher(url, options);
  }
  return probe;
}

/**
 * 층별 살아 있음(2026-12-29 DM-Q4) — 위층부터 차례로. 처음 끊긴 층에서 멈추고 그 아래는 "확인 못 함".
 * 1~4층은 감시가 살아 있는가(하나라도 끊기면 PROPOS_DOWN), 5층은 워처가 이미 한 기기 점검 결과를 보여 줄 뿐이다 —
 * 기기 문제 알림은 기기 점검 흐름(정비 항목)이 맡는다.
 */
export const LIVENESS_LAYERS = Object.freeze([
  { key: 'web', name: '웹(PROPOS 서버)' },
  { key: 'home', name: '집 가는 길(Pi 전원·집 인터넷·터널)' },
  { key: 'watcher', name: '워처 프로그램' },
  { key: 'ha', name: 'HA' },
  { key: 'devices', name: '기기 점검' },
].map(layer => Object.freeze(layer)));
const FAILED_LAYER = Object.freeze({
  [WATCHER_RESPONSE.tunnelDown]: 'home',
  [WATCHER_RESPONSE.unreachable]: 'home',
  [WATCHER_RESPONSE.watcherDown]: 'watcher',
  [WATCHER_RESPONSE.rejected]: 'watcher',
  [WATCHER_RESPONSE.haDisconnected]: 'ha',
});

/** 5층 — 워처가 이미 한 기기 점검의 마지막 결과 */
function deviceLayer(devices, now) {
  if (!devices?.at) return { ok: null, reason: '기기 점검 기록이 아직 없어요(Pi 반영 전)' };
  const age = now - timeMs(devices.at);
  if (age > WATCHDOG_STALE_HOURS * 3_600_000) return { ok: false, at: devices.at, reason: `마지막 기기 점검 ${kstMinute(devices.at)} — 점검이 멈춰 있어요` };
  if (devices.action) return { ok: false, at: devices.at, reason: `마지막 기기 점검 ${kstMinute(devices.at)} · 조치 필요 ${devices.action}건(기기 관리 화면)` };
  return { ok: true, at: devices.at, reason: `마지막 기기 점검 ${kstMinute(devices.at)} · 조치 필요 없음` };
}

/** Pi 한 대를 물은 결과 → 층 다섯(위에서부터) */
export function livenessLayers(probe, { now = Date.now() } = {}) {
  const failed = FAILED_LAYER[probe?.status] ?? null;
  const nowMs = timeMs(now) ?? Date.now();
  let below = false;
  return LIVENESS_LAYERS.map(({ key, name }, i) => {
    const layer = { layer: i + 1, key, name };
    if (below) return { ...layer, ok: null, reason: '위층이 끊겨 확인하지 못했어요' };
    if (key === failed) {
      below = true;
      return { ...layer, ok: false, reason: runDeviceCheck('DM-23', { watcherResponse: probe.status, home: probe.home ?? null }).reason };
    }
    if (key === 'devices') return { ...layer, ...deviceLayer(probe?.devices, nowMs) };
    return { ...layer, ok: true };
  });
}

/** 층별 확인 응답 — 주소·숙소 이름·손님 정보 없이 Pi 마다 층 다섯. 감시 서비스는 PROPOS_OK 글자(또는 200)로 판단한다 */
export function livenessReport(results, { now = new Date(), failed = false } = {}) {
  const pis = results.map(({ properties, layers, home }) => ({
    ...(properties == null ? {} : { properties }), // 지난번과 같아 DB 를 읽지 않았으면 숙소 수를 모른다
    firstFailed: layers.find(layer => layer.layer <= 4 && layer.ok === false)?.name ?? null,
    layers,
    ...(home ? { home: homeSummary(home) } : {}), // 집 안 신호(DM-Q5) — KV 가 있으면 늘 싣는다(들어오는지 확인용)
  }));
  const down = !pis.length || pis.some(pi => pi.firstFailed);
  return {
    status: down ? 'PROPOS_DOWN' : 'PROPOS_OK',
    checkedAt: new Date(now).toISOString(),
    ...(pis.length ? {} : { reason: failed ? '서버가 집 쪽을 묻다가 실패했어요(서버 로그)' : '워처 주소가 설정되지 않아 집 쪽을 묻지 못했어요' }),
    pis,
  };
}

/**
 * 층별 확인의 답 — 정상 200 PROPOS_OK, 1~4층이 끊기면 503 PROPOS_DOWN.
 * homeDown: 집에 물어 "끊겼다"는 답이다 — 서버 고장이 아니라 서버 오류 기록(밤 결산)에서 뺀다(멈춤은 DM-23 이 알린다).
 * 묻지도 못한 것(워처 주소 없음·서버 안의 실패)은 사람이 고칠 일이라 false — 서버 오류 기록에 남는다.
 */
export function livenessAnswer({ results = [], failed = false } = {}, { now } = {}) {
  const body = livenessReport(results, { now, failed });
  const ok = body.status === 'PROPOS_OK';
  return { status: ok ? 200 : 503, body, homeDown: !ok && body.pis.length > 0 };
}

/**
 * 바뀔 때만 기록·알림 — Pi 마다 지난번 물은 결과 하나를 KV 에 둔다(주소는 해시로만). 몇 분마다 묻더라도 DB 는 결과가
 * 바뀔 때만 깨운다(Neon 무료 계산 시간). KV 를 읽지 못하면 바뀐 것으로 본다 — 같은 멈춤은 정비 항목이 한 번만 알린다.
 */
export function kvLivenessGate(kv, { ttlSeconds = 7 * 86_400 } = {}) {
  const keyOf = url => `propos:liveness:${createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 16)}`;
  return {
    async changed(url, status) {
      try { return (await kv.get(keyOf(url))) !== status; } catch { return true; }
    },
    async commit(url, status) {
      try { await kv.set(keyOf(url), status, { ex: ttlSeconds }); } catch { /* 다음에 다시 기록한다 */ }
    },
  };
}


// ── 집 안 신호(DM-Q5) ─────────────────────────────────────────────────────

const HOME_BEACON_TTL_SECONDS = 7 * 86_400; // 일주일 넘게 안 오면 "받은 적 없음"으로 돌아간다
const ADDON_STATES = new Set(['on', 'off']);
const homeKeyOf = url => `propos:home:${createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 16)}`;
const addonState = value => (typeof value === 'string' && ADDON_STATES.has(value.trim().toLowerCase()) ? value.trim().toLowerCase() : 'unknown');
const watcherState = value => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return v === 'ok' || v === 'fail' || v === 'rejected' ? v : 'unknown'; // rejected = HA 가 물었는데 키가 거절됨(무응답과 다르다)
};

const oneOf = (value, allowed) => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return allowed.includes(v) ? v : 'unknown';
};
const PROBE_LINE = /^(\d{3})\s+exit=(\d+)$/;
/** HA 의 curl 시험 한 줄("상태번호 exit=종료코드", 0-0h) → ok·rejected·refused·timeout·unknown */
export function probeState(value) {
  const m = typeof value === 'string' ? value.trim().match(PROBE_LINE) : null;
  if (!m) return WATCHER_PROBE.unknown;
  const exit = Number(m[2]);
  if (exit === 0 && m[1] === '200') return WATCHER_PROBE.ok;
  if (exit === 0 && (m[1] === '401' || m[1] === '403')) return WATCHER_PROBE.rejected;
  if (exit === 7) return WATCHER_PROBE.refused;
  if (exit === 28) return WATCHER_PROBE.timeout;
  return WATCHER_PROBE.unknown;
}
/**
 * HA 도우미(input_datetime)가 남긴 시각 — timestamp(초) 또는 ISO. 한 번도 기록하지 않은 값은 없음(null).
 * HA 는 기록한 적 없는 input_datetime 에 만든 날 00:00(HA 시간대 = 한국 시각)을 넣는다 — 2027-01-01 0-0j 를 붙인 날
 * restartAt 이 그날 00:00 으로 와서 확인했다(HA 문서의 1970년이 아니다). 그 값을 "HA가 재시작·점검 중 켬"으로 읽지 않는다.
 * 실제 기록은 그 순간 시각이라 자정과 겹치는 일은 드물고, 겹치면 없음 → "조치자 미상"으로 남는다(틀린 "HA가 재시작"보다 낫다).
 * 2020년 전(1970년·값을 못 읽은 0 — 글자 그대로 Date.parse 에 넘기면 '-32400' 이 서기 32400년이 된다)·하루 넘게 앞선 값도 없음.
 */
const HA_INSTANT_FLOOR_MS = Date.UTC(2020, 0, 1);
const DAY_MS = 24 * 60 * 60 * 1000;
const instantField = value => {
  const raw = typeof value === 'string' ? value.trim() : value;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : null;
  const ms = n != null ? (Math.abs(n) > 1e12 ? n : n * 1000) : typeof raw === 'string' ? timeMs(raw) : null;
  const recorded = Number.isFinite(ms) && ms >= HA_INSTANT_FLOOR_MS && ms <= Date.now() + DAY_MS && (ms + KST_OFFSET_MS) % DAY_MS !== 0;
  return recorded ? new Date(ms).toISOString() : null;
};
/**
 * HA 의 자기 시험 — 닫힌 포트(3999)는 늘 연결 거절이어야 하고, 틀린 키는 워처가 답할 때만 거절이어야 한다
 * (워처가 멈추면 틀린 키로 물어도 연결 거절이라 그때는 볼 수 없다). 맞으면 ok, 다르면 mismatch, 보내지 않으면 unknown
 */
function selfTestState(body, probe) {
  if (body.selfClosed == null) return body.selfWrong == null ? 'unknown' : 'mismatch';
  if (probeState(body.selfClosed) !== WATCHER_PROBE.refused) return 'mismatch';
  if (probe !== WATCHER_PROBE.ok) return 'ok';
  return probeState(body.selfWrong) === WATCHER_PROBE.rejected ? 'ok' : 'mismatch';
}

/**
 * HA 가 보낸 집 안 신호를 읽는다 — 숙소 이름은 꼭 있어야 하고, 나머지는 모르면 unknown(HA 의 unavailable·unknown 도).
 * 0-0j(13절 14번)부터 자동 재시작 판단 근거도 온다: probe(같은 Pi 안의 워처 응답) · sshPort · stopFlag(.watcher-stop) ·
 * maintenance("PROPOS 점검 중") · maintenanceAt·restartAt(마지막으로 켠·다시 시작한 시각) · autoRestart(자동화 켜짐) · selfTest.
 * @returns {{ ok: true, beacon: object } | { ok: false, error: string }}
 */
export function parseHomeBeacon(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: '본문이 JSON 객체가 아니에요' };
  const property = typeof body.property === 'string' ? body.property.trim() : '';
  if (!property || property.length > 100) return { ok: false, error: 'property(그 Pi 가 맡은 숙소 이름)가 필요해요' };
  const probe = probeState(body.probe);
  return {
    ok: true,
    beacon: {
      property, tunnel: addonState(body.tunnel), ssh: addonState(body.ssh), watcher: watcherState(body.watcher),
      haStartedAt: isoField(typeof body.haStartedAt === 'string' ? body.haStartedAt.trim() : null),
      probe, sshPort: oneOf(body.sshPort, ['open', 'closed']), stopFlag: oneOf(body.stopFlag, ['stop', 'none']),
      maintenance: addonState(body.maintenance), maintenanceAt: instantField(body.maintenanceAt), restartAt: instantField(body.restartAt),
      autoRestart: addonState(body.autoRestart), selfTest: selfTestState(body, probe),
    },
  };
}

const HOME_DETAIL = ['probe', 'sshPort', 'stopFlag', 'maintenance', 'autoRestart', 'selfTest'];
/** 저장된 신호의 자동 재시작 근거 — 옛 신호(0-0g 판)에는 없어서 unknown·null */
const homeDetail = stored => ({
  probe: Object.values(WATCHER_PROBE).includes(stored?.probe) ? stored.probe : WATCHER_PROBE.unknown,
  sshPort: oneOf(stored?.sshPort, ['open', 'closed']), stopFlag: oneOf(stored?.stopFlag, ['stop', 'none']),
  maintenance: addonState(stored?.maintenance), autoRestart: addonState(stored?.autoRestart), selfTest: oneOf(stored?.selfTest, ['ok', 'mismatch']),
  maintenanceAt: instantField(stored?.maintenanceAt ?? null), restartAt: instantField(stored?.restartAt ?? null),
});

/** 집 안 신호가 어느 Pi(워처 주소)의 것인가 — 숙소별 주소, 없으면 기본 주소. 둘 다 없으면 null */
export function homeBeaconUrl(property, env = process.env) {
  const { byId, defaultUrl } = parseWatcherUrls(env);
  return normUrl(byId[property] ?? defaultUrl) || null;
}

/** 마지막 신호 → 지금 본 집 안(도메인의 home) */
export function homeView(stored, { now = Date.now() } = {}) {
  const at = timeMs(stored?.at);
  if (at == null) return { signal: HOME_SIGNAL.none };
  const nowMs = timeMs(now) ?? Date.now();
  const signal = nowMs - at <= HOME_BEACON_FRESH_MS ? HOME_SIGNAL.fresh : HOME_SIGNAL.lost;
  return {
    signal, at: new Date(at).toISOString(),
    tunnel: addonState(stored.tunnel), ssh: addonState(stored.ssh), watcher: watcherState(stored.watcher), haStartedAt: isoField(stored.haStartedAt),
    ...homeDetail(stored),
  };
}

/** 층별 확인 응답에 싣는 집 안 — 숙소 이름·주소 없이 */
function homeSummary(home) {
  if (home.signal === HOME_SIGNAL.none) return { signal: home.signal };
  const { signal, at, tunnel, ssh, watcher, haStartedAt, maintenanceAt, restartAt } = home;
  const known = Object.fromEntries(HOME_DETAIL.filter(k => home[k] && home[k] !== 'unknown').map(k => [k, home[k]]));
  return {
    signal, at, tunnel, ssh, watcher, ...known,
    ...(haStartedAt ? { haStartedAt } : {}), ...(maintenanceAt ? { maintenanceAt } : {}), ...(restartAt ? { restartAt } : {}),
  };
}

/** 가른 결과가 바뀌었는지 보는 열쇠 — 시각은 빼고(5분마다 바뀐다) 가른 문장만. 가를 것이 없으면 빈 글자 */
const homeGateKey = (status, home) => {
  const split = homeSplit(status, home);
  return split ? `|${home.signal}:${home.tunnel}:${home.ssh}:${home.watcher}:${home.probe}:${home.sshPort}:${home.stopFlag}:${home.maintenance}:${home.autoRestart}:${home.restartAt ?? ''}` : '';
};

/** 집 안 신호 저장소 — Pi(주소)마다 마지막 신호 하나(주소는 해시로만). 읽기 실패는 "받은 적 없음"(null), 쓰기 실패는 던진다(받는 곳이 500 — HA 가 5분 뒤 다시 보낸다) */
export function kvHomeSignals(kv) {
  return {
    async put(url, beacon, { now = new Date() } = {}) {
      const value = {
        at: new Date(now).toISOString(), tunnel: beacon.tunnel, ssh: beacon.ssh, watcher: beacon.watcher, haStartedAt: beacon.haStartedAt ?? null,
        ...Object.fromEntries(HOME_DETAIL.map(k => [k, beacon[k] ?? 'unknown'])),
        maintenanceAt: beacon.maintenanceAt ?? null, restartAt: beacon.restartAt ?? null,
      };
      await kv.set(homeKeyOf(url), value, { ex: HOME_BEACON_TTL_SECONDS });
      return true;
    },
    async get(url) {
      try {
        const value = await kv.get(homeKeyOf(url));
        return typeof value === 'string' ? JSON.parse(value) : value ?? null;
      } catch { return null; }
    },
  };
}

/** KV 가 없을 때 — 받지 못하고, 읽으면 늘 "받은 적 없음" */
const NO_HOME_SIGNALS = Object.freeze({ unavailable: true, put: async () => false, get: async () => null });
let homeKvOverride; // undefined → 환경변수로 판단, 그 밖 → 시험용 KV(null 이면 KV 없음)
/** 시험 전용 — undefined 를 주면 원래대로 */
export function _setHomeSignalsKvForTest(kv) { homeKvOverride = kv; }

/** 집 안 신호 저장소 */
export async function homeSignalsFromEnv(env = process.env) {
  if (homeKvOverride !== undefined) return homeKvOverride ? kvHomeSignals(homeKvOverride) : NO_HOME_SIGNALS;
  if (!env.KV_REST_API_URL || !env.KV_REST_API_TOKEN) return NO_HOME_SIGNALS;
  const { kv } = await import('@vercel/kv');
  return kvHomeSignals(kv);
}

let livenessKvOverride; // undefined → 환경변수로 판단, 그 밖 → 시험용 KV(null 이면 KV 없음)
/** 시험 전용 — undefined 를 주면 원래대로 */
export function _setLivenessKvForTest(kv) { livenessKvOverride = kv; }

/** KV 가 없을 때 — 기록·알림 없이 답만 한다(몇 분마다 DB 를 깨우지 않게). 기록은 정기 작업이 한다 */
const ANSWER_ONLY_GATE = Object.freeze({ answerOnly: true, changed: async () => false, commit: async () => {} });

/** 층별 확인의 "바뀔 때만" 문 */
export async function livenessGateFromEnv(env = process.env) {
  if (livenessKvOverride !== undefined) return livenessKvOverride ? kvLivenessGate(livenessKvOverride) : ANSWER_ONLY_GATE;
  if (!env.KV_REST_API_URL || !env.KV_REST_API_TOKEN) return ANSWER_ONLY_GATE;
  const { kv } = await import('@vercel/kv');
  return kvLivenessGate(kv);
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
function stopLine(status, { name = null, stoppedSince = null, lastRecord = null, recordsKnown = true, upcoming = [], home = null } = {}) {
  const split = homeSplit(status, home); // 집 안 신호가 있으면 끊긴 곳을 더 가른 문장(DM-Q5)
  const line = split ? { ...LINE[status], what: split.reason, ask: split.ask } : LINE[status];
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
  const actor = outcome?.recovery?.actor;
  if (watcherStop && alert.kind === 'watch_recovered' && (actor === 'ha' || actor === 'person')) text += ` · ${RECOVERY_ACTOR[actor]}`;
  const runbook = watcherStop && alert.kind === 'watch_stopped' ? RUNBOOK.watcherStopped : undefined;
  let failed = false;
  try {
    const { sent, skipped } = await notify(text, { runbook });
    failed = !sent && !skipped;
  } catch { failed = true; }
  if (!failed) return true;
  log(`[${label}] 감시 알림이 전달되지 않음: ${alert.kind} ${alert.notificationId}`);
  await release(db, alert).catch(err => log(`[${label}] 알림 표시 되돌리기 실패: ${alert.notificationId} ${err?.message ?? err}`));
  return false;
}

/**
 * 워처에 묻고, 숙소마다 DM-23 을 남기고, 지금 바로 1회 알림을 보낸다.
 * @param {{ connect?: Function, query: Function }} db  정비 항목은 트랜잭션이 필요하다(Pool)
 * @param {object} [options]
 *   retries·retryDelayMs·retryAnyFailure: 끊겨 보일 때 다시 묻기 · label: 로그 태그 · now: 판정 시각
 *   gate: 바뀔 때만 기록·알림(kvLivenessGate — 층별 확인) · env·fetchImpl·timeoutMs·sleep·record·notify·release·pushReservation·log: 시험용 주입
 * @returns {Promise<{ lines: string[], results: { status: string, properties: number, layers: object[] }[], failed?: true }>}
 *   lines: 멈춘 Pi 의 숙소마다 브리핑·결산 한 줄 · results: 주소 없이 Pi 마다 결과와 층 다섯(웹훅·층별 확인 응답)
 *   · failed: 묻는 도중 서버 안에서 실패했다(로그 한 줄)
 */
export async function checkWatchersNow(db, options = {}) {
  const {
    env = process.env, fetchImpl = (...args) => fetch(...args), timeoutMs = STATE_TIMEOUT_MS,
    retries = 0, retryDelayMs = 8_000, retryAnyFailure = false, gate = null, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    homeSignals = null,
    now = () => new Date(), record = recordWatcherResponse, notify = notifyDeviceAlert, release = releaseImmediateAlert,
    pushReservation = pushReservationAfterRecovery,
    label = 'watcher-liveness', log = (...args) => console.warn(...args),
  } = options;
  try {
    const { byId, defaultUrl } = parseWatcherUrls(env);
    const urlOf = propertyId => normUrl(byId[propertyId] ?? defaultUrl);
    const urls = [...new Set([...Object.values(byId), defaultUrl].map(normUrl).filter(Boolean))];

    // 먼저 묻는다(주소는 환경변수에서) — 층별 확인은 결과가 지난번과 같으면 DB 를 읽지도 쓰지도 않는다
    const probes = await Promise.all(urls.map(async url =>
      ({ url, ...await probeWithRetries(url, { env, fetchImpl, timeoutMs, retries, retryDelayMs, retryAnyFailure, sleep }) })));
    // 집 안 신호(DM-Q5) — 늘 읽어 층별 확인 응답에 보여 준다(신호가 들어오는지 확인할 수 있게, KV 읽기 하나).
    // 가르기·기록에는 집 쪽이 끊겼을 때만 쓴다(homeSplit) — 정상일 때 신호가 바뀌어도 DB 를 깨우지 않는다.
    const signals = homeSignals ?? await homeSignalsFromEnv(env);
    const viewAt = now();
    for (const probe of probes) probe.home = signals.unavailable ? null : homeView(await signals.get(probe.url), { now: viewAt });
    const gateValue = ({ status, home }) => `${status}${home ? homeGateKey(status, home) : ''}`;
    const changed = await Promise.all(probes.map(probe => (gate ? gate.changed(probe.url, gateValue(probe)) : true)));

    // Pi(주소)마다 맡은 숙소 — 기록이 있는 숙소와 숙소별 주소에 적힌 숙소(바뀐 Pi 가 있을 때만 DB 에서 읽는다)
    const records = changed.some(Boolean) ? await lastPiRecords(db) : null;
    const byUrl = new Map(urls.map(url => [url, new Map()]));
    for (const propertyId of [...(records?.keys() ?? []), ...Object.keys(byId)]) {
      const url = urlOf(propertyId);
      if (url && byUrl.has(url)) byUrl.get(url).set(propertyId, records?.get(propertyId) ?? null);
    }

    const lines = [];
    const results = [];
    for (const [i, probe] of probes.entries()) {
      const { url, status, state, devices, home = null } = probe;
      const properties = byUrl.get(url);
      const names = [...properties.keys()].sort();
      const layers = livenessLayers({ status, devices, home }, { now: now() });
      const homeOut = home ? { home } : {};
      if (!changed[i]) { results.push({ status, properties: null, layers, ...homeOut }); continue; } // 지난번과 같다 — 기록·알림 없음
      results.push({ status, properties: names.length, layers, ...homeOut });
      const stopped = status !== WATCHER_RESPONSE.ok;
      if (stopped) log(`[${label}] 감시 멈춤: ${names.join('·') || '숙소 모름'} ${status}`);
      if (!names.length) { // 맡은 숙소가 없는 Pi — 남길 것이 없다. 숙소 목록을 읽었으면 지난 결과로 남긴다(못 읽었으면 다음에 다시)
        if (stopped) lines.push(stopLine(status, { home }));
        if (gate && records) await gate.commit(url, gateValue(probe));
        continue;
      }
      let settled = true; // 기록·알림이 모두 끝났나 — 아니면 다음에 다시(층별 확인)
      for (const name of names) {
        const at = now();
        let outcome = null;
        try {
          outcome = await record(db, { propertyId: name, response: status, home, explainRecovery: since => recoveryCause(state, since) }, { now: at });
        } catch (err) {
          settled = false;
          log(`[${label}] 워처 응답을 남기지 못함 (${name}): ${err?.message ?? err}`);
        }
        // 워처가 돌아왔다 — 멈춘 동안 바뀐 예약을 곧바로 보낸다(기기 DM-Q8). 못 보내도 기록·알림은 그대로(다음 정기 작업이 다시 보낸다)
        if (outcome?.recovery) {
          try { await pushReservation(db, name, { env, fetchImpl, now: at }); }
          catch (err) { log(`[${label}] 돌아온 워처에 예약을 보내지 못함 (${name}): ${err?.message ?? err}`); }
        }
        const upcoming = stopped ? await upcomingSchedule(db, name, at) : [];
        for (const alert of outcome?.alerts ?? []) {
          if (!await sendAlert(db, alert, { outcome, upcoming, notify, release, label, log })) settled = false;
        }
        if (stopped) {
          lines.push(stopLine(status, {
            name, stoppedSince: outcome?.stoppedSince ?? null, lastRecord: properties.get(name), recordsKnown: Boolean(records), upcoming, home,
          }));
        }
      }
      if (gate && settled) await gate.commit(url, gateValue(probe));
    }
    return { lines, results };
  } catch (err) {
    log(`[${label}] 감시 상태를 확인하지 못함: ${err?.message ?? err}`);
    return { lines: [], results: [], failed: true };
  }
}

/** 브리핑·결산 한 줄만 — 정기 작업이 부른다(묻고·남기고·알리는 일은 checkWatchersNow 와 같다) */
export async function watcherStopLines(db, options = {}) {
  return (await checkWatchersNow(db, options)).lines;
}

// 두 값을 같은 길이(해시)로 바꿔 비교한다 — 비교 시간으로 비밀값의 내용·길이가 새지 않게(워처 공유키와 같은 방식)
const digest = value => createHash('sha256').update(value, 'utf8').digest();
const sameSecret = (given, expected) => typeof expected === 'string' && Boolean(expected)
  && typeof given === 'string' && Boolean(given) && timingSafeEqual(digest(given), digest(expected));

/** Cloudflare 알림 요청에 우리가 정한 비밀값이 있는가 — 서버 값이 없으면 거절 */
export function hasCloudflareWebhookSecret(headers, env = process.env) {
  return sameSecret(headers?.[CLOUDFLARE_WEBHOOK_HEADER], env.PROPOS_CF_WEBHOOK_SECRET);
}

/** 층별 확인 주소의 비밀값(주소 끝 ?key=)이 맞는가 — 서버 값이 없으면 거절 */
export function hasHealthKey(key, env = process.env) {
  return sameSecret(key, env.PROPOS_HEALTH_KEY);
}

/** 로그에 남길 알림 요약 — 종류·시작/끝만(영문·숫자·밑줄), 계정·정책 번호와 본문은 남기지 않는다 */
export function cloudflareAlertSummary(body) {
  const word = value => (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(value) ? value : null);
  return [word(body?.alert_type), word(body?.alert_event)].filter(Boolean).join(' ') || '종류 모름(시험 알림일 수 있음)';
}
