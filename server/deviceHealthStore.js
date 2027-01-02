/**
 * 기기 유지보수 저장 — docs/device_maintenance.md 10·11·16절 (2단계).
 *
 * - Pi 가 보낸 점검 실행을 한 트랜잭션으로 저장한다: 실행 기록 → 건강 기록 → 정비 항목.
 *   같은 실행이 다시 오면(재전송) 아무것도 바꾸지 않는다. 늦게 도착한 옛 실행은 기록만 남기고 항목을 바꾸지 않는다.
 * - 서버 아침·저녁 정기 작업의 감시의 감시(DM-18): Pi 점검 실행을 마지막으로 받은 시각이 2시간보다 오래됐으면 조치 필요.
 * - Pi 가 점검에 쓸 기기 대장, 사람 점검(DM-21·22)을 마지막으로 한 날, 사전 점검에 합류할 할 일 항목을 읽는다.
 * - 넘기기(3단계, 10절): 지금 바로 1회 알림을 고르고 항목 이력에 "알림"을 남긴다(같은 항목은 한 번). 보내는 일은 부른 쪽이
 *   트랜잭션이 끝난 뒤에 한다(Postgres → Slack, D-014). 아침 브리핑 한 줄에 쓸 값을 읽는다.
 * - 기기 관리 화면(4단계, 10.5 ②): 로그인한 사람 몫의 숙소만 읽고, 운영자가 누른 예정·조치함·보류를 항목에 남긴다.
 *   허브(집 Pi·HA·워처) 항목은 관리자에게만 보인다(D-035, 16절). 기기를 켜고 끄는 일은 없다 — 기록만 바꾼다.
 * - 월간 기기 점검(4단계, 10.5 ③): 한 달(한국 달력)의 정비 항목·점검 실행·입실·퇴실·배터리 기록으로 일곱 지표를 만든다.
 */
import { WATCHDOG_STALE_HOURS, recoveryActor, runDeviceCheck } from '../src/domain/deviceHealthDomain.js';
import { LIVE_ITEM_STATUSES, countVerdicts, planItemUpdate } from '../src/domain/deviceMaintenanceItemDomain.js';
import { HUB_TARGETS, PROPERTY_TARGET, REGISTRY_TARGET } from '../src/domain/deviceCheckRunDomain.js';
import {
  HANDOFF_RULES, NOTIFY_EVENTS, PRECHECK_CHECK_IDS, TO_DO_STATUSES, WATCH_STOP_CHECK_IDS,
  guestWindow, immediateAlertKind, immediateAlertMessage, needsRecoveryNotice,
} from '../src/domain/deviceHandoffDomain.js';
import { planBatterySwapRecord, planOperatorAction, propertyMaintenanceView } from '../src/domain/deviceMaintenanceScreenDomain.js';
import { MONTHLY_RULES, kstMonthRange, monthlyDeviceReport, monthlyReportLines } from '../src/domain/deviceMonthlyReportDomain.js';

const KST_OFFSET_MS = 9 * 3_600_000;
const kstDateKey = value => new Date(new Date(value).getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
const dateOnly = value => (value == null ? null : value instanceof Date ? kstDateKey(value) : String(value).slice(0, 10));
const numberOrNull = value => (value == null ? null : Number(value));

async function transaction(pool, work) {
  if (typeof pool?.connect !== 'function') throw new Error('기기 점검 기록에는 트랜잭션 연결이 필요합니다');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/** 같은 숙소의 정비 항목 갱신을 한 줄로 세운다(Pi 실행과 서버 DM-18 이 겹쳐도 같은 항목을 두 번 열지 않게). */
const lockProperty = (client, propertyId) => client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`device-items:${propertyId}`]);

const registryRow = row => ({
  propertyId: row.property_id,
  entityId: row.entity_id,
  name: row.name,
  role: row.role,
  grade: row.grade,
  safety: row.safety,
  hubSignal: row.hub_signal,
  powerType: row.power_type,
  batterySpec: row.battery_spec,
  batteryEntityId: row.battery_entity_id,
  tamperEntityId: row.tamper_entity_id,
  relatedEntityIds: row.related_entity_ids ?? [],
  connectionPath: row.connection_path,
  powerSwitchEntityId: row.power_switch_entity_id,
  installedOn: dateOnly(row.installed_on),
  batteryReplacedOn: dateOnly(row.battery_replaced_on),
  lastBatteryLifeDays: numberOrNull(row.last_battery_life_days),
  expectedReportIntervalHours: numberOrNull(row.expected_report_interval_hours),
  lifecycle: row.lifecycle,
});

/** 숙소 하나의 기기 대장(폐기 포함 — 폐기 판단은 점검 쪽이 한다). */
export async function listDeviceRegistry(db, propertyId) {
  const { rows } = await db.query(
    `SELECT property_id, entity_id, name, role, grade, safety, hub_signal, power_type, battery_spec, battery_entity_id,
            tamper_entity_id, related_entity_ids, connection_path, power_switch_entity_id,
            to_char(installed_on,'YYYY-MM-DD') AS installed_on, to_char(battery_replaced_on,'YYYY-MM-DD') AS battery_replaced_on,
            last_battery_life_days, expected_report_interval_hours, lifecycle
       FROM device_registry WHERE property_id=$1 ORDER BY entity_id`,
    [propertyId],
  );
  return rows.map(registryRow);
}

/** 사람 점검(DM-21 연기감지기 시험 버튼, DM-22 분기 현장 점검)을 마지막으로 한 날(KST) — 조치함·확인됨 항목의 조치 시각에서. */
export async function lastHumanCheckDates(db, propertyId) {
  const { rows } = await db.query(
    `SELECT check_id, target_ref, MAX(acted_at) AS acted_at
       FROM device_maintenance_items
      WHERE property_id=$1 AND check_id IN ('DM-21','DM-22') AND acted_at IS NOT NULL AND status IN ('acted','confirmed')
      GROUP BY check_id, target_ref`,
    [propertyId],
  );
  const dates = { 'DM-21': {}, 'DM-22': null };
  for (const row of rows) {
    const day = kstDateKey(row.acted_at);
    if (row.check_id === 'DM-21') dates['DM-21'][row.target_ref] = day;
    else if (!dates['DM-22'] || day > dates['DM-22']) dates['DM-22'] = day;
  }
  return dates;
}

const itemFromRow = row => ({
  id: row.id, status: row.status, verdict: row.verdict,
  deferredUntil: row.deferred_until, closedAt: row.closed_at,
});
const itemKey = (targetRef, checkId) => `${targetRef}|${checkId}`;

/** 점검 결과 → 정비 항목. 같은 트랜잭션 안에서 부른다. */
async function applyCheckResults(client, propertyId, results, observedAt) {
  const { rows: liveRows } = await client.query(
    `SELECT id, target_ref, check_id, status, verdict, deferred_until, closed_at
       FROM device_maintenance_items WHERE property_id=$1 AND status = ANY($2::text[]) FOR UPDATE`,
    [propertyId, LIVE_ITEM_STATUSES],
  );
  const live = new Map(liveRows.map(row => [itemKey(row.target_ref, row.check_id), itemFromRow(row)]));
  const counts = { opened: 0, updated: 0, closed: 0 };
  for (const result of results) {
    const current = live.get(itemKey(result.targetRef, result.checkId)) ?? null;
    const problem = result.verdict === 'warn' || result.verdict === 'action';
    let lastClosed = null;
    if (!current && problem) {
      const { rows: [closed] } = await client.query(
        `SELECT id, status, verdict, deferred_until, closed_at FROM device_maintenance_items
          WHERE property_id=$1 AND target_ref=$2 AND check_id=$3 AND closed_at IS NOT NULL
          ORDER BY closed_at DESC LIMIT 1`,
        [propertyId, result.targetRef, result.checkId],
      );
      lastClosed = closed ? itemFromRow(closed) : null;
    }
    const plan = planItemUpdate({ live: current, lastClosed, result, now: observedAt });
    const history = plan.event ? JSON.stringify([plan.event]) : '[]';
    if (plan.op === 'open') {
      await client.query(
        `INSERT INTO device_maintenance_items
           (property_id,target_ref,check_id,status,verdict,reason,todo,opened_at,last_seen_at,due_at,recurrence_of,history)
         VALUES ($1,$2,$3,'open',$4,$5,$6,$7,$7,$8,$9,$10::jsonb)`,
        [propertyId, result.targetRef, result.checkId, plan.patch.verdict, plan.patch.reason, plan.patch.todo,
          plan.patch.openedAt, plan.patch.dueAt, plan.recurrenceOf, history],
      );
      counts.opened += 1;
    } else if (plan.op === 'update') {
      const p = plan.patch;
      const clearsDefer = Object.hasOwn(p, 'deferredUntil');
      await client.query(
        `UPDATE device_maintenance_items
            SET status=$2, verdict=$3, reason=$4, todo=$5, last_seen_at=$6, due_at=$7,
                deferred_until=CASE WHEN $8 THEN NULL ELSE deferred_until END,
                defer_reason=CASE WHEN $8 THEN NULL ELSE defer_reason END,
                history=history || $9::jsonb, updated_at=NOW()
          WHERE id=$1`,
        [current.id, plan.status, p.verdict, p.reason, p.todo, p.lastSeenAt, p.dueAt, clearsDefer, history],
      );
      counts.updated += 1;
    } else if (plan.op === 'close') {
      await client.query(
        `UPDATE device_maintenance_items
            SET status=$2, closed_at=$3, last_seen_at=$3, history=history || $4::jsonb, updated_at=NOW()
          WHERE id=$1`,
        [current.id, plan.status, plan.patch.closedAt, history],
      );
      counts.closed += 1;
    }
  }
  return counts;
}

/**
 * 대장에서 뺀 기기(폐기·삭제)의 진행 중 항목을 닫는다 — Pi 는 대장에 있는 기기만 점검하므로 그 기기의 결과는 다시 오지 않는다.
 * 허브(hub:*)·대장(registry)·숙소(property) 항목은 기기가 아니라 그대로 둔다.
 */
async function closeRemovedTargets(client, propertyId, observedAt) {
  const event = JSON.stringify([{ at: observedAt, event: 'target_removed', reason: '기기를 대장에서 뺐어요' }]);
  const { rowCount } = await client.query(
    `UPDATE device_maintenance_items i
        SET status='auto_recovered', closed_at=$2, history=history || $5::jsonb, updated_at=NOW()
      WHERE i.property_id=$1 AND i.status = ANY($3::text[])
        AND i.target_ref <> ALL($4::text[]) AND i.target_ref NOT LIKE 'hub:%'
        AND NOT EXISTS (SELECT 1 FROM device_registry r
                         WHERE r.property_id=i.property_id AND r.entity_id=i.target_ref AND r.lifecycle <> 'retired')`,
    [propertyId, observedAt, LIVE_ITEM_STATUSES, [REGISTRY_TARGET, PROPERTY_TARGET], event],
  );
  return rowCount ?? 0;
}

const isoOrNull = value => (value == null ? null : new Date(value).toISOString());

/**
 * 지금 바로 1회(10.1) — 이 숙소에서 지금 알릴 항목을 고르고, 그 항목 이력에 "알림"을 남긴다(같은 트랜잭션).
 * 실제 숙소(REAL)만 알린다 — 가상 숙소는 실제 Slack·HA 앱 알림을 보내지 않는다(16절).
 * watchStopOnly: 서버 정기 작업은 감시 멈춤(DM-17·18)만 고른다. 안전 기기 이상은 Pi 실행 수신 경로가 맡는다 —
 *   그 경로만 HA 앱으로도 전하므로, 정기 작업이 먼저 "알림"을 남기면 HA 앱 알림이 빠진다.
 * @returns {object[]} immediateAlertMessage 결과 + release(보내기 실패 때 되돌릴 표시) — 부른 쪽이 커밋 뒤에 보낸다
 */
async function collectImmediateAlerts(client, propertyId, { now, everReceived = true, watchStopOnly = false }) {
  const { rows: [property] } = await client.query(
    'SELECT data_origin FROM property_cleaning_config WHERE property_id=$1', [propertyId]);
  if (property?.data_origin !== 'REAL') return [];
  const { rows } = await client.query(
    `SELECT i.id, i.check_id, i.target_ref, i.verdict, i.status, i.reason, i.todo, i.opened_at, i.history,
            r.name AS target_name, COALESCE(r.safety, false) AS safety
       FROM device_maintenance_items i
       LEFT JOIN device_registry r ON r.property_id=i.property_id AND r.entity_id=i.target_ref
      WHERE i.property_id=$1
        AND ((i.status='open' AND i.verdict='action' AND NOT i.history @> $2::jsonb)
          OR (i.check_id = ANY($3::text[]) AND i.closed_at IS NOT NULL AND i.history @> $2::jsonb AND NOT i.history @> $4::jsonb))
        AND ($5::boolean IS NOT TRUE OR i.check_id = ANY($3::text[]))
      ORDER BY i.opened_at, i.id
      FOR UPDATE OF i`,
    [propertyId, JSON.stringify([{ event: NOTIFY_EVENTS.notified }]), WATCH_STOP_CHECK_IDS,
      JSON.stringify([{ event: NOTIFY_EVENTS.recoveryNotified }]), watchStopOnly],
  );
  if (!rows.length) return [];
  // 한 멈춤에 알림 하나 — 워처 응답(DM-23) 멈춤이 진행 중이거나 돌아온 지 DM-18 기준 시간이 안 됐으면 DM-18 은 알리지 않는다
  let watcherStopRecent = false;
  if (rows.some(row => row.check_id === 'DM-18')) {
    const { rows: recent } = await client.query(
      `SELECT 1 FROM device_maintenance_items
        WHERE property_id=$1 AND check_id='DM-23'
          AND (status = ANY($2::text[]) OR closed_at > $3::timestamptz - make_interval(hours => $4))
        LIMIT 1`,
      [propertyId, LIVE_ITEM_STATUSES, now, WATCHDOG_STALE_HOURS]);
    watcherStopRecent = recent.length > 0;
  }
  let guest;
  if (rows.some(row => row.safety)) {
    const { rows: stays } = await client.query(
      `SELECT check_in, check_out FROM property_reservations
        WHERE property_id=$1 AND status='ACTIVE' AND data_origin='REAL'
          AND check_out > $2::timestamptz AND check_in <= $2::timestamptz + make_interval(hours => $3)`,
      [propertyId, now, HANDOFF_RULES.SAFETY_LOOKAHEAD_HOURS],
    );
    guest = guestWindow(stays.map(r => ({ checkIn: r.check_in, checkOut: r.check_out })), now);
  }
  const markedAt = new Date(now).toISOString();
  const alerts = [];
  for (const row of rows) {
    const item = {
      id: row.id, checkId: row.check_id, targetRef: row.target_ref, verdict: row.verdict, status: row.status,
      reason: row.reason, todo: row.todo, openedAt: isoOrNull(row.opened_at), history: row.history,
    };
    const kind = needsRecoveryNotice(item) ? 'watch_recovered' : immediateAlertKind(item, { safety: row.safety, guest, everReceived, watcherStopRecent });
    if (!kind) continue;
    const event = kind === 'watch_recovered' ? NOTIFY_EVENTS.recoveryNotified : NOTIFY_EVENTS.notified;
    await client.query(
      'UPDATE device_maintenance_items SET history=history || $2::jsonb, updated_at=NOW() WHERE id=$1',
      [row.id, JSON.stringify([{ at: markedAt, event, kind }])],
    );
    alerts.push({ ...immediateAlertMessage(kind, { propertyId, item, targetName: row.target_name, guest }),
      checkId: row.check_id, release: { itemId: row.id, event, at: markedAt } });
  }
  return alerts;
}

/**
 * Slack 보내기가 실패한 알림의 "알림" 표시를 지운다 — 다음 점검(매시 Pi 실행·정기 작업)이 다시 보낸다.
 * 알림이 아예 사라지지 않게 하려는 것이다. 웹훅이 설정돼 있지 않아 보내지 않은 것은 되돌리지 않는다(매번 다시 고르게 되므로).
 * 되돌리지 못해도 알림을 막지 않는다 — 실패를 로그로 남기고 넘어간다.
 */
export async function releaseImmediateAlert(db, alert) {
  const mark = alert?.release;
  if (!mark?.itemId || !mark.event || !mark.at) return false;
  const { rowCount } = await db.query(
    `UPDATE device_maintenance_items
        SET history = COALESCE((SELECT jsonb_agg(e ORDER BY n) FROM jsonb_array_elements(history) WITH ORDINALITY AS t(e, n)
                                 WHERE NOT (e->>'event' = $2 AND e->>'at' = $3)), '[]'::jsonb),
            updated_at = NOW()
      WHERE id = $1`,
    [mark.itemId, mark.event, mark.at],
  );
  return (rowCount ?? 0) > 0;
}

async function insertRun(client, { propertyId, kind, startedAt, deviceCount, sourceRef, results, applied = false }) {
  const c = countVerdicts(results);
  const { rows: [run] } = await client.query(
    `INSERT INTO device_check_runs
       (property_id,kind,started_at,checks_total,ok_count,warn_count,action_count,unmeasurable_count,excluded_count,device_count,applied,source_ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (source_ref) DO NOTHING
     RETURNING id, received_at`,
    [propertyId, kind, startedAt, c.checksTotal, c.ok, c.warn, c.action, c.unmeasurable, c.excluded, deviceCount, applied, sourceRef],
  );
  return run ?? null;
}

/**
 * Pi 점검 실행 저장(parseDeviceHealthPayload 를 거친 값).
 * 실행을 받았다는 것 자체가 감시의 감시(DM-18) 정상이다 — 멈춤 항목이 열려 있으면 받은 시각에 닫는다(다음 정기 작업까지 기다리지 않게).
 * @param {{ now?: Date }} [options]  받은 시각(서버 시계)
 * @returns {{ status: 'stored'|'duplicate', runId?, applied?, items?, alerts? }}  alerts: 커밋 뒤 보낼 지금 바로 1회 알림
 */
export async function recordDeviceCheckRun(pool, payload, { now = new Date() } = {}) {
  const { propertyId, run, results, records } = payload;
  const receivedAt = new Date(now).toISOString();
  return transaction(pool, async client => {
    await lockProperty(client, propertyId);
    const stored = await insertRun(client, { propertyId, ...run, results });
    if (!stored) return { status: 'duplicate' };
    for (const record of records) {
      await client.query(
        `INSERT INTO device_health_records (property_id,target_ref,kind,observed_at,data,source_ref)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (source_ref) DO NOTHING`,
        [propertyId, record.targetRef, record.kind, record.observedAt, JSON.stringify(record.data), record.sourceRef],
      );
    }
    // 이미 반영한 더 새 실행이 있으면(재전송 대기열에 남았던 옛 실행) 항목을 되돌리지 않는다.
    const { rows: newer } = await client.query(
      `SELECT 1 FROM device_check_runs
        WHERE property_id=$1 AND kind IN ('hourly','daily') AND applied AND started_at > $2 LIMIT 1`,
      [propertyId, run.startedAt],
    );
    if (newer.length) return { status: 'stored', runId: stored.id, applied: false, items: { opened: 0, updated: 0, closed: 0 }, alerts: [] };
    const items = await applyCheckResults(client, propertyId, results, run.startedAt);
    items.closed += await closeRemovedTargets(client, propertyId, run.startedAt);
    const received = runDeviceCheck('DM-18', { lastRunReceivedAt: receivedAt, now: receivedAt });
    const watchdog = await applyCheckResults(client, propertyId, [{
      checkId: 'DM-18', targetRef: HUB_TARGETS.watcher, verdict: received.verdict, reason: received.reason, todo: null, dueAt: null,
    }], receivedAt);
    items.closed += watchdog.closed;
    await client.query('UPDATE device_check_runs SET applied=true WHERE id=$1', [stored.id]);
    const alerts = await collectImmediateAlerts(client, propertyId, { now: receivedAt, everReceived: true });
    return { status: 'stored', runId: stored.id, applied: true, items, alerts };
  });
}

/** 점검을 받아야 하는 숙소 — 대장에 관리 기기(A·B·C·허브, 폐기 제외)가 있는 숙소. */
export async function watchedProperties(db) {
  const { rows } = await db.query(
    `SELECT DISTINCT property_id FROM device_registry
      WHERE lifecycle <> 'retired' AND grade IN ('A','B','C','HUB') ORDER BY property_id`,
  );
  return rows.map(row => row.property_id);
}

/**
 * 감시의 감시(DM-18) — 서버 아침·저녁 정기 작업에서 부른다. 숙소마다 판정을 정비 항목에 반영하고 실행 기록을 남긴다.
 * 숙소마다 따로 저장한다 — 한 숙소가 실패해도(verdict 'error') 나머지 숙소는 판정한다.
 * 지금 바로 1회 알림(감시 멈춤 등)은 alerts 로 돌려준다 — 부른 쪽이 커밋 뒤에 보낸다. Pi 반영 전(기록이 한 번도 없음)은 알리지 않는다.
 * @returns {{ propertyId, verdict, reason, lastRunReceivedAt, items, alerts }[]}
 */
export async function runDeviceWatchdog(pool, { now = new Date() } = {}) {
  const nowIso = new Date(now).toISOString();
  const outcomes = [];
  for (const propertyId of await watchedProperties(pool)) {
    const outcome = await transaction(pool, async client => {
      await lockProperty(client, propertyId);
      const { rows: [last] } = await client.query(
        `SELECT MAX(received_at) AS received_at FROM device_check_runs
          WHERE property_id=$1 AND kind IN ('hourly','daily')`,
        [propertyId],
      );
      const lastRunReceivedAt = last?.received_at ? new Date(last.received_at).toISOString() : null;
      const check = runDeviceCheck('DM-18', { lastRunReceivedAt, now: nowIso });
      const result = { checkId: 'DM-18', targetRef: HUB_TARGETS.watcher, verdict: check.verdict, reason: check.reason, todo: check.todo ?? null, dueAt: null };
      const stored = await insertRun(client, {
        propertyId, kind: 'server', startedAt: nowIso, deviceCount: 0,
        sourceRef: `server:DM-18:${propertyId}:${nowIso}`, results: [result], applied: true,
      });
      const items = stored ? await applyCheckResults(client, propertyId, [result], nowIso) : { opened: 0, updated: 0, closed: 0 };
      const alerts = stored
        ? await collectImmediateAlerts(client, propertyId, { now: nowIso, everReceived: lastRunReceivedAt != null, watchStopOnly: true })
        : [];
      return { propertyId, verdict: check.verdict, reason: check.reason, lastRunReceivedAt, items, alerts };
    }).catch(error => ({ propertyId, verdict: 'error', reason: `저장 실패: ${error.message}`, lastRunReceivedAt: null, items: null, alerts: [] }));
    outcomes.push(outcome);
  }
  return outcomes;
}

/**
 * 워처 응답(DM-23, 2026-12-29 DM-Q3) — 서버가 워처에 직접 물은 결과를 숙소의 정비 항목에 반영한다.
 * 아침·밤 정기 작업과 Cloudflare 터널 알림 때 부른다(server/watcherLiveness.js). Pi 점검 기록이 없어도(Pi 반영 전) 판정한다.
 * 멈추면 감시 멈춤 지금 바로 1회, 돌아오면 "다시 정상" 한 번(같은 항목은 한 번 — 항목 이력의 알림 표시).
 * 함께 고르는 DM-18 은 Pi 점검 기록을 받은 적이 있을 때만 알린다(반영 전엔 시작 전이다 — immediateAlertKind). DM-23 이 열려 있거나
 * 돌아온 지 2시간이 안 됐으면 DM-18 은 따로 알리지 않는다(한 멈춤에 알림 하나 — Pi 가 점검 기록을 다시 보낼 때까지 기다린다).
 * @param {{ propertyId: string, response: string, explainRecovery?: (stoppedSince: string) => string|null }} input
 *   explainRecovery: 멈춤 항목이 이번에 닫히면 왜 멈췄는지 한 문장(Pi 가 다시 켜진 시각으로 가른다) — 닫힌 항목 이력에 남긴다
 * @returns {{ propertyId, verdict, reason, stoppedSince: string|null, recovery: {stoppedSince, cause}|null, alerts }}
 *   stoppedSince: 지금 열린 멈춤 항목을 연 시각(서버가 처음 확인한 때) · recovery: 이번에 닫힌 멈춤
 */
export async function recordWatcherResponse(pool, { propertyId, response, home = null, explainRecovery = null }, { now = new Date() } = {}) {
  const nowIso = new Date(now).toISOString();
  return transaction(pool, async client => {
    await lockProperty(client, propertyId);
    const liveStop = async () => {
      const { rows: [row] } = await client.query(
        `SELECT id, opened_at FROM device_maintenance_items
          WHERE property_id=$1 AND target_ref=$2 AND check_id='DM-23' AND status = ANY($3::text[])
          ORDER BY opened_at DESC LIMIT 1`,
        [propertyId, HUB_TARGETS.watcher, LIVE_ITEM_STATUSES],
      );
      return row ? { id: row.id, openedAt: isoOrNull(row.opened_at) } : null;
    };
    const before = await liveStop();
    const check = runDeviceCheck('DM-23', { watcherResponse: response, home, now: nowIso }); // home: 집 안 신호(DM-Q5) — 끊긴 곳을 더 가른다
    const result = { checkId: 'DM-23', targetRef: HUB_TARGETS.watcher, verdict: check.verdict, reason: check.reason, todo: check.todo ?? null, dueAt: null };
    const stored = await insertRun(client, {
      propertyId, kind: 'server', startedAt: nowIso, deviceCount: 0,
      sourceRef: `server:DM-23:${propertyId}:${nowIso}`, results: [result], applied: true,
    });
    if (!stored) return { propertyId, verdict: check.verdict, reason: check.reason, stoppedSince: before?.openedAt ?? null, recovery: null, alerts: [] };
    await applyCheckResults(client, propertyId, [result], nowIso);
    const after = await liveStop();
    let recovery = null;
    if (before && !after) {
      const cause = typeof explainRecovery === 'function' ? explainRecovery(before.openedAt) ?? null : null;
      // 누가 고쳤나(13절 14번 ⑥) — 집 안 신호의 HA 재시작·"PROPOS 점검 중" 시각으로. 시도 이력은 모두, 최종 조치자는 마지막 것
      const { actor, attempts } = recoveryActor({ openedAt: before.openedAt, home });
      recovery = { stoppedSince: before.openedAt, cause, actor };
      const events = [
        ...(cause ? [{ at: nowIso, event: 'recovery_cause', reason: cause }] : []), // 왜 멈췄는지 — 멈춘 구간을 돌아볼 때 쓴다(DM-Q2)
        { at: nowIso, event: 'recovery_actor', actor, attempts, check: 'DM-23 워처 응답(바깥 길·워처·HA 연결)' },
      ];
      await client.query(
        'UPDATE device_maintenance_items SET history=history || $2::jsonb, updated_at=NOW() WHERE id=$1',
        [before.id, JSON.stringify(events)],
      );
    }
    const { rows: [run] } = await client.query(
      `SELECT 1 AS any FROM device_check_runs WHERE property_id=$1 AND kind IN ('hourly','daily') LIMIT 1`, [propertyId]);
    const alerts = await collectImmediateAlerts(client, propertyId, { now: nowIso, everReceived: Boolean(run), watchStopOnly: true });
    return { propertyId, verdict: check.verdict, reason: check.reason, stoppedSince: after?.openedAt ?? null, recovery, alerts };
  });
}

/**
 * 사전 점검에 합류할 할 일 항목(10.1) — A급 기기(폐기 제외)의 열림·예정 항목 중 사전 점검 길이 있는 점검. Pi 가 대장과 함께 읽는다.
 */
export async function listPrecheckItems(db, propertyId) {
  const { rows } = await db.query(
    `SELECT i.check_id, i.target_ref, i.verdict, i.status, i.reason, i.todo, i.due_at, i.opened_at
       FROM device_maintenance_items i
       JOIN device_registry r ON r.property_id=i.property_id AND r.entity_id=i.target_ref
      WHERE i.property_id=$1 AND i.status = ANY($2::text[]) AND r.grade='A' AND r.lifecycle <> 'retired'
        AND i.check_id = ANY($3::text[])
      ORDER BY i.opened_at, i.target_ref, i.check_id`,
    [propertyId, TO_DO_STATUSES, PRECHECK_CHECK_IDS],
  );
  return rows.map(row => ({
    checkId: row.check_id, targetRef: row.target_ref, verdict: row.verdict, status: row.status,
    reason: row.reason, todo: row.todo, dueAt: isoOrNull(row.due_at), openedAt: isoOrNull(row.opened_at),
  }));
}

/**
 * 아침 브리핑 한 줄에 쓸 값(10.5 ①) — 점검받는 실제 숙소마다 Pi 의 마지막 점검 실행과 할 일 항목. 읽기만 한다.
 * @returns {{ propertyId, lastRun: { receivedAt, deviceCount, unmeasurableCount } | null, items: object[] }[]}
 */
export async function deviceBriefingInputs(db) {
  const { rows: properties } = await db.query(
    `SELECT DISTINCT r.property_id FROM device_registry r
       JOIN property_cleaning_config c ON c.property_id=r.property_id AND c.data_origin='REAL'
      WHERE r.lifecycle <> 'retired' AND r.grade IN ('A','B','C','HUB') ORDER BY r.property_id`,
  );
  const out = [];
  for (const { property_id: propertyId } of properties) {
    const [{ rows: [run] }, { rows: items }] = await Promise.all([
      db.query(
        `SELECT received_at, device_count, unmeasurable_count FROM device_check_runs
          WHERE property_id=$1 AND kind IN ('hourly','daily') ORDER BY received_at DESC LIMIT 1`,
        [propertyId],
      ),
      db.query(
        `SELECT i.check_id, i.target_ref, r.name AS target_name, i.verdict, i.status, i.reason, i.opened_at, i.due_at
           FROM device_maintenance_items i
           LEFT JOIN device_registry r ON r.property_id=i.property_id AND r.entity_id=i.target_ref
          WHERE i.property_id=$1 AND i.status = ANY($2::text[])`,
        [propertyId, TO_DO_STATUSES],
      ),
    ]);
    out.push({
      propertyId,
      lastRun: run ? { receivedAt: isoOrNull(run.received_at), deviceCount: Number(run.device_count), unmeasurableCount: Number(run.unmeasurable_count) } : null,
      items: items.map(row => ({
        checkId: row.check_id, targetRef: row.target_ref, targetName: row.target_name, verdict: row.verdict, status: row.status,
        reason: row.reason, openedAt: isoOrNull(row.opened_at), dueAt: isoOrNull(row.due_at),
      })),
    });
  }
  return out;
}

// ── 기기 관리 화면(4단계, 10.5 ②) ──────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 운영자에게 보이지 않는 대상 — 허브(집 Pi·HA·워처)와 대장의 허브 기기. 관리자 전용(D-035). */
const HUB_ONLY_SQL = `(i.target_ref LIKE 'hub:%' OR COALESCE(r.grade,'') = 'HUB')`;
const RECENT_CLOSED_DAYS = 30;
// 기기 목록의 지금 모습은 최근 기록에서만 본다 — 쌓인 기록 전체를 매번 훑지 않게. 이보다 오래된 하루 요약뿐이면 "모름"으로 보인다
// (그동안 점검이 멈췄다는 뜻이고, 안심 줄이 "점검이 멈춰 있어요"를 먼저 보인다).
const SCREEN_DAILY_DAYS = 14;
const SCREEN_CHANGE_DAYS = 30;

const itemRow = row => ({
  id: row.id, checkId: row.check_id, targetRef: row.target_ref, targetName: row.target_name ?? null,
  verdict: row.verdict, status: row.status, reason: row.reason, todo: row.todo,
  openedAt: isoOrNull(row.opened_at), dueAt: isoOrNull(row.due_at), scheduledFor: isoOrNull(row.scheduled_for),
  deferredUntil: isoOrNull(row.deferred_until), deferReason: row.defer_reason ?? null,
  actedAt: isoOrNull(row.acted_at), closeCause: row.close_cause ?? null, closedAt: isoOrNull(row.closed_at),
});

/**
 * 범위(scope) 안의, 대장에 관리 기기가 있는 숙소 id 들. 운영자에게 숙소가 없으면 빈 목록(묻지 않는다).
 * 운영자에게는 허브가 안 보이므로 허브만 있는 숙소는 빼고 A·B·C 기기가 있는 숙소만.
 */
async function managedPropertyIds(db, scope) {
  if (!scope) return [];
  const ids = scope.all ? null : scope.propertyIds;
  if (ids && !ids.length) return [];
  const grades = scope.all ? ['A', 'B', 'C', 'HUB'] : ['A', 'B', 'C'];
  const { rows } = await db.query(
    `SELECT DISTINCT property_id FROM device_registry
      WHERE lifecycle <> 'retired' AND grade = ANY($2::text[]) AND ($1::text[] IS NULL OR property_id = ANY($1::text[]))
      ORDER BY property_id`,
    [ids, grades],
  );
  return rows.map(row => row.property_id);
}

/**
 * 기기 관리 화면 값 — 범위(scope) 안의, 대장에 관리 기기가 있는 숙소마다 propertyMaintenanceView.
 * @param {object} scope  requireScope 결과 { all, propertyIds }
 */
export async function deviceMaintenanceOverview(db, scope, { now = new Date() } = {}) {
  const properties = await managedPropertyIds(db, scope);
  const hubFilter = scope?.all ? '' : `AND NOT ${HUB_ONLY_SQL}`;
  const out = [];
  for (const propertyId of properties) {
    const [{ rows: [run] }, entries, { rows: items }, { rows: closed }, { rows: daily }, { rows: changes }] = await Promise.all([
      db.query(
        `SELECT received_at, device_count, checks_total, ok_count, unmeasurable_count FROM device_check_runs
          WHERE property_id=$1 AND kind IN ('hourly','daily') ORDER BY received_at DESC LIMIT 1`,
        [propertyId],
      ),
      listDeviceRegistry(db, propertyId),
      db.query(
        `SELECT i.*, r.name AS target_name FROM device_maintenance_items i
           LEFT JOIN device_registry r ON r.property_id=i.property_id AND r.entity_id=i.target_ref
          WHERE i.property_id=$1 AND i.status = ANY($2::text[]) ${hubFilter}`,
        [propertyId, LIVE_ITEM_STATUSES],
      ),
      db.query(
        `SELECT i.check_id, i.target_ref, i.close_cause, i.closed_at, i.status FROM device_maintenance_items i
           LEFT JOIN device_registry r ON r.property_id=i.property_id AND r.entity_id=i.target_ref
          WHERE i.property_id=$1 AND i.closed_at IS NOT NULL AND i.closed_at > $2::timestamptz - make_interval(days => $3) ${hubFilter}`,
        [propertyId, new Date(now).toISOString(), RECENT_CLOSED_DAYS],
      ),
      db.query(
        `SELECT DISTINCT ON (target_ref) target_ref, observed_at, data FROM device_health_records
          WHERE property_id=$1 AND kind='daily' AND observed_at > $2::timestamptz - make_interval(days => $3)
          ORDER BY target_ref, observed_at DESC`,
        [propertyId, new Date(now).toISOString(), SCREEN_DAILY_DAYS],
      ),
      db.query(
        `SELECT DISTINCT ON (target_ref) target_ref, observed_at, data->>'event' AS event FROM device_health_records
          WHERE property_id=$1 AND kind='change' AND data->>'event' IN ('disconnected','reconnected')
            AND observed_at > $2::timestamptz - make_interval(days => $3)
          ORDER BY target_ref, observed_at DESC`,
        [propertyId, new Date(now).toISOString(), SCREEN_CHANGE_DAYS],
      ),
    ]);
    const visibleEntries = scope.all ? entries : entries.filter(e => e.grade !== 'HUB');
    out.push(propertyMaintenanceView({
      propertyId,
      lastRun: run ? {
        receivedAt: isoOrNull(run.received_at), deviceCount: Number(run.device_count), checksTotal: Number(run.checks_total),
        okCount: Number(run.ok_count), unmeasurableCount: Number(run.unmeasurable_count),
      } : null,
      entries: visibleEntries,
      items: items.map(itemRow),
      recentClosed: closed.map(row => ({ checkId: row.check_id, targetRef: row.target_ref, closeCause: row.close_cause, closedAt: isoOrNull(row.closed_at), status: row.status })),
      daily: Object.fromEntries(daily.map(row => [row.target_ref, {
        observedAt: isoOrNull(row.observed_at), state: row.data?.state ?? null, batteryLevel: row.data?.batteryLevel ?? null,
        batteryStage: row.data?.batteryStage ?? null, disconnects24h: row.data?.disconnects24h ?? null,
      }])),
      changes: Object.fromEntries(changes.map(row => [row.target_ref, { observedAt: isoOrNull(row.observed_at), event: row.event }])),
    }, now));
  }
  return out;
}

const PATCH_COLUMNS = Object.freeze({
  status: 'status', scheduledFor: 'scheduled_for', deferredUntil: 'deferred_until', deferReason: 'defer_reason',
  actedAt: 'acted_at', closeCause: 'close_cause', note: 'note',
});
const ACTION_ERROR_STATUS = Object.freeze({ UNKNOWN_ACTION: 400, INVALID_INPUT: 400, NOT_FOUND: 404, ITEM_CLOSED: 409, NOT_ALLOWED: 409 });

/**
 * 운영자가 누른 예정·조치함·보류를 항목 하나에 남긴다. 범위 밖 숙소·허브 항목(운영자)은 없는 것처럼 404.
 * Pi 점검 반영과 겹치지 않게 같은 숙소 잠금을 잡는다.
 * "조치함 · 배터리 교체"면 같은 트랜잭션에서 기기 대장의 교체일·지난 수명도 고치고 항목 이력에 남긴 값을 적는다(DM-Q9 ②).
 * @returns {{ status: number, body: object }}
 */
export async function applyOperatorAction(pool, { itemId, action, input = {}, scope, now = new Date() }) {
  if (!scope) return { status: 401, body: { error: '로그인이 필요해요' } };
  if (typeof itemId !== 'string' || !UUID_RE.test(itemId)) return { status: 404, body: { error: '항목을 찾지 못했어요' } };
  return transaction(pool, async client => {
    const { rows: [found] } = await client.query('SELECT property_id FROM device_maintenance_items WHERE id=$1', [itemId]);
    const visible = id => scope.all === true || (Array.isArray(scope.propertyIds) && scope.propertyIds.includes(id));
    if (!found || !visible(found.property_id)) return { status: 404, body: { error: '항목을 찾지 못했어요' } };
    await lockProperty(client, found.property_id);
    const { rows: [row] } = await client.query(
      `SELECT i.*, r.name AS target_name, r.grade AS target_grade, r.entity_id AS target_entity_id, r.power_type AS target_power_type,
              r.lifecycle AS target_lifecycle, to_char(r.battery_replaced_on,'YYYY-MM-DD') AS target_battery_replaced_on,
              to_char(r.installed_on,'YYYY-MM-DD') AS target_installed_on, r.last_battery_life_days AS target_last_battery_life_days
         FROM device_maintenance_items i
         LEFT JOIN device_registry r ON r.property_id=i.property_id AND r.entity_id=i.target_ref
        WHERE i.id=$1 FOR UPDATE OF i`,
      [itemId],
    );
    const hubOnly = row && (String(row.target_ref).startsWith('hub:') || row.target_grade === 'HUB');
    if (!row || (hubOnly && scope.all !== true)) return { status: 404, body: { error: '항목을 찾지 못했어요' } };
    const plan = planOperatorAction({
      item: { status: row.status, checkId: row.check_id }, action, input, now, actor: scope.all === true ? 'admin' : 'operator',
    });
    if (!plan.ok) return { status: ACTION_ERROR_STATUS[plan.code] ?? 400, body: { error: plan.message, code: plan.code } };
    const swap = plan.status === 'acted' ? planBatterySwapRecord({
      entry: row.target_entity_id == null ? null : {
        powerType: row.target_power_type, lifecycle: row.target_lifecycle, batteryReplacedOn: row.target_battery_replaced_on,
        installedOn: row.target_installed_on, lastBatteryLifeDays: numberOrNull(row.target_last_battery_life_days),
      },
      cause: plan.patch.closeCause, at: now,
    }) : null;
    if (swap) {
      await client.query(
        `UPDATE device_registry SET battery_replaced_on=$3::date, last_battery_life_days=$4, updated_at=NOW()
          WHERE property_id=$1 AND entity_id=$2`,
        [found.property_id, row.target_entity_id, swap.batteryReplacedOn, swap.lastBatteryLifeDays],
      );
    }
    const event = swap ? { ...plan.event, registry: swap } : plan.event;
    const sets = [];
    const values = [itemId];
    for (const [key, value] of Object.entries(plan.patch)) {
      const column = PATCH_COLUMNS[key];
      if (!column) throw new Error(`바꿀 수 없는 칸 ${key}`);
      values.push(value);
      sets.push(`${column}=$${values.length}`);
    }
    values.push(JSON.stringify([event]));
    const { rows: [updated] } = await client.query(
      `UPDATE device_maintenance_items SET ${sets.join(', ')}, history=history || $${values.length}::jsonb, updated_at=NOW()
        WHERE id=$1 RETURNING *`,
      values,
    );
    return { status: 200, body: { item: itemRow({ ...updated, target_name: row.target_name }) } };
  });
}


/**
 * 월간 기기 점검(10.5 ③) — 범위 안 숙소마다 한 달(한국 달력) 일곱 지표와 문장.
 * 운영자에게는 허브 항목·허브 기기를 빼고 계산한다(기기 관리 화면과 같은 범위).
 * @param {string} month 'YYYY-MM'
 */
export async function deviceMonthlyReports(db, scope, { month, now = new Date() } = {}) {
  const range = kstMonthRange(month);
  if (!range) throw new Error(`달 형식이 틀려요: ${month}`);
  const properties = await managedPropertyIds(db, scope);
  const hubFilter = scope?.all ? '' : `AND NOT ${HUB_ONLY_SQL}`;
  const start = new Date(range.start).toISOString();
  const end = new Date(range.end).toISOString();
  const reference = new Date(Math.min(range.end, new Date(now).getTime())).toISOString();
  const out = [];
  for (const propertyId of properties) {
    const [entries, { rows: items }, { rows: runs }, { rows: [first] }, { rows: stays }, { rows: battery }] = await Promise.all([
      listDeviceRegistry(db, propertyId),
      db.query(
        `SELECT i.id, i.check_id, i.target_ref, i.status, i.opened_at, i.closed_at, i.acted_at, i.close_cause, i.recurrence_of,
                CASE WHEN i.history @> '[{"event":"recovery_actor","actor":"ha"}]'::jsonb THEN 'ha'
                     WHEN i.history @> '[{"event":"recovery_actor","actor":"person"}]'::jsonb THEN 'person' END AS recovered_by
           FROM device_maintenance_items i
           LEFT JOIN device_registry r ON r.property_id=i.property_id AND r.entity_id=i.target_ref
          WHERE i.property_id=$1 AND i.opened_at < $3::timestamptz
            AND (i.closed_at IS NULL OR i.closed_at >= $2::timestamptz - make_interval(days => $4)) ${hubFilter}`,
        [propertyId, start, end, MONTHLY_RULES.EARLY_LOOKBACK_DAYS],
      ),
      db.query(
        `SELECT started_at, checks_total, unmeasurable_count, excluded_count FROM device_check_runs
          WHERE property_id=$1 AND kind IN ('hourly','daily')
            AND started_at >= $2::timestamptz - make_interval(hours => $4) AND started_at < $3::timestamptz`,
        [propertyId, start, end, MONTHLY_RULES.RUN_FRESH_HOURS],
      ),
      db.query(`SELECT MIN(started_at) AS first_at FROM device_check_runs WHERE property_id=$1 AND kind IN ('hourly','daily')`, [propertyId]),
      db.query(
        `SELECT check_in, check_out FROM property_reservations
          WHERE property_id=$1 AND status='ACTIVE' AND data_origin='REAL'
            AND ((check_in >= $2::timestamptz AND check_in < $3::timestamptz) OR (check_out >= $2::timestamptz AND check_out < $3::timestamptz))`,
        [propertyId, start, end],
      ),
      db.query(
        `SELECT target_ref, observed_at, data->>'batteryLevel' AS level FROM device_health_records
          WHERE property_id=$1 AND kind='daily' AND data ? 'batteryLevel'
            AND observed_at > $2::timestamptz - interval '15 days' AND observed_at <= $2::timestamptz`,
        [propertyId, reference],
      ),
    ]);
    const batterySamples = {};
    for (const row of battery) {
      const value = Number(row.level);
      if (row.level == null || !Number.isFinite(value)) continue;
      (batterySamples[row.target_ref] ??= []).push({ at: isoOrNull(row.observed_at), value });
    }
    const report = monthlyDeviceReport({
      month,
      entries: scope.all ? entries : entries.filter(e => e.grade !== 'HUB'),
      items: items.map(row => ({
        id: row.id, checkId: row.check_id, targetRef: row.target_ref, status: row.status, openedAt: isoOrNull(row.opened_at),
        closedAt: isoOrNull(row.closed_at), actedAt: isoOrNull(row.acted_at), closeCause: row.close_cause ?? null, recurrenceOf: row.recurrence_of ?? null, recoveredBy: row.recovered_by ?? null,
      })),
      runs: runs.map(row => ({
        startedAt: isoOrNull(row.started_at), checksTotal: Number(row.checks_total),
        unmeasurableCount: Number(row.unmeasurable_count), excludedCount: Number(row.excluded_count),
      })),
      firstRunAt: isoOrNull(first?.first_at),
      needTimes: stays.flatMap(row => [isoOrNull(row.check_in), isoOrNull(row.check_out)]).filter(Boolean),
      batterySamples,
    }, now);
    out.push({ propertyId, report, lines: monthlyReportLines(report) });
  }
  return out;
}
