/**
 * Pi 현장 점검 — docs/device_maintenance.md 11.3절(겹 2), 2단계.
 *
 * 매시 정각에 빠른 점검, 매일 07:30(한국 시각)에 전체 점검을 돌려 서버(/api/events/device-health)로 보낸다.
 * 놓친 칸은 다음 1분 안에 돈다(재시작 뒤에도). 실행 한 번 = 서버에 점검 실행 기록 한 줄 — 서버는 이 기록이 2시간 넘게 안 오면
 * "점검이 멈췄다"(DM-18)로 본다.
 *
 * - 기기 대장은 서버에서 읽고 파일에 남긴다. 서버를 못 읽으면 남긴 대장으로 점검한다.
 * - 판정은 src/domain 의 규칙 함수가 한다. 이 파일은 읽고·보내는 일만 한다.
 * - 보내지 못한 실행은 파일 대기열에 남아 다음 1분마다 다시 보낸다. 서버가 형식 오류(400·422)로 거절한 실행은 버린다.
 * - 넘기기(3단계, 10절): 서버가 돌려준 지금 바로 1회 알림을 HA 앱으로 전한다(notify). 대장과 함께 받은 할 일 항목과
 *   점검 중 본 배터리 값을 남겨, 하루 전·2시간 전 사전 점검에 기기 줄(원인·할 일)을 만든다(precheckLines).
 * - 장치를 제어하지 않는다. HA 는 읽기만 한다(알림 보내기는 워처의 알림 함수가 한다).
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEVICE_HEALTH_LIMITS, batteryEntityIds, buildDailyRecords, buildDeviceCheckResults, describeHealthChange, entityIdsToRead,
  managedDeviceCount, nextNeedFromReservations, usableRegistry,
} from '../src/domain/deviceCheckRunDomain.js';
import { batteryDeclining } from '../src/domain/deviceBatteryDomain.js';
import { precheckDeviceLines } from '../src/domain/deviceHandoffDomain.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const KST_OFFSET_MS = 9 * HOUR;
export const DEVICE_HEALTH_POLICY = Object.freeze({
  tickMs: MIN,
  dailyAtKstMinutes: 7 * 60 + 30,   // 매일 07:30 — 08:00 아침 브리핑이 읽는다
  requestTimeoutMs: 10_000,
  statisticsDays: 45,               // B4 는 최근 37일이 필요하다
  maxOutbox: 48,                    // 보내지 못한 실행은 이틀치까지 — 오래된 것부터 버린다(최신 실행이 상태를 정한다)
  maxPendingChanges: 400,
  maxRecords: DEVICE_HEALTH_LIMITS.records, // 서버가 받는 한 실행의 기록 수와 같다
});

/** 이벤트 수신 주소(/api/events/write)와 같은 서버의 기기 점검 주소. 주소가 없으면 null(보내지 않고 대기열에만 남긴다). */
export function resolveDeviceHealthUrls(eventApiUrl) {
  if (!eventApiUrl) return null;
  try {
    const health = new URL(eventApiUrl);
    health.pathname = '/api/events/device-health';
    const registry = new URL(eventApiUrl);
    registry.pathname = '/api/events/device-registry';
    return { healthUrl: health.toString(), registryUrl: registry.toString() };
  } catch { return null; }
}

/** 한국 시각 칸 — 매시: 'YYYY-MM-DDTHH', 매일: 'YYYY-MM-DD', 그리고 그날 몇 분째인지. */
export function kstSlots(nowMs) {
  const shifted = new Date(nowMs + KST_OFFSET_MS).toISOString();
  return {
    hour: shifted.slice(0, 13),
    day: shifted.slice(0, 10),
    minuteOfDay: Number(shifted.slice(11, 13)) * 60 + Number(shifted.slice(14, 16)),
  };
}

/** 지금 돌릴 실행 — 07:30 이 지났는데 오늘 전체 점검을 안 했으면 daily(빠른 점검 포함), 이번 시간 칸을 안 했으면 hourly. */
export function dueRun(nowMs, { lastHourlySlot = null, lastDailyDay = null } = {}) {
  const slot = kstSlots(nowMs);
  if (slot.minuteOfDay >= DEVICE_HEALTH_POLICY.dailyAtKstMinutes && lastDailyDay !== slot.day) return { kind: 'daily', slot: slot.day, hourSlot: slot.hour };
  if (lastHourlySlot !== slot.hour) return { kind: 'hourly', slot: slot.hour, hourSlot: slot.hour };
  return null;
}

/** 24시간 상태 변화에서 "끊김"으로 들어간 횟수(처음 줄은 시작 시점의 상태라 세지 않는다). 기록이 없으면 null. */
export function countDisconnects(series) {
  if (!Array.isArray(series) || !series.length) return null;
  let count = 0;
  for (let i = 1; i < series.length; i += 1) {
    if (series[i]?.state === 'unavailable' && series[i - 1]?.state !== 'unavailable') count += 1;
  }
  return count;
}

/** HA 장기 통계 결과 → { HA ID: [{ at, value }] } — 하루 칸의 한가운데(KST 정오)를 시각으로 쓴다. */
export function statisticsToSamples(stats = {}) {
  const out = {};
  for (const [id, rows] of Object.entries(stats ?? {})) {
    if (!Array.isArray(rows)) continue;
    out[id] = rows
      .map(r => {
        const start = typeof r?.start === 'number' ? r.start : Date.parse(r?.start);
        return Number.isFinite(start) && Number.isFinite(r?.mean) ? { at: new Date(start + 12 * HOUR).toISOString(), value: r.mean } : null;
      })
      .filter(Boolean);
  }
  return out;
}

async function defaultDiskUsage(dir) {
  const s = await statfs(dir);
  if (!(s.blocks > 0)) return null;
  return ((s.blocks - s.bfree) / s.blocks) * 100;
}

/**
 * @param {object} deps
 * @param {() => string|null} deps.getPropertyId           워처가 맡은 숙소 이름(HA 영역 이름)
 * @param {() => string[]|null} deps.getAreaEntityIds      숙소 HA 영역 항목(아직 못 읽었으면 null)
 * @param {() => object} deps.getWatcherStatus             { haConnected, haDisconnectedSince, statePersistenceFailed, eventDeliveryPending }
 * @param {() => object[]} deps.getReservations            지금·다음 예약 [{ checkIn, checkOut }]
 * @param {() => object} deps.getMaintenanceUntil         { HA ID: 정비 끝 시각 }
 * @param {object} deps.ha                                 { getStates(ids), getHistory(ids, startIso), getStatistics(ids, { startTime }) }
 * @param {(alert: { title, message, notificationId }) => Promise} [deps.notify]  서버가 돌려준 지금 바로 1회 알림을 HA 앱으로
 */
export function createDeviceHealthRunner(deps) {
  const {
    getPropertyId, getAreaEntityIds = () => null, getWatcherStatus = () => null, getReservations = () => [],
    getMaintenanceUntil = () => ({}), ha, fetchImpl = (...args) => fetch(...args), eventApiUrl = null, secret = null,
    dataDir, diskUsage = defaultDiskUsage, clock = () => Date.now(), log = console, notify = null,
  } = deps;
  const urls = resolveDeviceHealthUrls(eventApiUrl);
  const stateFile = join(dataDir, 'device-health-state.json');
  let state = { lastHourlySlot: null, lastDailyDay: null, outbox: [], pendingChanges: [], registry: null, pendingTrack: null, lastRun: null, batteryHints: {} };
  let timer = null;
  let running = false;
  let flushing = false;
  let stopped = true;
  let registryIndex = null; // 상태 변화마다 대장을 다시 검사하지 않게 — 대장을 새로 읽을 때만 만든다

  function indexRegistry() {
    const registry = state.registry;
    if (!registry) { registryIndex = null; return null; }
    if (registryIndex?.source === registry) return registryIndex;
    const { entries } = usableRegistry(registry.entries);
    registryIndex = { source: registry, propertyId: registry.propertyId, entries, ids: new Set(entityIdsToRead(entries)) };
    return registryIndex;
  }

  function load() {
    try {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
      state = { ...state, ...saved, outbox: Array.isArray(saved.outbox) ? saved.outbox : [], pendingChanges: Array.isArray(saved.pendingChanges) ? saved.pendingChanges : [] };
    } catch { /* 처음 시작 */ }
  }
  function persist() {
    try {
      mkdirSync(dataDir, { recursive: true });
      const tmp = `${stateFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(state));
      renameSync(tmp, stateFile);
      return true;
    } catch (err) {
      log.error('[DeviceHealth] 상태 저장 실패:', err.message);
      return false;
    }
  }

  const canSend = () => Boolean(urls && secret);
  const timeout = () => AbortSignal.timeout(DEVICE_HEALTH_POLICY.requestTimeoutMs);

  /** 서버의 기기 대장을 읽는다. 못 읽으면 같은 숙소의 남긴 대장. 둘 다 없으면 null. */
  async function refreshRegistry(propertyId) {
    if (canSend()) {
      try {
        const url = new URL(urls.registryUrl);
        url.searchParams.set('property_id', propertyId);
        const response = await fetchImpl(url.toString(), { headers: { 'x-pi-secret': secret }, signal: timeout() });
        if (response.ok) {
          const body = await response.json();
          if (Array.isArray(body?.entries)) {
            state.registry = {
              propertyId, entries: body.entries, humanCheckDates: body.humanCheckDates ?? {},
              openItems: Array.isArray(body.openItems) ? body.openItems : [], fetchedAt: new Date(clock()).toISOString(),
            };
            persist();
          }
        } else log.warn(`[DeviceHealth] 기기 대장을 못 읽었어요(${response.status}) — 남긴 대장으로 점검해요`);
      } catch (err) { log.warn('[DeviceHealth] 기기 대장을 못 읽었어요 — 남긴 대장으로 점검해요:', err.message); }
    }
    return state.registry?.propertyId === propertyId ? state.registry : null;
  }

  /** DM-17 의 "보낼 기록이 1시간 넘게 늘기만 함" — 실행마다 대기 건수를 비교한다. */
  function trackPending(pending, nowMs) {
    const prev = state.pendingTrack;
    let growingSince = null;
    if (Number.isInteger(pending) && pending > 0 && prev && prev.pending > 0 && pending >= prev.pending) {
      growingSince = prev.growingSince ?? prev.at;
    }
    state.pendingTrack = Number.isInteger(pending) ? { pending, at: new Date(nowMs).toISOString(), growingSince } : null;
    return growingSince;
  }

  async function readStates(ids) {
    try { return await ha.getStates(ids); }
    catch (err) { log.warn('[DeviceHealth] HA 상태를 못 읽었어요:', err.message); return {}; }
  }

  async function readDisconnects(entries, nowMs) {
    const ids = entries.filter(e => ['A', 'B', 'C'].includes(e.grade) && e.lifecycle !== 'retired').map(e => e.entityId);
    try {
      const history = await ha.getHistory(ids, new Date(nowMs - DAY).toISOString());
      return Object.fromEntries(ids.map(id => [id, countDisconnects(history?.[id])]));
    } catch (err) { log.warn('[DeviceHealth] HA 기록을 못 읽었어요:', err.message); return {}; }
  }

  async function readBatteryHistory(entries, nowMs) {
    const ids = batteryEntityIds(entries);
    if (!ids.length) return {};
    try {
      const startTime = new Date(nowMs - DEVICE_HEALTH_POLICY.statisticsDays * DAY).toISOString();
      return statisticsToSamples(await ha.getStatistics(ids, { startTime }));
    } catch (err) { log.warn('[DeviceHealth] HA 배터리 통계를 못 읽었어요:', err.message); return {}; }
  }

  /**
   * 원인 추정(사전 점검 기기 줄)에 쓸 배터리 힌트 — 마지막으로 본 배터리 값(끊기기 전 배터리)과, 매일 점검 때 본 감소 추세.
   * 기기가 끊기면 배터리 값도 끊기므로 값이 있을 때 남겨 둔다.
   */
  function updateBatteryHints(entries, states, batteryHistory, daily, nowMs) {
    const hints = { ...(state.batteryHints ?? {}) };
    const live = new Set();
    for (const e of entries) {
      if (!e.batteryEntityId || e.lifecycle === 'retired') continue;
      live.add(e.entityId);
      const raw = states?.[e.batteryEntityId]?.state;
      const value = Number(raw);
      const hint = { ...(hints[e.entityId] ?? {}) };
      if (raw != null && String(raw).trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 100) {
        hint.batteryLast = value;
        hint.batteryLastAt = new Date(nowMs).toISOString();
      }
      if (daily && Array.isArray(batteryHistory?.[e.batteryEntityId])) {
        hint.batteryDeclining = batteryDeclining({ samples: batteryHistory[e.batteryEntityId], now: nowMs });
      }
      hints[e.entityId] = hint;
    }
    state.batteryHints = Object.fromEntries(Object.entries(hints).filter(([id]) => live.has(id)));
  }

  /** 서버가 돌려준 지금 바로 1회 알림을 HA 앱으로 — 실패해도 보내기는 멈추지 않는다(Slack 은 서버가 이미 보냈다). */
  async function relayAlerts(response) {
    if (typeof notify !== 'function') return;
    let body;
    try { body = await response.json(); } catch { return; }
    for (const alert of Array.isArray(body?.alerts) ? body.alerts : []) {
      if (typeof alert?.title !== 'string' || typeof alert?.message !== 'string') continue;
      try { await notify({ title: alert.title, message: alert.message, notificationId: alert.notificationId ?? null }); }
      catch (err) { log.warn('[DeviceHealth] 기기 알림을 HA 앱으로 보내지 못했어요:', err.message); }
    }
  }

  /** 실행 한 번 — 결과를 대기열에 넣고 보낸다. */
  async function run(kind, slot, hourSlot) {
    const propertyId = getPropertyId();
    if (!propertyId) return null;
    const nowMs = clock();
    const registry = await refreshRegistry(propertyId);
    const { entries, errors } = usableRegistry(registry?.entries ?? []);
    if (errors.length) log.warn(`[DeviceHealth] 대장에서 쓸 수 없는 줄 ${errors.length}개`, JSON.stringify(errors.slice(0, 5)));
    const daily = kind === 'daily';
    const states = await readStates(entityIdsToRead(entries));
    const [batteryHistory, disconnectCounts] = daily
      ? await Promise.all([readBatteryHistory(entries, nowMs), readDisconnects(entries, nowMs)])
      : [{}, {}];
    updateBatteryHints(entries, states, batteryHistory, daily, nowMs);
    const status = getWatcherStatus() ?? {};
    const pendingGrowingSince = trackPending(status.eventDeliveryPending, nowMs);
    let diskUsedPct = null;
    try { diskUsedPct = await diskUsage(dataDir); } catch { diskUsedPct = null; }
    const nextNeedAt = nextNeedFromReservations(getReservations() ?? [], nowMs);
    const results = buildDeviceCheckResults({
      kind, now: nowMs, entries, states, areaEntityIds: daily ? getAreaEntityIds() : null, batteryHistory, disconnectCounts,
      watcher: {
        haConnected: typeof status.haConnected === 'boolean' ? status.haConnected : null,
        haDisconnectedSince: status.haDisconnectedSince ?? null,
        statePersistenceFailed: status.statePersistenceFailed === true,
        pendingGrowingSince,
      },
      diskUsedPct, nextNeedAt, maintenanceUntil: getMaintenanceUntil() ?? {},
      humanCheckDates: registry?.humanCheckDates ?? {},
    });
    // 한 실행은 기록 500줄까지 — 하루 요약은 모두 싣고, 남는 자리에 오래된 변화부터 싣는다. 못 실은 변화는 다음 실행으로 넘긴다.
    let dailyRecords = daily ? buildDailyRecords({ propertyId, entries, states, batteryHistory, disconnectCounts, now: nowMs }) : [];
    if (dailyRecords.length > DEVICE_HEALTH_POLICY.maxRecords) {
      log.warn(`[DeviceHealth] 하루 요약 ${dailyRecords.length}줄 중 ${DEVICE_HEALTH_POLICY.maxRecords}줄만 보내요`);
      dailyRecords = dailyRecords.slice(0, DEVICE_HEALTH_POLICY.maxRecords);
    }
    const changes = state.pendingChanges.splice(0, DEVICE_HEALTH_POLICY.maxRecords - dailyRecords.length);
    const records = [...changes, ...dailyRecords];
    const payload = {
      property_id: propertyId,
      run: { kind, started_at: new Date(nowMs).toISOString(), source_ref: `pi:${propertyId}:${kind}:${slot}`, device_count: managedDeviceCount(entries) },
      results,
      records,
    };
    state.outbox.push(payload);
    if (state.outbox.length > DEVICE_HEALTH_POLICY.maxOutbox) state.outbox.splice(0, state.outbox.length - DEVICE_HEALTH_POLICY.maxOutbox);
    state.lastHourlySlot = hourSlot;
    if (daily) state.lastDailyDay = slot;
    const counts = results.reduce((acc, r) => ({ ...acc, [r.verdict]: (acc[r.verdict] ?? 0) + 1 }), {});
    state.lastRun = { kind, at: payload.run.started_at, checks: results.length, counts, registryEntries: entries.length };
    persist();
    await flush();
    return payload;
  }

  /** 대기열을 순서대로 보낸다. 실패하면 멈추고 다음 1분에 다시. */
  async function flush() {
    if (flushing || !canSend() || !state.outbox.length) return;
    flushing = true;
    try {
      while (state.outbox.length && !stopped) {
        const payload = state.outbox[0];
        let response;
        try {
          response = await fetchImpl(urls.healthUrl, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pi-secret': secret },
            body: JSON.stringify(payload), signal: timeout(),
          });
        } catch (err) { log.warn('[DeviceHealth] 점검 결과를 못 보냈어요 — 다음에 다시:', err.message); return; }
        if (response.status === 400 || response.status === 422) {
          log.error(`[DeviceHealth] 서버가 점검 결과를 거절했어요(${response.status}) — 이 실행은 버려요`, payload.run?.source_ref);
        } else if (!response.ok) {
          log.warn(`[DeviceHealth] 점검 결과를 못 보냈어요(${response.status}) — 다음에 다시`);
          return;
        } else {
          await relayAlerts(response);
        }
        state.outbox.shift();
        persist();
      }
    } finally { flushing = false; }
  }

  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const due = dueRun(clock(), state);
      if (due) await run(due.kind, due.slot, due.hourSlot);
      else await flush();
    } catch (err) {
      log.error('[DeviceHealth] 점검 실행 오류:', err.message);
    } finally { running = false; }
  }

  return {
    start() {
      if (timer) return;
      stopped = false;
      load();
      if (!canSend()) log.warn('[DeviceHealth] 수신 주소·키가 없어 점검 결과를 대기열에만 남겨요');
      // 첫 점검은 1분 뒤 — 워처가 숙소 HA 영역을 먼저 읽게 둔다(대장 대조 DM-19 에 필요)
      timer = setInterval(() => { tick(); }, DEVICE_HEALTH_POLICY.tickMs);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer) { clearInterval(timer); timer = null; }
    },
    tick,
    runNow: (kind = 'hourly') => {
      const slot = kstSlots(clock());
      return run(kind, kind === 'daily' ? slot.day : slot.hour, slot.hour);
    },
    /** HA 상태 변화(state_changed) — 대장 기기의 끊김·복구·떼어짐·배터리 값 변화만 다음 실행에 실어 보낸다. */
    noteStateChange(entityId, previous, next) {
      const propertyId = getPropertyId();
      const index = indexRegistry();
      if (!propertyId || index?.propertyId !== propertyId || !index.ids.has(entityId)) return;
      const record = describeHealthChange({ propertyId, entries: index.entries, entityId, previous, next });
      if (!record) return;
      state.pendingChanges.push(record);
      if (state.pendingChanges.length > DEVICE_HEALTH_POLICY.maxPendingChanges) state.pendingChanges.splice(0, state.pendingChanges.length - DEVICE_HEALTH_POLICY.maxPendingChanges);
      persist();
    },
    /**
     * 사전 점검 직전에 서버의 대장·할 일 항목을 다시 읽는다(4단계) — 매시 받아 둔 목록만 쓰면 그 사이 기기 관리 화면에서
     * 바꾼 상태(예정·조치함·보류)가 최대 1시간 늦게 반영된다. 못 읽으면 남긴 목록을 그대로 쓴다(사전 점검을 막지 않는다).
     */
    async refreshOpenItems() {
      const propertyId = getPropertyId();
      if (!propertyId) return false;
      const before = state.registry?.fetchedAt ?? null;
      await refreshRegistry(propertyId);
      return (state.registry?.fetchedAt ?? null) !== before;
    },
    /**
     * 하루 전·2시간 전 사전 점검에 합류할 기기 줄(10.1). 워처가 가진 지금 HA 상태로 다시 보아 이미 돌아온 끊김·떼어짐은 뺀다.
     * 대장·할 일 항목이 아직 없거나 다른 숙소 것이면 빈 목록. 실패해도 사전 점검을 막지 않는다(빈 목록).
     */
    precheckLines({ states = {}, haConnected = null } = {}) {
      try {
        const propertyId = getPropertyId();
        const index = indexRegistry();
        if (!propertyId || index?.propertyId !== propertyId) return [];
        return precheckDeviceLines({
          items: state.registry?.openItems ?? [], entries: index.entries, states, propertyId, haConnected, hints: state.batteryHints ?? {},
        });
      } catch (err) {
        log.warn('[DeviceHealth] 사전 점검 기기 줄을 만들지 못했어요:', err.message);
        return [];
      }
    },
    snapshot: () => ({
      configured: canSend(),
      lastRun: state.lastRun,
      lastDailyDay: state.lastDailyDay,
      outboxPending: state.outbox.length,
      pendingChanges: state.pendingChanges.length,
      registryEntries: state.registry?.entries?.length ?? 0,
      precheckItems: state.registry?.openItems?.length ?? 0,
      registryFetchedAt: state.registry?.fetchedAt ?? null,
    }),
  };
}
