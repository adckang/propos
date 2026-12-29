/**
 * 사람에게 넘기기 — docs/device_maintenance.md 10절(3단계).
 *
 * 정비 항목이 언제 어느 길로 사람에게 가는지 정하는 순수 함수다. 보내는 일은 서버(Slack)와 Pi(HA 앱)가 한다.
 *   ① 아침 브리핑 한 줄(10.5) — 기존 08:00 Slack 브리핑에 숙소마다 한 줄. 정상이어도 한 줄(안심 줄, 10.4).
 *   ② 지금 바로 1회(10.1) — 두 경우만: 감시 멈춤(DM-17·18), 안전 기기 이상(체류 중이거나 24시간 안에 입실).
 *      항목당 한 번, 감시 멈춤만 복구될 때 "다시 정상" 한 줄. 시간 간격으로 반복하지 않는다.
 *   ③ 하루 전·2시간 전 점검 합류(10.1) — A급 기기의 할 일 항목(열림·예정)을 기존 사전 점검 알림에 원인·할 일과 함께 넣는다.
 * 어느 점검이 어느 길로 갈 수 있는지는 점검 목록의 routes(deviceHealthDomain.DEVICE_CHECKS)가 정한다.
 * 같은 입력이면 같은 문장이다(LLM 없음). 손님 이름 같은 기록 내용은 넣지 않는다.
 */
import { DEVICE_CHECKS, VERDICT, runDeviceCheck } from './deviceHealthDomain.js';
import { HUB_TARGETS, PROPERTY_TARGET, REGISTRY_TARGET } from './deviceCheckRunDomain.js';
import { formatDeviceAlert, inferDeviceCauses } from './deviceCauseDomain.js';
import { timeMs } from './deviceBatteryDomain.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KST_OFFSET_MS = 9 * HOUR;

export const HANDOFF_RULES = Object.freeze({
  STALE_ITEM_DAYS: 7,          // 7일 넘게 열린 항목 = 오래된 항목(10.3)
  SAFETY_LOOKAHEAD_HOURS: 24,  // 안전 기기 이상은 체류 중이거나 이 시간 안에 입실이 있을 때 지금 바로(10.1)
});

/** 운영자가 아직 해야 하는 항목 — 열림·예정. 조치함(다음 점검이 확인하는 중)·보류(사유와 만료일이 있음)는 세지 않는다. */
export const TO_DO_STATUSES = Object.freeze(['open', 'scheduled']);
/** 감시 멈춤 — 워처 상태(DM-17)·감시의 감시(DM-18)·서버가 직접 물은 워처 응답(DM-23). */
export const WATCH_STOP_CHECK_IDS = Object.freeze(
  DEVICE_CHECKS.filter(c => c.routes.includes('immediate') && c.appliesTo.includes('HUB')).map(c => c.id),
);
/** 안전 기기 이상으로 지금 바로 알리는 점검 — 끊김(DM-01)·위험 배터리(DM-04)·떼어짐(DM-09). */
export const SAFETY_IMMEDIATE_CHECK_IDS = Object.freeze(
  DEVICE_CHECKS.filter(c => c.routes.includes('immediate') && !c.appliesTo.includes('HUB')).map(c => c.id),
);
/** 하루 전·2시간 전 점검에 합류할 수 있는 점검. */
export const PRECHECK_CHECK_IDS = Object.freeze(DEVICE_CHECKS.filter(c => c.routes.includes('precheck')).map(c => c.id));
/** 정비 항목 이력에 남기는 알림 표시 — 같은 항목은 한 번만 알린다. */
export const NOTIFY_EVENTS = Object.freeze({ notified: 'notified', recoveryNotified: 'recovery_notified' });

const CLOSED = new Set(['confirmed', 'auto_recovered']);
const TARGET_LABELS = Object.freeze({
  [HUB_TARGETS.pi]: '집 Pi', [HUB_TARGETS.ha]: '집 HA', [HUB_TARGETS.watcher]: 'Pi 점검',
  [REGISTRY_TARGET]: '기기 대장', [PROPERTY_TARGET]: '숙소 현장 점검',
});

/** 대상 이름 — 대장의 이름, 없으면 허브·대장·숙소 이름, 그것도 아니면 HA ID. */
export function targetLabel(targetRef, name = null) {
  if (typeof name === 'string' && name.trim()) return name.trim();
  return TARGET_LABELS[targetRef] ?? String(targetRef ?? '');
}

const pad = n => String(n).padStart(2, '0');
const kstParts = value => {
  const ms = timeMs(value);
  if (ms == null) return null;
  const d = new Date(ms + KST_OFFSET_MS);
  return { month: d.getUTCMonth() + 1, day: d.getUTCDate(), clock: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
};
/** 한국 시각 '12/4 22:10'. */
export const kstDateTime = value => {
  const p = kstParts(value);
  return p ? `${p.month}/${p.day} ${p.clock}` : '';
};
/** 한국 시각 '07:30'. */
export const kstClock = value => kstParts(value)?.clock ?? '';

const historyHas = (history, event) => Array.isArray(history) && history.some(h => h?.event === event);
const isProblem = verdict => verdict === VERDICT.WARN || verdict === VERDICT.ACTION;

/** 급한 순 — 조치 필요 먼저, 기한이 이른 것(기한 없음은 뒤), 오래 열린 것. 기기 관리 화면의 정비 목록도 같은 순서다. */
export function compareUrgency(a, b) {
  const sev = x => (x.verdict === VERDICT.ACTION ? 0 : 1);
  if (sev(a) !== sev(b)) return sev(a) - sev(b);
  const da = timeMs(a.dueAt) ?? Infinity;
  const db = timeMs(b.dueAt) ?? Infinity;
  if (da !== db) return da - db;
  const oa = timeMs(a.openedAt) ?? Infinity;
  const ob = timeMs(b.openedAt) ?? Infinity;
  if (oa !== ob) return oa - ob;
  return `${a.targetRef}|${a.checkId}` < `${b.targetRef}|${b.checkId}` ? -1 : 1;
}

// ── ① 아침 브리핑 한 줄 ─────────────────────────────────────────────────────

/**
 * 숙소 하나의 아침 브리핑 줄(10.5 ①). 네 가지 중 하나다.
 *   아직 시작 전  — 점검 기록을 한 번도 받지 않았다(Pi 반영 전).
 *   멈춤          — 마지막 점검 기록이 2시간보다 오래됐다(DM-18 과 같은 규칙).
 *   할 일 있음    — 조치·정비·오래된 항목 수와 가장 급한 것.
 *   정상          — 관리 기기 수와 마지막 점검 시각(측정 불가가 있으면 그 수도).
 * @param {object} input
 * @param {string} input.propertyId
 * @param {object|null} input.lastRun  Pi 의 마지막 점검 실행 { receivedAt, deviceCount, unmeasurableCount } — 없으면 null
 * @param {object[]} input.items       진행 중 항목 [{ checkId, targetRef, targetName, verdict, status, reason, openedAt, dueAt }]
 * @param {number|string|Date} now
 * @param {boolean} [withName]         숙소가 둘 이상이면 줄 앞에 숙소 이름
 */
export function deviceBriefingLine({ propertyId, lastRun = null, items = [] }, now, withName = false) {
  const head = withName ? `🔧 [${propertyId}] ` : '🔧 ';
  if (timeMs(lastRun?.receivedAt) == null) {
    return `${head}기기 점검이 아직 시작되지 않았어요 — 점검 기록이 한 번도 오지 않았어요 · Pi에 점검 반영을 확인하세요`;
  }
  const watchdog = runDeviceCheck('DM-18', { lastRunReceivedAt: lastRun.receivedAt, now });
  if (watchdog.verdict === VERDICT.ACTION) {
    return `${head}기기 점검이 멈춰 있어요 — 마지막 점검 ${kstDateTime(lastRun.receivedAt)} · Pi 전원·집 인터넷 확인`;
  }
  // 점검 기록이 방금 왔으므로 남아 있는 감시의 감시 항목은 세지 않는다(다음 정기 작업이 닫는다)
  const todo = items.filter(i => TO_DO_STATUSES.includes(i.status) && isProblem(i.verdict) && i.checkId !== 'DM-18');
  if (!todo.length) {
    const unmeasurable = Number(lastRun.unmeasurableCount) > 0 ? ` · 측정 불가 ${Number(lastRun.unmeasurableCount)}` : '';
    return `${head}기기 점검 정상 · 관리 기기 ${Number(lastRun.deviceCount) || 0}개 · ${kstClock(lastRun.receivedAt)} 점검${unmeasurable}`;
  }
  const nowMs = timeMs(now);
  const action = todo.filter(i => i.verdict === VERDICT.ACTION).length;
  const warn = todo.length - action;
  const stale = todo.filter(i => timeMs(i.openedAt) != null && nowMs - timeMs(i.openedAt) > HANDOFF_RULES.STALE_ITEM_DAYS * DAY).length;
  const parts = [action && `조치 ${action}`, warn && `정비 ${warn}`, stale && `오래된 항목 ${stale}`].filter(Boolean);
  const top = [...todo].sort(compareUrgency)[0];
  const due = timeMs(top.dueAt) != null ? ` (기한 ${kstDateTime(top.dueAt)})` : '';
  return `${head}기기 ${parts.join(' · ')} — 가장 급한 것: ${targetLabel(top.targetRef, top.targetName)} ${top.reason}${due}`;
}

/** 점검받는 숙소마다 한 줄. 숙소가 없으면 빈 목록(브리핑에 줄을 넣지 않는다). */
export function deviceBriefingLines(properties = [], now) {
  const list = Array.isArray(properties) ? properties : [];
  return list.map(p => deviceBriefingLine(p, now, list.length > 1));
}

/** 기기 기록을 읽지 못했을 때의 줄 — 줄이 빠지면 "알림 없음 = 정상"으로 오해하므로 못 읽었다고 적는다(11.4). */
export const DEVICE_BRIEFING_UNREADABLE = '🔧 기기 점검 기록을 읽지 못했어요 — 서버 기록을 확인하세요';

// ── ② 지금 바로 1회 ─────────────────────────────────────────────────────────

/**
 * 손님 — 체류 중인 예약, 아니면 24시간 안에 입실하는 예약 중 가장 이른 것. 둘 다 없으면 null.
 * @returns {{ kind: 'staying'|'arriving', checkIn: string } | null}
 */
export function guestWindow(reservations = [], now) {
  const nowMs = timeMs(now);
  if (nowMs == null) return null;
  const stays = (Array.isArray(reservations) ? reservations : [])
    .map(r => ({ checkIn: timeMs(r?.checkIn), checkOut: timeMs(r?.checkOut) }))
    .filter(r => r.checkIn != null && r.checkOut != null && r.checkOut > r.checkIn)
    .sort((a, b) => a.checkIn - b.checkIn);
  const staying = stays.find(r => r.checkIn <= nowMs && nowMs < r.checkOut);
  if (staying) return { kind: 'staying', checkIn: new Date(staying.checkIn).toISOString() };
  const arriving = stays.find(r => r.checkIn > nowMs && r.checkIn - nowMs <= HANDOFF_RULES.SAFETY_LOOKAHEAD_HOURS * HOUR);
  return arriving ? { kind: 'arriving', checkIn: new Date(arriving.checkIn).toISOString() } : null;
}

/**
 * 진행 중 항목 하나를 지금 바로 알릴지 — 알릴 종류('watch_stopped'|'safety') 또는 null.
 * 아직 아무도 손대지 않은(열림) 조치 필요 항목만, 그리고 이미 알린 항목은 다시 알리지 않는다.
 * @param {object} item  { checkId, verdict, status, history }
 * @param {object} ctx   { safety: 대상이 안전 기기인가, guest: guestWindow 결과, everReceived: Pi 점검 기록을 한 번이라도 받았나,
 *                         watcherStopRecent: 같은 숙소의 워처 응답(DM-23) 멈춤이 진행 중이거나, 돌아온 지 DM-18 기준 시간이 안 됐나 }
 */
export function immediateAlertKind(item, { safety = false, guest = null, everReceived = true, watcherStopRecent = false } = {}) {
  if (!item || item.status !== 'open' || item.verdict !== VERDICT.ACTION) return null;
  if (historyHas(item.history, NOTIFY_EVENTS.notified)) return null;
  if (WATCH_STOP_CHECK_IDS.includes(item.checkId)) {
    // Pi 반영 전(기록이 한 번도 없음)은 멈춘 게 아니라 아직 시작 전이다 — 아침 브리핑 한 줄이 알린다
    if (item.checkId === 'DM-18' && !everReceived) return null;
    // 한 멈춤에 알림 하나 — 서버가 직접 물은 워처 응답(DM-23)이 멈춤으로 열려 있으면 그 알림(끊긴 곳·다음 일정)이 맡는다.
    // 막 돌아왔으면 Pi 가 점검 기록을 다시 보낼 때까지(DM-18 기준 시간) 기다린다 — "다시 정상" 바로 뒤에 "멈춤"이 가지 않게
    if (item.checkId === 'DM-18' && watcherStopRecent) return null;
    return 'watch_stopped';
  }
  if (safety === true && SAFETY_IMMEDIATE_CHECK_IDS.includes(item.checkId) && guest) return 'safety';
  return null;
}

/** 감시 멈춤 항목이 닫혔고 멈춤을 알렸다면 "다시 정상"을 한 번 알린다. */
export function needsRecoveryNotice(item) {
  return Boolean(item) && WATCH_STOP_CHECK_IDS.includes(item.checkId) && CLOSED.has(item.status)
    && historyHas(item.history, NOTIFY_EVENTS.notified) && !historyHas(item.history, NOTIFY_EVENTS.recoveryNotified);
}

/**
 * 지금 바로 1회 문장 — HA 앱(제목·본문)과 Slack(한 줄 text)에 같은 내용을 쓴다.
 * @param {'watch_stopped'|'safety'|'watch_recovered'} kind
 * @param {object} input { propertyId, item: { id, checkId, targetRef, reason, todo, openedAt }, targetName, guest }
 */
export function immediateAlertMessage(kind, { propertyId, item, targetName = null, guest = null }) {
  const place = propertyId ?? '숙소';
  const name = targetLabel(item.targetRef, targetName);
  const todo = item.todo ? ` · 할 일: ${item.todo}` : '';
  let title;
  let message;
  if (kind === 'watch_stopped') {
    title = `[PROPOS] ${place} 기기 감시 멈춤`;
    message = `🔧 감시 멈춤 — ${name}: ${item.reason}${todo}`;
  } else if (kind === 'safety') {
    const when = guest?.kind === 'staying' ? '손님 체류 중' : `입실 ${kstDateTime(guest?.checkIn)} 예정`;
    title = `[PROPOS] ${place} 안전 기기 이상`;
    message = `🚨 안전 기기 이상(${when}) — ${name}: ${item.reason}${todo}`;
  } else if (kind === 'watch_recovered') {
    const since = kstDateTime(item.openedAt);
    title = `[PROPOS] ${place} 기기 감시 다시 정상`;
    message = `✅ 감시 다시 정상 — ${name}${since ? ` (${since}부터 멈춰 있었어요)` : ''}`;
  } else {
    throw new Error(`알 수 없는 알림 ${kind}`);
  }
  return { kind, title, message, text: `[${place}] ${message}`, notificationId: `propos_device_${kind}_${item.id ?? item.checkId}` };
}

// ── ③ 하루 전·2시간 전 점검 합류 ─────────────────────────────────────────────

const numericBattery = state => {
  const value = Number(state);
  return state != null && String(state).trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
};
const SILENT = new Set(['unavailable', 'unknown']);

/** 지금 HA 상태로 다시 보아 이미 돌아온 끊김·떼어짐은 뺀다(다음 매시 점검이 항목을 닫는다). 상태를 못 읽으면 남긴다. */
function stillApplies(item, entry, states) {
  if (item.checkId === 'DM-01') {
    const s = states?.[entry.entityId]?.state;
    return s == null || SILENT.has(s); // unknown 은 돌아왔는지 알 수 없어 남긴다(원인은 짓지 않는다 — causeInput)
  }
  if (item.checkId === 'DM-09' && entry.tamperEntityId) {
    const s = states?.[entry.tamperEntityId]?.state;
    return s == null || s !== 'off';
  }
  return true;
}

/** 원인표(8절) 입력 — 대장 한 줄 + 지금 HA 상태 + Pi 가 남긴 배터리 힌트. */
function causeInput(entry, states, propertyId, hints) {
  const own = states?.[entry.entityId] ?? null;
  // 끊김은 unavailable 만 — unknown 은 DM-01 처럼 측정 불가다. HA 재시작 직후 여러 기기가 함께 unknown 이 되므로
  // 끊김으로 보면 "같은 길 동시 끊김" 같은 원인을 지어낸다. 그런 줄은 원인 없이 할 일만 붙는다.
  const offline = own?.state === 'unavailable';
  const hint = hints?.[entry.entityId] ?? {};
  const tamperState = entry.tamperEntityId ? states?.[entry.tamperEntityId]?.state : null;
  const switchState = entry.powerSwitchEntityId ? states?.[entry.powerSwitchEntityId]?.state : null;
  const batteryNow = entry.batteryEntityId ? numericBattery(states?.[entry.batteryEntityId]?.state) : null;
  return {
    entityId: entry.entityId, propertyId, name: entry.name, grade: entry.grade, connectionPath: entry.connectionPath,
    batterySpec: entry.batterySpec ?? null,
    offline, offlineSince: offline ? own?.last_changed ?? null : null,
    tamper: tamperState === 'on' ? true : tamperState === 'off' ? false : null,
    powerSwitchOff: switchState === 'off',
    batteryLevel: batteryNow ?? (Number.isFinite(hint.batteryLast) ? hint.batteryLast : null),
    batteryBeforeOffline: offline && Number.isFinite(hint.batteryLast) ? hint.batteryLast : null,
    batteryDeclining: hint.batteryDeclining === true,
  };
}

/** 원인을 붙이는 증상 — 끊김(DM-01)·떼어짐(DM-09). 그 밖의 점검은 할 일 문장을 붙인다. */
export const CAUSE_CHECK_IDS = Object.freeze(['DM-01', 'DM-09']);

/**
 * 원인표(8절)로 지금 모습의 원인을 추정한다 — 사전 점검 기기 줄과 기기 관리 화면이 같이 쓴다.
 * @param {object} input
 * @param {object[]} input.entries   기기 대장(폐기 제외) — A·B·C 만 쓴다
 * @param {object} input.states      { HA ID: { state, last_changed } }
 * @param {boolean|null} [input.haConnected]
 * @param {object} [input.hints]     { HA ID: { batteryLast, batteryDeclining } }
 * @returns {object[]} inferDeviceCauses 의 findings
 */
export function estimateDeviceCauses({ entries = [], states = {}, propertyId = null, haConnected = null, hints = {} } = {}) {
  const devices = (Array.isArray(entries) ? entries : [])
    .filter(e => e && e.lifecycle !== 'retired' && ['A', 'B', 'C'].includes(e.grade))
    .map(e => causeInput(e, states, propertyId, hints));
  return inferDeviceCauses({ devices, watcher: { haConnected } }).findings;
}

/**
 * 하루 전·2시간 전 점검에 합류할 기기 줄(10.1). A급 기기의 할 일 항목(열림·예정) 중 사전 점검 길이 있는 점검만, 급한 순.
 * 원인은 원인표(8절)로 추정해 붙인다("추정 원인: … · 할 일: …"). 증상이 끊김·떼어짐이 아니면(배터리 등) 항목의 할 일을 쓴다.
 * @param {object} input
 * @param {object[]} input.items       서버가 준 할 일 항목 [{ checkId, targetRef, verdict, status, reason, todo, dueAt }]
 * @param {object[]} input.entries     기기 대장(usableRegistry 를 거친 값)
 * @param {object} input.states        { HA ID: HA 상태 객체 } — 워처가 가진 지금 상태
 * @param {string|null} input.propertyId
 * @param {boolean|null} [input.haConnected]  워처의 HA 연결
 * @param {object} [input.hints]       { HA ID: { batteryLast, batteryDeclining } } Pi 점검이 남긴 배터리 힌트
 * @returns {{ targetRef, checkId, line }[]}
 */
export function precheckDeviceLines({ items = [], entries = [], states = {}, propertyId = null, haConnected = null, hints = {} } = {}) {
  const byId = new Map((Array.isArray(entries) ? entries : []).filter(e => e && e.lifecycle !== 'retired').map(e => [e.entityId, e]));
  const candidates = (Array.isArray(items) ? items : [])
    .filter(i => i && TO_DO_STATUSES.includes(i.status) && isProblem(i.verdict) && PRECHECK_CHECK_IDS.includes(i.checkId))
    .filter(i => byId.get(i.targetRef)?.grade === 'A')
    .filter(i => stillApplies(i, byId.get(i.targetRef), states))
    .sort(compareUrgency);
  if (!candidates.length) return [];
  const findings = estimateDeviceCauses({ entries: [...byId.values()], states, propertyId, haConnected, hints });
  const seen = new Set();
  const lines = [];
  for (const item of candidates) {
    const entry = byId.get(item.targetRef);
    const symptom = `${entry.name} ${item.reason}`;
    const cause = CAUSE_CHECK_IDS.includes(item.checkId) ? findings.find(f => f.entityIds.includes(item.targetRef)) : null;
    const line = cause ? formatDeviceAlert(symptom, cause) : `${symptom}${item.todo ? ` · 할 일: ${item.todo}` : ''}`;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push({ targetRef: item.targetRef, checkId: item.checkId, line });
  }
  return lines;
}
