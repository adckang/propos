/**
 * OccupancyWatcher v2 — HA WebSocket 이벤트 구독
 *
 * 시작:  REST로 초기 상태 구성 → WebSocket 연결 + state_changed 구독
 * 평상시: HA push → entityStateMap 업데이트 → debounce 500ms → 상태 머신 처리
 * 끊김:  재연결 → REST 갱신 → 히스토리 재처리 → WebSocket 재구독
 * 입실 준비: 30초마다 예약·센서·장치 확인 → 센서 목표 유지 시에만 완료
 *
 * 실행:
 *   숙소별 Pi: pm2 start scripts/occupancy-watcher-standalone.mjs --name propos-watcher
 *   로컬·운영 웹 화면은 운영 API를 통해 같은 Pi에 연결하며 워처를 기동하지 않는다.
 */

import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { uptime as hostUptimeSeconds } from 'node:os';
import {
  callHaService,
  getHaStates,
  renderHaTemplate,
  getHaHistoryFull,
  getHaHistoryMinimal,
  getHaStatistics,
  getHaWsUrl,
  getHaToken,
} from './haProxy.js';
import { createDeviceHealthRunner } from './deviceHealthRunner.js';
import { createHeartbeat, resolveHeartbeatUrl } from './heartbeat.js';
import { executeActionsForCurrentState, executeStateActions } from './deviceActionExecutor.js';
import { LATE_WELCOME_ACTIONS, STATE_DEVICE_ACTIONS } from '../src/domain/device-control/stateActions.js';
import { DEVICE_ROLE } from '../src/domain/device-control/deviceRoles.js';
import { PreStayOptimizationController } from '../src/application/preStayOptimizationController.js';
import { PREPARATION_POLICY } from '../src/domain/preStayOptimizationDomain.js';
import { getPreparationWeather, alertPreparationFailure, checkOperatorChannel, getPreparationAreaEntities } from './preparationAdapters.js';
import { OccupancyMonitor } from '../src/application/occupancyMonitor.js';
import {
  getNextRoomState,
  isValidTransition,
  INITIAL_STATE,
} from '../src/domain/room-state/roomStateDomain.js';
import { planMonitoringReservationUpdate } from '../src/domain/monitoringReservationDomain.js';
import {
  DEVICE_OFFLINE_ANOMALY_EVENT_TYPES,
  GUEST_COMPLAINT_SENSOR_EVENT_TYPES,
  NOISE_ANOMALY_EVENT_TYPES,
  VACANT_ENERGY_SIGNAL_EVENT_TYPES,
} from '../src/config/eventTypes.js';
import { duePrechecks, handoffAlertMessage, latestPresenceEvidence, offDetectionSensors, offEntryDetectionSensors,
  precheckAlertMessage, precheckEventTime, upcomingTimes } from '../src/domain/sensorHealthDomain.js';
import { buildDeviceAvailability } from '../src/domain/deviceMaintenanceDomain.js';

const __dir    = dirname(fileURLToPath(import.meta.url));
// 테스트는 PROPOS_DATA_DIR 로 임시 폴더를 지정해 실제 운영 기록(data/)을 덮어쓰지 않는다
const DATA_DIR = process.env.PROPOS_DATA_DIR || join(__dir, '..', 'data');
const STATE_FILE        = join(DATA_DIR, 'monitoring-state.json');
const CONFIG_FILE       = join(DATA_DIR, 'monitoring-config.json');
const SNAPSHOT_LOG_FILE = join(DATA_DIR, 'snapshotLog.json');

// 이벤트 수신 주소와 인증은 Pi 환경파일에서만 받는다. 주소가 없거나 잘못되면
// 발생 기록은 내구성 큐에 남고 외부 전송은 하지 않는다.
export function resolveEventApiUrl(env = process.env) {
  const raw = typeof env.PROPOS_EVENT_API_URL === 'string' ? env.PROPOS_EVENT_API_URL.trim() : '';
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname.replace(/\/+$/, '') !== '/api/events/write') return null;
    url.pathname = '/api/events/write';
    return url.toString();
  } catch { return null; }
}

const EVENT_API_URL = resolveEventApiUrl();
const PI_SECRET     = process.env.PROPOS_PI_SECRET ?? null;

// 스냅샷 파일 보관 기간 (10일)
const HA_SNAPSHOT_DIR         = '/config/www/snapshots';
const SNAPSHOT_RETENTION_MS   = 10 * 24 * 60 * 60 * 1000;
const SNAPSHOT_LOG_MAX        = 200;

// ── 공유 상태 ─────────────────────────────────────────────────────────────────
let roomState = INITIAL_STATE;
let config    = null;
const monitor  = new OccupancyMonitor();
const eventLog     = [];
const softEventLog = [];  // 상태를 바꾸지 않는 기록: soft 이벤트(checkout_confirmation_needed / early_checkin_suspected / sensor_precheck_failed) + 문제 이벤트(퇴실 지연·입실 미감지·확인 불가)
const snapshotLog  = [];  // { path, ts, roomState } — CCTV 출입 스냅샷
let preparationOutbox = [];
let eventDeliveryRejected = [];
let flushingPreparationOutbox = false;
let eventDeliveryEnabled = true;
let eventDeliveryGeneration = 0;
let eventDeliveryAbortController = null;
let statePersistenceFailed = false;
let lastWaitPersistAt = 0;
const WAIT_PERSIST_MS = 2 * 60_000;
let sensorPrechecks = {}; // DEC-12: 이미 한 감지 센서 사전 점검 { '단계|시각|몇 시간 전': 그 시각 } — 재시작해도 같은 점검을 두 번 하지 않게 저장한다
let lastError   = null;
let lastEventAt = Date.now(); // 마지막 정상 이벤트 시각 (히스토리 재처리 기준점)
let snapshotCleanupTimer = null;

// HA input_text 헬퍼 엔티티 ID — propos.public.json entities.cctvSnapshotInput에서 읽음
function loadSnapshotEntity() {
  try {
    const raw = readFileSync(join(__dir, '..', 'src', 'config', 'propos.public.json'), 'utf8');
    return JSON.parse(raw).entities?.cctvSnapshotInput ?? null;
  } catch { return null; }
}
const SNAPSHOT_INPUT_ENTITY = loadSnapshotEntity();

// ── WebSocket 상태 ────────────────────────────────────────────────────────────
let ws             = null;
let haAuthenticated = false;       // HA 인증까지 끝난 연결인가(DM-17)
let haDisconnectedSince = null;    // HA 연결이 끊긴 시각 — 연결돼 있으면 null(DM-17: 10분 넘으면 조치 필요)
let reconnectTimer = null;
let reconnectDelay = 1_000; // 재연결 backoff: 1s → 2s → ... → 60s
let msgId          = 0;     // HA WebSocket 메시지 ID (요청마다 증가)

// ── 엔티티 맵 ─────────────────────────────────────────────────────────────────
// entityStateMap: { entityId → HA state 객체 }  (이 숙소 엔티티만)
let entityStateMap = {};
let areaEntityIds  = new Set();
let entityMapAreaName = null;
// REST 초기값과 재연결 이력만으로는 실시간 도어 변경의 처리 근거가 생기지 않는다.
const pendingDoorStates = new Map();
const processedDoorStates = new Map();

// ── 처리 동기화 ───────────────────────────────────────────────────────────────
let debounceTimer  = null;
let isProcessing   = false;
let pendingProcess = false; // isProcessing 중 새 요청이 왔을 때 플래그
let isReplaying    = false;
let wsEventBuffer  = [];    // 히스토리 재처리 중 WebSocket 이벤트 버퍼
let pendingConfig  = null;
const pendingManualEvents = [];
let preparationShuttingDown = false;

// ── 캘린더 타이머 ─────────────────────────────────────────────────────────────
let calendarTimer = null;
let watcherStopped = true;
let watcherGeneration = 0;

const preparation = new PreStayOptimizationController({
  getStates: ids => getHaStates(ids, { signal: AbortSignal.timeout(PREPARATION_POLICY.requestTimeoutMs) }),
  callService: (domain, service, data) => callHaService(domain, service, data, { signal: AbortSignal.timeout(PREPARATION_POLICY.requestTimeoutMs) }),
  getWeather: getPreparationWeather,
  createId: randomUUID,
  now: () => Date.now(),
  save: () => persistState(),
  alert: alertPreparationFailure,
  checkOperatorChannel,
  getAllowedEntities: getPreparationAreaEntities,
  afterPreflight: (cfg, allowed, { late = false } = {}) => {
    if (!cfg.devices || !Array.isArray(allowed)) return;
    const devices = Object.fromEntries(Object.entries(cfg.devices).map(([role, value]) => [role,
      (Array.isArray(value) ? value : [value]).filter(entity => allowed.includes(entity))]));
    // 입실 시각이 지나 시작한 준비(같은 날 교대 등) — 손님이 곧 온다: 조명을 끄지 않고 지금 상태를 읽어 맞이 밝기로 맞춘다(PREP-07)
    if (late) return executeActionsForCurrentState(LATE_WELCOME_ACTIONS, devices, {
      getStates: ids => getHaStates(ids, { signal: AbortSignal.timeout(PREPARATION_POLICY.requestTimeoutMs) }),
    });
    // 청소 끝 시각이 지났는데 안에서 일하던 담당자가 나간 것을 아직 확인하지 못했다 — 준비는 냉난방만 하고 조명·환풍기는 끄지 않는다.
    // 나간 것을 확인하면 그때 공실 기기 제어(끄기·잠금)를 하고, 끝내 못 보면 끄지 않은 채 운영자에게 넘긴다(PREP-07 PREP-Q2)
    if (monitor.awaitingCleanerExit) {
      console.log('[Watcher] 입실 준비 — 담당자가 나간 것을 확인하기 전이라 조명·환풍기는 끄지 않음');
      return;
    }
    return executeStateActions('PRE_STAY_READY', devices, { skipRoles: ['AC_MAIN'] });
  },
  emit: async (type, data) => {
    const event = { type, data, reason: data.reason ?? '센서 기반 입실 준비' };
    if ((!data.propertyId || data.propertyId === config?.areaName) && isValidTransition(roomState, type)) await applyTransition(event);
    else {
      eventLog.push({ ...event, prevState: { ...roomState }, newState: { ...roomState }, ts: Date.now() });
      if (eventLog.length > 100) eventLog.shift();
      reportEventToVercel(type, false, data).catch(() => {});
      persistState();
    }
  },
});

// ── 퍼시스트 ─────────────────────────────────────────────────────────────────
// 기기 유지보수 2단계 — 매시·매일 07:30 기기 점검을 서버로 보낸다(docs/device_maintenance.md 11.3). 판정은 src/domain 규칙 함수.
const deviceHealth = createDeviceHealthRunner({
  getPropertyId: () => config?.areaName ?? null,
  getAreaEntityIds: () => (entityMapAreaName === config?.areaName ? [...areaEntityIds] : null),
  getWatcherStatus: () => ({
    haConnected: ws?.readyState === WebSocket.OPEN && haAuthenticated,
    haDisconnectedSince,
    statePersistenceFailed,
    eventDeliveryPending: preparationOutbox.length,
  }),
  getReservations: () => [config?.reservation, config?.pendingReservation].filter(Boolean),
  getMaintenanceUntil: () => config?.deviceMaintenanceUntil ?? {},
  ha: {
    getStates: ids => getHaStates(ids, { signal: AbortSignal.timeout(10_000) }),
    getHistory: (ids, startIso) => getHaHistoryMinimal(ids, startIso, { signal: AbortSignal.timeout(15_000) }),
    getStatistics: (ids, options) => getHaStatistics(ids, options),
  },
  eventApiUrl: EVENT_API_URL,
  secret: PI_SECRET,
  dataDir: DATA_DIR,
  // 3단계 넘기기: 서버가 돌려준 지금 바로 1회 알림(감시 멈춤·안전 기기 이상)을 HA 앱으로 — Slack 은 서버가 보낸다.
  // 지난 기록을 다시 읽는 중이어도 보낸다: 서버는 이미 "알림"을 남겼으므로 여기서 버리면 HA 앱 알림이 사라진다.
  notify: alert => deliverOperatorAlert(alert),
});

// 외부 하트비트(device_maintenance.md 13절 9번) — 5분마다 내용 없는 접속 한 번. HA 에 붙어 있을 때만 보낸다.
// PROPOS_HEARTBEAT_URL 이 비어 있으면 꺼진다.
const heartbeat = createHeartbeat({
  url: resolveHeartbeatUrl(process.env, console),
  isHealthy: () => ws?.readyState === WebSocket.OPEN && haAuthenticated,
});

function ensureDataDir() {
  try { mkdirSync(DATA_DIR, { recursive: true }); } catch { /* ok */ }
}

function persistState() {
  ensureDataDir();
  const payload = { roomState, eventLog: eventLog.slice(-100), preparation: preparation.snapshot(), preparationOutbox, eventDeliveryRejected,
    sensorPrechecks, monitor: monitor.snapshot(), updatedAt: Date.now() };
  try {
    writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(payload, null, 2));
    renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
    monitor.markPersisted();
    statePersistenceFailed = false;
    return true;
  } catch { statePersistenceFailed = true; return false; }
}

function loadPersistedState() {
  try {
    const raw  = readFileSync(STATE_FILE, 'utf8');
    const data = JSON.parse(raw);
    preparationOutbox = Array.isArray(data.preparationOutbox) ? data.preparationOutbox : [];
    eventDeliveryRejected = Array.isArray(data.eventDeliveryRejected) ? data.eventDeliveryRejected : [];
    sensorPrechecks = data.sensorPrechecks && typeof data.sensorPrechecks === 'object' && !Array.isArray(data.sensorPrechecks) ? data.sensorPrechecks : {};
    monitor.restore(data.monitor);
    preparation.restore(data.preparation);
    return data.roomState ?? INITIAL_STATE;
  } catch { return INITIAL_STATE; }
}

function loadPersistedConfig() {
  try {
    const raw = readFileSync(CONFIG_FILE, 'utf8');
    return JSON.parse(raw);
  } catch { return null; }
}

function persistConfig(cfg) {
  ensureDataDir();
  try { writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2)); } catch { /* ignore */ }
}

function persistSnapshotLog() {
  ensureDataDir();
  try { writeFileSync(SNAPSHOT_LOG_FILE, JSON.stringify(snapshotLog, null, 2)); } catch { /* ignore */ }
}

function loadSnapshotLog() {
  try {
    const raw = readFileSync(SNAPSHOT_LOG_FILE, 'utf8');
    const saved = JSON.parse(raw);
    if (Array.isArray(saved)) snapshotLog.push(...saved.slice(-SNAPSHOT_LOG_MAX));
  } catch { /* 파일 없으면 빈 배열 유지 */ }
}

// ── 스냅샷 빌드 ───────────────────────────────────────────────────────────────
function parseNum(s) {
  if (s == null || s === 'unavailable' || s === 'unknown' || s === '') return null;
  const n = Number.parseFloat(String(s));
  return Number.isNaN(n) ? null : n;
}

function roomLabel(friendly) {
  return friendly
    .replace(/\s*T\s*&\s*H.*/i, '')
    .replace(/\s*온습도.*/i, '')
    .replace(/\s*(Temperature|Humidity|Power).*$/i, '')
    .trim();
}

const OUTDOOR_RE = /현재|실외|외부|outdoor/i;

function buildSnapshotFromStates(stateMap, now = Date.now(), observedDoors) {
  const snap = {
    acMode: null, acPower: null, acTemp: null, acHumidity: null,
    smokeDetected: false,
    outdoorTemp: null, outdoorHumidity: null,
    indoorTemps: [], indoorHumidities: [],
    doorOpen: false, motionDetected: false,
    presenceEvidence: null,
    noiseLevel: null,
  };

  for (const [entityId, state] of Object.entries(stateMap)) {
    if (!state) continue;
    const domain   = entityId.split('.')[0];
    const dc       = state.attributes?.device_class ?? '';
    const friendly = state.attributes?.friendly_name || entityId;
    const val      = state.state;

    if (domain === 'climate') {
      snap.acMode     = val;
      snap.acTemp     = parseNum(state.attributes?.current_temperature);
      snap.acHumidity = parseNum(state.attributes?.current_humidity);
      continue;
    }
    if (domain === 'sensor' && dc === 'power') {
      const p = parseNum(val);
      if (p !== null) snap.acPower = (snap.acPower ?? 0) + p;
      continue;
    }
    if (domain === 'sensor' && dc === 'temperature') {
      const t = parseNum(val);
      if (t !== null) {
        if (OUTDOOR_RE.test(friendly)) snap.outdoorTemp = t;
        else snap.indoorTemps.push({ val: t, label: roomLabel(friendly) });
      }
      continue;
    }
    if (domain === 'sensor' && dc === 'humidity') {
      const h = parseNum(val);
      if (h !== null) {
        if (OUTDOOR_RE.test(friendly)) snap.outdoorHumidity = h;
        else snap.indoorHumidities.push({ val: h, label: roomLabel(friendly) });
      }
      continue;
    }
    if (domain === 'binary_sensor' && dc === 'smoke')        { if (val === 'on') snap.smokeDetected  = true; continue; }
    if (domain === 'binary_sensor' && dc === 'door') {
      if (val === 'on') snap.doorOpen = true;
      const observed = observedDoors && pendingDoorStates.get(entityId);
      if (observed && observed.state === val && observed.lastChanged === state.last_changed) {
        observedDoors.push(observed);
      }
      continue;
    }
    if (domain === 'binary_sensor' && dc === 'motion')       { if (val === 'on') snap.motionDetected = true; continue; }
    if (domain === 'sensor'        && dc === 'sound_pressure') {
      const n = parseNum(val);
      if (n !== null) snap.noiseLevel = snap.noiseLevel === null ? n : Math.max(snap.noiseLevel, n);
      continue;
    }
  }
  snap.presenceEvidence = latestPresenceEvidence(stateMap, now);
  return snap;
}

// 공실 절전 액션의 대상과 같은 매핑만 본다. 전체 전력에는 냉장고 같은 상시
// 부하가 섞일 수 있으므로 임의의 W 기준으로 빈방 낭비를 만들지 않는다.
function buildVacantEnergySources(stateMap, deviceMap) {
  if (!deviceMap || typeof deviceMap !== 'object') return null;
  const mapped = Object.entries(deviceMap)
    .filter(([role]) => role !== 'LOCK_ENTRANCE')
    .flatMap(([role, value]) => (Array.isArray(value) ? value : [value])
      .filter(entityId => typeof entityId === 'string' && entityId.trim())
      .map(entityId => ({ role, entityId })));
  if (!mapped.length) return null;

  const active = [];
  let unknown = false;
  for (const { role, entityId } of mapped) {
    const state = stateMap[entityId];
    const value = state?.state;
    if (!state || value == null || ['unavailable', 'unknown'].includes(value)) {
      unknown = true;
      continue;
    }
    if (!['off', 'standby'].includes(value)) {
      active.push(state.attributes?.friendly_name || role);
    }
  }
  if (active.length) return [...new Set(active)].sort();
  return unknown ? null : [];
}

// ── 예약 헬퍼 ─────────────────────────────────────────────────────────────────
function buildReservation() {
  if (!config?.reservation) return null;
  return {
    uid: config.reservation.uid ?? null,
    ...(config.reservation.stayId ? { stayId: config.reservation.stayId } : {}),
    checkOut: new Date(config.reservation.checkOut),
    ...(config.reservation.checkIn ? { checkIn: new Date(config.reservation.checkIn) } : {}),
  };
}

// ── 알림 ─────────────────────────────────────────────────────────────────────
const SEVERITY_EMOJI = { CRITICAL: '🔴', HIGH: '🟠', WARN: '🟡', default: 'ℹ️' };

async function sendHaNotification(event, newState) {
  const emoji = SEVERITY_EMOJI[event.severity] ?? SEVERITY_EMOJI.default;
  const title = `PROPOS — ${config?.areaName ?? '숙소'} 상태 변경`;
  const msg   = [`${emoji} ${newState.mainStatus} / ${newState.subStatus}`, event.reason].join('\n');
  try {
    await callHaService('persistent_notification', 'create', {
      title, message: msg,
      notification_id: `propos_monitor_${Date.now()}`,
    }, { signal: AbortSignal.timeout(PREPARATION_POLICY.requestTimeoutMs) });
  } catch { /* 알림 실패 무시 */ }
}

// 운영자 알림 (DEC-11·16) — HA 알림창 + 숙소에 설정된 운영자 휴대폰 알림(notify.*, 입실 준비 알림과 같은 설정).
// Slack은 Vercel이 이 기록을 처음 저장할 때 보낸다(Pi에는 Slack 주소가 없다). 놓친 기록을 다시 처리하는 중엔 보내지 않는다 —
// 그 기록의 Slack은 서버가 처음 저장할 때 한 번 간다. 실패해도 감시를 멈추지 않는다.
const haOptions = () => ({ signal: AbortSignal.timeout(PREPARATION_POLICY.requestTimeoutMs) });
async function sendOperatorAlert(alert) {
  if (isReplaying) return; // 지난 기록을 다시 읽는 중에 생긴 판단은 지금 일이 아니다
  await deliverOperatorAlert(alert);
}

/** HA 앱으로 운영자 알림을 바로 보낸다 — 기록 다시 읽기와 무관한 알림(서버가 고른 기기 알림)도 이 길을 쓴다. 알림일 뿐 기기 제어가 아니다. */
async function deliverOperatorAlert({ title, message, notificationId }) {
  const service = config?.optimization?.operatorNotifyService;
  await Promise.allSettled([
    callHaService('persistent_notification', 'create', { title, message, notification_id: notificationId }, haOptions()),
    /^notify\.[a-z0-9_]+$/.test(service ?? '')
      ? callHaService('notify', service.slice('notify.'.length), { title, message }, haOptions())
      : Promise.resolve(),
  ]);
}

// ── Soft 이벤트 (상태 전환 없음, ConfirmationManager 라우팅) ────────────────────
const SOFT_EVENTS = new Set([
  'checkout_confirmation_needed',
  'early_checkin_suspected',
]);
// 스케줄 안에서 기대한 일이 확인되지 않음 — 상태는 그대로, 운영자에게 넘긴다(DEC-10·11)
const PROBLEM_EVENTS = new Set(['late_checkout_detected', 'checkin_not_detected', 'detection_unconfirmable', 'cleaning_not_detected']);
// 전환 뒤 확인 — 그 순간의 기기 제어만 한다(상태 전환 없음, 서버 기록 없음)
const CONFIRMATION_EVENTS = new Set(['checkout_confirmed', 'checkin_confirmed', 'cleaning_vacant_confirmed']);
// 실제 청소 시작·끝 — 상태를 바꾸지 않고 기록만(청소시간 준수 지표, DEC-17)
const OBSERVATION_EVENTS = new Set(['cleaning_activity_started', 'cleaning_activity_finished']);

async function handleSoftEvent(event) {
  const entry = {
    type:       event.type,
    subType:    event.subType ?? null,
    reason:     event.reason,
    recipients: event.recipients ?? [],
    ts:         Date.now(),
    roomState:  { ...roomState },
  };
  softEventLog.push(entry);
  if (softEventLog.length > 50) softEventLog.shift();

  reportEventToVercel(event.type, true, {
    ...event.data,
    subType: event.subType ?? null,
    reason: event.reason ?? null,
  }, event.timestamp).catch(() => {});

  console.log(`[SoftEvent] ${event.type}/${entry.subType ?? '-'} → [${entry.recipients.join(', ')}] "${event.reason}"`);
}

// 운영 문제 기록 — 객실 상태는 바꾸지 않는다(DEC-08). 전송 대기열에 넣는 것까지는 즉시 끝나므로
// 다른 이벤트처럼 전송 완료를 기다리지 않는다(느린 네트워크가 같은 주기의 상태 전환을 늦추지 않게).
// 전환 기록(eventLog)이 아니라 상태를 바꾸지 않는 기록(softEventLog)에 남긴다 — 화면은 eventLog 마지막 줄을 "마지막 전환"으로 보여준다.
function handleProblemEvent(event) {
  softEventLog.push({ type: event.type, subType: null, reason: event.reason, recipients: [], ts: Date.now(), roomState: { ...roomState } });
  if (softEventLog.length > 50) softEventLog.shift();
  reportEventToVercel(event.type, false, { ...event.data, reason: event.reason ?? null }, event.timestamp).catch(() => {});
  console.warn(`[ProblemEvent] ${event.type} — ${event.reason}`);
  const alert = handoffAlertMessage(config?.areaName, event);
  if (alert) sendOperatorAlert({ ...alert, notificationId: `propos_${event.type}_${event.data?.phase ?? ''}_${event.timestamp}` }).catch(() => {});
}

// 실제 청소 시각 기록 — 상태는 그대로, 서버에 보낸다(전환 기록이 아니라 상태를 바꾸지 않는 기록에 남긴다)
function handleObservation(event) {
  softEventLog.push({ type: event.type, subType: null, reason: event.reason, recipients: [], ts: Date.now(), roomState: { ...roomState } });
  if (softEventLog.length > 50) softEventLog.shift();
  reportEventToVercel(event.type, false, { ...event.data, reason: event.reason ?? null }, event.timestamp).catch(() => {});
  console.log(`[Observation] ${event.type} — ${event.reason}`);
}

// RF-25 정본 이상 신호 — 객실 상태는 바꾸지 않고 서버의 이상 생명주기에만 전달한다.
function handleAnomalySignal(event) {
  softEventLog.push({ type: event.type, subType: null, reason: event.reason, recipients: [], ts: Date.now(), roomState: { ...roomState } });
  if (softEventLog.length > 50) softEventLog.shift();
  reportEventToVercel(event.type, false, { ...event.data, reason: event.reason ?? null }, event.timestamp).catch(() => {});
  console.log(`[AnomalySignal] ${event.type} — ${event.reason}`);
}

async function runStateActions(mainStatus, { onlyRoles = null, skipRoles: extraSkipRoles = [] } = {}) {
  if (!config?.devices) return;
  // Environmental preparation has one owner. Arriving guests never get the legacy fixed cooling command.
  const skipRoles = [...(['PRE_STAY_READY', 'OCCUPIED'].includes(mainStatus) ? ['AC_MAIN'] : []), ...extraSkipRoles];
  if (onlyRoles) skipRoles.push(...(STATE_DEVICE_ACTIONS[mainStatus] ?? []).map(action => action.role).filter(role => !onlyRoles.includes(role)));
  const result = await executeStateActions(mainStatus, config.devices, { skipRoles });
  if (result.executed.length)
    console.log(`[Watcher] 기기 제어:`, result.executed.map(e => e.role).join(', '));
  if (result.skipped.length)
    console.warn(`[Watcher] 기기 건너뜀:`, result.skipped.map(s => `${s.role}(${s.reason})`).join(', '));
}

// 전환 뒤에 퇴실·입실이 확인되면 그때 기기 제어를 자동으로 한다(DEC-11). 그사이 상태가 바뀌었으면(청소 시작·퇴실 등) 하지 않는다.
async function applyConfirmation(event) {
  if (event.type === 'checkout_confirmed') {
    if (roomState.mainStatus !== 'CLEANING' || roomState.subStatus !== 'CLEANING_PENDING') return;
    await runStateActions('CLEANING');
  } else if (event.type === 'checkin_confirmed') {
    if (roomState.mainStatus !== 'OCCUPIED') return;
    await preparation.onLifecycleEvent('check_in_detected', { config, now: Date.now() });
    await runStateActions('OCCUPIED');
  } else if (event.type === 'cleaning_vacant_confirmed') {
    // 그사이 입실 준비가 시작됐으면(담당자가 안에 있을 수 있어 조명·환풍기를 끄지 않고 미뤄 둠) 지금 끄고 잠근다 — 냉난방은 준비가 맡는다(PREP-Q2)
    const preparing = roomState.mainStatus === 'PRE_STAY_READY';
    if (!preparing && (roomState.mainStatus !== 'VACANT' || roomState.subStatus !== 'CLEANING_FINISHED')) return;
    await runStateActions('VACANT', preparing ? { skipRoles: [DEVICE_ROLE.AC_MAIN] } : {});
  }
  eventLog.push({ ...event, prevState: { ...roomState }, newState: { ...roomState }, ts: Date.now() });
  if (eventLog.length > 100) eventLog.shift();
  console.log(`[Watcher] ${event.reason}`);
  persistState();
}

// RF-29: 체류 중 퇴실 전환 전에 도착해 대기시킨 예약(null = 예약 없음)을 전환이 끝난 뒤 쓴다.
function promotePendingReservation() {
  if (!config || !Object.hasOwn(config, 'pendingReservation') || roomState.mainStatus === 'OCCUPIED') return;
  const { pendingReservation, ...rest } = config;
  config = { ...rest, reservation: pendingReservation };
  persistConfig(config);
}

// DEC-12: 퇴실·입실 하루 전·2시간 전에 감지 센서를 미리 점검한다 — 꺼져 있으면 운영자에게 알린다(Slack + HA 앱).
// A급 기기의 정비 항목(열림·예정)도 원인·할 일과 함께 이 알림에 합류한다(device_maintenance.md 10.1).
// 문제가 아니라 미리 알림이라 상태도 문제 건수도 바꾸지 않는다. 같은 점검은 한 번만(저장한다).
// 기기 줄은 그 순간 서버의 할 일 목록을 다시 읽고 만든다 — 기기 관리 화면에서 방금 "조치함"으로 바꾼 항목이 들어가지 않게.
// 점검 완료 표시는 다시 읽은 뒤 보내기 바로 전에 남긴다 — 읽는 동안 Pi 가 재시작해도 그 점검을 "한 것"으로 남겨 빠뜨리지 않게.
// 읽는 동안 다음 주기가 오면 기다리지 않고 넘긴다(같은 점검을 두 번 하지 않게). 읽은 뒤 예약·상태로 할 점검을 다시 고른다.
let precheckRunning = false;
function pickPrechecks(now) {
  if (isReplaying || Object.keys(entityStateMap).length === 0) return null;
  const times = upcomingTimes([config?.reservation, config?.pendingReservation], now);
  const { due, done } = duePrechecks({ times, done: sensorPrechecks, now });
  return { due, done, changed: JSON.stringify(done) !== JSON.stringify(sensorPrechecks) };
}
async function runSensorPrechecks(now) {
  if (precheckRunning) return;
  const first = pickPrechecks(now);
  if (!first) return;
  if (!first.due.length) {
    if (first.changed) { sensorPrechecks = first.done; persistState(); }
    return;
  }
  precheckRunning = true;
  try {
    try { await deviceHealth.refreshOpenItems(); } catch { /* 못 읽으면 남긴 목록으로 */ }
    const picked = pickPrechecks(now);
    if (!picked) return;
    sensorPrechecks = picked.done;
    if (picked.changed) persistState();
    sendPrechecks(picked.due, now);
  } finally { precheckRunning = false; }
}
function sendPrechecks(due, now) {
  for (const check of due) {
    const off = check.phase === 'checkin'
      ? offEntryDetectionSensors(entityStateMap)
      : offDetectionSensors(entityStateMap);
    const devices = deviceHealth.precheckLines({ states: entityStateMap, haConnected: ws?.readyState === WebSocket.OPEN && haAuthenticated });
    if (!off.length && !devices.length) continue;
    const parts = [
      off.length ? `꺼짐: ${off.map(s => s.name).join(', ')}` : null,
      devices.length ? `기기 정비 ${devices.length}건` : null,
    ].filter(Boolean);
    const kind = off.length ? '감지 센서 점검' : '기기 사전 점검'; // 센서는 다 켜져 있고 기기 정비만 남았으면 센서 문제처럼 보이지 않게
    const reason = `${check.phase === 'checkout' ? '퇴실' : '입실'} ${check.offsetLabel} ${kind} — ${parts.join(' · ')}`;
    const data = { phase: check.phase, at: new Date(check.at).toISOString(), offset: check.key.split('|').pop(),
      sensors: off.map(s => ({ entityId: s.entityId, roleLabel: s.roleLabel, name: s.name })),
      devices: devices.map(d => ({ entityId: d.targetRef, checkId: d.checkId })) };
    softEventLog.push({ type: 'sensor_precheck_failed', subType: null, reason, recipients: [], ts: now, roomState: { ...roomState } });
    if (softEventLog.length > 50) softEventLog.shift();
    reportEventToVercel('sensor_precheck_failed', true, { ...data, reason }, precheckEventTime(check)).catch(() => {});
    console.warn(`[SensorPrecheck] ${reason}`);
    sendOperatorAlert({ ...precheckAlertMessage(config?.areaName, check, off, devices.map(d => d.line)), notificationId: `propos_sensor_precheck_${check.key}` }).catch(() => {});
  }
}

// ── 상태 전환 적용 ────────────────────────────────────────────────────────────
async function applyTransition(event) {
  if (!isValidTransition(roomState, event.type)) {
    console.log(`[Watcher] 전환 불가 무시: ${event.type} (현재: ${roomState.mainStatus}/${roomState.subStatus})`);
    return;
  }
  const nextState = getNextRoomState(roomState, event.type);
  await preparation.onLifecycleEvent(event.type, { config, now: Date.now() });
  const entry = { ...event, prevState: roomState, newState: nextState, ts: Date.now() };
  eventLog.push(entry);
  if (eventLog.length > 100) eventLog.shift();
  roomState = nextState;

  reportEventToVercel(event.type, false, {
    ...event.data,
    prevState: entry.prevState,
    newState:  nextState,
    reason:    event.reason ?? null,
  }, event.timestamp).catch(() => {});

  console.log(`[Watcher] 상태 전환: ${nextState.mainStatus}/${nextState.subStatus} ← ${event.type}`);

  await sendHaNotification(event, nextState);

  // 예정 시각 전환은 퇴실·입실이 확인됐을 때만 그 기기 제어를 한다 — 확인되지 않으면 확인될 때(applyConfirmation)까지
  // 기다리고, 끝내 확인되지 않으면 문제와 함께 운영자에게 넘긴다(DEC-11)
  // 청소 일정 시작은 기기 제어를 하지 않는다(청소 모드는 퇴실 때 정한다). 끝은 담당자가 나간 것을 봤을 때만 공실 기기 제어(잠금 포함)
  const unconfirmedSchedule = (event.type === 'scheduled_checkout_reached' && !event.data?.exitConfirmed)
    || (event.type === 'scheduled_checkin_reached' && !event.data?.entryConfirmed)
    || event.type === 'scheduled_cleaning_started'
    || (event.type === 'scheduled_cleaning_finished' && !event.data?.vacantConfirmed);
  if (event.type === 'scheduled_checkin_reached' && event.data?.entryConfirmed) {
    await preparation.onLifecycleEvent('check_in_detected', { config, now: Date.now() });
  }
  // 같은 날 교대의 청소 끝(입실 1분 전, 곧바로 입실이 이어진다 — PREP-07): 끄는 제어는 하지 않는다. 이어지는 웰컴이 지금 상태를 보고
  // 켜므로 껐다 켜게 되고 냉난방이 짧게 돈다. 담당자가 나간 게 보였으면 문만 잠근다
  const turnoverFinish = event.type === 'scheduled_cleaning_finished' && event.data?.nextCheckIn != null;
  if (nextState.mainStatus !== 'PRE_STAY_READY' && event.type !== 'optimization_cancelled' && !unconfirmedSchedule) {
    await runStateActions(nextState.mainStatus, turnoverFinish ? { onlyRoles: [DEVICE_ROLE.LOCK_ENTRANCE] } : {});
  }

  persistState();
  promotePendingReservation();
}

// ── 핵심 처리 ─────────────────────────────────────────────────────────────────
async function processNow(now = Date.now()) {
  if (preparationShuttingDown) return;
  if (isProcessing) {
    pendingProcess = true;
    return;
  }
  isProcessing = true;
  const completedManualEvents = [];
  try {
    for (const request of pendingManualEvents.splice(0)) {
      try {
        if (request.propertyId !== config?.areaName) throw Object.assign(new Error('Watcher property does not match'), { status: 409 });
        if (!isValidTransition(roomState, request.type)) throw Object.assign(new Error('Room state changed; refresh and retry'), { status: 409 });
        const next = getNextRoomState(roomState, request.type);
        if (next.mainStatus === roomState.mainStatus && next.subStatus === roomState.subStatus) {
          throw Object.assign(new Error('Monitoring event already applied'), { status: 409 });
        }
        await applyTransition({ type: request.type, reason: '운영자 수동 처리' });
        monitor.noteManualCleaning(request.type); // 운영자가 누른 청소 시작·완료는 실제 청소 기록으로 본다
        completedManualEvents.push(request);
      } catch (error) { request.reject(error); }
    }
    const observedDoors = !isReplaying && entityMapAreaName === config?.areaName && pendingDoorStates.size ? [] : null;
    const generation = watcherGeneration;
    const snap        = buildSnapshotFromStates(entityStateMap, now, observedDoors);
    const vacantEnergySources = buildVacantEnergySources(entityStateMap, config?.devices);
    const deviceAvailability = buildDeviceAvailability(
      entityStateMap, config?.devices, config?.deviceMaintenanceUntil, now,
    );
    const reservation = buildReservation();
    const sensorsOff  = offDetectionSensors(entityStateMap);
    const entrySensorsOff = offEntryDetectionSensors(entityStateMap);
    const events      = monitor.process({
      snap, roomState, reservation, now, sensorsOff, entrySensorsOff,
      cleaning: config?.cleaning ?? null,
      vacantEnergySources,
      deviceAvailability,
    });

    for (const event of events) {
      if (SOFT_EVENTS.has(event.type)) {
        await handleSoftEvent(event);
      } else if (PROBLEM_EVENTS.has(event.type)) {
        handleProblemEvent(event);
      } else if (CONFIRMATION_EVENTS.has(event.type)) {
        await applyConfirmation(event);
      } else if (OBSERVATION_EVENTS.has(event.type)) {
        handleObservation(event);
      } else if (NOISE_ANOMALY_EVENT_TYPES.has(event.type)) {
        handleAnomalySignal(event);
      } else if (VACANT_ENERGY_SIGNAL_EVENT_TYPES.has(event.type)) {
        handleAnomalySignal(event);
      } else if (DEVICE_OFFLINE_ANOMALY_EVENT_TYPES.has(event.type)) {
        handleAnomalySignal(event);
      } else if (GUEST_COMPLAINT_SENSOR_EVENT_TYPES.has(event.type)) {
        handleAnomalySignal(event);
      } else if (event.type === 'vacant_energy_waste_resolved' && !isValidTransition(roomState, event.type)) {
        // 입실 준비 등으로 객실 상태가 먼저 바뀌었어도 서버의 해결 기록은 잃지 않는다.
        handleAnomalySignal(event);
      } else {
        await applyTransition(event);
      }
    }
    // 퇴실·입실 확인 대기가 바뀌었을 수 있다 — 재시작해도 이어지게 저장한다. 기다리는 동안엔 2분마다도 저장해
    // 다시 켜졌을 때 "마지막으로 본 시각"이 실제로 꺼져 있던 시간을 가리키게 한다(10분 넘게 못 봤으면 판정하지 않는다)
    if (events.length || monitor.needsPersistence || (monitor.hasOpenWait && now - lastWaitPersistAt >= WAIT_PERSIST_MS)) {
      persistState();
      lastWaitPersistAt = now;
    }

    // DEC-12: 감지 센서 사전 점검. 여기서 오류가 나도 같은 주기의 입실 준비·이벤트 전송은 계속한다.
    // 기다리지 않는다 — 서버 목록을 다시 읽는 동안에도 입실 준비·이벤트 전송은 이어진다.
    runSensorPrechecks(now).catch(err => console.error('[Watcher] 감지 센서 점검 오류:', err.message));

    // 체류(스케줄)인데 손님을 기다리는 중일 때만 입실 준비를 시작할 수 있다 — 센서가 꺼져 확인할 수 없는 체류에선
    // 안에 사람이 있을 수 있어 조명을 끄는 준비 제어를 하지 않는다(DEC-11)
    if (!isReplaying && !preparationShuttingDown) await preparation.tick({ config, roomState, now, arrivalPending: roomState.mainStatus === 'OCCUPIED' && monitor.awaitingArrival });
    flushPreparationOutbox().catch(() => {});

    lastEventAt = now;
    lastError   = null;
    if (observedDoors && generation === watcherGeneration) {
      for (const observed of observedDoors) {
        const { entityId } = observed;
        if (pendingDoorStates.get(entityId) === observed) pendingDoorStates.delete(entityId);
        processedDoorStates.set(entityId, { ...observed, doorOpen: snap.doorOpen });
      }
    }
    for (const request of completedManualEvents) request.resolve({ ok: true, roomState: { ...roomState } });
  } catch (err) {
    for (const request of completedManualEvents) request.reject(err);
    lastError = err.message;
    console.error('[Watcher] 처리 오류:', err.message);
  } finally {
    isProcessing = false;
    if (pendingConfig) {
      const next = pendingConfig; pendingConfig = null;
      setMonitoringConfig(next);
    }
    if (pendingProcess) {
      pendingProcess = false;
      setImmediate(() => processNow());
    }
  }
}

// WebSocket 이벤트로 호출 — 500ms debounce 후 processNow
function triggerDebounce() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => processNow(), 500);
}

// ── CCTV 스냅샷 기록 ──────────────────────────────────────────────────────────
function recordSnapshot(path) {
  snapshotLog.push({ path, ts: Date.now(), roomState: { ...roomState } });
  if (snapshotLog.length > SNAPSHOT_LOG_MAX) snapshotLog.shift();
  persistSnapshotLog();
  console.log(`[Watcher] 스냅샷 기록: ${path}`);
}

// ── Vercel 이벤트 전송 ──────────────────────────────────────────────────────
// Keep the persisted queue name for existing Pi state files. All event types
// now share its durable, single-sender delivery path; API side effects stay unchanged.
async function flushPreparationOutbox() {
  if (!EVENT_API_URL || !PI_SECRET || !eventDeliveryEnabled || flushingPreparationOutbox || !preparationOutbox.length) return;
  flushingPreparationOutbox = true;
  const generation = eventDeliveryGeneration;
  const controller = new AbortController();
  eventDeliveryAbortController = controller;
  try {
    while (preparationOutbox.length) {
      if (!eventDeliveryEnabled || generation !== eventDeliveryGeneration) return;
      if (!persistState()) return; // never transmit an occurrence not yet durable
      const payload = preparationOutbox[0];
      const response = await fetch(EVENT_API_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pi-secret': PI_SECRET },
        body: JSON.stringify(payload), signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(PREPARATION_POLICY.requestTimeoutMs),
        ]),
      });
      if (!eventDeliveryEnabled || generation !== eventDeliveryGeneration) return;
      if (!response.ok) {
        if (![400, 422].includes(response.status)) return;
        // Preserve invalid payloads for inspection without blocking later events.
        // Auth/configuration/rate/server failures remain in the retry queue.
        eventDeliveryRejected.push({ payload, httpStatus: response.status });
        preparationOutbox.shift();
        if (!persistState()) {
          preparationOutbox.unshift(payload); eventDeliveryRejected.pop(); return;
        }
        continue;
      }
      const acknowledgement = await response.json();
      if (typeof acknowledgement?.inserted !== 'boolean') return;
      if (payload.type === 'noise_threshold_normal') {
        const anomaly = acknowledgement.anomaly;
        if (typeof anomaly?.complete !== 'boolean') return;
        if (!anomaly.complete && !Number.isFinite(Date.parse(anomaly.eligibleAt))) return;
        monitor.acknowledgeNoiseNormal({
          stayId: payload.data?.stayId,
          normalStartedAt: Date.parse(payload.data?.normalStartedAt),
          complete: anomaly.complete,
          eligibleAt: anomaly.eligibleAt,
        });
      } else if (payload.type === 'vacant_energy_waste_detected') {
        const anomaly = acknowledgement.anomaly;
        if (typeof anomaly?.targetRef !== 'string' || !anomaly.targetRef) return;
        monitor.acknowledgeVacantEnergyDetected({ targetRef: anomaly.targetRef });
      } else if (payload.type === 'vacant_energy_waste_normal') {
        const anomaly = acknowledgement.anomaly;
        if (typeof anomaly?.complete !== 'boolean' || typeof anomaly?.targetRef !== 'string') return;
        if (!anomaly.complete && !Number.isFinite(Date.parse(anomaly.eligibleAt))) return;
        monitor.acknowledgeVacantEnergyNormal({
          targetRef: anomaly.targetRef,
          normalStartedAt: Date.parse(payload.data?.normalStartedAt),
          complete: anomaly.complete,
          eligibleAt: anomaly.eligibleAt,
          resolvedAt: anomaly.resolvedAt,
          confirmedAt: typeof payload.device_time === 'number'
            ? payload.device_time
            : Date.parse(payload.device_time),
          abandon: anomaly.abandon === true,
        });
      } else if (payload.type === 'device_online_normal') {
        const anomaly = acknowledgement.anomaly;
        if (typeof anomaly?.complete !== 'boolean' || typeof anomaly?.entityId !== 'string') return;
        if (!anomaly.complete && !Number.isFinite(Date.parse(anomaly.eligibleAt))) return;
        monitor.acknowledgeDeviceOnline({
          entityId: anomaly.entityId,
          normalStartedAt: Date.parse(payload.data?.normalStartedAt),
          complete: anomaly.complete,
          eligibleAt: anomaly.eligibleAt,
        });
      } else if (payload.type === 'environment_sensor_normal') {
        const anomaly = acknowledgement.anomaly;
        if (!anomaly?.results || typeof anomaly.results !== 'object') return;
        monitor.acknowledgeEnvironmentNormal({
          stayId: payload.data?.stayId,
          normalStartedAtByTopic: payload.data?.normalStartedAtByTopic,
          results: anomaly.results,
        });
      }
      // Retrying the original occurrence timestamp preserves the existing DB
      // UNIQUE(property_id,type,device_time) duplicate protection after a crash.
      preparationOutbox.shift();
      if (!persistState()) { preparationOutbox.unshift(payload); return; }
    }
  } catch { /* retain original payloads on network/timeout/invalid response */ }
  finally {
    if (eventDeliveryAbortController === controller) eventDeliveryAbortController = null;
    flushingPreparationOutbox = false;
  }
}

async function reportEventToVercel(type, isSoft, data = null, occurredAt = Date.now()) {
  const isPreparation = data?.preparationPolicy === 'sensor-v1' && data.optimizationRunId;
  const propertyId = isPreparation ? data.propertyId ?? config?.areaName : config?.areaName;
  if (!propertyId) return;
  const sourceRef = isPreparation ? `optimization:${data.optimizationRunId}:${type}` : `watcher:event:${randomUUID()}`;
  if (!preparationOutbox.some(event => event.source_ref === sourceRef)) {
    const deviceTime = Number.isFinite(occurredAt) ? occurredAt : Date.now();
    preparationOutbox.push({ type, is_soft: isSoft, device_time: deviceTime, property_id: propertyId,
      data: structuredClone(data), source_system: 'HA_WATCHER', source_ref: sourceRef });
    if (!persistState()) return;
  }
  await flushPreparationOutbox();
}

// ── 스냅샷 파일 정리 (10일 초과 삭제) ───────────────────────────────────────
function cleanupOldSnapshots() {
  const now    = Date.now();
  const cutoff = now - SNAPSHOT_RETENTION_MS;

  // 파일 삭제
  try {
    const files = readdirSync(HA_SNAPSHOT_DIR);
    let deleted = 0;
    for (const file of files) {
      if (!file.endsWith('.jpg') && !file.endsWith('.jpeg') && !file.endsWith('.png')) continue;
      const fullPath = join(HA_SNAPSHOT_DIR, file);
      try {
        if (statSync(fullPath).mtimeMs < cutoff) { unlinkSync(fullPath); deleted++; }
      } catch { /* skip */ }
    }
    if (deleted > 0) console.log(`[Watcher] 스냅샷 정리: ${deleted}개 삭제 (10일 초과)`);
  } catch { /* 디렉토리 없으면 무시 */ }

  // snapshotLog에서 오래된 항목 제거
  const before = snapshotLog.length;
  snapshotLog.splice(0, snapshotLog.length, ...snapshotLog.filter(s => s.ts >= cutoff));
  if (snapshotLog.length !== before) persistSnapshotLog();
}

// ── WebSocket 이벤트 핸들러 ────────────────────────────────────────────────────
function applyLiveEntityState(entityId, newState) {
  entityStateMap[entityId] = newState;
  if (entityMapAreaName === config?.areaName && areaEntityIds.has(entityId) && entityId.startsWith('binary_sensor.')
    && newState.attributes?.device_class === 'door' && ['on', 'off'].includes(newState.state)
    && typeof newState.last_changed === 'string' && Number.isFinite(Date.parse(newState.last_changed))) {
    pendingDoorStates.set(entityId, { entityId, state: newState.state, lastChanged: newState.last_changed });
  } else {
    pendingDoorStates.delete(entityId);
  }
}

function handleStateChanged(entityId, newState) {
  // 스냅샷 신호 — area 필터 밖에서도 항상 수신
  if (SNAPSHOT_INPUT_ENTITY && entityId === SNAPSHOT_INPUT_ENTITY) {
    const path = newState?.state;
    if (path && path !== 'unknown' && path !== '' && path.startsWith('/local/')) {
      recordSnapshot(path);
    }
    return;
  }

  if (!areaEntityIds.has(entityId)) return; // 이 숙소 엔티티가 아니면 무시

  if (isReplaying) {
    // 히스토리 재처리 중: 버퍼에 쌓아두고 나중에 적용
    wsEventBuffer.push({ entityId, newState });
    return;
  }

  applyLiveEntityState(entityId, newState);
  triggerDebounce();
}

// ── 히스토리 재처리 ───────────────────────────────────────────────────────────
// 끊긴 동안 놓친 이벤트를 HA history API로 가져와 시간 순서대로 재처리
async function replayHistory(sinceMs) {
  if (!areaEntityIds.size) return;

  const sinceIso = new Date(sinceMs).toISOString();
  console.log(`[Watcher] 히스토리 재처리 시작 (since: ${sinceIso})`);

  isReplaying   = true;
  wsEventBuffer = [];

  try {
    const entityIds = [...areaEntityIds];

    // 모든 엔티티의 히스토리를 병렬로 가져옴 (속성 포함)
    const histories = await Promise.all(
      entityIds.map(id => getHaHistoryFull(id, sinceIso).catch(() => []))
    );

    // 시간 순으로 정렬한 단일 스트림으로 합침
    const allEvents = [];
    entityIds.forEach((id, i) => {
      histories[i].forEach(state => {
        const ts = new Date(state.last_changed ?? state.last_updated).getTime();
        allEvents.push({ entityId: id, state, ts });
      });
    });
    allEvents.sort((a, b) => a.ts - b.ts);

    console.log(`[Watcher] 재처리 이벤트: ${allEvents.length}건`);

    // 순서대로 하나씩 처리 (await로 직렬 보장)
    for (const { entityId, state, ts } of allEvents) {
      entityStateMap[entityId] = state;
      await processNow(ts);
    }
  } catch (err) {
    console.error('[Watcher] 히스토리 재처리 오류:', err.message);
  } finally {
    isReplaying = false;

    // 재처리 중 쌓인 WebSocket 이벤트를 entityStateMap에 반영
    for (const { entityId, newState } of wsEventBuffer) {
      applyLiveEntityState(entityId, newState);
    }
    wsEventBuffer = [];

    // 현재 시점으로 최종 처리
    await processNow(Date.now());
    console.log('[Watcher] 히스토리 재처리 완료');
  }
}

// ── 초기 엔티티 맵 구성 ───────────────────────────────────────────────────────
// initVersion: 빠른 중복 호출 시 가장 최신 결과만 반영 (이전 결과 버림)
let initVersion = 0;

async function initEntityMap() {
  const areaName = config?.areaName;
  if (!areaName) return;
  const myVersion = ++initVersion;
  try {
    const raw = await renderHaTemplate(`{{ area_entities('${areaName}') | list | tojson }}`);
    const ids = JSON.parse(raw);
    if (myVersion !== initVersion) return; // 더 새로운 초기화가 시작됐으면 버림

    if (!Array.isArray(ids) || !ids.length) {
      areaEntityIds = new Set(); entityStateMap = {};
      entityMapAreaName = areaName;
      pendingDoorStates.clear();
      processedDoorStates.clear();
      console.warn(`[Watcher] area '${config.areaName}' 엔티티 없음`);
      return;
    }

    const states = await getHaStates(ids);
    if (myVersion !== initVersion) return; // 상태 fetch 중 또 새 초기화가 시작됐으면 버림

    areaEntityIds  = new Set(ids);
    entityStateMap = {};
    entityMapAreaName = areaName;
    for (const entityId of pendingDoorStates.keys()) if (!areaEntityIds.has(entityId)) pendingDoorStates.delete(entityId);
    for (const entityId of processedDoorStates.keys()) if (!areaEntityIds.has(entityId)) processedDoorStates.delete(entityId);
    for (const [id, state] of Object.entries(states)) {
      if (state) entityStateMap[id] = state;
    }
    console.log(`[Watcher] 엔티티 맵 초기화: ${Object.keys(entityStateMap).length}개`);
  } catch (err) {
    console.error('[Watcher] 엔티티 맵 초기화 오류:', err.message);
    lastError = err.message;
  }
}

// ── 예약·안전 감시 (30초 인터벌) ───────────────────────────────────────────────
async function checkCalendarEvents() {
  // The timer only triggers a fresh observation. Elapsed time cannot finish a
  // preparation. Share processNow's lock with sensor and lifecycle processing.
  if (isProcessing) { pendingProcess = true; return; }
  await processNow(Date.now());
}

// ── WebSocket 연결 ────────────────────────────────────────────────────────────
function connectWebSocket() {
  if (watcherStopped) return;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }

  const url = getHaWsUrl();
  console.log(`[Watcher] WebSocket 연결: ${url}`);

  const connection = new WebSocket(url);
  ws = connection;

  ws.addEventListener('message', (event) => {
    if (watcherStopped || ws !== connection) return;
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }

    // 인증 요청 → 토큰 전송
    if (msg.type === 'auth_required') {
      ws.send(JSON.stringify({ type: 'auth', access_token: getHaToken() }));
      return;
    }

    // 인증 성공 → state_changed 구독
    if (msg.type === 'auth_ok') {
      haAuthenticated = true;
      haDisconnectedSince = null;
      console.log('[Watcher] HA 인증 완료. state_changed 구독 시작');
      reconnectDelay = 1_000; // 성공 시 backoff 리셋
      heartbeat.beat().catch(() => {}); // 붙자마자 한 번 — 재시작 뒤 첫 신호를 5분 기다리지 않게
      ws.send(JSON.stringify({ id: ++msgId, type: 'subscribe_events', event_type: 'state_changed' }));
      return;
    }

    // 인증 실패
    if (msg.type === 'auth_invalid') {
      haAuthenticated = false;
      haDisconnectedSince ??= Date.now();
      console.error('[Watcher] HA 토큰 인증 실패. 토큰을 확인하세요.');
      lastError = 'HA 토큰 인증 실패';
      return;
    }

    // 센서 상태 변경 이벤트
    if (msg.type === 'event' && msg.event?.event_type === 'state_changed') {
      const { entity_id, new_state, old_state } = msg.event.data ?? {};
      if (entity_id && new_state) handleStateChanged(entity_id, new_state);
      if (entity_id && new_state) deviceHealth.noteStateChange(entity_id, old_state ?? null, new_state);
    }
  });

  ws.addEventListener('open', () => {
    if (watcherStopped || ws !== connection) return;
    console.log('[Watcher] WebSocket 연결됨');
  });

  ws.addEventListener('close', (event) => {
    if (watcherStopped || ws !== connection) return;
    haAuthenticated = false;
    haDisconnectedSince ??= Date.now();
    ws = null;
    console.warn(`[Watcher] WebSocket 끊김 (code: ${event.code}). ${reconnectDelay / 1000}초 후 재연결`);
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    if (watcherStopped || ws !== connection) return;
    lastError = 'WebSocket 연결 오류';
    console.error('[Watcher] WebSocket 오류 발생');
  });
}

// ── 재연결 (backoff) ──────────────────────────────────────────────────────────
function scheduleReconnect() {
  if (watcherStopped || reconnectTimer) return;
  const generation = watcherGeneration;

  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, 60_000);

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (watcherStopped || generation !== watcherGeneration) return;
    const disconnectedAt = lastEventAt;

    // 초기 상태 재갱신
    await initEntityMap();
    if (watcherStopped || generation !== watcherGeneration) return;

    // 끊긴 동안 놓친 이벤트 재처리
    await replayHistory(disconnectedAt);
    if (watcherStopped || generation !== watcherGeneration) return;

    // WebSocket 재연결
    connectWebSocket();
  }, delay);
}

// 서버가 멈춤 뒤 돌아온 Pi 를 보고 왜 멈췄는지 가른다(전원이 꺼졌었나·워처만 다시 켜졌나 — device_maintenance 13절 11번)
const WATCHER_STARTED_AT = new Date().toISOString();
function hostBootedAt() {
  try { return new Date(Date.now() - hostUptimeSeconds() * 1000).toISOString(); } catch { return null; }
}

// ── 공개 API ─────────────────────────────────────────────────────────────────
export function getMonitoringState(doorEntityId) {
  const state = {
    roomState,
    eventLog:      eventLog.slice(-20),
    softEventLog:  softEventLog.slice(-20),
    snapshotLog:   snapshotLog.slice(-20),
    config:      config ? { areaName: config.areaName } : null,
    wsConnected: ws?.readyState === WebSocket.OPEN,
    isReplaying,
    lastPollAt:  lastEventAt, // 하위 호환 유지
    lastEventAt,
    lastError,
    preparation: preparation.snapshot(),
    preparationDeliveryPending: preparationOutbox.filter(event => event.data?.preparationPolicy === 'sensor-v1').length,
    eventDeliveryPending: preparationOutbox.length,
    eventDeliveryRejectedCount: eventDeliveryRejected.length,
    eventDeliveryConfigured: Boolean(EVENT_API_URL && PI_SECRET),
    statePersistenceFailed,
    deviceHealth: deviceHealth.snapshot(),
    hostBootedAt: hostBootedAt(),
    watcherStartedAt: WATCHER_STARTED_AT,
  };
  if (doorEntityId) {
    const ready = !isReplaying && entityMapAreaName === config?.areaName && areaEntityIds.has(doorEntityId)
      && entityStateMap[doorEntityId]?.attributes?.device_class === 'door';
    state.doorObservation = { ready, lastProcessed: ready ? processedDoorStates.get(doorEntityId) ?? null : null };
  }
  return state;
}

export function setMonitoringConfig(cfg) {
  if (isProcessing) { pendingConfig = { ...pendingConfig, ...cfg }; return; }
  const prevCheckIn = config?.reservation?.checkIn ?? null;
  // Browser reservation refreshes must preserve hardware/sensor mappings.
  const nextConfig = { ...config, ...cfg };
  if (Object.hasOwn(cfg, 'reservation')) {
    const planned = planMonitoringReservationUpdate(config?.reservation ?? null, cfg.reservation, roomState, new Date());
    nextConfig.reservation = planned.reservation;
    if (planned.deferred) nextConfig.pendingReservation = planned.pendingReservation; // null도 "예약 없음"으로 대기
    else if (!planned.keepPending) delete nextConfig.pendingReservation;
  }
  if (config?.areaName !== nextConfig.areaName) {
    entityMapAreaName = null;
    pendingDoorStates.clear();
    processedDoorStates.clear();
  }
  config = nextConfig;
  persistConfig(config);

  // 예약 취소 감지: 이전에 checkIn이 있었는데 이제 없어진 경우
  const newCheckIn = config?.reservation?.checkIn ?? null;
  if (prevCheckIn !== null && newCheckIn === null) {
    if (roomState.mainStatus === 'PRE_STAY_READY') {
      // RSM 설계: PRE_STAY_READY에서 예약 취소 → 비즈니스 레이어가 INITIAL_STATE 직접 복귀
      console.log('[Watcher] 예약 취소 → PRE_STAY_READY에서 INITIAL_STATE 직접 복귀');
      roomState = INITIAL_STATE;
      persistState();
    } else if (isValidTransition(roomState, 'reservation_cancelled')) {
      // VACANT/CLEANING_FINISHED 자기전환 (상태 유지, 이벤트 로그 기록)
      applyTransition({ type: 'reservation_cancelled', reason: '캘린더 예약 취소 감지' })
        .catch(() => {});
    }
  }

  // 새 config에 checkIn이 있을 수 있으므로 즉시 캘린더 체크
  // areaName이 바뀔 수 있으므로 엔티티 맵 재초기화
  initEntityMap()
    .then(() => processNow(Date.now()))
    .catch(err => console.error('[Watcher] config 업데이트 후 초기화 오류:', err.message));
}

export function setRoomState(newState) {
  roomState = newState;
  persistState();
  promotePendingReservation(); // 운영자가 체류 중 멈춤을 손으로 풀었을 때도 대기 중인 다음 예약을 쓴다
}

// Browser requests express an operation, never a predicted room state. Keep
// them in the same serialized cycle as sensor events and preparation control.
export function dispatchMonitoringEvent({ type, propertyId } = {}) {
  if (!['cleaning_started', 'cleaning_finished', 'maintenance_started', 'maintenance_finished'].includes(type)
    || typeof propertyId !== 'string' || !propertyId.trim()) {
    return Promise.reject(Object.assign(new Error('Invalid monitoring event'), { status: 400 }));
  }
  if (preparationShuttingDown || isReplaying) return Promise.reject(Object.assign(new Error('Watcher is not ready'), { status: 503 }));
  return new Promise((resolve, reject) => {
    pendingManualEvents.push({ type, propertyId, resolve, reject });
    processNow().catch(reject);
  });
}

export function startWatcher() {
  // calendarTimer 가 동기적으로 즉시 설정되므로 중복 호출 방지의 핵심 가드다.
  // ws / reconnectTimer 는 비동기 초기화 이후에 설정되므로 재시작 감지용 보조 조건.
  if (ws || reconnectTimer || calendarTimer) return;
  watcherStopped = false;
  const generation = ++watcherGeneration;
  eventDeliveryEnabled = true;
  eventDeliveryGeneration++;
  preparationShuttingDown = false;

  roomState = loadPersistedState();
  config    = loadPersistedConfig();
  loadSnapshotLog();
  console.log('[Watcher] 시작');
  haAuthenticated = false;
  haDisconnectedSince = Date.now(); // 아직 HA 에 붙기 전 — 10분 안에 못 붙으면 DM-17
  deviceHealth.start();
  heartbeat.start();

  // 스냅샷 정리: 시작 즉시 + 매 시간
  cleanupOldSnapshots();
  snapshotCleanupTimer = setInterval(cleanupOldSnapshots, 60 * 60 * 1000);

  // 비동기 초기화 (fire-and-forget)
  (async () => {
    await initEntityMap();
    if (watcherStopped || generation !== watcherGeneration) return;
    await processNow(Date.now()); // 초기 스냅샷으로 한 번 처리
    if (watcherStopped || generation !== watcherGeneration) return;
    connectWebSocket();
  })().catch(err => {
    if (watcherStopped || generation !== watcherGeneration) return;
    console.error('[Watcher] 초기화 오류:', err.message);
    lastError = err.message;
    scheduleReconnect(); // 실패 시 재시도
  });

  // Watchdog observations continue even when sensor values do not change.
  calendarTimer = setInterval(() => checkCalendarEvents().catch(() => {}), PREPARATION_POLICY.pollMs);
}

export function stopWatcher() {
  watcherStopped = true;
  deviceHealth.stop();
  heartbeat.stop();
  watcherGeneration++;
  entityMapAreaName = null;
  pendingDoorStates.clear();
  processedDoorStates.clear();
  eventDeliveryEnabled = false;
  eventDeliveryGeneration++;
  eventDeliveryAbortController?.abort();
  ws?.close();
  ws = null;
  if (reconnectTimer)       { clearTimeout(reconnectTimer);         reconnectTimer       = null; }
  if (calendarTimer)        { clearInterval(calendarTimer);          calendarTimer        = null; }
  if (debounceTimer)        { clearTimeout(debounceTimer);           debounceTimer        = null; }
  if (snapshotCleanupTimer) { clearInterval(snapshotCleanupTimer);   snapshotCleanupTimer = null; }
  console.log('[Watcher] 중지');
}

export async function shutdownPreparation() {
  preparationShuttingDown = true;
  for (const request of pendingManualEvents.splice(0)) request.reject(Object.assign(new Error('Watcher is stopping'), { status: 503 }));
  await preparation.shutdown();
}
