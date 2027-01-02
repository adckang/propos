/**
 * 기기 관리 화면 — docs/device_maintenance.md 10.2·10.4·10.5 ②(4단계).
 *
 * 화면이 보여 줄 값과 운영자가 누르는 일(예정·조치함·보류)의 규칙을 정하는 순수 함수다.
 * DB 에 쓰는 일은 server/deviceHealthStore.js 가, 그리는 일은 DeviceMaintenanceView 가 한다.
 *   ① 안심 줄 — 점검이 실제로 돌았고 몇 개를 봤고 못 본 것은 몇 개인지(10.4). 문제가 없으면 여기서 끝.
 *   ② 정비 목록 — 급한 순(아침 브리핑의 "가장 급한 것"과 같은 순서), 증상·추정 원인·할 일·기한.
 *   ③ 기기 목록 — 등급, 연결, 배터리, 최근 원인.
 * 같은 입력이면 같은 결과다(LLM 없음). 기기를 켜고 끄는 일은 없다 — 기록만 바꾼다.
 */
import { DEVICE_CHECKS, VERDICT, runDeviceCheck } from './deviceHealthDomain.js';
import { CLOSE_CAUSES, ITEM_STATUS, LIVE_ITEM_STATUSES, PERIODIC_CHECK_IDS } from './deviceMaintenanceItemDomain.js';
import { compareUrgency, estimateDeviceCauses, kstClock, kstDateTime, targetLabel } from './deviceHandoffDomain.js';
import { formatDeviceAlert } from './deviceCauseDomain.js';
import { BATTERY_RULES, normalizeBatteryStage, timeMs } from './deviceBatteryDomain.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KST_OFFSET_MS = 9 * HOUR;

export const OPERATOR_ACTIONS = Object.freeze({ schedule: '예정', act: '조치함', defer: '보류' });
export const OPERATOR_ACTION_LIMITS = Object.freeze({ noteMax: 500, deferReasonMax: 200, maxDaysAhead: 90 });
/** 누를 수 있는 상태 — 조치함은 다음 점검이 확인하는 중이라 다시 누르지 않는다. 끝난 항목은 바꾸지 않는다. */
const ALLOWED_FROM = Object.freeze({
  schedule: ['open', 'scheduled', 'deferred'],
  act: ['open', 'scheduled', 'deferred'],
  defer: ['open', 'scheduled'],
});
const CHECK_TITLES = Object.freeze(Object.fromEntries(DEVICE_CHECKS.map(c => [c.id, c.title])));
const GRADE_ORDER = Object.freeze({ A: 0, B: 1, C: 2, HUB: 3 });
const TO_DO_STATUSES = Object.freeze(['open', 'scheduled']);
/** 화면에서 추정 원인을 붙이는 증상 — 끊김(DM-01)만. 떼어짐(DM-09)은 서버에 떼어짐 신호 기록이 없어 할 일을 보인다. */
export const SCREEN_CAUSE_CHECK_IDS = Object.freeze(['DM-01']);
/** DM-17 이 HA 연결 끊김일 때의 이유 앞부분(deviceHealthDomain 의 checkWatcher). */
export const WATCHER_HA_DOWN_REASON = 'HA 연결 끊김';
const UNKNOWN_CAUSE_ID = 'DMC-11';
export const GRADE_LABELS = Object.freeze({ A: 'A 판단·안전', B: 'B 자동 제어', C: 'C 참고', HUB: '허브' });

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 한국 날짜 'YYYY-MM-DD' → 그날 0시(한국)의 ms. 없는 날짜(2/30 등)는 null. */
export function kstDayStartMs(dateKey) {
  const m = typeof dateKey === 'string' ? DATE_RE.exec(dateKey) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const utc = Date.UTC(y, mo - 1, d);
  const back = new Date(utc);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return utc - KST_OFFSET_MS;
}
/** ms → 한국 날짜 'YYYY-MM-DD'. */
export function kstDateKey(value) {
  const ms = timeMs(value);
  if (ms == null) return null;
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 날짜 칸이 고를 수 있는 범위 — 오늘부터 90일 뒤까지(한국 날짜). 화면의 min·max 와 서버 검사가 같은 값이다. */
export function dateInputBounds(now) {
  const today = kstDateKey(now);
  if (!today) return null;
  return { min: today, max: kstDateKey(kstDayStartMs(today) + OPERATOR_ACTION_LIMITS.maxDaysAhead * DAY) };
}

const monthDay = value => {
  const key = kstDateKey(value);
  return key ? `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}` : '';
};

/**
 * 항목의 날짜 한 줄 — 상태마다 사람이 알아야 할 날짜만.
 *   열림 "열림 12/5 17:00 · 기한 12/7 11:00" · 예정 "12/7에 하기로 함" · 보류 "12/10까지 보류 — 부품 주문"
 *   조치함 "12/5 20:10 조치함(배터리 교체) — 다음 점검이 확인해요"
 */
export function itemDateNote(item) {
  if (!item) return '';
  if (item.status === 'scheduled' && timeMs(item.scheduledFor) != null) return `${monthDay(item.scheduledFor)}에 하기로 함`;
  if (item.status === 'deferred' && timeMs(item.deferredUntil) != null) {
    const lastDay = monthDay(timeMs(item.deferredUntil) - 1); // 만료 시각은 다음 날 0시 — 보여 주는 날은 그 전날
    return `${lastDay}까지 보류${item.deferReason ? ` — ${item.deferReason}` : ''}`;
  }
  if (item.status === 'acted' && timeMs(item.actedAt) != null) {
    const cause = Object.hasOwn(CLOSE_CAUSES, item.closeCause) && !PERIODIC_CHECK_IDS.includes(item.checkId) ? `(${CLOSE_CAUSES[item.closeCause]})` : '';
    return `${kstDateTime(item.actedAt)} 조치함${cause} — 다음 점검이 확인해요`;
  }
  const parts = [];
  if (timeMs(item.openedAt) != null) parts.push(`열림 ${kstDateTime(item.openedAt)}`);
  if (timeMs(item.dueAt) != null) parts.push(`기한 ${kstDateTime(item.dueAt)}`);
  return parts.join(' · ');
}

/** 배터리 막대 색 — 위험선(20%) 이하 danger, 안전선(50%) 이하 warn. %가 없으면 단계로(낮음·중간·높음), 그것도 없으면 unknown. */
export function batteryTone(battery) {
  const level = battery?.level;
  if (Number.isFinite(level)) {
    if (level <= BATTERY_RULES.DANGER_PCT) return 'danger';
    if (level <= BATTERY_RULES.SAFETY_PCT) return 'warn';
    return 'ok';
  }
  const stage = normalizeBatteryStage(battery?.stage);
  return stage === 'low' ? 'danger' : stage === 'middle' ? 'warn' : stage === 'high' ? 'ok' : 'unknown';
}

/** 받침이 있으면 "을", 없으면 "를" — "예정을", "보류를". */
export function withObjectParticle(word) {
  const text = String(word ?? '');
  const code = text.charCodeAt(text.length - 1) - 0xac00;
  if (!(code >= 0 && code <= 11171)) return `${text}을(를)`;
  return `${text}${code % 28 ? '을' : '를'}`;
}

const fail = (code, message) => ({ ok: false, code, message });
const trimmed = value => (typeof value === 'string' ? value.trim() : '');

/**
 * 운영자가 누른 일 하나 → 바꿀 칸과 이력 한 줄(10.2).
 *   예정(schedule)  열림·예정·보류 → 예정. date(한국 날짜)에 하겠다. 오늘부터 90일 안.
 *   조치함(act)     열림·예정·보류 → 조치함. 원인(여섯 중 하나, "모름" 포함) 필수, 메모 선택.
 *                   다음 점검이 정상을 확인해야 "확인됨"이 된다(같은 문제가 또 보이면 다시 열린다).
 *                   사람 점검(DM-21·22)은 고장이 아니라 원인을 묻지 않는다 — "모름"으로 남기고 월간 원인 집계에서 뺀다.
 *   보류(defer)     열림·예정 → 보류. 사유와 만료일(한국 날짜, 그날이 끝나면 다시 열림) 필수, 90일 안.
 * @param {object} input
 * @param {object} input.item     { status, checkId }
 * @param {string} input.action   'schedule' | 'act' | 'defer'
 * @param {object} [input.input]  { date, cause, note, reason }
 * @param {number|string|Date} input.now
 * @param {string} [input.actor]  'admin' | 'operator' — 이력에 누가 했는지(개인 정보 없이)
 * @returns {{ ok: true, status, patch, event } | { ok: false, code, message }}
 */
export function planOperatorAction({ item, action, input = {}, now, actor = 'operator' }) {
  const nowMs = timeMs(now);
  if (nowMs == null) throw new Error('지금 시각이 필요해요');
  if (!Object.hasOwn(ALLOWED_FROM, action)) return fail('UNKNOWN_ACTION', '알 수 없는 동작이에요');
  if (!item || !Object.hasOwn(ITEM_STATUS, item.status)) return fail('NOT_FOUND', '항목을 찾지 못했어요');
  if (!LIVE_ITEM_STATUSES.includes(item.status)) return fail('ITEM_CLOSED', '이미 끝난 항목이에요');
  if (!ALLOWED_FROM[action].includes(item.status)) {
    return fail('NOT_ALLOWED', item.status === 'acted'
      ? '조치함으로 표시한 항목은 다음 점검이 확인하고 있어요'
      : `${ITEM_STATUS[item.status]} 상태에서는 ${withObjectParticle(OPERATOR_ACTIONS[action])} 할 수 없어요`);
  }
  const at = new Date(nowMs).toISOString();
  const todayStart = kstDayStartMs(kstDateKey(nowMs));
  const lastDay = todayStart + OPERATOR_ACTION_LIMITS.maxDaysAhead * DAY;
  const input_ = input && typeof input === 'object' ? input : {};

  if (action === 'schedule') {
    const day = kstDayStartMs(input_.date);
    if (day == null) return fail('INVALID_INPUT', '언제 할지 날짜를 골라 주세요');
    if (day < todayStart || day > lastDay) return fail('INVALID_INPUT', `날짜는 오늘부터 ${OPERATOR_ACTION_LIMITS.maxDaysAhead}일 안이어야 해요`);
    const scheduledFor = new Date(day).toISOString();
    return {
      ok: true, status: 'scheduled',
      patch: { status: 'scheduled', scheduledFor, deferredUntil: null, deferReason: null },
      event: { at, event: 'scheduled', by: actor, scheduledFor },
    };
  }

  if (action === 'act') {
    const periodic = PERIODIC_CHECK_IDS.includes(item.checkId);
    const cause = periodic ? 'unknown' : input_.cause;
    if (!Object.hasOwn(CLOSE_CAUSES, cause)) return fail('INVALID_INPUT', '무엇을 했는지(원인) 하나를 골라 주세요');
    const note = trimmed(input_.note);
    if (note.length > OPERATOR_ACTION_LIMITS.noteMax) return fail('INVALID_INPUT', `메모는 ${OPERATOR_ACTION_LIMITS.noteMax}자까지예요`);
    return {
      ok: true, status: 'acted',
      patch: { status: 'acted', actedAt: at, closeCause: cause, note: note || null, deferredUntil: null, deferReason: null },
      event: { at, event: 'acted', by: actor, cause, ...(periodic ? { periodic: true } : {}) },
    };
  }

  // defer
  const reason = trimmed(input_.reason);
  if (!reason) return fail('INVALID_INPUT', '보류하는 이유를 적어 주세요');
  if (reason.length > OPERATOR_ACTION_LIMITS.deferReasonMax) return fail('INVALID_INPUT', `이유는 ${OPERATOR_ACTION_LIMITS.deferReasonMax}자까지예요`);
  const day = kstDayStartMs(input_.date);
  if (day == null) return fail('INVALID_INPUT', '언제까지 보류할지 날짜를 골라 주세요');
  if (day < todayStart || day > lastDay) return fail('INVALID_INPUT', `날짜는 오늘부터 ${OPERATOR_ACTION_LIMITS.maxDaysAhead}일 안이어야 해요`);
  const deferredUntil = new Date(day + DAY).toISOString(); // 그날이 끝나면 다시 열린다
  return {
    ok: true, status: 'deferred',
    patch: { status: 'deferred', deferredUntil, deferReason: reason },
    event: { at, event: 'deferred', by: actor, deferredUntil },
  };
}

/** 같은 기기의 "배터리 교체"를 전 교체일에서 이 기간 안에 또 누르면 같은 교체로 본다(대장을 바꾸지 않는다). */
export const BATTERY_SWAP_SAME_WITHIN_DAYS = 7;

/**
 * "조치함 · 배터리 교체" → 기기 대장의 교체일·지난 수명(DM-Q9 ②, 10.2). 서버가 조치함을 남길 때 같은 트랜잭션에서 쓴다.
 * 배터리 기기(폐기 아님)이면 교체일 = 누른 날(한국 날짜), 지난 수명 = 전 교체일(없으면 설치일)부터 센 날 수.
 * 전 교체일에서 7일이 안 됐으면(같은 날 두 항목을 닫음 등) 아무것도 바꾸지 않는다 — 1일 수명이 남으면 B5(지난 수명의 75%)가 헛경고한다.
 * 설치일에서 7일이 안 된 첫 교체는 교체일만 남긴다(설치 때 넣은 배터리의 수명이라 보기 어렵다).
 * @param {object|null} input.entry  대장 한 줄 { powerType, lifecycle, batteryReplacedOn, installedOn, lastBatteryLifeDays } — 없으면 대장 밖 대상
 * @param {string} input.cause       남긴 원인(CLOSE_CAUSES 키 — 사람 점검은 이미 'unknown')
 * @returns {{ batteryReplacedOn: string, lastBatteryLifeDays: number|null } | null}
 */
export function planBatterySwapRecord({ entry, cause, at }) {
  if (cause !== 'battery_replaced' || !entry || entry.powerType !== 'battery' || entry.lifecycle === 'retired') return null;
  const batteryReplacedOn = kstDateKey(at);
  const today = kstDayStartMs(batteryReplacedOn);
  if (today == null) return null;
  const keep = { batteryReplacedOn, lastBatteryLifeDays: entry.lastBatteryLifeDays ?? null };
  const replaced = kstDayStartMs(entry.batteryReplacedOn);
  const start = replaced ?? kstDayStartMs(entry.installedOn);
  if (start == null) return keep;
  const days = Math.round((today - start) / DAY);
  if (days >= BATTERY_SWAP_SAME_WITHIN_DAYS) return { batteryReplacedOn, lastBatteryLifeDays: days };
  return replaced == null && days >= 0 ? keep : null;
}

/**
 * 안심 줄(10.4) — 숙소 하나. 점검이 실제로 돌았는지가 먼저다(멈춤·시작 전은 아침 브리핑과 같은 규칙).
 * @param {object|null} lastRun  { receivedAt, deviceCount, checksTotal, okCount, unmeasurableCount }
 * @returns {{ tone: 'none'|'stopped'|'ok', text: string }}
 */
export function reassuranceLine(lastRun, now) {
  if (timeMs(lastRun?.receivedAt) == null) {
    return { tone: 'none', text: '아직 점검 기록이 없어요 — Pi에 점검 반영을 확인하세요' };
  }
  const watchdog = runDeviceCheck('DM-18', { lastRunReceivedAt: lastRun.receivedAt, now });
  if (watchdog.verdict === VERDICT.ACTION) {
    return { tone: 'stopped', text: `점검이 멈춰 있어요 — 마지막 점검 ${kstDateTime(lastRun.receivedAt)} · Pi 전원·집 인터넷 확인` };
  }
  const sameDay = kstDateKey(lastRun.receivedAt) === kstDateKey(now);
  const when = sameDay ? kstClock(lastRun.receivedAt) : kstDateTime(lastRun.receivedAt);
  const n = key => Math.max(0, Number(lastRun[key]) || 0);
  const parts = [`마지막 점검 ${when}`, `관리 기기 ${n('deviceCount')}개`, `점검 ${n('checksTotal')}건 중 ${n('okCount')} 정상`];
  if (n('unmeasurableCount') > 0) parts.push(`측정 불가 ${n('unmeasurableCount')}`);
  return { tone: 'ok', text: parts.join(' · ') };
}

/**
 * 기록에서 지금 연결 모습을 만든다 — 하루 요약(daily)과 그 뒤의 끊김·복구(change) 중 늦은 것.
 * @returns {{ connection: 'connected'|'disconnected'|'unknown', since: string|null }}
 */
export function connectionFromRecords(daily = null, change = null) {
  const dailyMs = timeMs(daily?.observedAt);
  const changeMs = timeMs(change?.observedAt);
  if (changeMs != null && (dailyMs == null || changeMs >= dailyMs)) {
    if (change.event === 'disconnected') return { connection: 'disconnected', since: change.observedAt };
    if (change.event === 'reconnected') return { connection: 'connected', since: change.observedAt };
  }
  const state = daily?.state;
  if (state === 'unavailable') return { connection: 'disconnected', since: null };
  if (state == null || state === 'unknown') return { connection: 'unknown', since: null };
  return { connection: 'connected', since: null };
}

const itemView = (item, entry, cause) => {
  const name = targetLabel(item.targetRef, entry?.name ?? item.targetName);
  const symptom = `${name} ${item.reason}`;
  return {
    id: item.id, checkId: item.checkId, checkTitle: CHECK_TITLES[item.checkId] ?? item.checkId,
    targetRef: item.targetRef, targetName: name, verdict: item.verdict,
    status: item.status, statusLabel: ITEM_STATUS[item.status] ?? item.status,
    reason: item.reason, todo: item.todo ?? null,
    causeLine: cause ? formatDeviceAlert(symptom, cause) : null,
    openedAt: item.openedAt ?? null, dueAt: item.dueAt ?? null, scheduledFor: item.scheduledFor ?? null,
    deferredUntil: item.deferredUntil ?? null, deferReason: item.deferReason ?? null, actedAt: item.actedAt ?? null,
    closeCause: item.closeCause ?? null, periodic: PERIODIC_CHECK_IDS.includes(item.checkId),
    dateNote: itemDateNote(item),
    actions: Object.keys(ALLOWED_FROM).filter(a => ALLOWED_FROM[a].includes(item.status)),
  };
};

/**
 * 숙소 하나의 화면 값.
 * @param {object} input
 * @param {string} input.propertyId
 * @param {object|null} input.lastRun
 * @param {object[]} input.entries   기기 대장
 * @param {object[]} input.items     진행 중 항목(열림·예정·조치함·보류)
 * @param {object[]} [input.recentClosed]  최근 끝난 항목 { targetRef, closeCause, closedAt, status } — 기기의 "최근 원인"
 * @param {object} [input.daily]     { HA ID: 마지막 하루 요약 { observedAt, state, batteryLevel, batteryStage, disconnects24h } }
 * @param {object} [input.changes]   { HA ID: 마지막 끊김·복구 기록 { observedAt, event } }
 * @param {number|string|Date} now
 */
export function propertyMaintenanceView({ propertyId, lastRun = null, entries = [], items = [], recentClosed = [], daily = {}, changes = {} }, now) {
  const active = (Array.isArray(entries) ? entries : []).filter(e => e && e.lifecycle !== 'retired' && Object.hasOwn(GRADE_ORDER, e.grade));
  const byId = new Map(active.map(e => [e.entityId, e]));

  // 원인 추정에 쓰는 지금 모습 — Pi 가 남긴 기록에서(서버는 HA 를 직접 보지 않는다)
  const states = {};
  const hints = {};
  for (const e of active) {
    const c = connectionFromRecords(daily[e.entityId], changes[e.entityId]);
    states[e.entityId] = { state: c.connection === 'disconnected' ? 'unavailable' : c.connection === 'connected' ? 'on' : 'unknown', last_changed: c.since };
    const level = Number(daily[e.entityId]?.batteryLevel);
    if (daily[e.entityId]?.batteryLevel != null && Number.isFinite(level)) hints[e.entityId] = { batteryLast: level };
  }
  const liveItems = (Array.isArray(items) ? items : []).filter(i => i && LIVE_ITEM_STATUSES.includes(i.status));
  // 서버에는 Pi 가 남긴 기록만 있다 — 떼어짐 신호·벽 스위치 상태는 없다. 그래서 원인은 끊김(DM-01)에만, 기록에 근거가 있을 때만
  // 붙인다. 근거가 없으면("원인 미상") 짐작하지 않고 항목의 할 일을 보인다(사전 점검 알림은 Pi 가 지금 HA 상태로 원인을 붙인다).
  // 워처의 HA 연결 끊김은 아직 할 일(열림·예정)로 남은 DM-17 의 "HA 연결 끊김"만 근거로 쓴다(상태 저장 실패 등은 아니다).
  const watcherDown = liveItems.some(i => i.checkId === 'DM-17' && i.verdict === VERDICT.ACTION && TO_DO_STATUSES.includes(i.status)
    && String(i.reason ?? '').startsWith(WATCHER_HA_DOWN_REASON));
  const findings = estimateDeviceCauses({ entries: active, states, propertyId, haConnected: watcherDown ? false : null, hints });
  const causeOf = item => {
    if (!SCREEN_CAUSE_CHECK_IDS.includes(item.checkId)) return null;
    const found = findings.find(f => f.entityIds.includes(item.targetRef)) ?? null;
    return found && found.causeId !== UNKNOWN_CAUSE_ID ? found : null;
  };

  const list = [...liveItems].sort(compareUrgency).map(i => itemView(i, byId.get(i.targetRef), causeOf(i)));
  const toDo = list.filter(i => TO_DO_STATUSES.includes(i.status));

  const lastCause = new Map();
  for (const c of [...(Array.isArray(recentClosed) ? recentClosed : [])].sort((a, b) => (timeMs(b.closedAt) ?? 0) - (timeMs(a.closedAt) ?? 0))) {
    if (!lastCause.has(c.targetRef) && Object.hasOwn(CLOSE_CAUSES, c.closeCause) && !PERIODIC_CHECK_IDS.includes(c.checkId)) {
      lastCause.set(c.targetRef, { label: CLOSE_CAUSES[c.closeCause], at: c.closedAt });
    }
  }
  const devices = active
    .filter(e => e.grade !== 'HUB')
    .map(e => {
      const d = daily[e.entityId] ?? null;
      const c = connectionFromRecords(d, changes[e.entityId]);
      const level = d?.batteryLevel != null && Number.isFinite(Number(d.batteryLevel)) ? Number(d.batteryLevel) : null;
      const battery = e.batteryEntityId || e.powerType === 'battery' ? { level, stage: d?.batteryStage ?? null, spec: e.batterySpec ?? null } : null;
      const problem = list.find(i => i.targetRef === e.entityId) ?? null;
      return {
        entityId: e.entityId, name: e.name, grade: e.grade, gradeLabel: GRADE_LABELS[e.grade], safety: e.safety === true,
        connection: c.connection, connectionSince: c.since,
        battery: battery ? { ...battery, tone: batteryTone(battery) } : null,
        lastObservedAt: d?.observedAt ?? null,
        problem: problem ? { verdict: problem.verdict, reason: problem.reason, statusLabel: problem.statusLabel } : null,
        recentCause: lastCause.get(e.entityId) ?? null,
      };
    })
    .sort((a, b) => GRADE_ORDER[a.grade] - GRADE_ORDER[b.grade] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return {
    propertyId,
    reassurance: reassuranceLine(lastRun, now),
    counts: {
      action: toDo.filter(i => i.verdict === VERDICT.ACTION).length,
      warn: toDo.filter(i => i.verdict !== VERDICT.ACTION).length,
      acted: list.filter(i => i.status === 'acted').length,
      deferred: list.filter(i => i.status === 'deferred').length,
    },
    items: list,
    devices,
  };
}
