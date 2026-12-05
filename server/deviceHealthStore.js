/**
 * 기기 유지보수 저장 — docs/device_maintenance.md 10·11·16절 (2단계).
 *
 * - Pi 가 보낸 점검 실행을 한 트랜잭션으로 저장한다: 실행 기록 → 건강 기록 → 정비 항목.
 *   같은 실행이 다시 오면(재전송) 아무것도 바꾸지 않는다. 늦게 도착한 옛 실행은 기록만 남기고 항목을 바꾸지 않는다.
 * - 서버 아침·저녁 정기 작업의 감시의 감시(DM-18): Pi 점검 실행을 마지막으로 받은 시각이 2시간보다 오래됐으면 조치 필요.
 * - Pi 가 점검에 쓸 기기 대장과 사람 점검(DM-21·22)을 마지막으로 한 날을 읽는다.
 * 알림(Slack 등)은 보내지 않는다 — 넘기기는 3단계(12절).
 */
import { runDeviceCheck } from '../src/domain/deviceHealthDomain.js';
import { LIVE_ITEM_STATUSES, countVerdicts, planItemUpdate } from '../src/domain/deviceMaintenanceItemDomain.js';
import { HUB_TARGETS, PROPERTY_TARGET, REGISTRY_TARGET } from '../src/domain/deviceCheckRunDomain.js';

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
 * @returns {{ status: 'stored'|'duplicate', runId?, applied?, items? }}
 */
export async function recordDeviceCheckRun(pool, payload) {
  const { propertyId, run, results, records } = payload;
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
    if (newer.length) return { status: 'stored', runId: stored.id, applied: false, items: { opened: 0, updated: 0, closed: 0 } };
    const items = await applyCheckResults(client, propertyId, results, run.startedAt);
    items.closed += await closeRemovedTargets(client, propertyId, run.startedAt);
    await client.query('UPDATE device_check_runs SET applied=true WHERE id=$1', [stored.id]);
    return { status: 'stored', runId: stored.id, applied: true, items };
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
 * @returns {{ propertyId, verdict, reason, lastRunReceivedAt }[]}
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
      return { propertyId, verdict: check.verdict, reason: check.reason, lastRunReceivedAt, items };
    }).catch(error => ({ propertyId, verdict: 'error', reason: `저장 실패: ${error.message}`, lastRunReceivedAt: null, items: null }));
    outcomes.push(outcome);
  }
  return outcomes;
}
