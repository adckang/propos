/**
 * 기기 원인 추정표 DMC-01~11 — docs/device_maintenance.md 8절.
 *
 * 위에서부터 먼저 맞는 규칙을 쓴다. 넓은 범위를 설명하는 원인(Pi·클라우드·숙소 전체)이 먼저이고, 그런 원인이 맞으면
 * 그 아래 기기들은 따로 알리지 않고 한 건으로 묶는다(알림 폭주 방지, ISA-18.2). 어느 규칙에도 맞지 않으면 "원인 미상"으로
 * 사람에게 넘긴다(DEC-11) — 단정하지 않는다. 같은 입력이면 같은 결과다(LLM 없음).
 *
 * 입력(진단 순간의 모습):
 *   devices: [{ entityId, propertyId, name, grade('A'|'B'|'C'|'REFERENCE'), kind('bulb'|'plug'|'sensor'|...), connectionPath,
 *               offline, offlineSince, batteryBeforeOffline, batteryDeclining, batteryLevel, tamper, powerSwitchOff,
 *               disconnectCount24h, drainRatio, recurrences30d, batterySpec }]
 *   watcher: { haConnected, runStale }   — haConnected: 워처가 보고한 HA 연결, runStale: 서버가 본 DM-18
 *   hub:     { underVoltageNow, underVoltageSinceBoot, brownoutReboot, frequentRestarts, agingTrend }
 */
import { BATTERY_RULES, timeMs } from './deviceBatteryDomain.js';

export const CERTAINTY = Object.freeze({ CONFIRMED: 'confirmed', ESTIMATED: 'estimated', UNKNOWN: 'unknown' });

export const CAUSE_RULES = Object.freeze({
  GROUP_SHARE: 0.8,          // "대부분" = 80% 이상
  GROUP_WINDOW_MS: 5 * 60_000, // "5분 안에 함께"
  GROUP_MIN_DEVICES: 3,      // 기기 2개가 함께 끊긴 것을 "전체"라고 부르지 않는다
  FLAP_WARN: 3,              // DM-03 주의와 같은 기준
  DRAIN_RATIO: 2,
  RECURRENCE_LIMIT: 2,       // 조치 뒤 30일 안에 같은 증상 2번
});

/** 원인 정의 — 순서가 우선순위다(8절 표의 위에서부터). */
export const DEVICE_CAUSES = Object.freeze([
  { id: 'DMC-07', scope: 'all', cause: '집 Pi·HA·집 인터넷', action: 'Pi 전원·집 인터넷을 확인하세요' },
  { id: 'DMC-06', scope: 'tuya', cause: 'Tuya 클라우드 또는 HA의 Tuya 연동', action: '기다려 보고, 길어지면 HA에서 Tuya 연동을 다시 읽으세요' },
  { id: 'DMC-05', scope: 'property', cause: '숙소 인터넷 또는 전원', action: '공유기·차단기를 확인하고, 체류 중이면 손님에게 연락하세요' },
  { id: 'DMC-02', scope: 'device', cause: '떼어짐·덮개 열림', action: '현장에서 부착 상태를 확인하세요' },
  { id: 'DMC-01', scope: 'device', cause: '배터리 방전', action: '배터리를 교체하세요' },
  { id: 'DMC-08', scope: 'hub', cause: '어댑터 전력 부족', action: '정격 어댑터로 바꾸세요(Pi 4는 5V 3A)' },
  { id: 'DMC-04', scope: 'device', cause: '사람이 전원을 끔', action: '입실 전이면 벽 스위치를 켜 두세요', countsAsFault: false },
  { id: 'DMC-03', scope: 'device', cause: '신호 약함', action: '공유기와의 거리·장애물을 확인하고 중계기를 검토하세요' },
  { id: 'DMC-09', scope: 'hub', cause: '소프트웨어 노화', action: '빈 시간에 계획 재시작을 검토하세요(사람 승인)' },
  { id: 'DMC-10', scope: 'device', cause: '기기 고장', action: '기기 교체를 검토하세요' },
  { id: 'DMC-11', scope: 'device', cause: '원인 미상', action: '현장에서 확인한 뒤 원인을 골라 닫아 주세요' },
].map(c => Object.freeze({ countsAsFault: true, ...c })));

const causeDef = id => DEVICE_CAUSES.find(c => c.id === id);
const MANAGED = new Set(['A', 'B', 'C']);
const isFlapping = d => Number.isInteger(d.disconnectCount24h) && d.disconnectCount24h >= CAUSE_RULES.FLAP_WARN;
const isSymptomatic = d => MANAGED.has(d.grade) && (d.offline === true || d.tamper === true || isFlapping(d));

function finding(id, certainty, evidence, devices, extra = {}) {
  const def = causeDef(id);
  return {
    causeId: id,
    cause: def.cause,
    certainty,
    evidence,
    action: extra.action ?? def.action,
    scope: def.scope,
    countsAsFault: def.countsAsFault,
    propertyId: extra.propertyId ?? null,
    entityIds: devices.map(d => d.entityId).sort(),
    names: devices.map(d => d.name ?? d.entityId),
  };
}

/** 끊긴 기기들이 5분 안에 함께 끊겼나. 끊긴 시각을 모르는 기기가 있으면 함께라고 하지 않는다. */
function offlineTogether(devices) {
  const times = devices.map(d => timeMs(d.offlineSince));
  if (!times.length || times.some(t => t == null)) return false;
  return Math.max(...times) - Math.min(...times) <= CAUSE_RULES.GROUP_WINDOW_MS;
}

/** 무리 중 함께 끊긴 비율이 기준 이상인가 — { matched, offline, total } */
function groupOutage(devices) {
  const offline = devices.filter(d => d.offline === true);
  const matched = devices.length > 0
    && offline.length >= CAUSE_RULES.GROUP_MIN_DEVICES
    && offline.length / devices.length >= CAUSE_RULES.GROUP_SHARE
    && offlineTogether(offline);
  return { matched, offline, total: devices.length };
}

/**
 * 진단: 지금의 모습 → 원인 목록. 기기 하나는 원인 하나에만 들어간다(넓은 원인이 먼저 가져간다).
 * @returns {{ findings: object[] }}
 */
export function inferDeviceCauses({ devices = [], watcher = {}, hub = {} } = {}) {
  const findings = [];
  const claimed = new Set();
  const claim = list => list.forEach(d => claimed.add(d.entityId));
  const all = devices.filter(d => d && d.entityId);
  const offlineManaged = () => all.filter(d => MANAGED.has(d.grade) && d.offline === true && !claimed.has(d.entityId));

  // DMC-07 — 집 Pi·HA·집 인터넷
  const everywhere = groupOutage(all);
  const paths = new Set(everywhere.offline.map(d => d.connectionPath).filter(Boolean));
  if (watcher.haConnected === false) {
    const group = offlineManaged();
    findings.push(finding('DMC-07', CERTAINTY.CONFIRMED, '워처가 HA 연결 끊김을 보고했어요', group));
    claim(group);
  } else if (watcher.runStale === true) {
    const group = offlineManaged();
    findings.push(finding('DMC-07', CERTAINTY.ESTIMATED, '서버가 Pi 점검 기록을 2시간 넘게 못 받았어요', group));
    claim(group);
  } else if (everywhere.matched && paths.size >= 2) {
    const group = offlineManaged();
    findings.push(finding('DMC-07', CERTAINTY.ESTIMATED, `모든 장소의 기기 ${everywhere.offline.length}개가 5분 안에 함께 끊겼어요`, group));
    claim(group);
  }

  // DMC-06 — Tuya 클라우드(다른 장소의 비교용 Tuya 기기까지 함께 끊김, HA 연결은 정상)
  const tuya = all.filter(d => d.connectionPath === 'tuya_cloud');
  const tuyaOutage = groupOutage(tuya);
  const tuyaPlaces = new Set(tuyaOutage.offline.map(d => d.propertyId));
  if (watcher.haConnected !== false && tuyaOutage.matched && tuyaPlaces.size >= 2) {
    const group = offlineManaged().filter(d => d.connectionPath === 'tuya_cloud');
    if (group.length) {
      findings.push(finding('DMC-06', CERTAINTY.ESTIMATED, `다른 장소 Tuya 기기도 함께 끊겼고 HA 연결은 정상이에요(${tuyaOutage.offline.length}/${tuyaOutage.total})`, group));
      claim(group);
    }
  }

  // DMC-05 — 한 숙소 전체(다른 장소는 정상)
  const properties = [...new Set(all.filter(d => MANAGED.has(d.grade)).map(d => d.propertyId))].sort();
  for (const propertyId of properties) {
    const own = all.filter(d => d.propertyId === propertyId && MANAGED.has(d.grade));
    const outage = groupOutage(own);
    const elsewhere = all.filter(d => d.propertyId !== propertyId);
    const elsewhereFine = elsewhere.length > 0 && elsewhere.every(d => d.offline !== true);
    if (!outage.matched || !elsewhereFine) continue;
    const group = outage.offline.filter(d => !claimed.has(d.entityId));
    if (!group.length) continue;
    findings.push(finding('DMC-05', CERTAINTY.ESTIMATED, `이 숙소 기기 ${outage.total}개 중 ${outage.offline.length}개가 5분 안에 함께 끊겼고 다른 장소는 정상이에요`, group, { propertyId }));
    claim(group);
  }

  // 기기 하나하나 — DMC-02 → 01 → 04 → 03 → 10 → 11
  for (const d of all.filter(x => isSymptomatic(x) && !claimed.has(x.entityId)).sort((a, b) => (a.entityId < b.entityId ? -1 : 1))) {
    findings.push(diagnoseDevice(d));
    claimed.add(d.entityId);
  }

  // 허브 — DMC-08 → 09
  const hubFinding = diagnoseHub(hub);
  if (hubFinding) findings.push(hubFinding);
  return { findings };
}

function diagnoseDevice(d) {
  const extra = { propertyId: d.propertyId ?? null };
  if (d.tamper === true) return finding('DMC-02', CERTAINTY.CONFIRMED, '떼어짐 신호가 켜졌어요', [d], extra);
  if (d.offline === true) {
    if (Number.isFinite(d.batteryBeforeOffline) && d.batteryBeforeOffline <= BATTERY_RULES.CONFIRMED_LOW_PCT) {
      return finding('DMC-01', CERTAINTY.CONFIRMED, `끊기기 전 배터리 ${d.batteryBeforeOffline}%`, [d], { ...extra, action: batteryAction(d) });
    }
    if (d.batteryDeclining === true) return finding('DMC-01', CERTAINTY.ESTIMATED, '직전 14일 배터리가 계속 줄었어요', [d], { ...extra, action: batteryAction(d) });
    if (d.powerSwitchOff === true) return finding('DMC-04', CERTAINTY.ESTIMATED, '연결된 벽 스위치가 꺼져 있어요', [d], extra);
  }
  if (isFlapping(d)) {
    const batteryOk = !(Number.isFinite(d.batteryLevel) && d.batteryLevel <= BATTERY_RULES.DANGER_PCT);
    const fastDrain = d.drainRatio >= CAUSE_RULES.DRAIN_RATIO;
    if (batteryOk || fastDrain) {
      const evidence = fastDrain ? `24시간에 ${d.disconnectCount24h}번 끊겼다 붙고, 배터리가 같은 종류보다 ${d.drainRatio}배 빨리 닳아요` : `24시간에 ${d.disconnectCount24h}번 끊겼다 붙었고 배터리는 괜찮아요`;
      return finding('DMC-03', CERTAINTY.ESTIMATED, evidence, [d], extra);
    }
  }
  if (Number.isInteger(d.recurrences30d) && d.recurrences30d >= CAUSE_RULES.RECURRENCE_LIMIT) {
    return finding('DMC-10', CERTAINTY.ESTIMATED, `조치 뒤 30일 안에 같은 증상이 ${d.recurrences30d}번 다시 생겼어요`, [d], extra);
  }
  return finding('DMC-11', CERTAINTY.UNKNOWN, '', [d], extra);
}

function diagnoseHub(hub = {}) {
  const hubDevice = [{ entityId: 'hub', name: '집 Pi' }];
  if (hub.underVoltageNow === true) return finding('DMC-08', CERTAINTY.CONFIRMED, '지금 저전압이에요', hubDevice);
  if (hub.underVoltageSinceBoot === true || hub.brownoutReboot === true || hub.frequentRestarts === true) {
    const evidence = hub.brownoutReboot ? '재부팅 이유가 전압 저하예요' : hub.underVoltageSinceBoot ? '부팅 뒤 저전압 기록이 있어요' : '자주 재시작해요';
    return finding('DMC-08', CERTAINTY.ESTIMATED, evidence, hubDevice);
  }
  if (hub.agingTrend === true) return finding('DMC-09', CERTAINTY.ESTIMATED, '켜진 시간이 길고 응답이 느려지는 추세예요', hubDevice);
  return null;
}

const batteryAction = d => (d.batterySpec ? `배터리를 교체하세요(${d.batterySpec})` : causeDef('DMC-01').action);

/**
 * 알림 문장 틀 하나(Google SRE — 증상을 먼저): `증상 — 추정 원인: ○○ (근거) · 할 일: ○○`.
 * 확실함이 "확정"이면 "원인:", "추정"이면 "추정 원인:", 원인 미상이면 단정하지 않는다.
 */
export function formatDeviceAlert(symptom, f) {
  const head = String(symptom ?? '').trim();
  const evidence = f.evidence ? ` (${f.evidence})` : '';
  const tail = ` · 할 일: ${f.action}`;
  if (f.certainty === CERTAINTY.UNKNOWN) return `${head} — 원인 미상${tail}`;
  const label = f.certainty === CERTAINTY.CONFIRMED ? '원인' : '추정 원인';
  return `${head} — ${label}: ${f.cause}${evidence}${tail}`;
}
