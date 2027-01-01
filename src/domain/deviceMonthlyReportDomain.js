/**
 * 월간 기기 점검 — docs/device_maintenance.md 10.5 ③(4단계).
 *
 * 숙소 하나·한 달(한국 달력)의 정비 기록으로 일곱 지표를 만든다. 같은 입력이면 같은 결과다(LLM 없음).
 *   미리 잡은 비율   고장(끊김, DM-01) 가운데 그 전 30일 안에 같은 기기가 정비 목록에 올라 있던 것의 비율
 *   조치까지 걸린 시간  열림 → 확인됨, 등급별 중앙값
 *   원인별 건수      확인됨으로 닫힌 항목의 원인(사람 점검 제외) + 화면에서 조치하지 않았는데 돌아온 것 — 누가 고쳤나로 셋(HA가 재시작·사람이 조치·조치자 미상, 13절 14번 ⑥)
 *   재발 기기        그 달에 30일 안 재발로 이어진 항목의 기기(정비 항목의 recurrence_of) — 같은 증상끼리 센 횟수
 *   배터리 달력      그 달의 교체 기록 + 다음 달 끝까지 교체가 필요해 보이는 기기
 *   현장 준비도      입실·퇴실 시각에 A급 기기에 끊김·떼어짐이 없었던 비율(안심지수와 별개, P9). 청소 시점은 아직 넣지 않았다
 *   감시 건강        점검 실행이 빠진 시간 수, 측정 불가 비율
 * 숫자를 계산할 뿐 기기를 건드리지 않는다.
 */
import { CLOSE_CAUSES, PERIODIC_CHECK_IDS } from './deviceMaintenanceItemDomain.js';
import { batteryForecastRule, median, timeMs } from './deviceBatteryDomain.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KST_OFFSET_MS = 9 * HOUR;

export const MONTHLY_RULES = Object.freeze({
  FAILURE_CHECK_IDS: Object.freeze(['DM-01']),          // 고장 = 끊김
  EARLY_LOOKBACK_DAYS: 30,                               // 고장 전 이 기간 안에 같은 기기 항목이 열렸으면 "미리 잡음"
  READINESS_CHECK_IDS: Object.freeze(['DM-01', 'DM-09']), // 필요 시점에 A급이 끊김·떼어짐이면 준비 안 됨
  RUN_FRESH_HOURS: 2,                                    // 필요 시점 전 2시간 안에 점검 실행이 없으면 측정 불가(DM-18 과 같은 2시간)
});
const GRADES = Object.freeze(['A', 'B', 'C', 'HUB']);
export const MONTHLY_GRADE_LABELS = Object.freeze({ A: 'A', B: 'B', C: 'C', HUB: '허브' });

const MONTH_RE = /^(\d{4})-(\d{2})$/;
/** 'YYYY-MM' → 한국 달력 그 달 [start, end) ms. 형식이 틀리면 null. */
export function kstMonthRange(month) {
  const m = typeof month === 'string' ? MONTH_RE.exec(month) : null;
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return { start: Date.UTC(y, mo - 1, 1) - KST_OFFSET_MS, end: Date.UTC(y, mo, 1) - KST_OFFSET_MS };
}
const monthKey = ms => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 7);
/** 지금이 속한 한국 달 'YYYY-MM'. */
export const kstMonthOf = now => monthKey(timeMs(now));
/** 지난달(한국) 'YYYY-MM'. */
export function previousKstMonth(now) {
  const { start } = kstMonthRange(kstMonthOf(now));
  return monthKey(start - 1);
}
const dayKey = ms => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
const hourKey = ms => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 13);
const pct = (n, d) => (d > 0 ? Math.round((100 * n) / d) : null);
const within = (ms, start, end) => ms != null && ms >= start && ms < end;

/**
 * @param {object} input
 * @param {string} input.month              'YYYY-MM'(한국)
 * @param {object[]} input.entries          기기 대장 { entityId, name, grade, lifecycle, powerType, batteryEntityId, batterySpec, batteryReplacedOn, lastBatteryLifeDays }
 * @param {object[]} input.items            정비 항목 { id, checkId, targetRef, status, openedAt, closedAt, actedAt, closeCause, recurrenceOf } — 그 달과 그 전 30일
 * @param {object[]} input.runs             점검 실행 { startedAt, checksTotal, unmeasurableCount, excludedCount } — 그 달과 그 전 2시간
 * @param {string|null} input.firstRunAt    이 숙소의 첫 점검 실행 시각(Pi 반영 전에는 null)
 * @param {string[]} input.needTimes        그 달의 입실·퇴실 시각(실제 활성 예약)
 * @param {object} [input.batterySamples]   { HA ID: [{ at, value }] } 기준 시각 전 하루 배터리 기록
 * @param {number|string|Date} now
 */
export function monthlyDeviceReport({
  month, entries = [], items = [], runs = [], firstRunAt = null, needTimes = [], batterySamples = {},
}, now) {
  const range = kstMonthRange(month);
  if (!range) throw new Error(`달 형식이 틀려요: ${month}`);
  const nowMs = timeMs(now);
  if (nowMs == null) throw new Error('지금 시각이 필요해요');
  const until = Math.min(range.end, nowMs); // 이번 달이면 지금까지만
  const active = (Array.isArray(entries) ? entries : []).filter(e => e && e.lifecycle !== 'retired');
  const byId = new Map(active.map(e => [e.entityId, e]));
  const gradeOf = ref => (String(ref).startsWith('hub:') ? 'HUB' : GRADES.includes(byId.get(ref)?.grade) ? byId.get(ref).grade : null);
  const nameOf = ref => byId.get(ref)?.name ?? String(ref);
  const all = (Array.isArray(items) ? items : []).filter(i => i && gradeOf(i.targetRef) && !PERIODIC_CHECK_IDS.includes(i.checkId));

  // ① 미리 잡은 비율
  const failures = all.filter(i => MONTHLY_RULES.FAILURE_CHECK_IDS.includes(i.checkId) && gradeOf(i.targetRef) !== 'HUB'
    && within(timeMs(i.openedAt), range.start, until));
  const lookback = MONTHLY_RULES.EARLY_LOOKBACK_DAYS * DAY;
  const caught = failures.filter(f => {
    const at = timeMs(f.openedAt);
    return all.some(p => p.targetRef === f.targetRef && p.id !== f.id && !MONTHLY_RULES.FAILURE_CHECK_IDS.includes(p.checkId)
      && timeMs(p.openedAt) != null && timeMs(p.openedAt) < at && timeMs(p.openedAt) >= at - lookback);
  });
  const earlyCatch = { failures: failures.length, caught: caught.length, rate: pct(caught.length, failures.length) };

  // ② 조치까지 걸린 시간 · ③ 원인별 건수
  const closedInMonth = all.filter(i => within(timeMs(i.closedAt), range.start, until));
  const confirmed = closedInMonth.filter(i => i.status === 'confirmed');
  const repairTime = {};
  for (const grade of GRADES) {
    const hours = confirmed.filter(i => gradeOf(i.targetRef) === grade && timeMs(i.openedAt) != null)
      .map(i => (timeMs(i.closedAt) - timeMs(i.openedAt)) / HOUR);
    if (hours.length) repairTime[grade] = { count: hours.length, medianHours: Math.round(median(hours) * 10) / 10 };
  }
  const causeCounts = Object.fromEntries(Object.keys(CLOSE_CAUSES).map(k => [k, 0]));
  for (const i of confirmed) if (Object.hasOwn(causeCounts, i.closeCause)) causeCounts[i.closeCause] += 1;
  const causes = {
    counts: causeCounts, confirmed: confirmed.length,
    // 화면에서 조치하지 않았는데 돌아온 것 — 집 안 신호로 누가 고쳤는지 알면 나눈다. 모르면 조치자 미상("저절로"라고 단정하지 않는다)
    haRestarted: closedInMonth.filter(i => i.status === 'auto_recovered' && i.recoveredBy === 'ha').length,
    personFixed: closedInMonth.filter(i => i.status === 'auto_recovered' && i.recoveredBy === 'person').length,
    autoRecovered: closedInMonth.filter(i => i.status === 'auto_recovered' && i.recoveredBy !== 'ha' && i.recoveredBy !== 'person').length,
    unknownRate: pct(causeCounts.unknown, confirmed.length),
  };

  // ④ 재발 기기
  // 같은 증상(점검)끼리 센다 — 한 기기의 끊김 재발과 배터리 재발을 더하지 않는다. 기기마다 가장 많이 되풀이된 증상의 횟수.
  const recurrences = new Map();
  for (const i of all) {
    if (!i.recurrenceOf || !within(timeMs(i.openedAt), range.start, until)) continue;
    const bySymptom = recurrences.get(i.targetRef) ?? new Map();
    bySymptom.set(i.checkId, (bySymptom.get(i.checkId) ?? 1) + 1);
    recurrences.set(i.targetRef, bySymptom);
  }
  const recurring = [...recurrences].map(([targetRef, bySymptom]) => ({ targetRef, name: nameOf(targetRef), count: Math.max(...bySymptom.values()) }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // ⑤ 배터리 달력
  const replacedMap = new Map();
  for (const i of (Array.isArray(items) ? items : [])) {
    const at = timeMs(i?.actedAt);
    if (i?.closeCause === 'battery_replaced' && within(at, range.start, until) && byId.has(i.targetRef)) replacedMap.set(`${i.targetRef}|${dayKey(at)}`, { targetRef: i.targetRef, date: dayKey(at) });
  }
  for (const e of active) {
    const day = typeof e.batteryReplacedOn === 'string' ? e.batteryReplacedOn : null;
    const ms = day ? Date.parse(`${day}T00:00:00+09:00`) : null;
    if (within(ms, range.start, until)) replacedMap.set(`${e.entityId}|${day}`, { targetRef: e.entityId, date: day });
  }
  const replaced = [...replacedMap.values()].map(r => ({ ...r, name: nameOf(r.targetRef) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.name < b.name ? -1 : 1));
  const horizonEnd = kstMonthRange(monthKey(range.end)).end; // 다음 달 끝
  const horizonKey = dayKey(horizonEnd);
  const upcoming = [];
  for (const e of active.filter(x => x.grade !== 'HUB' && (x.powerType === 'battery' || x.batteryEntityId))) {
    const candidates = [];
    const forecast = batteryForecastRule({ samples: batterySamples?.[e.entityId] ?? [], now: until });
    // 이미 20% 이하 — 이번 달이면 "지금", 지난 달이면 그 달 마지막 날에 이미 낮았다
    if (forecast.daysLeft === 0) candidates.push(until < nowMs ? { date: dayKey(until - 1), basis: 'monthEnd' } : { date: dayKey(until), basis: 'now' });
    else if (forecast.reachesOn && forecast.reachesOn < horizonKey) candidates.push({ date: forecast.reachesOn, basis: 'forecast' });
    const life = Number(e.lastBatteryLifeDays);
    const replacedOn = typeof e.batteryReplacedOn === 'string' ? Date.parse(`${e.batteryReplacedOn}T00:00:00+09:00`) : NaN;
    if (Number.isFinite(replacedOn) && Number.isFinite(life) && life > 0) {
      const due = dayKey(replacedOn + life * DAY);
      if (due < horizonKey) candidates.push({ date: due, basis: 'life' });
    }
    if (!candidates.length) continue;
    const first = candidates.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))[0];
    upcoming.push({ targetRef: e.entityId, name: e.name, spec: e.batterySpec ?? null, ...first });
  }
  upcoming.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.name < b.name ? -1 : 1));
  const batteryCalendar = { replaced, upcoming, horizonEnd: dayKey(horizonEnd - 1) };

  // ⑥ 현장 준비도
  const aDevices = new Set(active.filter(e => e.grade === 'A').map(e => e.entityId));
  const runStarts = (Array.isArray(runs) ? runs : []).map(r => timeMs(r?.startedAt)).filter(ms => ms != null);
  const fresh = MONTHLY_RULES.RUN_FRESH_HOURS * HOUR;
  const readiness = { total: 0, ready: 0, notReady: 0, unmeasured: 0, rate: null };
  const seenNeeds = new Set();
  for (const t of (Array.isArray(needTimes) ? needTimes : []).map(timeMs)) {
    if (!within(t, range.start, until) || seenNeeds.has(t)) continue;
    seenNeeds.add(t);
    readiness.total += 1;
    if (!runStarts.some(ms => ms <= t && ms > t - fresh)) { readiness.unmeasured += 1; continue; }
    const broken = all.some(i => MONTHLY_RULES.READINESS_CHECK_IDS.includes(i.checkId) && aDevices.has(i.targetRef)
      && timeMs(i.openedAt) != null && timeMs(i.openedAt) <= t && (timeMs(i.closedAt) == null || timeMs(i.closedAt) > t));
    if (broken) readiness.notReady += 1; else readiness.ready += 1;
  }
  readiness.rate = pct(readiness.ready, readiness.ready + readiness.notReady);

  // ⑦ 감시 건강
  const firstMs = timeMs(firstRunAt);
  let watch = { started: false, expectedHours: 0, missingHours: 0, unmeasurableRate: null };
  if (firstMs != null && firstMs < until) {
    const from = Math.max(range.start, Math.floor((firstMs + KST_OFFSET_MS) / HOUR) * HOUR - KST_OFFSET_MS);
    const to = Math.floor((until + KST_OFFSET_MS) / HOUR) * HOUR - KST_OFFSET_MS; // 지금 이 시간 칸은 아직 끝나지 않았다
    const covered = new Set(runStarts.filter(ms => ms >= from && ms < to).map(hourKey));
    let expected = 0;
    let missing = 0;
    for (let h = from; h < to; h += HOUR) { expected += 1; if (!covered.has(hourKey(h))) missing += 1; }
    const inMonth = (Array.isArray(runs) ? runs : []).filter(r => within(timeMs(r?.startedAt), range.start, until));
    const measured = inMonth.reduce((s, r) => s + Math.max(0, (Number(r.checksTotal) || 0) - (Number(r.excludedCount) || 0)), 0);
    const unmeasurable = inMonth.reduce((s, r) => s + (Number(r.unmeasurableCount) || 0), 0);
    watch = { started: true, expectedHours: expected, missingHours: missing, unmeasurableRate: pct(unmeasurable, measured) };
  }

  return { month, earlyCatch, repairTime, causes, recurring, batteryCalendar, readiness, watch };
}

const md = key => `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;
/** 시간 → '45분' · '5시간' · '2.5일'. */
export function formatDuration(hours) {
  if (!Number.isFinite(hours) || hours < 0) return '';
  if (hours < 1) return `${Math.round(hours * 60)}분`;
  if (hours < 24) return `${Math.round(hours * 10) / 10}시간`;
  return `${Math.round((hours / 24) * 10) / 10}일`;
}

/** 화면·레포트에 보일 일곱 줄 { key, label, text }. 숫자가 없으면 없다고 말한다(빈 줄 없음). */
export function monthlyReportLines(report) {
  const { earlyCatch, repairTime, causes, recurring, batteryCalendar, readiness, watch } = report;
  const lines = [];
  lines.push({ key: 'early', label: '미리 잡은 비율', text: earlyCatch.failures
    ? `고장 ${earlyCatch.failures}건 중 ${earlyCatch.caught}건을 미리 잡았어요 (${earlyCatch.rate}%)`
    : '고장(끊김) 없음' });
  const grades = GRADES.filter(g => repairTime[g]);
  lines.push({ key: 'repair', label: '조치까지 걸린 시간', text: grades.length
    ? grades.map(g => `${MONTHLY_GRADE_LABELS[g]} ${formatDuration(repairTime[g].medianHours)}(${repairTime[g].count}건)`).join(' · ')
    : '확인된 조치 없음' });
  const causeParts = Object.entries(causes.counts).filter(([, n]) => n > 0).map(([k, n]) => `${CLOSE_CAUSES[k]} ${n}`);
  if (causes.unknownRate) causeParts.push(`미상 ${causes.unknownRate}%`);
  if (causes.haRestarted) causeParts.push(`HA가 재시작 ${causes.haRestarted}`);
  if (causes.personFixed) causeParts.push(`사람이 조치 ${causes.personFixed}`);
  if (causes.autoRecovered) causeParts.push(`조치자 미상 ${causes.autoRecovered}`);
  lines.push({ key: 'causes', label: '원인별 건수', text: causeParts.length ? causeParts.join(' · ') : '닫힌 항목 없음' });
  lines.push({ key: 'recurring', label: '재발 기기', text: recurring.length ? recurring.map(r => `${r.name} ${r.count}회`).join(' · ') : '없음' });
  const replaced = batteryCalendar.replaced.length ? batteryCalendar.replaced.map(r => `${r.name}(${md(r.date)})`).join(', ') : '없음';
  const upcoming = batteryCalendar.upcoming.length
    ? batteryCalendar.upcoming.map(u => `${u.name}${u.spec ? `[${u.spec}]` : ''} ${u.basis === 'now' ? '지금' : u.basis === 'monthEnd' ? `${md(u.date)}에 이미 낮음` : `${md(u.date)}쯤`}`).join(', ')
    : '없음';
  lines.push({ key: 'battery', label: '배터리 달력', text: `교체 ${replaced} · ${md(batteryCalendar.horizonEnd)}까지 교체 예상 ${upcoming}` });
  const measured = readiness.ready + readiness.notReady;
  lines.push({ key: 'readiness', label: '현장 준비도', text: readiness.total
    ? `${measured ? `입실·퇴실 ${measured}번 중 ${readiness.ready}번 A급 기기 정상 (${readiness.rate}%)` : '입실·퇴실 때 점검 기록 없음'}${readiness.unmeasured && measured ? ` · 측정 불가 ${readiness.unmeasured}` : ''}`
    : '입실·퇴실 없음' });
  lines.push({ key: 'watch', label: '감시 건강', text: watch.started
    ? `점검 누락 ${watch.missingHours}시간 / ${watch.expectedHours}시간${watch.unmeasurableRate != null ? ` · 측정 불가 ${watch.unmeasurableRate}%` : ''}`
    : '점검 시작 전(Pi 반영 전)' });
  return lines;
}
