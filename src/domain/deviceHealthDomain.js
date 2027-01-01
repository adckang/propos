/**
 * 기기 건강 점검 — docs/device_maintenance.md 6·7절 (점검 목록 DM-01~22, 기기 대장 형식).
 *
 * 소프트웨어의 시험 목록처럼 점검마다 번호·대상·판정 기준·할 일을 정해 둔다. 할 일이 없는 점검은 만들지 않는다.
 * 점검 함수는 모두 순수 함수다 — 같은 입력이면 같은 판정. HA·DB·Pi 에 닿지 않는다(읽어 오는 일은 2단계의 Pi 워처·서버 몫).
 * 기준값은 이 파일과 deviceBatteryDomain.js 의 상수 한 곳에서만 바꾼다.
 */
import {
  batteryAccelerationRule, batteryDrainRule, batteryForecastRule, batteryLevelRule, batteryLifeRule, batterySilenceRule, timeMs,
} from './deviceBatteryDomain.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const KST_OFFSET_MS = 9 * HOUR;

/** 판정 다섯 가지(7.1). */
export const VERDICT = Object.freeze({ OK: 'ok', WARN: 'warn', ACTION: 'action', UNMEASURABLE: 'unmeasurable', EXCLUDED: 'excluded' });
export const VERDICT_LABEL = Object.freeze({ ok: '정상', warn: '주의', action: '조치 필요', unmeasurable: '측정 불가', excluded: '제외' });
const SEVERITY = Object.freeze({ excluded: -1, ok: 0, unmeasurable: 1, warn: 2, action: 3 });

/** 등급(6.2) — 고장이 무엇을 망가뜨리는가. */
export const DEVICE_GRADES = Object.freeze({
  A: '판단·안전', B: '자동 제어', C: '참고', HUB: '허브', REFERENCE: '비교용',
});
export const POWER_TYPES = Object.freeze({ battery: '배터리', mains: '상시 전원', adapter: '어댑터' });
export const CONNECTION_PATHS = Object.freeze({
  tuya_cloud: 'Tuya 클라우드', smartthings_cloud: 'SmartThings 클라우드', zigbee_gateway: 'Zigbee 게이트웨이',
  wifi_direct: '와이파이 직접', pi_local: 'Pi 로컬', other: '기타',
});
export const DEVICE_LIFECYCLE = Object.freeze({ active: '사용 중', maintenance: '정비 중', retired: '폐기' });
/** 허브 점검이 대장의 어느 기기 값을 쓰는지(HUB 등급만) — Pi 저전압(DM-12)·Pi 온도(DM-13)·HA 백업(DM-16)·게이트웨이 문제(DM-15). */
export const HUB_SIGNALS = Object.freeze({
  pi_power: 'Pi 저전압', pi_temperature: 'Pi 온도', ha_backup: 'HA 자동 백업', gateway_problem: '게이트웨이 문제 신호',
});

/** 알림 길(10.1). 점검 목록에는 "이 점검의 결과가 갈 수 있는 길"을 적는다 — 실제로 어느 길로 보낼지는 3단계가 정한다. */
export const HANDOFF_ROUTES = Object.freeze({
  list: '정비 목록', precheck: '하루 전·2시간 전 점검', immediate: '지금 바로 1회',
});

const ALL_DEVICES = Object.freeze(['A', 'B', 'C']);
const ACTIVE_DEVICES = Object.freeze(['A', 'B']);

/**
 * 점검 목록(7절). appliesTo: 등급(A·B·C) 또는 HUB · BATTERY(배터리 기기) · REGISTRY(기기 대장) · SAFETY(안전 기기) · HUMAN(사람 점검).
 * cadence: on_change 상태가 바뀔 때 · hourly 매시 · daily 매일 07:30 · window 일정 구간이 끝날 때 · command 명령 직후 ·
 *          server 서버 아침·저녁 · scheduled 날짜가 되면.
 */
export const DEVICE_CHECKS = Object.freeze([
  { id: 'DM-01', group: 'connection', title: '연결', appliesTo: ALL_DEVICES, cadence: ['on_change', 'hourly'], routes: ['list', 'precheck', 'immediate'],
    warn: '—', action: 'A·B급 30분 이상 끊김, C급 24시간 이상', todo: '기기 전원·배터리·연결을 확인하세요', whenUnmeasurable: 'HA가 상태를 주지 않으면 측정 불가로 센다' },
  { id: 'DM-02', group: 'connection', title: '보고 신선도', appliesTo: ALL_DEVICES, cadence: ['hourly'], routes: ['list', 'precheck'],
    warn: '기대 보고 간격 초과', action: '기대 간격의 2배 초과', todo: '기기가 값을 보내는지 확인하세요', whenUnmeasurable: '대장에 기대 보고 간격이 없으면 측정 불가(DM-20)' },
  { id: 'DM-03', group: 'connection', title: '끊김 반복', appliesTo: ALL_DEVICES, cadence: ['daily'], routes: ['list'],
    warn: '24시간에 3회 이상', action: '24시간에 10회 이상', todo: '공유기와의 거리·장애물을 확인하세요', whenUnmeasurable: '끊김 기록이 없으면 측정 불가' },
  { id: 'DM-04', group: 'power', title: '배터리 수준', appliesTo: ['BATTERY'], cadence: ['daily'], routes: ['list', 'precheck', 'immediate'], rules: ['B1', 'B2'],
    warn: '3일 중앙값 50% 이하 또는 "중간"', action: '20% 이하 또는 "낮음"', todo: '다음 청소 때 배터리를 교체하세요', whenUnmeasurable: '최근 3일 배터리 값이 없으면 측정 불가(DM-08이 따로 본다)' },
  { id: 'DM-05', group: 'power', title: '배터리 예측', appliesTo: ['BATTERY'], cadence: ['daily'], routes: ['list', 'precheck'], rules: ['B3', 'B5'],
    warn: '지난 수명의 75% 지남(B5)', action: '다음 청소(없으면 14일) + 2일 전에 20%에 닿을 것(B3)', todo: '다음 청소 전에 배터리를 교체하세요', whenUnmeasurable: '최근 14일 값이 5일 미만이고 지난 수명 기록도 없으면 측정 불가' },
  { id: 'DM-06', group: 'power', title: '급락', appliesTo: ['BATTERY'], cadence: ['daily'], routes: ['list'], rules: ['B4'],
    warn: '최근 7일 감소 속도가 이전 30일의 2배 이상', action: '—', todo: '끝이 가까워요 — 여분 배터리를 준비하세요', whenUnmeasurable: '비교할 기록이 부족하면 측정 불가' },
  { id: 'DM-07', group: 'power', title: '비정상 소모', appliesTo: ['BATTERY'], cadence: ['daily'], routes: ['list'],
    warn: '지난 수명이나 같은 종류보다 2배 이상 빨리 닳음', action: '—', todo: '설치 위치·신호·기기 상태를 확인하세요', whenUnmeasurable: '비교 기준이 없으면 측정 불가' },
  { id: 'DM-08', group: 'power', title: '배터리 값 끊김', appliesTo: ['BATTERY'], cadence: ['daily'], routes: ['list', 'precheck'], rules: ['B6'],
    warn: '배터리 값이 기대 간격의 2배 동안 안 옴', action: '7일', todo: '기기를 현장에서 확인하세요 — 배터리가 거의 다 됐을 수 있어요', whenUnmeasurable: '배터리 값을 받은 적이 없으면 측정 불가' },
  { id: 'DM-09', group: 'physical', title: '떼어짐', appliesTo: ACTIVE_DEVICES, cadence: ['on_change'], routes: ['list', 'precheck', 'immediate'],
    warn: '—', action: '떼어짐 신호 켜짐', todo: '현장에서 부착 상태를 확인하세요', whenUnmeasurable: '떼어짐 신호가 없는 기기는 측정 불가' },
  { id: 'DM-10', group: 'physical', title: '자연 발생 확인', appliesTo: ['A'], cadence: ['window'], routes: ['list', 'precheck'],
    warn: '사람이 다녀갔는데 이 센서만 조용함 1회', action: '연속 2회', todo: '센서 위치·감지 방향·배터리를 확인하세요', whenUnmeasurable: '다른 신호로도 방문을 확인하지 못하면 측정 불가' },
  { id: 'DM-11', group: 'physical', title: '명령 확인', appliesTo: ['B'], cadence: ['command'], routes: ['list', 'precheck'],
    warn: '명령 뒤 1회 미반영', action: '연속 2회', todo: '기기 연결과 전원을 확인하세요', whenUnmeasurable: '상태값이 없는 IR 기기는 측정 불가' },
  { id: 'DM-12', group: 'hub', title: 'Pi 전원', appliesTo: ['HUB'], cadence: ['on_change', 'hourly'], routes: ['list'],
    warn: '부팅 뒤 저전압 기록', action: '지금 저전압', todo: '정격 어댑터로 바꾸세요(Pi 4는 5V 3A)', whenUnmeasurable: 'Pi 전원 값을 못 읽으면 측정 불가' },
  { id: 'DM-13', group: 'hub', title: 'Pi 온도·저장 공간', appliesTo: ['HUB'], cadence: ['hourly'], routes: ['list'],
    warn: '70°C 이상 · 디스크 80% 이상', action: '디스크 90% 이상', todo: '통풍을 확인하고 오래된 기록·백업을 정리하세요', whenUnmeasurable: '온도·디스크 값이 둘 다 없으면 측정 불가' },
  { id: 'DM-14', group: 'hub', title: '허브 가동', appliesTo: ['HUB'], cadence: ['daily'], routes: ['list'],
    warn: '응답 시간·메모리 추세가 나빠짐(기준은 기록이 쌓인 뒤)', action: '—', todo: '빈 시간에 계획 재시작을 검토하세요(사람 승인)', whenUnmeasurable: '기준값을 정하기 전에는 측정 불가' },
  { id: 'DM-15', group: 'hub', title: '게이트웨이', appliesTo: ['HUB'], cadence: ['on_change'], routes: ['list'],
    warn: '—', action: '게이트웨이 문제 신호 켜짐', todo: '게이트웨이 전원·연결을 확인하세요', whenUnmeasurable: '게이트웨이가 없거나 신호가 없으면 측정 불가' },
  { id: 'DM-16', group: 'hub', title: 'HA 백업', appliesTo: ['HUB'], cadence: ['daily'], routes: ['list'],
    warn: '마지막 성공 백업 7일 초과', action: '14일 초과', todo: 'HA 백업을 확인하세요', whenUnmeasurable: 'HA에 백업 센서가 없으면 측정 불가' },
  { id: 'DM-17', group: 'hub', title: '워처 상태', appliesTo: ['HUB'], cadence: ['hourly'], routes: ['list', 'immediate'],
    warn: '보낼 대기 건수가 1시간 넘게 늘기만 함', action: 'HA 연결 끊김 10분 이상 · 상태 저장 실패', todo: 'Pi 전원·집 인터넷·HA를 확인하세요', whenUnmeasurable: '워처 상태를 받지 못하면 DM-18이 본다' },
  { id: 'DM-18', group: 'hub', title: '감시의 감시', appliesTo: ['HUB'], cadence: ['server'], routes: ['list', 'immediate'],
    warn: '—', action: '마지막 점검 기록이 2시간보다 오래됨', todo: 'Pi 전원·집 인터넷을 확인하세요', whenUnmeasurable: '없음 — 기록이 없으면 조치 필요로 본다' },
  { id: 'DM-19', group: 'master', title: '대장 ↔ HA 일치', appliesTo: ['REGISTRY'], cadence: ['daily'], routes: ['list'],
    warn: '숙소 HA 영역에 대장에 없는 새 기기', action: '대장의 A급 기기가 HA에서 사라짐', todo: '새 기기는 대장에 등록하고, 사라진 기기는 HA 영역을 확인하세요', whenUnmeasurable: 'HA 영역 목록을 못 읽으면 측정 불가' },
  { id: 'DM-20', group: 'master', title: '대장 빈칸', appliesTo: ['REGISTRY'], cadence: ['daily'], routes: ['list'],
    warn: 'A급 기기의 배터리 규격·교체일·기대 보고 간격 빈칸', action: '—', todo: '대장의 빈칸을 채우세요(예측이 정확해져요)', whenUnmeasurable: '대장이 비어 있으면 측정 불가' },
  { id: 'DM-21', group: 'master', title: '연기감지기 시험 버튼', appliesTo: ['SAFETY', 'HUMAN'], cadence: ['scheduled'], routes: ['list'],
    warn: '주기(기본 월 1회)가 됨', action: '한 주기를 넘김', todo: '연기감지기 시험 버튼을 눌러 소리를 확인하세요', whenUnmeasurable: '없음 — 기록이 없으면 지금 할 일로 본다' },
  { id: 'DM-22', group: 'master', title: '분기 현장 점검', appliesTo: ['HUMAN'], cadence: ['scheduled'], routes: ['list'],
    warn: '분기 첫날이 됨', action: '한 분기를 넘김', todo: '부착 상태·여분 배터리·허브 먼지·어댑터 정격을 확인하세요', whenUnmeasurable: '없음 — 기록이 없으면 지금 할 일로 본다' },
  // DM-23(2026-12-29 DM-Q3) — Pi 반영과 무관하게 서버가 워처에 직접 묻는다. 정기 작업(하루 두 번)과 Cloudflare 터널 알림 때
  { id: 'DM-23', group: 'hub', title: '워처 응답', appliesTo: ['HUB'], cadence: ['server'], routes: ['list', 'immediate'],
    warn: '—', action: '서버가 물었는데 응답 없음 · 집 터널 끊김 · 워처 프로그램 멈춤 · HA 끊김 · 요청 거절',
    todo: 'Pi 전원·집 인터넷·워처를 확인하고, 돌아올 때까지 퇴실·입실·청소를 직접 챙기세요', whenUnmeasurable: '워처 주소가 설정되지 않았으면 측정 불가' },
].map(check => Object.freeze(check)));

const result = (checkId, verdict, reason, extra = {}) => ({ checkId, verdict, reason, ...extra });
const elapsed = (from, now) => {
  const fromMs = timeMs(from);
  const nowMs = timeMs(now);
  return fromMs == null || nowMs == null ? null : nowMs - fromMs;
};
const fmtDuration = ms => (ms >= DAY ? `${Math.floor(ms / DAY)}일` : ms >= HOUR ? `${Math.floor(ms / HOUR)}시간` : `${Math.floor(ms / MIN)}분`);

/** 여러 규칙의 판정을 하나로 — 조치 필요 > 주의 > 정상 > 측정 불가. 하나라도 판정이 났으면 측정 불가로 덮지 않는다. */
export function combineVerdicts(verdicts) {
  const list = verdicts.filter(Boolean);
  if (list.includes(VERDICT.ACTION)) return VERDICT.ACTION;
  if (list.includes(VERDICT.WARN)) return VERDICT.WARN;
  if (list.includes(VERDICT.OK)) return VERDICT.OK;
  return list.includes(VERDICT.EXCLUDED) ? VERDICT.EXCLUDED : VERDICT.UNMEASURABLE;
}
export const verdictSeverity = verdict => SEVERITY[verdict] ?? SEVERITY.unmeasurable;

// ── 7.2 연결·보고 ────────────────────────────────────────────────────────────

const OFFLINE_LIMIT_MS = Object.freeze({ A: 30 * MIN, B: 30 * MIN, C: DAY });

/** DM-01 연결 — HA 상태가 unavailable 로 얼마나 오래 있었나. */
export function checkConnection({ grade = 'C', state = null, offlineSince = null, now = Date.now() } = {}) {
  if (state == null || state === 'unknown') return result('DM-01', VERDICT.UNMEASURABLE, 'HA가 상태를 주지 않아요');
  if (state !== 'unavailable') return result('DM-01', VERDICT.OK, '연결됨');
  const off = elapsed(offlineSince, now);
  if (off == null) return result('DM-01', VERDICT.UNMEASURABLE, '끊긴 시각을 몰라요');
  const limit = OFFLINE_LIMIT_MS[grade] ?? OFFLINE_LIMIT_MS.C;
  if (off >= limit) return result('DM-01', VERDICT.ACTION, `${fmtDuration(off)}째 끊김`, { offlineMs: off });
  return result('DM-01', VERDICT.OK, `끊긴 지 ${fmtDuration(off)} — 기준 ${fmtDuration(limit)} 전`, { offlineMs: off });
}

/** DM-02 보고 신선도 — 마지막 보고(last_reported)가 기대 간격 안인가. */
export function checkFreshness({ lastReportedAt = null, expectedIntervalHours = null, now = Date.now() } = {}) {
  if (!(expectedIntervalHours > 0)) return result('DM-02', VERDICT.UNMEASURABLE, '대장에 기대 보고 간격이 없어요');
  const age = elapsed(lastReportedAt, now);
  if (age == null) return result('DM-02', VERDICT.UNMEASURABLE, '마지막 보고 시각을 몰라요');
  const interval = expectedIntervalHours * HOUR;
  if (age > 2 * interval) return result('DM-02', VERDICT.ACTION, `${fmtDuration(age)}째 보고 없음 — 기대 간격의 2배 초과`);
  if (age > interval) return result('DM-02', VERDICT.WARN, `${fmtDuration(age)}째 보고 없음 — 기대 간격 초과`);
  return result('DM-02', VERDICT.OK, '제때 보고함');
}

/** DM-03 끊김 반복 — 24시간 안 끊김→복구 횟수. */
export function checkFlapping({ disconnectCount24h = null } = {}) {
  if (!Number.isInteger(disconnectCount24h) || disconnectCount24h < 0) return result('DM-03', VERDICT.UNMEASURABLE, '끊김 기록이 없어요');
  if (disconnectCount24h >= 10) return result('DM-03', VERDICT.ACTION, `24시간에 ${disconnectCount24h}번 끊김`);
  if (disconnectCount24h >= 3) return result('DM-03', VERDICT.WARN, `24시간에 ${disconnectCount24h}번 끊김`);
  return result('DM-03', VERDICT.OK, `24시간에 ${disconnectCount24h}번 끊김`);
}

// ── 7.3 전원·배터리 ─────────────────────────────────────────────────────────

const fromRule = (checkId, rule, extra = {}) => result(checkId, rule.verdict, rule.reason, { rule: rule.rule, ...extra });

/** DM-04 배터리 수준 — B1·B2. */
export function checkBatteryLevel({ samples = [], stage = null, now = Date.now() } = {}) {
  const rule = batteryLevelRule({ samples, stage, now });
  return fromRule('DM-04', rule, { level: rule.level });
}

/** DM-05 배터리 예측 — B3(조치 필요)와 B5(주의) 중 무거운 쪽. */
export function checkBatteryForecast({ samples = [], now = Date.now(), nextNeedAt = null, replacedOn = null, lastLifeDays = null } = {}) {
  const b3 = batteryForecastRule({ samples, now, nextNeedAt });
  const b5 = batteryLifeRule({ replacedOn, lastLifeDays, now });
  const verdict = combineVerdicts([b3.verdict, b5.verdict]);
  const main = [b3, b5].find(r => r.verdict === verdict) ?? b3;
  return result('DM-05', verdict, main.reason, { rule: main.rule, daysLeft: b3.daysLeft ?? null, reachesOn: b3.reachesOn ?? null });
}

/** DM-06 급락 — B4. */
export function checkBatteryAcceleration({ samples = [], now = Date.now() } = {}) {
  return fromRule('DM-06', batteryAccelerationRule({ samples, now }));
}

/** DM-07 비정상 소모. */
export function checkBatteryDrain({ currentPerDay = null, referencePerDay = null } = {}) {
  const rule = batteryDrainRule({ currentPerDay, referencePerDay });
  return result('DM-07', rule.verdict, rule.reason);
}

/** DM-08 배터리 값 끊김 — B6. */
export function checkBatterySilence({ lastBatteryAt = null, expectedIntervalHours, now = Date.now() } = {}) {
  return fromRule('DM-08', batterySilenceRule({ lastBatteryAt, expectedIntervalHours, now }));
}

// ── 7.4 설치·동작 ───────────────────────────────────────────────────────────

const onOff = value => (value === true || value === 'on' ? true : value === false || value === 'off' ? false : null);

/** DM-09 떼어짐 — 떼어짐 신호(device_class tamper) 켜짐. */
export function checkTamper({ tamper = null } = {}) {
  const on = onOff(tamper);
  if (on == null) return result('DM-09', VERDICT.UNMEASURABLE, '떼어짐 신호가 없어요');
  return on ? result('DM-09', VERDICT.ACTION, '떼어짐 신호 켜짐') : result('DM-09', VERDICT.OK, '붙어 있음');
}

/** DM-10 자연 발생 확인 — 다른 신호로는 사람이 다녀갔는데 이 센서만 조용했던 연속 횟수. */
export function checkNaturalTraffic({ silentVisitStreak = null } = {}) {
  if (!Number.isInteger(silentVisitStreak) || silentVisitStreak < 0) return result('DM-10', VERDICT.UNMEASURABLE, '방문을 다른 신호로 확인하지 못했어요');
  if (silentVisitStreak >= 2) return result('DM-10', VERDICT.ACTION, `사람이 다녀간 ${silentVisitStreak}번 연속 이 센서만 조용했어요`);
  if (silentVisitStreak === 1) return result('DM-10', VERDICT.WARN, '사람이 다녀갔는데 이 센서만 조용했어요');
  return result('DM-10', VERDICT.OK, '방문 때 감지함');
}

/** DM-11 명령 확인 — 시스템이 보낸 명령 뒤 상태가 바뀌지 않은 연속 횟수. 상태값이 없는 IR 기기는 측정 불가. */
export function checkCommandConfirmation({ hasState = true, unconfirmedStreak = null } = {}) {
  if (!hasState) return result('DM-11', VERDICT.UNMEASURABLE, '상태값이 없는 기기예요');
  if (!Number.isInteger(unconfirmedStreak) || unconfirmedStreak < 0) return result('DM-11', VERDICT.UNMEASURABLE, '최근 명령 기록이 없어요');
  if (unconfirmedStreak >= 2) return result('DM-11', VERDICT.ACTION, `명령 ${unconfirmedStreak}번 연속 반영 안 됨`);
  if (unconfirmedStreak === 1) return result('DM-11', VERDICT.WARN, '명령 1번 반영 안 됨');
  return result('DM-11', VERDICT.OK, '명령대로 바뀜');
}

// ── 7.5 허브·감시 ───────────────────────────────────────────────────────────

/** Raspberry Pi `vcgencmd get_throttled` 값 → { underVoltageNow, underVoltageSinceBoot, throttledNow }. 못 읽으면 null. */
export function parsePiThrottled(raw) {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && /^(0x)?[0-9a-f]+$/i.test(raw.trim().replace(/^throttled=/, ''))
    ? parseInt(raw.trim().replace(/^throttled=/, ''), 16) : NaN;
  if (!Number.isInteger(value) || value < 0) return null;
  return { underVoltageNow: Boolean(value & 0x1), throttledNow: Boolean(value & 0x4), underVoltageSinceBoot: Boolean(value & 0x10000) };
}

/** DM-12 Pi 전원. throttled: get_throttled 값, 또는 HA rpi_power 처럼 저전압 여부만 줄 때 { underVoltageNow }. */
export function checkPiPower({ throttled = null, underVoltageNow = null } = {}) {
  const bits = throttled != null ? parsePiThrottled(throttled) : underVoltageNow == null ? null : { underVoltageNow: Boolean(underVoltageNow), underVoltageSinceBoot: false };
  if (!bits) return result('DM-12', VERDICT.UNMEASURABLE, 'Pi 전원 값을 못 읽었어요');
  if (bits.underVoltageNow) return result('DM-12', VERDICT.ACTION, '지금 저전압');
  if (bits.underVoltageSinceBoot) return result('DM-12', VERDICT.WARN, '부팅 뒤 저전압 기록 있음');
  return result('DM-12', VERDICT.OK, '전원 정상');
}

/** DM-13 Pi 온도·저장 공간. */
export function checkPiThermalDisk({ temperatureC = null, diskUsedPct = null } = {}) {
  const parts = [];
  if (Number.isFinite(temperatureC)) parts.push(temperatureC >= 70 ? [VERDICT.WARN, `온도 ${temperatureC}°C`] : [VERDICT.OK, `온도 ${temperatureC}°C`]);
  if (Number.isFinite(diskUsedPct)) {
    parts.push(diskUsedPct >= 90 ? [VERDICT.ACTION, `디스크 ${diskUsedPct}%`] : diskUsedPct >= 80 ? [VERDICT.WARN, `디스크 ${diskUsedPct}%`] : [VERDICT.OK, `디스크 ${diskUsedPct}%`]);
  }
  if (!parts.length) return result('DM-13', VERDICT.UNMEASURABLE, '온도·디스크 값이 없어요');
  return result('DM-13', combineVerdicts(parts.map(p => p[0])), parts.map(p => p[1]).join(' · '));
}

/** DM-14 허브 가동 — 추세 기준은 기록이 쌓인 뒤 정한다(12절 5단계). 그 전에는 측정 불가. */
export function checkHubAging({ worsening = null } = {}) {
  if (worsening == null) return result('DM-14', VERDICT.UNMEASURABLE, '추세 기준값을 아직 정하지 않았어요');
  return worsening ? result('DM-14', VERDICT.WARN, '응답 시간·메모리 추세가 나빠지고 있어요') : result('DM-14', VERDICT.OK, '추세 정상');
}

/** DM-15 게이트웨이 문제 신호. */
export function checkGateway({ problem = null } = {}) {
  const on = onOff(problem);
  if (on == null) return result('DM-15', VERDICT.UNMEASURABLE, '게이트웨이 신호가 없어요');
  return on ? result('DM-15', VERDICT.ACTION, '게이트웨이 문제 신호 켜짐') : result('DM-15', VERDICT.OK, '게이트웨이 정상');
}

/**
 * DM-16 HA 백업 — 마지막 성공 백업이 며칠 전인가.
 * neverSucceeded: HA 백업 센서는 있는데 성공한 자동 백업이 한 번도 없다(센서 값 unknown) — 14일 초과보다 나쁘므로 조치 필요.
 */
export function checkBackup({ lastBackupAt = null, neverSucceeded = false, now = Date.now() } = {}) {
  const age = elapsed(lastBackupAt, now);
  if (age == null && neverSucceeded) return result('DM-16', VERDICT.ACTION, '성공한 자동 백업 기록이 없어요');
  if (age == null) return result('DM-16', VERDICT.UNMEASURABLE, 'HA 백업 기록을 못 읽었어요');
  if (age > 14 * DAY) return result('DM-16', VERDICT.ACTION, `마지막 백업 ${fmtDuration(age)} 전`);
  if (age > 7 * DAY) return result('DM-16', VERDICT.WARN, `마지막 백업 ${fmtDuration(age)} 전`);
  return result('DM-16', VERDICT.OK, `마지막 백업 ${fmtDuration(age)} 전`);
}

/** DM-17 워처 상태 — HA 연결(10분), 상태 저장 실패, 보낼 대기 건수가 1시간 넘게 늘기만 함. */
export function checkWatcher({ haConnected = null, haDisconnectedSince = null, statePersistenceFailed = false, pendingGrowingSince = null, now = Date.now() } = {}) {
  if (haConnected == null) return result('DM-17', VERDICT.UNMEASURABLE, '워처 상태를 받지 못했어요');
  if (statePersistenceFailed) return result('DM-17', VERDICT.ACTION, '워처가 상태를 저장하지 못해요');
  if (haConnected === false) {
    const off = elapsed(haDisconnectedSince, now);
    if (off == null || off >= 10 * MIN) return result('DM-17', VERDICT.ACTION, off == null ? 'HA 연결 끊김' : `HA 연결 끊김 ${fmtDuration(off)}`);
  }
  const growing = elapsed(pendingGrowingSince, now);
  if (growing != null && growing > HOUR) return result('DM-17', VERDICT.WARN, `보낼 기록이 ${fmtDuration(growing)}째 쌓이기만 해요`);
  if (haConnected === false) return result('DM-17', VERDICT.OK, `HA 연결 끊긴 지 ${fmtDuration(elapsed(haDisconnectedSince, now))} — 기준 10분 전`);
  return result('DM-17', VERDICT.OK, '워처 정상');
}

/** DM-18 — Pi 점검 기록을 이보다 오래 받지 못하면 조치 필요(시간) */
export const WATCHDOG_STALE_HOURS = 2;

/**
 * DM-18 감시의 감시 — 서버가 Pi 점검 실행 기록을 마지막으로 **받은** 시각(서버 시계)으로 판단한다.
 * Pi 가 적은 시각을 쓰지 않으므로 Pi 시계가 어긋나도 판정이 틀어지지 않는다.
 */
export function checkWatchdog({ lastRunReceivedAt = null, now = Date.now() } = {}) {
  const age = elapsed(lastRunReceivedAt, now);
  if (age == null) return result('DM-18', VERDICT.ACTION, '점검 기록이 한 번도 오지 않았어요');
  if (age > WATCHDOG_STALE_HOURS * HOUR) return result('DM-18', VERDICT.ACTION, `마지막 점검 기록 ${fmtDuration(age)} 전 — 점검이 멈춰 있어요`);
  return result('DM-18', VERDICT.OK, `마지막 점검 기록 ${fmtDuration(Math.max(0, age))} 전`);
}

/** 서버가 워처에 지금 상태를 물은 결과(server/watcherLiveness.js 가 HTTP 응답으로 가른다). */
export const WATCHER_RESPONSE = Object.freeze({
  ok: 'ok',
  tunnelDown: 'tunnelDown',         // Cloudflare 530 — 집 쪽 터널 연결이 하나도 없다(Pi 꺼짐·집 인터넷·터널 프로그램)
  watcherDown: 'watcherDown',       // Cloudflare 502·504 — 터널은 살아 있어(= Pi·집 인터넷 정상) 워처 프로그램만 응답하지 않는다
  unreachable: 'unreachable',       // 연결 실패·제한 시간·그 밖의 오류 응답 — 어디가 끊겼는지 모른다
  haDisconnected: 'haDisconnected', // 워처는 응답하는데 HA 에 붙어 있지 않다
  rejected: 'rejected',             // 워처가 서버 요청을 거절했다(401·403 — 공유키)
});
const WATCHER_RESPONSE_REASON = Object.freeze({
  tunnelDown: '집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나',
  watcherDown: 'Pi와 집 인터넷은 살아 있는데 워처 프로그램이 응답하지 않아요',
  unreachable: '워처가 응답하지 않아요',
  haDisconnected: '워처가 HA에 붙어 있지 않아요',
  rejected: '워처가 서버 요청을 거절했어요 — 서버와 Pi의 공유키가 달라요',
});

/**
 * 집 안 신호(2027-01-01 DM-Q5 — docs/device_maintenance.md 7.8·13절 13번) — HA 본체가 5분마다 서버에 보낸 마지막 신호로 본 집 안.
 * 서버는 집 안을 터널 하나로만 본다. 터널이 끊기면(530·응답 없음) Pi·HA·애드온·워처가 모두 안 보여 "셋 중 하나"로만 말했다.
 * HA 본체는 애드온과 따로 돌아 애드온이 꺼져도 보낸다 — 신호가 왔으면 Pi·HA·집 인터넷은 살아 있고, 끊겼으면 Pi 전원이나 집 인터넷이다.
 *   signal: none(받은 적 없음 — 설정 전) · fresh(12분 안에 받음) · lost(받았었는데 끊김)
 *   tunnel·ssh: Cloudflared·SSH 애드온 실행 상태 on/off/unknown · watcher: HA 가 같은 Pi 에서 워처에 물은 결과 ok/fail/unknown
 */
export const HOME_SIGNAL = Object.freeze({ none: 'none', fresh: 'fresh', lost: 'lost' });
export const HOME_BEACON_FRESH_MS = 12 * MIN; // 5분마다 보내니 두 번 빠지면 끊긴 것으로 본다
const HOME_FOLLOW = '돌아올 때까지 퇴실·입실·청소를 직접 챙기세요';
const kstMinuteOf = value => {
  const ms = timeMs(value);
  return ms == null ? null : new Date(ms + KST_OFFSET_MS).toISOString().slice(5, 16).replace('T', ' ');
};

/**
 * 집 안 신호로 워처 응답을 더 가른다 — 가를 것이 없으면 null(지금 문장을 그대로 쓴다).
 * @returns {{ reason: string, ask: string } | null}  ask: 사람이 할 일 한 마디(브리핑 줄·정비 항목의 할 일)
 */
export function homeSplit(watcherResponse, home) {
  const signal = home?.signal;
  if (signal !== HOME_SIGNAL.fresh && signal !== HOME_SIGNAL.lost) return null;
  const homeSide = watcherResponse === WATCHER_RESPONSE.tunnelDown || watcherResponse === WATCHER_RESPONSE.unreachable;
  if (homeSide && signal === HOME_SIGNAL.lost) {
    const last = kstMinuteOf(home.at);
    return {
      reason: `집 터널도, 집에서 오는 신호(HA)도 끊겼어요 — Pi 전원이나 집 인터넷${last ? ` · 마지막 신호 ${last}` : ''}`,
      ask: 'Pi 전원·집 인터넷을 확인해 주세요',
    };
  }
  if (signal !== HOME_SIGNAL.fresh) return null;
  const sshOff = home.ssh === 'off';
  const started = kstMinuteOf(home.haStartedAt);
  const startedNote = started ? ` · HA 켜진 시각 ${started}` : '';
  const notes = `${restartNote(home)}${home.maintenance === 'on' ? ' · 운영자가 점검 중이에요(HA "PROPOS 점검 중")' : ''}${startedNote}`;
  if (homeSide) {
    const tunnel = home.tunnel === 'off' ? '터널 애드온(Cloudflared)이 꺼져 있어요'
      : home.tunnel === 'on' ? '터널 애드온(Cloudflared)은 켜져 있는데 연결되지 않아요'
        : '집 터널이 연결되지 않아요(터널 애드온 상태는 몰라요)';
    const more = sshOff ? ' · SSH 애드온도 꺼져 있어 워처가 멈췄어요' : home.watcher === 'fail' ? ' · 워처 프로그램도 응답하지 않아요' : '';
    const askTunnel = home.tunnel === 'off' ? 'HA 화면 → 설정 → 애드온에서 Cloudflared를 시작해 주세요' : 'HA 화면 → 설정 → 애드온 → Cloudflared의 기록(로그)을 확인해 주세요';
    return { reason: `Pi·HA·집 인터넷은 살아 있어요 — ${tunnel}${more}${notes}`, ask: sshOff ? `${askTunnel}(SSH 애드온도)` : askTunnel };
  }
  if (watcherResponse !== WATCHER_RESPONSE.watcherDown) return null;
  if (sshOff) {
    return { reason: `Pi와 집 인터넷은 살아 있는데 SSH 애드온이 꺼져 워처도 멈췄어요${notes}`, ask: 'HA 화면 → 설정 → 애드온에서 SSH 애드온을 시작해 주세요' };
  }
  const inside = watcherInside(home);
  return inside ? { reason: `Pi·HA·집 인터넷은 살아 있어요 — ${inside.what}${notes}`, ask: insideAsk(inside, home) } : null;
}

/**
 * HA 가 같은 Pi 안에서 워처에 물은 결과(0-0h — curl 상태 번호와 종료 코드). 바깥에서만 502 인지, 안에서도 안 되는지를 가른다.
 *   ok(200) · rejected(401·403 — 키 거절) · refused(종료 코드 7 — 연결 거절, 워처 프로그램이 없다) · timeout(28 — 연결은 됐는데 5초 안에 답이 없다)
 */
export const WATCHER_PROBE = Object.freeze({ ok: 'ok', rejected: 'rejected', refused: 'refused', timeout: 'timeout', unknown: 'unknown' });
const RESTART_NOTE_MS = 30 * MIN; // HA 의 SSH 애드온 재시작이 이 시간 안이면 문장에 붙인다
const REVIVE_WATCHER = 'HA Terminal에서 워처를 다시 켜 주세요(런북 "워처가 죽으면 저절로 다시 켜기")';

function restartNote(home) {
  const restart = timeMs(home?.restartAt);
  const at = timeMs(home?.at);
  if (restart == null || at == null || at - restart > RESTART_NOTE_MS || restart - at > RESTART_NOTE_MS) return '';
  return ` · HA가 ${kstMinuteOf(restart)}에 SSH 애드온을 다시 시작했어요`;
}

/** 워처 응답 없음(502·504)을 집 안에서 가른다 — 순서: 일부러 멈춤 → SSH 준비 안 됨 → 같은 Pi 안의 응답 */
function watcherInside(home) {
  if (home.stopFlag === 'stop') return { what: '운영자가 워처를 일부러 멈춰 두었어요(.watcher-stop)', ask: '점검이 끝나면 .watcher-stop을 지우고 워처를 다시 켜 주세요' };
  if (home.sshPort === 'closed') return { kind: 'ssh', what: 'SSH 애드온이 켜진 채 준비되지 않아(SSH 포트 닫힘) 워처가 뜨지 못했어요', ask: 'HA 화면 → 설정 → 애드온에서 SSH 애드온을 다시 시작해 주세요' };
  switch (home.probe) {
    case WATCHER_PROBE.refused: return { what: 'SSH 애드온은 정상인데 워처 프로그램이 꺼져 있어요(같은 Pi 안에서도 연결 거절)', ask: REVIVE_WATCHER };
    case WATCHER_PROBE.timeout: return { what: '워처 프로그램이 멈춰 답하지 않아요(같은 Pi 안에서도 5초 안에 답 없음)', ask: REVIVE_WATCHER };
    case WATCHER_PROBE.ok: return { what: '같은 Pi 안에서는 워처가 답해요 — 터널에서 워처까지의 연결이 끊겼어요', ask: 'HA 화면 → 설정 → 애드온 → Cloudflared의 기록(로그)을 확인해 주세요' };
    case WATCHER_PROBE.rejected: return { what: '같은 Pi 안에서 물을 때 키가 거절돼요 — HA와 워처의 공유키가 달라요', ask: 'HA의 secrets.yaml과 /config/propos/.env.watcher의 공유키를 맞춰 주세요' };
    default: return null;
  }
}

/** SSH 준비 안 됨일 때만 HA 자동 재시작(13절 14번)과 "PROPOS 점검 중"을 할 일에 잇는다 */
function insideAsk(inside, home) {
  if (inside.kind !== 'ssh' || home.autoRestart !== 'on' || home.maintenance === 'on') return inside.ask;
  if (restartNote(home)) return `HA가 다시 시작했는데도 몇 분 안에 돌아오지 않으면 HA 화면에서 "PROPOS 점검 중"을 켜고 SSH 애드온 기록(로그)을 확인해 주세요`;
  return `HA가 10분 안에 SSH 애드온을 한 번 다시 시작해요 — 직접 보려면 먼저 HA 화면에서 "PROPOS 점검 중"을 켜고(자동 재시작이 멈춰요) ${inside.ask}`;
}

/** 누가 고쳤나(13절 14번 ⑥) — 멈춘 뒤의 HA 재시작·"PROPOS 점검 중" 기록 중 마지막 것. 둘 다 없으면 조치자 미상("저절로"라고 단정하지 않는다) */
export const RECOVERY_ACTOR = Object.freeze({ ha: 'HA가 재시작', person: '사람이 조치', unknown: '정상 복귀 · 조치자 미상' });
export function recoveryActor({ openedAt = null, home = null } = {}) {
  const opened = timeMs(openedAt);
  if (opened == null) return { actor: 'unknown', attempts: [] };
  const attempts = [['ha', home?.restartAt], ['person', home?.maintenanceAt]]
    .map(([by, value]) => [by, timeMs(value)])
    .filter(([, ms]) => ms != null && ms >= opened)
    .sort((a, b) => a[1] - b[1])
    .map(([by, ms]) => ({ by, at: new Date(ms).toISOString() }));
  return { actor: attempts.at(-1)?.by ?? 'unknown', attempts };
}

/**
 * DM-23 워처 응답 — 서버가 워처에 직접 물은 결과(Pi 점검 기록이 없어도 판정한다, 2026-12-29 DM-Q3).
 * Pi 반영 전에는 DM-17·18 이 돌지 않아 Pi 가 통째로 멈춰도 알 길이 없었다.
 * home: 집 안 신호(DM-Q5) — 있으면 끊긴 곳을 더 가르고 할 일도 그에 맞춘다.
 */
export function checkWatcherResponse({ watcherResponse = null, home = null } = {}) {
  if (watcherResponse === WATCHER_RESPONSE.ok) return result('DM-23', VERDICT.OK, '워처가 응답해요');
  const reason = WATCHER_RESPONSE_REASON[watcherResponse];
  if (reason) {
    const split = homeSplit(watcherResponse, home);
    return split ? result('DM-23', VERDICT.ACTION, split.reason, { todo: `${split.ask}. ${HOME_FOLLOW}` }) : result('DM-23', VERDICT.ACTION, reason);
  }
  return result('DM-23', VERDICT.UNMEASURABLE, '워처 주소가 없어 묻지 못했어요');
}

// ── 6절 기기 대장 + 7.6 기준 정보 ───────────────────────────────────────────

const ENTITY_ID = /^[a-z_]+\.[a-z0-9_]+$/;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * 기기 대장 한 줄을 정규화하고 검사한다(6.1). 기기 ID 는 코드에 적지 않고 이 대장(2단계에서 운영 DB)에서 읽는다.
 * @returns {{ entry: object|null, errors: string[] }}
 */
export function normalizeDeviceRegistryEntry(raw = {}) {
  const errors = [];
  const entityId = text(raw.entityId);
  const entry = {
    propertyId: text(raw.propertyId),
    entityId,
    name: text(raw.name),
    role: text(raw.role),
    grade: raw.grade,
    safety: raw.safety === true,
    hubSignal: raw.hubSignal ?? null,
    powerType: raw.powerType,
    batterySpec: text(raw.batterySpec),
    batteryEntityId: text(raw.batteryEntityId),
    tamperEntityId: text(raw.tamperEntityId),
    relatedEntityIds: Array.isArray(raw.relatedEntityIds) ? raw.relatedEntityIds.map(text).filter(Boolean) : [],
    connectionPath: raw.connectionPath,
    powerSwitchEntityId: text(raw.powerSwitchEntityId),
    installedOn: text(raw.installedOn),
    batteryReplacedOn: text(raw.batteryReplacedOn),
    lastBatteryLifeDays: raw.lastBatteryLifeDays ?? null,
    expectedReportIntervalHours: raw.expectedReportIntervalHours ?? null,
    lifecycle: raw.lifecycle ?? 'active',
  };
  if (!entry.propertyId) errors.push('숙소가 없어요');
  if (!entityId || !ENTITY_ID.test(entityId)) errors.push('HA 기기 ID 형식이 아니에요');
  if (!entry.name) errors.push('이름이 없어요');
  if (!Object.hasOwn(DEVICE_GRADES, entry.grade)) errors.push('등급은 A·B·C·HUB·REFERENCE 중 하나예요');
  if (!Object.hasOwn(POWER_TYPES, entry.powerType)) errors.push('전원 종류는 battery·mains·adapter 중 하나예요');
  if (!Object.hasOwn(CONNECTION_PATHS, entry.connectionPath)) errors.push('연결 경로가 올바르지 않아요');
  if (!Object.hasOwn(DEVICE_LIFECYCLE, entry.lifecycle)) errors.push('상태는 active·maintenance·retired 중 하나예요');
  for (const key of ['batteryEntityId', 'tamperEntityId', 'powerSwitchEntityId']) {
    if (entry[key] && !ENTITY_ID.test(entry[key])) errors.push(`${key} 형식이 아니에요`);
  }
  if (entry.relatedEntityIds.some(id => !ENTITY_ID.test(id))) errors.push('relatedEntityIds 형식이 아니에요');
  for (const key of ['installedOn', 'batteryReplacedOn']) {
    if (entry[key] && !DATE_KEY.test(entry[key])) errors.push(`${key} 는 YYYY-MM-DD 예요`);
  }
  if (entry.expectedReportIntervalHours != null && !(entry.expectedReportIntervalHours > 0)) errors.push('기대 보고 간격은 0보다 커야 해요');
  if (entry.lastBatteryLifeDays != null && !(Number.isInteger(entry.lastBatteryLifeDays) && entry.lastBatteryLifeDays > 0)) errors.push('지난 배터리 수명은 1 이상의 날 수예요');
  if (entry.safety && entry.grade !== 'A') errors.push('안전 기기는 A급이에요');
  if (entry.hubSignal != null && !Object.hasOwn(HUB_SIGNALS, entry.hubSignal)) errors.push('허브 신호가 올바르지 않아요');
  if (entry.hubSignal != null && entry.grade !== 'HUB') errors.push('허브 신호는 HUB 등급에만 있어요');
  return { entry: errors.length ? null : Object.freeze(entry), errors };
}

/** 대장 한 줄이 쓰는 HA 기기 ID 전부(본 기기·배터리·떼어짐·관련). */
export const registryEntityIds = entry => [entry.entityId, entry.batteryEntityId, entry.tamperEntityId, ...(entry.relatedEntityIds ?? [])].filter(Boolean);

/** DM-19 대장 ↔ HA 일치. entries: 그 숙소의 대장(사용 중), areaEntityIds: 그 숙소 HA 영역의 기기 ID. */
export function checkRegistryDrift({ entries = [], areaEntityIds = null } = {}) {
  if (!Array.isArray(areaEntityIds)) return result('DM-19', VERDICT.UNMEASURABLE, 'HA 영역 목록을 못 읽었어요');
  const active = entries.filter(e => e.lifecycle !== 'retired');
  const known = new Set(active.flatMap(registryEntityIds));
  const inArea = new Set(areaEntityIds);
  const missingA = active.filter(e => e.grade === 'A' && !inArea.has(e.entityId)).map(e => e.entityId);
  const unregistered = [...inArea].filter(id => !known.has(id)).sort();
  if (missingA.length) return result('DM-19', VERDICT.ACTION, `대장의 A급 기기 ${missingA.length}개가 HA에서 사라졌어요`, { missingA, unregistered });
  if (unregistered.length) return result('DM-19', VERDICT.WARN, `대장에 없는 기기 ${unregistered.length}개 — 등록 필요`, { missingA, unregistered });
  return result('DM-19', VERDICT.OK, '대장과 HA가 같아요', { missingA, unregistered });
}

/** DM-20 대장 빈칸 — A급 기기의 배터리 규격·교체일·기대 보고 간격. */
export function checkRegistryBlanks({ entries = [] } = {}) {
  const graded = entries.filter(e => e.grade === 'A' && e.lifecycle !== 'retired');
  if (!graded.length) return result('DM-20', VERDICT.UNMEASURABLE, '대장에 A급 기기가 없어요');
  const blanks = [];
  for (const e of graded) {
    const missing = [];
    if (e.powerType === 'battery' && !e.batterySpec) missing.push('배터리 규격');
    if (e.powerType === 'battery' && !e.batteryReplacedOn && !e.installedOn) missing.push('교체일');
    if (!(e.expectedReportIntervalHours > 0)) missing.push('기대 보고 간격');
    if (missing.length) blanks.push({ entityId: e.entityId, name: e.name, missing });
  }
  if (blanks.length) return result('DM-20', VERDICT.WARN, `A급 기기 ${blanks.length}개에 빈칸이 있어요`, { blanks });
  return result('DM-20', VERDICT.OK, '빈칸 없음', { blanks });
}

const kstDate = ms => new Date(ms + KST_OFFSET_MS);
const dateKeyMs = key => (DATE_KEY.test(key ?? '') ? Date.parse(`${key}T00:00:00+09:00`) : timeMs(key));

/** DM-21 연기감지기 시험 버튼 — 주기(기본 30일)가 되면 주의, 한 주기를 더 넘기면 조치 필요. 기록이 없으면 지금 할 일. */
export function checkSmokeTest({ lastTestedOn = null, periodDays = 30, now = Date.now() } = {}) {
  const last = dateKeyMs(lastTestedOn);
  if (last == null) return result('DM-21', VERDICT.WARN, '시험 버튼을 누른 기록이 없어요');
  const age = timeMs(now) - last;
  if (age >= 2 * periodDays * DAY) return result('DM-21', VERDICT.ACTION, `마지막 시험 ${Math.floor(age / DAY)}일 전 — 한 주기를 넘겼어요`);
  if (age >= periodDays * DAY) return result('DM-21', VERDICT.WARN, `마지막 시험 ${Math.floor(age / DAY)}일 전 — 시험할 때예요`);
  return result('DM-21', VERDICT.OK, `마지막 시험 ${Math.floor(age / DAY)}일 전`);
}

/** KST 분기 번호(연*4 + 분기 0~3). */
const kstQuarter = ms => {
  const d = kstDate(ms);
  return d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3);
};

/** DM-22 분기 현장 점검 — 이번 분기에 안 했으면 주의, 지난 분기도 안 했으면 조치 필요. */
export function checkQuarterlyFieldCheck({ lastCheckedOn = null, now = Date.now() } = {}) {
  const last = dateKeyMs(lastCheckedOn);
  const current = kstQuarter(timeMs(now));
  if (last == null) return result('DM-22', VERDICT.WARN, '현장 점검 기록이 없어요');
  const done = kstQuarter(last);
  if (done >= current) return result('DM-22', VERDICT.OK, '이번 분기 점검 완료');
  if (done === current - 1) return result('DM-22', VERDICT.WARN, '이번 분기 현장 점검을 할 때예요');
  return result('DM-22', VERDICT.ACTION, '한 분기를 넘겼어요');
}

// ── 실행 ────────────────────────────────────────────────────────────────────

export const CHECK_EVALUATORS = Object.freeze({
  'DM-01': checkConnection, 'DM-02': checkFreshness, 'DM-03': checkFlapping,
  'DM-04': checkBatteryLevel, 'DM-05': checkBatteryForecast, 'DM-06': checkBatteryAcceleration, 'DM-07': checkBatteryDrain, 'DM-08': checkBatterySilence,
  'DM-09': checkTamper, 'DM-10': checkNaturalTraffic, 'DM-11': checkCommandConfirmation,
  'DM-12': checkPiPower, 'DM-13': checkPiThermalDisk, 'DM-14': checkHubAging, 'DM-15': checkGateway, 'DM-16': checkBackup,
  'DM-17': checkWatcher, 'DM-18': checkWatchdog,
  'DM-19': checkRegistryDrift, 'DM-20': checkRegistryBlanks, 'DM-21': checkSmokeTest, 'DM-22': checkQuarterlyFieldCheck,
  'DM-23': checkWatcherResponse,
});

/**
 * 점검 하나를 실행한다. 정비 중(정기 재시작·펌웨어, excludedUntil 이 지금보다 뒤)이면 판정하지 않고 "제외".
 * 점검 결과에 그 점검의 할 일 문장을 붙인다.
 */
export function runDeviceCheck(checkId, input = {}) {
  const check = DEVICE_CHECKS.find(c => c.id === checkId);
  const evaluate = CHECK_EVALUATORS[checkId];
  if (!check || !evaluate) throw new Error(`알 수 없는 점검 ${checkId}`);
  const now = input.now ?? Date.now();
  const until = timeMs(input.excludedUntil);
  if (until != null && until > timeMs(now)) return result(checkId, VERDICT.EXCLUDED, '정비 중이라 점검하지 않아요', { todo: null });
  const outcome = evaluate({ ...input, now });
  const needsTodo = outcome.verdict === VERDICT.WARN || outcome.verdict === VERDICT.ACTION;
  return { ...outcome, todo: needsTodo ? (outcome.todo ?? check.todo) : null }; // 규칙이 더 정확한 할 일을 주면 그것(DM-23 집 안 신호)
}
