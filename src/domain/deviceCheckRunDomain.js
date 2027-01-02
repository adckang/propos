/**
 * 현장 점검 실행 한 번 — docs/device_maintenance.md 11.3절(겹 2).
 *
 * Pi 워처가 매시 정각(빠른 점검)·매일 07:30(전체 점검)에 HA 에서 읽은 값과 기기 대장을 넣으면,
 * 점검 목록(DM-01~22)의 판정 함수를 그대로 돌려 결과 목록을 만든다. 순수 함수다 — HA·서버에 닿는 일은 server/deviceHealthRunner.js.
 * 서버와 주고받는 내용의 형식 검사(parseDeviceHealthPayload)도 여기 둔다 — Pi 와 서버가 같은 규칙을 쓴다.
 *
 * 대상 이름(targetRef): 기기 점검은 그 기기의 HA ID, 허브 점검은 hub:pi(DM-12·13) · hub:ha(DM-14·16) · hub:watcher(DM-17·18) ·
 * 게이트웨이 HA ID(DM-15), 대장 점검은 registry(DM-19·20), 분기 현장 점검은 property(DM-22).
 * 이 단계에서 돌리지 않는 점검: DM-10(일정 구간이 끝날 때)·DM-11(명령 직후) — 그 계기에 붙이는 일은 뒤 단계(12절).
 */
import {
  DEVICE_CHECKS, VERDICT, normalizeDeviceRegistryEntry, registryEntityIds, runDeviceCheck,
} from './deviceHealthDomain.js';
import {
  dailyBatteryLevelsSinceSwap, kstDayIndex, kstDayKey, medianSlopePerDay, normalizeBatteryStage, recentBatteryLevel, timeMs,
} from './deviceBatteryDomain.js';

export const RUN_KINDS = Object.freeze({ hourly: '매시 빠른 점검', daily: '매일 전체 점검' });
export const HUB_TARGETS = Object.freeze({ pi: 'hub:pi', ha: 'hub:ha', watcher: 'hub:watcher' });
export const REGISTRY_TARGET = 'registry';
export const PROPERTY_TARGET = 'property';

/** 대장 대조(DM-19)에서 빼는 HA 영역 항목 — 기기가 아니라 HA 안의 동작 묶음이다. */
export const DRIFT_IGNORED_DOMAINS = Object.freeze(['scene', 'script', 'automation']);

const DEVICE_GRADES = new Set(['A', 'B', 'C']);
const DAILY_ONLY = new Set(['DM-03', 'DM-04', 'DM-05', 'DM-06', 'DM-07', 'DM-08', 'DM-14', 'DM-16', 'DM-19', 'DM-20', 'DM-21', 'DM-22']);
const DRAIN_WINDOW_DAYS = 14;
const SILENT_STATES = new Set(['unavailable', 'unknown']);
const DAY_MS = 24 * 3_600_000;

/** Pi ↔ 서버 한 실행의 한도. 결과는 기기가 많은 숙소도 담게 넉넉히, 기록은 실행기가 넘는 것을 다음 실행으로 넘긴다. */
export const DEVICE_HEALTH_LIMITS = Object.freeze({ results: 2_000, records: 500, refLength: 200 });

/** 출처 이름이 서버 한도를 넘으면 앞부분 + 짧은 지문으로 줄인다 — 같은 입력이면 같은 이름(재전송해도 한 줄). */
function boundedRef(ref) {
  if (ref.length <= DEVICE_HEALTH_LIMITS.refLength) return ref;
  let hash = 0x811c9dc5; // FNV-1a 32비트
  for (let i = 0; i < ref.length; i += 1) hash = Math.imul(hash ^ ref.charCodeAt(i), 0x01000193) >>> 0;
  const tail = `~${hash.toString(16).padStart(8, '0')}`;
  return ref.slice(0, DEVICE_HEALTH_LIMITS.refLength - tail.length) + tail;
}

const iso = value => {
  const ms = timeMs(value);
  return ms == null ? null : new Date(ms).toISOString();
};
const numericBattery = state => {
  if (typeof state !== 'string' && typeof state !== 'number') return null;
  const value = Number(state);
  return Number.isFinite(value) && value >= 0 && value <= 100 && String(state).trim() !== '' ? value : null;
};

/** HA 영역 항목 중 대장 대조 대상만(scene·script·automation 제외). 못 읽었으면 null 그대로. */
export function driftCandidateEntityIds(areaEntityIds) {
  if (!Array.isArray(areaEntityIds)) return null;
  return areaEntityIds.filter(id => typeof id === 'string' && !DRIFT_IGNORED_DOMAINS.includes(id.split('.')[0]));
}

/** 서버가 준 대장 줄들을 검사해 쓸 수 있는 것만 남긴다. 버린 줄은 errors 로 돌려 로그에 남긴다. */
export function usableRegistry(rows = []) {
  const entries = [];
  const errors = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const { entry, errors: rowErrors } = normalizeDeviceRegistryEntry(row);
    if (entry) entries.push(entry);
    else errors.push({ entityId: row?.entityId ?? null, errors: rowErrors });
  }
  return { entries, errors };
}

/** 대장 기기가 쓰는 HA ID 전부 + 허브 신호 기기 — 매 실행 HA 에서 읽을 목록. */
export function entityIdsToRead(entries = []) {
  return [...new Set(entries.filter(e => e.lifecycle !== 'retired').flatMap(registryEntityIds))].sort();
}

/** 배터리 장기 통계를 읽을 HA ID(숫자 배터리 센서만 통계가 있다 — 단계형은 통계가 없어 현재 값만 쓴다). */
export const batteryEntityIds = (entries = []) => [...new Set(entries
  .filter(e => e.lifecycle !== 'retired' && DEVICE_GRADES.has(e.grade) && e.powerType === 'battery' && e.batteryEntityId)
  .map(e => e.batteryEntityId))].sort();

/** 장치가 끊겼는가 — HA 가 상태를 unavailable 로 준다. */
const isOffline = state => state?.state === 'unavailable';
const reportedMs = state => (state && !SILENT_STATES.has(state.state) ? timeMs(state.last_reported ?? state.last_updated) : null);

/** 기기의 마지막 보고(DM-02·하루 요약) — 본체·배터리·떼어짐·관련 항목 중 가장 늦은 것. Tuya 연기감지기·문 센서처럼 본체는 일이
 *  있을 때만 바뀌고 배터리 값만 정기적으로 오는 기기가 있다(2027-01-02 HA 확인). 관련 항목은 같은 기기의 다른 항목이어야 한다
 *  (습도·2구·전력값 — 다른 기기나 HA 도우미를 넣으면 멈춘 기기를 가린다). 끊김·알 수 없음으로 바뀐 시각은 보고가 아니다. */
function lastDeviceReport(entry, stateOf) {
  const times = registryEntityIds(entry).map(id => reportedMs(stateOf(id))).filter(ms => ms != null);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

/** 배터리 기록 + 지금 값(오늘 하루값이 아직 없을 때만 덧붙인다). */
function batterySamples(history, batteryState, now) {
  const samples = Array.isArray(history) ? history.filter(s => s && s.at != null) : [];
  const current = numericBattery(batteryState?.state);
  const today = kstDayIndex(timeMs(now));
  if (current != null && !samples.some(s => timeMs(s.at) != null && kstDayIndex(timeMs(s.at)) === today)) {
    samples.push({ at: iso(now), value: current });
  }
  return samples;
}

/** 최근 14일 하루값으로 본 지금의 소모 속도(%/일, 양수) — 배터리를 갈았으면 간 날부터. 값이 모자라면 null. */
function currentDrainPerDay(samples, now) {
  const today = kstDayIndex(timeMs(now));
  const points = dailyBatteryLevelsSinceSwap(samples, now).filter(d => d.day > today - DRAIN_WINDOW_DAYS && d.day <= today);
  if (points.length < 5) return null;
  const slope = medianSlopePerDay(points);
  return slope == null ? null : Math.max(0, -slope);
}

/** 다음 필요 시점 — 숙소 예약의 입실·퇴실 중 지금 이후 가장 이른 것. 없으면 null(B3 는 14일로 본다). */
export function nextNeedFromReservations(reservations = [], now = Date.now()) {
  const nowMs = timeMs(now);
  const times = reservations
    .flatMap(r => [r?.checkIn, r?.checkOut])
    .map(timeMs)
    .filter(ms => ms != null && ms > nowMs)
    .sort((a, b) => a - b);
  return times.length ? new Date(times[0]).toISOString() : null;
}

/**
 * 실행 한 번의 결과 목록.
 * @param {object} input
 * @param {'hourly'|'daily'} input.kind
 * @param {number|string|Date} input.now
 * @param {object[]} input.entries          usableRegistry 를 거친 대장(이 숙소)
 * @param {object} input.states             { HA ID: HA 상태 객체 | null } — 못 읽은 기기는 null
 * @param {string[]|null} [input.areaEntityIds]  숙소 HA 영역 항목(DM-19). 못 읽었으면 null
 * @param {object} [input.batteryHistory]   { 배터리 HA ID: [{ at, value }] } HA 장기 통계 하루값. 못 읽은 기기는 빠진다
 * @param {object} [input.disconnectCounts] { HA ID: 24시간 끊김 횟수 | null } (DM-03)
 * @param {object} [input.watcher]          { haConnected, haDisconnectedSince, statePersistenceFailed, pendingGrowingSince } (DM-17)
 * @param {number|null} [input.diskUsedPct] Pi 저장 공간 사용률(DM-13)
 * @param {string|null} [input.nextNeedAt]  다음 필요 시점 — 기기 문제 항목의 기한(dueAt)과 B3 에 쓴다
 * @param {object} [input.maintenanceUntil] { HA ID: 정비 끝 시각 } — 정비 중(1·4·24시간)이면 "제외"
 * @param {object} [input.humanCheckDates]  { 'DM-21': { HA ID: 'YYYY-MM-DD' }, 'DM-22': 'YYYY-MM-DD'|null } 사람이 마지막으로 한 날
 * @returns {{ checkId, targetRef, verdict, reason, todo, dueAt }[]}
 */
export function buildDeviceCheckResults(input) {
  const {
    kind, now, entries = [], states = {}, areaEntityIds = null, batteryHistory = {}, disconnectCounts = {},
    watcher = null, diskUsedPct = null, nextNeedAt = null, maintenanceUntil = {}, humanCheckDates = {},
  } = input ?? {};
  if (!Object.hasOwn(RUN_KINDS, kind)) throw new Error(`알 수 없는 실행 ${kind}`);
  const nowMs = timeMs(now);
  if (nowMs == null) throw new Error('실행 시각이 필요해요');
  const daily = kind === 'daily';
  const results = [];
  const add = (checkId, targetRef, checkInput, dueAt = null) => {
    if (!daily && DAILY_ONLY.has(checkId)) return;
    const r = runDeviceCheck(checkId, { ...checkInput, now: nowMs });
    const problem = r.verdict === VERDICT.WARN || r.verdict === VERDICT.ACTION;
    results.push({ checkId, targetRef, verdict: r.verdict, reason: r.reason, todo: r.todo ?? null, dueAt: problem ? dueAt : null });
  };
  const live = entries.filter(e => e.lifecycle !== 'retired');
  const stateOf = id => (id ? states[id] ?? null : null);

  // ── 기기(A·B·C) ──
  for (const e of live.filter(x => DEVICE_GRADES.has(x.grade))) {
    const excludedUntil = e.lifecycle === 'maintenance' ? nowMs + 1 : maintenanceUntil?.[e.entityId] ?? null;
    const main = stateOf(e.entityId);
    const due = e.grade === 'C' ? null : nextNeedAt;
    add('DM-01', e.entityId, {
      excludedUntil, grade: e.grade, state: main?.state ?? null,
      offlineSince: isOffline(main) ? main.last_changed ?? null : null,
    }, due);
    if (isOffline(main)) {
      results.push({ checkId: 'DM-02', targetRef: e.entityId, verdict: VERDICT.UNMEASURABLE, reason: '연결이 끊겨 있어요 — DM-01이 봐요', todo: null, dueAt: null });
    } else {
      add('DM-02', e.entityId, {
        excludedUntil, expectedIntervalHours: e.expectedReportIntervalHours,
        lastReportedAt: lastDeviceReport(e, stateOf),
      }, due);
    }
    add('DM-03', e.entityId, { excludedUntil, disconnectCount24h: disconnectCounts?.[e.entityId] ?? null });
    if (e.tamperEntityId && (e.grade === 'A' || e.grade === 'B')) {
      const tamper = stateOf(e.tamperEntityId);
      add('DM-09', e.entityId, { excludedUntil, tamper: tamper?.state ?? null }, due);
    }
    if (e.powerType === 'battery' && e.batteryEntityId) {
      const battery = stateOf(e.batteryEntityId);
      const samples = batterySamples(batteryHistory?.[e.batteryEntityId], battery, nowMs);
      const stage = numericBattery(battery?.state) == null ? normalizeBatteryStage(battery?.state) : null;
      add('DM-04', e.entityId, { excludedUntil, samples, stage }, nextNeedAt);
      add('DM-05', e.entityId, {
        excludedUntil, samples, nextNeedAt,
        replacedOn: e.batteryReplacedOn ?? e.installedOn ?? null, lastLifeDays: e.lastBatteryLifeDays ?? null,
      }, nextNeedAt);
      add('DM-06', e.entityId, { excludedUntil, samples }, nextNeedAt);
      add('DM-07', e.entityId, {
        excludedUntil, currentPerDay: currentDrainPerDay(samples, nowMs),
        referencePerDay: e.lastBatteryLifeDays > 0 ? 100 / e.lastBatteryLifeDays : null,
      });
      if (isOffline(main)) {
        if (daily) results.push({ checkId: 'DM-08', targetRef: e.entityId, verdict: VERDICT.UNMEASURABLE, reason: '기기 연결이 끊겨 배터리 값도 오지 않아요 — DM-01이 봐요', todo: null, dueAt: null });
      } else {
        // 배터리 값이 지금 오고 있으면(숫자나 단계) 끊김 아님. 값이 사라졌으면 사라진 때부터 센다(1.2 움직임 센서).
        const valid = numericBattery(battery?.state) != null || normalizeBatteryStage(battery?.state) != null;
        const lastBatteryAt = valid ? nowMs : battery && SILENT_STATES.has(battery.state) ? battery.last_changed ?? null : null;
        add('DM-08', e.entityId, { excludedUntil, lastBatteryAt, expectedIntervalHours: e.expectedReportIntervalHours }, nextNeedAt);
      }
    }
    if (e.safety) add('DM-21', e.entityId, { lastTestedOn: humanCheckDates?.['DM-21']?.[e.entityId] ?? null });
  }

  // ── 허브(집 Pi·HA·워처, 게이트웨이) ──
  const hubRow = signal => live.find(e => e.grade === 'HUB' && e.hubSignal === signal) ?? null;
  const power = stateOf(hubRow('pi_power')?.entityId);
  add('DM-12', HUB_TARGETS.pi, { underVoltageNow: power?.state === 'on' ? true : power?.state === 'off' ? false : null });
  const temperature = Number(stateOf(hubRow('pi_temperature')?.entityId)?.state);
  add('DM-13', HUB_TARGETS.pi, {
    temperatureC: Number.isFinite(temperature) ? temperature : null,
    diskUsedPct: Number.isFinite(diskUsedPct) ? Math.round(diskUsedPct * 10) / 10 : null,
  });
  add('DM-14', HUB_TARGETS.ha, {});
  for (const gateway of live.filter(e => e.grade === 'HUB' && e.hubSignal === 'gateway_problem')) {
    add('DM-15', gateway.entityId, { problem: stateOf(gateway.entityId)?.state ?? null });
  }
  const backupRow = hubRow('ha_backup');
  const backup = stateOf(backupRow?.entityId);
  // unknown 이 하루 넘게 이어질 때만 "성공한 백업 없음" — HA 를 막 다시 켠 직후의 잠깐 unknown 은 측정 불가로 둔다.
  const backupUnknownSince = backup?.state === 'unknown' ? timeMs(backup.last_changed) : null;
  add('DM-16', HUB_TARGETS.ha, {
    lastBackupAt: backup && !SILENT_STATES.has(backup.state) ? backup.state : null,
    neverSucceeded: backupUnknownSince != null && nowMs - backupUnknownSince >= DAY_MS,
  });
  add('DM-17', HUB_TARGETS.watcher, watcher ?? {});

  // ── 대장·사람 점검 ──
  if (daily) {
    add('DM-19', REGISTRY_TARGET, { entries: live, areaEntityIds: driftCandidateEntityIds(areaEntityIds) });
    add('DM-20', REGISTRY_TARGET, { entries: live });
    add('DM-22', PROPERTY_TARGET, { lastCheckedOn: humanCheckDates?.['DM-22'] ?? null });
  }
  return results;
}

/** 점검 대상 기기 수(A·B·C, 폐기 제외) — 안심 줄의 "관리 기기 N개". */
export const managedDeviceCount = (entries = []) => entries.filter(e => e.lifecycle !== 'retired' && DEVICE_GRADES.has(e.grade)).length;

/**
 * 상태가 바뀔 때의 건강 기록 한 줄(11.3) — 끊김·복구, 떼어짐 켜짐·꺼짐, 배터리 값 사라짐·돌아옴·단계 변화만.
 * 숫자 배터리 값의 오르내림은 남기지 않는다(하루 요약이 맡는다). 대장에 없는 기기는 null.
 */
export function describeHealthChange({ propertyId, entries = [], entityId, previous, next }) {
  if (!propertyId || !entityId || !next) return null;
  const entry = entries.find(e => e.lifecycle !== 'retired' && registryEntityIds(e).includes(entityId));
  if (!entry || entry.grade === 'REFERENCE') return null;
  const from = previous?.state ?? null;
  const to = next.state ?? null;
  if (from === to) return null;
  let event = null;
  if (entityId === entry.tamperEntityId) {
    if (to === 'on' || to === 'off') event = to === 'on' ? 'tamper_on' : 'tamper_off';
  } else if (entityId === entry.batteryEntityId) {
    const fromStage = normalizeBatteryStage(from);
    const toStage = normalizeBatteryStage(to);
    const fromValid = numericBattery(from) != null || fromStage != null;
    const toValid = numericBattery(to) != null || toStage != null;
    if (fromValid && !toValid) event = 'battery_lost';
    else if (!fromValid && toValid) event = 'battery_back';
    else if (fromStage && toStage) event = 'battery_stage';
  } else if (entityId === entry.entityId) {
    if (to === 'unavailable' && from !== 'unavailable') event = 'disconnected';
    else if (from === 'unavailable' && to !== 'unavailable') event = 'reconnected';
  }
  if (!event) return null;
  const observedAt = iso(next.last_changed) ?? null;
  if (!observedAt) return null;
  return {
    targetRef: entry.entityId, kind: 'change', observedAt,
    data: { entityId, event, from, to },
    sourceRef: boundedRef(`change:${propertyId}:${entityId}:${observedAt}:${event}`),
  };
}

/** 하루 요약 한 줄(기기마다) — 매일 전체 점검 때 만든다. 같은 날 다시 보내도 sourceRef 가 같아 한 줄만 남는다. */
export function buildDailyRecords({ propertyId, entries = [], states = {}, batteryHistory = {}, disconnectCounts = {}, now }) {
  const nowMs = timeMs(now);
  const dayKey = kstDayKey(kstDayIndex(nowMs));
  return entries
    .filter(e => e.lifecycle !== 'retired' && DEVICE_GRADES.has(e.grade))
    .map(e => {
      const main = states[e.entityId] ?? null;
      const battery = e.batteryEntityId ? states[e.batteryEntityId] ?? null : null;
      const samples = e.batteryEntityId ? batterySamples(batteryHistory?.[e.batteryEntityId], battery, nowMs) : [];
      const data = {
        state: main?.state ?? null,
        lastReportedAt: lastDeviceReport(e, id => states[id] ?? null),
        disconnects24h: Number.isInteger(disconnectCounts?.[e.entityId]) ? disconnectCounts[e.entityId] : null,
      };
      if (e.batteryEntityId) {
        data.batteryLevel = recentBatteryLevel(samples, nowMs);
        data.batteryStage = normalizeBatteryStage(battery?.state);
        data.batteryState = battery?.state ?? null;
      }
      return { targetRef: e.entityId, kind: 'daily', observedAt: iso(nowMs), data, sourceRef: boundedRef(`daily:${propertyId}:${e.entityId}:${dayKey}`) };
    });
}

// ── Pi ↔ 서버 형식 ───────────────────────────────────────────────────────────

const PI_CHECK_IDS = new Set(DEVICE_CHECKS.filter(c => !c.cadence.includes('server')).map(c => c.id)); // 서버가 판정하는 점검(DM-18·23)은 Pi 가 보내지 않는다
const VERDICT_SET = Object.freeze(Object.fromEntries(Object.values(VERDICT).map(v => [v, true])));
const MAX_RESULTS = DEVICE_HEALTH_LIMITS.results;
const MAX_RECORDS = DEVICE_HEALTH_LIMITS.records;
const MAX_TEXT = 300;
const MAX_REF = DEVICE_HEALTH_LIMITS.refLength;
const MAX_DATA_BYTES = 4_000;
const MAX_PAST_MS = 7 * 24 * 3_600_000;
const MAX_FUTURE_MS = 10 * 60_000;
const REF = value => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_REF;
const TEXT = (value, { optional = false } = {}) => (value == null ? optional : typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT);

/**
 * Pi 가 보낸 점검 실행을 검사한다. 시각은 지금 기준 7일 전 ~ 10분 뒤만 받는다(시계가 크게 어긋난 Pi 의 값으로 항목을 바꾸지 않게).
 * @returns {{ ok: true, value } | { ok: false, errors: string[] }}
 */
export function parseDeviceHealthPayload(body, now = Date.now()) {
  const errors = [];
  const nowMs = timeMs(now);
  const inWindow = value => {
    const ms = timeMs(value);
    return ms != null && typeof value === 'string' && ms >= nowMs - MAX_PAST_MS && ms <= nowMs + MAX_FUTURE_MS;
  };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: ['본문이 객체가 아니에요'] };
  const propertyId = typeof body.property_id === 'string' ? body.property_id.trim() : '';
  if (!propertyId || propertyId.length > 60) errors.push('property_id');
  const run = body.run;
  if (!run || typeof run !== 'object') errors.push('run');
  else {
    if (!Object.hasOwn(RUN_KINDS, run.kind)) errors.push('run.kind');
    if (!inWindow(run.started_at)) errors.push('run.started_at');
    if (!REF(run.source_ref)) errors.push('run.source_ref');
    if (!Number.isInteger(run.device_count) || run.device_count < 0 || run.device_count > 10_000) errors.push('run.device_count');
  }
  const results = Array.isArray(body.results) ? body.results : null;
  if (!results || results.length > MAX_RESULTS) errors.push('results');
  const records = body.records == null ? [] : Array.isArray(body.records) ? body.records : null;
  if (!records || records.length > MAX_RECORDS) errors.push('records');
  const seen = new Set();
  (results ?? []).forEach((r, i) => {
    if (!r || !PI_CHECK_IDS.has(r.checkId)) errors.push(`results[${i}].checkId`);
    if (!REF(r?.targetRef)) errors.push(`results[${i}].targetRef`);
    if (!Object.hasOwn(VERDICT_SET, r?.verdict)) errors.push(`results[${i}].verdict`);
    if (!TEXT(r?.reason)) errors.push(`results[${i}].reason`);
    if (!TEXT(r?.todo, { optional: true })) errors.push(`results[${i}].todo`);
    if (r?.dueAt != null && timeMs(r.dueAt) == null) errors.push(`results[${i}].dueAt`);
    const key = `${r?.checkId}|${r?.targetRef}`;
    if (seen.has(key)) errors.push(`results[${i}] 중복`);
    seen.add(key);
  });
  (records ?? []).forEach((r, i) => {
    if (!REF(r?.targetRef)) errors.push(`records[${i}].targetRef`);
    if (r?.kind !== 'change' && r?.kind !== 'daily') errors.push(`records[${i}].kind`);
    if (timeMs(r?.observedAt) == null || typeof r?.observedAt !== 'string') errors.push(`records[${i}].observedAt`);
    if (!REF(r?.sourceRef)) errors.push(`records[${i}].sourceRef`);
    if (!r?.data || typeof r.data !== 'object' || Array.isArray(r.data) || JSON.stringify(r.data).length > MAX_DATA_BYTES) errors.push(`records[${i}].data`);
  });
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      propertyId,
      run: { kind: run.kind, startedAt: iso(run.started_at), sourceRef: run.source_ref.trim(), deviceCount: run.device_count },
      results: results.map(r => ({
        checkId: r.checkId, targetRef: r.targetRef.trim(), verdict: r.verdict, reason: r.reason.trim(),
        todo: r.todo == null ? null : r.todo.trim(), dueAt: r.dueAt == null ? null : iso(r.dueAt),
      })),
      records: records.map(r => ({ targetRef: r.targetRef.trim(), kind: r.kind, observedAt: iso(r.observedAt), data: r.data, sourceRef: r.sourceRef.trim() })),
    },
  };
}
