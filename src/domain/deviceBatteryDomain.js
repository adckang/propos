/**
 * 기기 배터리 규칙 B1~B6 — docs/device_maintenance.md 9절.
 *
 * 배터리는 끝에서 급하게 떨어진다(현관 문 센서: 50%에서 바닥까지 14일, 20%에서 3일). 그래서 "몇 %"만 보지 않고
 * "사람이 갈 수 있을 때까지 버티는가"를 본다. 모든 날짜는 한국 시각(KST) 달력으로 나눈다.
 *
 * 입력 배터리 기록은 [{ at, value }] — at 은 시각(ISO·ms·Date), value 는 0~100 %. 하루에 여러 값이 있으면 그날의 중앙값을 쓴다.
 * 판정 값은 deviceHealthDomain 의 VERDICT 와 같은 글자다(순환 import 를 피하려고 여기서는 글자로 쓴다).
 */

export const BATTERY_RULES = Object.freeze({
  SAFETY_PCT: 50,            // B1 안전선 — 이하면 주의
  DANGER_PCT: 20,            // B2 위험선 — 이하면 조치 필요
  CONFIRMED_LOW_PCT: 10,     // 끊기기 전 이 값 이하면 배터리 방전이 "확정"(DMC-01)
  LEVEL_DAYS: 3,             // B1·B2 는 최근 3일(오늘 포함) 하루값의 중앙값
  FORECAST_DAYS: 14,         // B3 기울기 구간
  FORECAST_MIN_POINTS: 5,    // B3 에 필요한 하루값 수
  DEFAULT_NEED_DAYS: 14,     // 다음 청소를 모를 때 다음 필요 시점
  MARGIN_DAYS: 2,            // B3 여유
  RECENT_DAYS: 7,            // B4 최근 구간
  PRIOR_DAYS: 30,            // B4 이전 구간
  ACCEL_RATIO: 2,            // B4 — 최근 감소 속도가 이전의 몇 배 이상이면 주의
  ACCEL_MIN_PRIOR_DROP: 10,  // B4 — 이전 30일 처음 3일과 마지막 3일의 차가 이만큼(%p)은 돼야 속도를 비교한다.
                             //      거의 안 줄던 구간과 비교하면 배수가 크게 튄다(재현: 문 센서 8/24 85%, 연기감지기 11/7 60%에서 헛경고)
  RECENT_MIN_POINTS: 4,
  PRIOR_MIN_POINTS: 10,
  LIFE_RATIO: 0.75,          // B5 — 지난 배터리 수명의 75%가 지나면 주의
  DRAIN_RATIO: 2,            // DM-07 — 비교 기준보다 2배 이상 빨리 닳으면 주의
  SILENCE_ACTION_DAYS: 7,    // B6(DM-08) — 배터리 값이 7일 안 오면 조치 필요
  DEFAULT_BATTERY_INTERVAL_HOURS: 24,
});

const DAY_MS = 24 * 3_600_000;
const KST_OFFSET_MS = 9 * 3_600_000;
const STAGES = Object.freeze({ high: 'high', middle: 'middle', low: 'low', '높음': 'high', '중간': 'middle', '낮음': 'low', medium: 'middle' });

export const timeMs = raw => {
  if (raw instanceof Date) return raw.getTime();
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const ms = Date.parse(raw ?? '');
  return Number.isFinite(ms) ? ms : null;
};
export const kstDayIndex = ms => Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
export function kstDayKey(dayIndex) {
  const d = new Date(dayIndex * DAY_MS);
  return d.toISOString().slice(0, 10);
}

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const round1 = v => Math.round(v * 10) / 10;

/** 배터리 기록 → KST 하루값(그날 값들의 중앙값). [{ day, dayKey, value }] 날짜 오름차순. 0~100 밖·숫자 아님은 버린다. */
export function dailyBatteryLevels(samples = []) {
  const byDay = new Map();
  for (const s of Array.isArray(samples) ? samples : []) {
    const ms = timeMs(s?.at);
    const value = typeof s?.value === 'string' ? Number(s.value) : s?.value;
    if (ms == null || !Number.isFinite(value) || value < 0 || value > 100) continue;
    const day = kstDayIndex(ms);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(value);
  }
  return [...byDay.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([day, values]) => ({ day, dayKey: kstDayKey(day), value: median(values) }));
}

const inDays = (daily, fromDay, toDay) => daily.filter(d => d.day >= fromDay && d.day <= toDay);

/** 튀는 값에 강한 기울기(Theil–Sen): 모든 두 날의 기울기 중앙값. %/일. 점이 2개 미만이면 null. */
export function medianSlopePerDay(points) {
  const slopes = [];
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const dx = points[j].day - points[i].day;
      if (dx > 0) slopes.push((points[j].value - points[i].value) / dx);
    }
  }
  return median(slopes);
}

/** 단계형 배터리(높음/중간/낮음, HA Tuya battery_state 의 high/middle/low) → 'high'|'middle'|'low'|null */
export function normalizeBatteryStage(raw) {
  if (typeof raw !== 'string') return null;
  return STAGES[raw.trim().toLowerCase()] ?? null;
}

/** 최근 3일(오늘 포함) 하루값의 중앙값. 값이 없으면 null. */
export function recentBatteryLevel(samples, now = Date.now()) {
  const today = kstDayIndex(timeMs(now));
  const window = inDays(dailyBatteryLevels(samples), today - BATTERY_RULES.LEVEL_DAYS + 1, today);
  const level = median(window.map(d => d.value));
  return level == null ? null : round1(level);
}

/** B1·B2 — 배터리 수준. %가 없으면 단계로 판단한다. */
export function batteryLevelRule({ samples = [], stage = null, now = Date.now() } = {}) {
  const level = recentBatteryLevel(samples, now);
  if (level != null) {
    if (level <= BATTERY_RULES.DANGER_PCT) return { verdict: 'action', level, rule: 'B2', reason: `최근 3일 배터리 ${level}% — 20% 이하` };
    if (level <= BATTERY_RULES.SAFETY_PCT) return { verdict: 'warn', level, rule: 'B1', reason: `최근 3일 배터리 ${level}% — 안전선 50% 이하` };
    return { verdict: 'ok', level, rule: 'B1', reason: `최근 3일 배터리 ${level}%` };
  }
  const normalized = normalizeBatteryStage(stage);
  if (normalized === 'low') return { verdict: 'action', level: null, stage: normalized, rule: 'B2', reason: '배터리 단계 "낮음"' };
  if (normalized === 'middle') return { verdict: 'warn', level: null, stage: normalized, rule: 'B1', reason: '배터리 단계 "중간"' };
  if (normalized === 'high') return { verdict: 'ok', level: null, stage: normalized, rule: 'B1', reason: '배터리 단계 "높음"' };
  return { verdict: 'unmeasurable', level: null, rule: 'B1', reason: '최근 3일 배터리 값이 없어요' };
}

/**
 * B3 — 예측. 최근 14일 기울기로 20%까지 남은 날을 계산해, 다음 필요 시점(다음 청소, 모르면 14일) + 2일보다 짧으면 조치 필요.
 * nextNeedAt: 다음 청소 시각(사람이 배터리를 갈 수 있는 때).
 */
export function batteryForecastRule({ samples = [], now = Date.now(), nextNeedAt = null } = {}) {
  const nowMs = timeMs(now);
  const today = kstDayIndex(nowMs);
  const points = inDays(dailyBatteryLevels(samples), today - BATTERY_RULES.FORECAST_DAYS + 1, today);
  const level = recentBatteryLevel(samples, nowMs);
  if (points.length < BATTERY_RULES.FORECAST_MIN_POINTS || level == null) {
    return { verdict: 'unmeasurable', rule: 'B3', reason: '최근 14일 배터리 값이 부족해요' };
  }
  const slope = medianSlopePerDay(points);
  const needMs = timeMs(nextNeedAt);
  const needDays = needMs != null && needMs > nowMs ? (needMs - nowMs) / DAY_MS : BATTERY_RULES.DEFAULT_NEED_DAYS;
  const base = { rule: 'B3', level, slopePerDay: round1(slope), needDays: round1(needDays) };
  if (level <= BATTERY_RULES.DANGER_PCT) return { ...base, verdict: 'action', daysLeft: 0, reason: `이미 ${level}%` };
  if (!(slope < 0)) return { ...base, verdict: 'ok', daysLeft: null, reason: '최근 14일 배터리가 줄지 않았어요' };
  const daysLeft = (level - BATTERY_RULES.DANGER_PCT) / -slope;
  const reachesOn = kstDayKey(kstDayIndex(nowMs + daysLeft * DAY_MS));
  const result = { ...base, daysLeft: round1(daysLeft), reachesOn };
  if (daysLeft < needDays + BATTERY_RULES.MARGIN_DAYS) {
    return { ...result, verdict: 'action', reason: `20%까지 약 ${Math.floor(daysLeft)}일 — 다음 교체 기회(${Math.ceil(needDays)}일 뒤) 전에 닿아요` };
  }
  return { ...result, verdict: 'ok', reason: `20%까지 약 ${Math.floor(daysLeft)}일` };
}

/** B4 — 급락. 최근 7일 감소 속도가 이전 30일의 2배 이상이면 주의("끝이 가까워요"). */
export function batteryAccelerationRule({ samples = [], now = Date.now() } = {}) {
  const today = kstDayIndex(timeMs(now));
  const daily = dailyBatteryLevels(samples);
  const recent = inDays(daily, today - BATTERY_RULES.RECENT_DAYS + 1, today);
  const prior = inDays(daily, today - BATTERY_RULES.RECENT_DAYS - BATTERY_RULES.PRIOR_DAYS + 1, today - BATTERY_RULES.RECENT_DAYS);
  if (recent.length < BATTERY_RULES.RECENT_MIN_POINTS || prior.length < BATTERY_RULES.PRIOR_MIN_POINTS) {
    return { verdict: 'unmeasurable', rule: 'B4', reason: '비교할 배터리 기록이 부족해요' };
  }
  const recentSlope = medianSlopePerDay(recent);
  const priorSlope = medianSlopePerDay(prior);
  const priorDrop = median(prior.slice(0, 3).map(d => d.value)) - median(prior.slice(-3).map(d => d.value));
  if (!(priorDrop >= BATTERY_RULES.ACCEL_MIN_PRIOR_DROP) || !(priorSlope < 0)) {
    return { verdict: 'ok', rule: 'B4', reason: '이전 30일에 배터리가 10%p도 줄지 않아 속도를 비교하지 않아요' };
  }
  const ratio = -recentSlope / -priorSlope;
  const base = { rule: 'B4', ratio: round1(ratio), recentPerDay: round1(-recentSlope), priorPerDay: round1(-priorSlope) };
  if (ratio >= BATTERY_RULES.ACCEL_RATIO) {
    return { ...base, verdict: 'warn', reason: `최근 7일 하루 ${round1(-recentSlope)}%씩 — 이전 30일(${round1(-priorSlope)}%)의 ${round1(ratio)}배, 끝이 가까워요` };
  }
  return { ...base, verdict: 'ok', reason: `최근 7일 하루 ${round1(-recentSlope)}%씩` };
}

/** B5 — 지난 수명. 이 기기의 지난 배터리 수명(일)의 75%가 지나면 주의. */
export function batteryLifeRule({ replacedOn = null, lastLifeDays = null, now = Date.now() } = {}) {
  const replacedMs = timeMs(replacedOn);
  if (replacedMs == null || !(lastLifeDays > 0)) return { verdict: 'unmeasurable', rule: 'B5', reason: '지난 배터리 수명 기록이 없어요' };
  const usedDays = (timeMs(now) - replacedMs) / DAY_MS;
  const ratio = usedDays / lastLifeDays;
  const base = { rule: 'B5', usedDays: Math.floor(usedDays), lastLifeDays };
  if (ratio >= BATTERY_RULES.LIFE_RATIO) return { ...base, verdict: 'warn', reason: `교체 뒤 ${Math.floor(usedDays)}일 — 지난 수명 ${lastLifeDays}일의 ${Math.round(ratio * 100)}%` };
  return { ...base, verdict: 'ok', reason: `교체 뒤 ${Math.floor(usedDays)}일` };
}

/** DM-07 — 비정상 소모. 지금 닳는 속도가 비교 기준(지난 수명이나 같은 종류 기기)보다 2배 이상 빠르면 주의. %/일. */
export function batteryDrainRule({ currentPerDay = null, referencePerDay = null } = {}) {
  if (!(currentPerDay >= 0) || !(referencePerDay > 0)) return { verdict: 'unmeasurable', reason: '비교할 소모 속도가 없어요' };
  const ratio = currentPerDay / referencePerDay;
  if (ratio >= BATTERY_RULES.DRAIN_RATIO) return { verdict: 'warn', ratio: round1(ratio), reason: `비교 기준보다 ${round1(ratio)}배 빨리 닳아요` };
  return { verdict: 'ok', ratio: round1(ratio), reason: '소모 속도 보통' };
}

/** B6(DM-08) — 배터리 값 끊김. 마지막 배터리 값이 기대 간격의 2배 넘게 안 오면 주의, 7일이면 조치 필요. */
export function batterySilenceRule({ lastBatteryAt = null, expectedIntervalHours = BATTERY_RULES.DEFAULT_BATTERY_INTERVAL_HOURS, now = Date.now() } = {}) {
  const lastMs = timeMs(lastBatteryAt);
  if (lastMs == null) return { verdict: 'unmeasurable', rule: 'B6', reason: '배터리 값을 받은 기록이 없어요' };
  const ageMs = timeMs(now) - lastMs;
  const interval = expectedIntervalHours > 0 ? expectedIntervalHours : BATTERY_RULES.DEFAULT_BATTERY_INTERVAL_HOURS;
  const ageDays = Math.floor(ageMs / DAY_MS);
  if (ageMs >= BATTERY_RULES.SILENCE_ACTION_DAYS * DAY_MS) return { verdict: 'action', rule: 'B6', reason: `배터리 값이 ${ageDays}일째 안 와요` };
  if (ageMs >= 2 * interval * 3_600_000) return { verdict: 'warn', rule: 'B6', reason: `배터리 값이 ${Math.floor(ageMs / 3_600_000)}시간째 안 와요` };
  return { verdict: 'ok', rule: 'B6', reason: '배터리 값이 오고 있어요' };
}

/** 마지막 배터리 값 시각(숫자 값만). 없으면 null. */
export function lastBatteryAt(samples = []) {
  let last = null;
  for (const s of Array.isArray(samples) ? samples : []) {
    const ms = timeMs(s?.at);
    const value = typeof s?.value === 'string' ? Number(s.value) : s?.value;
    if (ms != null && Number.isFinite(value) && value >= 0 && value <= 100 && (last == null || ms > last)) last = ms;
  }
  return last == null ? null : new Date(last).toISOString();
}

/** 직전 14일 배터리가 계속 줄었나(DMC-01 추정 근거) — 기울기가 음수이고 처음보다 끝이 낮다. */
export function batteryDeclining({ samples = [], now = Date.now() } = {}) {
  const today = kstDayIndex(timeMs(now));
  const points = inDays(dailyBatteryLevels(samples), today - BATTERY_RULES.FORECAST_DAYS + 1, today);
  if (points.length < BATTERY_RULES.FORECAST_MIN_POINTS) return false;
  return medianSlopePerDay(points) < 0 && points.at(-1).value < points[0].value;
}
