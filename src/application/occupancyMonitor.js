/**
 * OccupancyMonitor — 체류중 상태 감시 엔진 (Layer 3 통합)
 * 상태 머신 문서: docs/room-state-machine.md 섹션 8·9
 * 이벤트 감지 설계: docs/event-detection-design.md
 *
 * 설계 원칙:
 * - process()를 30초마다 호출하면 events[] 반환
 * - Layer 1 SensorEventGenerator → Layer 2 SuspicionTracker → Layer 3 통합
 * - getNextRoomState() / isValidTransition() 은 호출자(occupancyWatcher)가 담당
 * - 순수 타이머 기반: Date.now() 주입 → 테스트 가능
 *
 * 임계값 수정: src/config/monitoringThresholds.js
 */

import { THRESHOLDS as CFG } from '../config/monitoringThresholds.js';
import { SensorEventGenerator } from './sensorEventGenerator.js';
import { SuspicionTracker }     from './suspicionTracker.js';
import { NoiseAnomalyDetector } from './noiseAnomalyDetector.js';
import { VacantEnergyAnomalyDetector } from './vacantEnergyAnomalyDetector.js';
import { DeviceOfflineAnomalyDetector } from './deviceOfflineAnomalyDetector.js';
import { EnvironmentSensorAnomalyDetector } from './environmentSensorAnomalyDetector.js';

const MIN = 60_000;

// config → ms 단위로 변환
const T = {
  SUMMER_OUT: CFG.SUMMER_OUT,
  WINTER_OUT: CFG.WINTER_OUT,
  SUM_TEMP_MAX: CFG.SUM_TEMP_MAX,
  SUM_TEMP_MIN: CFG.SUM_TEMP_MIN,
  SUM_HUM_MAX:  CFG.SUM_HUM_MAX,
  WIN_TEMP_MIN: CFG.WIN_TEMP_MIN,
  WIN_TEMP_MAX: CFG.WIN_TEMP_MAX,
  WIN_HUM_MIN:  CFG.WIN_HUM_MIN,
  AC_ON:        CFG.AC_ON,
  AC_HIGH:      CFG.AC_HIGH,
  ENERGY_DETECT:   CFG.ENERGY_DETECT_MIN  * MIN,
  ENERGY_RESOLVE:  CFG.ENERGY_RESOLVE_MIN * MIN,
  NO_MOTION_AWAY:  CFG.NO_MOTION_AWAY_MIN * MIN,
  DOOR_OPEN:       CFG.DOOR_OPEN_MIN      * MIN,
  CHECKOUT_GRACE:  CFG.CHECKOUT_GRACE_MIN * MIN,
  FALLBACK_TEMP_DIFF_SUMMER: CFG.FALLBACK_SUMMER_DIFF,
  FALLBACK_TEMP_DIFF_WINTER: CFG.FALLBACK_WINTER_DIFF,
};

// SensorEventGenerator 설정 (ms)
const SENSOR_CFG = {
  EXIT_LOOKBACK_MS:   CFG.EXIT_LOOKBACK_MIN   * MIN,
  EXIT_NO_MOTION_MS:  CFG.EXIT_NO_MOTION_MIN  * MIN,
  ENTRY_SUSTAINED_MS: CFG.ENTRY_SUSTAINED_MIN * MIN,
};

// SuspicionTracker 설정 (ms)
const SUSPICION_CFG = {
  CHECKOUT_GRACE_MS:         CFG.CHECKOUT_GRACE_MIN         * MIN,
  EARLY_CHECKOUT_QUIET_MS:   CFG.EARLY_CHECKOUT_QUIET_MIN   * MIN,
  SUSPICION_EXPIRE_MS:       CFG.SUSPICION_EXPIRE_MIN       * MIN,
  CLEANING_SUSTAINED_MS:     CFG.CLEANING_SUSTAINED_MIN     * MIN,
  CLEANING_DONE_QUIET_MS:    CFG.CLEANING_DONE_QUIET_MIN    * MIN,
  NO_SHOW_WINDOW_MS:         CFG.NO_SHOW_WINDOW_MIN         * MIN,
  NOISE_QUIET_DB:            CFG.NOISE_QUIET_DB,
  AC_ON:                     CFG.AC_ON,
};

// ── 유틸 ────────────────────────────────────────────────────────────────────
function season(outdoorTemp) {
  if (outdoorTemp === null) return 'unknown';
  if (outdoorTemp >= T.SUMMER_OUT) return 'summer';
  if (outdoorTemp <= T.WINTER_OUT) return 'winter';
  return 'transition';
}

function indoorTemp(snap) {
  // AC 내장 센서 우선, 없으면 영역 센서 평균
  if (snap.acTemp !== null) return snap.acTemp;
  const temps = snap.indoorTemps ?? [];
  if (!temps.length) return null;
  return temps.reduce((s, r) => s + r.val, 0) / temps.length;
}

function indoorHum(snap) {
  if (snap.acHumidity !== null) return snap.acHumidity;
  const hums = snap.indoorHumidities ?? [];
  if (!hums.length) return null;
  return hums.reduce((s, r) => s + r.val, 0) / hums.length;
}

// start=0 도 유효한 타임스탬프이므로 != null 로 체크 (falsy 판별 금지)
function elapsed(start, now) { return start != null ? now - start : Infinity; }

// ── 환경 이슈 분류 헬퍼 (cognitive complexity 분산) ─────────────────────────
function summerReasons(iTemp, iHum) {
  const r = [];
  if (iTemp > T.SUM_TEMP_MAX)
    r.push(`여름 실내 ${iTemp.toFixed(1)}°C (기준 ${T.SUM_TEMP_MAX}°C 초과 — 너무 더움)`);
  if (iHum !== null && iHum > T.SUM_HUM_MAX)
    r.push(`여름 실내 습도 ${iHum}% (기준 ${T.SUM_HUM_MAX}% 초과 — 너무 습함)`);
  return r;
}

function winterReasons(iTemp, iHum) {
  const r = [];
  if (iTemp < T.WIN_TEMP_MIN)
    r.push(`겨울 실내 ${iTemp.toFixed(1)}°C (기준 ${T.WIN_TEMP_MIN}°C 미만 — 너무 추움)`);
  if (iHum !== null && iHum < T.WIN_HUM_MIN)
    r.push(`겨울 실내 습도 ${iHum}% (기준 ${T.WIN_HUM_MIN}% 미만 — 너무 건조)`);
  return r;
}

function environmentIssueTopics(seas, iTemp, iHum) {
  const topics = [];
  if (seas === 'summer') {
    if (iTemp > T.SUM_TEMP_MAX) topics.push('temperature');
    if (iHum !== null && iHum > T.SUM_HUM_MAX) topics.push('humidity');
  } else if (seas === 'winter') {
    if (iTemp < T.WIN_TEMP_MIN) topics.push('temperature');
    if (iHum !== null && iHum < T.WIN_HUM_MIN) topics.push('humidity');
  }
  return topics;
}

// ── 소음 가중치 (스펙 섹션 9) ────────────────────────────────────────────────
// CRITICAL(>85dB)×8 / HIGH(>75dB)×3 / WARN(>65dB)×1 / 이하 0
function noiseWeight(dB) {
  if (dB > 85) return 8;
  if (dB > 75) return 3;
  if (dB > 65) return 1;
  return 0;
}

// ── 에너지 낭비 분류 헬퍼 ───────────────────────────────────────────────────
function powerWasteReasons(snap, awayMs) {
  const r = [];
  if (snap.acPower > T.AC_ON && awayMs >= T.NO_MOTION_AWAY) {
    r.push(`외출 중 냉난방 가동 (${Math.round(awayMs / MIN)}분 재실 없음, 전력 ${snap.acPower}W 확인)`);
  }
  if (snap.acPower > T.AC_HIGH) {
    r.push(`고전력 냉난방 (${snap.acPower}W — 기준 ${T.AC_HIGH}W 초과)`);
  }
  return r;
}

function fallbackWasteReasons(snap, seas, iTemp) {
  if (iTemp === null || snap.outdoorTemp === null) return [];
  const diff = snap.outdoorTemp - iTemp;
  if (seas === 'summer' && iTemp < T.SUM_TEMP_MIN && diff > T.FALLBACK_TEMP_DIFF_SUMMER) {
    return [`⚠ 전력센서 없음 (추정) — 실외 ${snap.outdoorTemp}°C 대비 실내 ${iTemp.toFixed(1)}°C, 온도차 ${diff.toFixed(1)}°C → 과냉방 추정`];
  }
  if (seas === 'winter' && iTemp > T.WIN_TEMP_MAX && -diff > T.FALLBACK_TEMP_DIFF_WINTER) {
    return [`⚠ 전력센서 없음 (추정) — 실외 ${snap.outdoorTemp}°C 대비 실내 ${iTemp.toFixed(1)}°C, 온도차 ${(-diff).toFixed(1)}°C → 과난방 추정`];
  }
  return [];
}

// ── 메인 클래스 ─────────────────────────────────────────────────────────────
export class OccupancyMonitor {
  // 기존 추적 상태 (에너지·환경·소음 감지에 사용)
  energyWasteStart  = null;
  energyNormalStart = null;
  envIssueStart     = null;
  envNormalStart    = null;
  doorOpenStart          = null;
  doorOpenedAt           = null;  // 문 마지막으로 닫힌 시각 (장시간 열림 감지에 유지)
  doorOpenComplaintActive = false; // door_open complaint_detected 발화됨 → resolved 발화 조건 추적
  noMotionStart          = null;
  lastSmoke         = false;
  noiseWindow       = [];    // [{ dB, timestamp }] — 10분 슬라이딩 윈도우
  noiseSilentStart  = null;  // 소음 score 0 유지 시작 시각

  // Layer 1/2 — 새 아키텍처
  _sensorGen = new SensorEventGenerator();
  _suspicion = new SuspicionTracker();
  _noiseAnomaly = new NoiseAnomalyDetector();
  _vacantEnergyAnomaly = new VacantEnergyAnomalyDetector();
  _deviceOfflineAnomaly = new DeviceOfflineAnomalyDetector();
  _environmentSensorAnomaly = new EnvironmentSensorAnomalyDetector();

  // 되살린 문·움직임 감지 값 — 첫 판단에서 꺼져 있던 동안이 짧으면 쓰고 길면 버린다(undefined = 되살린 것 없음)
  _restoredSensorGen = undefined;
  _persistedDetection = this._detectionKey();

  /** 재시작해도 이어질 퇴실·입실 확인 대기와 감지 중인 값 (워처가 상태 파일에 저장) */
  snapshot() {
    return { ...this._suspicion.snapshot(), sensorGen: this._restoredSensorGen ?? this._sensorGen.snapshot(),
      noiseAnomaly: this._noiseAnomaly.snapshot(), vacantEnergyAnomaly: this._vacantEnergyAnomaly.snapshot(), deviceOfflineAnomaly: this._deviceOfflineAnomaly.snapshot(), environmentSensorAnomaly: this._environmentSensorAnomaly.snapshot() };
  }
  restore(raw) {
    this._suspicion.restore(raw);
    this._restoredSensorGen = raw?.sensorGen && typeof raw.sensorGen === 'object' ? raw.sensorGen : undefined;
    this._noiseAnomaly.restore(raw?.noiseAnomaly);
    this._vacantEnergyAnomaly.restore(raw?.vacantEnergyAnomaly);
    this._deviceOfflineAnomaly.restore(raw?.deviceOfflineAnomaly);
    this._environmentSensorAnomaly.restore(raw?.environmentSensorAnomaly);
    this._persistedDetection = this._detectionKey();
  }
  markPersisted() { this._noiseAnomaly.markPersisted(); this._vacantEnergyAnomaly.markPersisted(); this._deviceOfflineAnomaly.markPersisted(); this._environmentSensorAnomaly.markPersisted(); this._persistedDetection = this._detectionKey(); }
  /**
   * 저장해야 할 감지 중인 값 — 문이 열리고 닫힌 것, 나감·들어옴 후보, 나간 뒤 조용한지 세던 시각 등. 판단할 때마다 바뀌는 마지막 움직임 시각은
   * 빼서 문·나감이 바뀔 때만 곧바로 저장하게 한다(그 시각은 기다리는 동안 2분마다 저장으로 따라간다)
   */
  _detectionKey() {
    const { lastMotionAt, noMotionAt, ...door } = this._restoredSensorGen ?? this._sensorGen.snapshot();
    return JSON.stringify([door, this._suspicion.inFlight()]);
  }
  acknowledgeNoiseNormal(result) { return this._noiseAnomaly.acknowledgeNormal(result); }
  acknowledgeVacantEnergyDetected(result) { return this._vacantEnergyAnomaly.acknowledgeDetected(result); }
  acknowledgeVacantEnergyNormal(result) { return this._vacantEnergyAnomaly.acknowledgeNormal(result); }
  acknowledgeDeviceOnline(result) { return this._deviceOfflineAnomaly.acknowledgeNormal(result); }
  acknowledgeEnvironmentNormal(result) { return this._environmentSensorAnomaly.acknowledgeNormal(result); }
  /** 지금 체류에서 손님이 들어온 것이 확인됐는가 (입실 시각에 체류로 바뀐 뒤 아직 안 왔으면 false) */
  get stayEntryConfirmed() { return this._suspicion.stayEntryConfirmed; }
  get hasOpenWait() { return this._suspicion.hasOpenWait || this._noiseAnomaly.hasPendingTracking || this._vacantEnergyAnomaly.hasPendingTracking || this._deviceOfflineAnomaly.hasPendingTracking || this._environmentSensorAnomaly.hasPendingTracking; }
  get needsPersistence() { return this._noiseAnomaly.needsPersistence || this._vacantEnergyAnomaly.needsPersistence || this._deviceOfflineAnomaly.needsPersistence || this._environmentSensorAnomaly.needsPersistence || this._detectionKey() !== this._persistedDetection; }
  get awaitingArrival() { return this._suspicion.awaitingArrival; }
  get awaitingCleanerExit() { return this._suspicion.awaitingCleanerExit; }
  noteManualCleaning(type) { this._suspicion.noteManualCleaning(type); }

  /**
   * @param {object} p
   * @param {object} p.snap           - 센서 스냅샷
   * @param {{ mainStatus, subStatus }} p.roomState
   * @param {object|null} p.reservation - { checkIn?: Date, checkOut?: Date }
   * @param {number} p.now            - Date.now()
   * @param {object[]} [p.sensorsOff] - 지금 꺼져 있는 퇴실 감지 센서(문·움직임)
   * @param {object[]} [p.entrySensorsOff] - 지금 꺼져 있는 입실 감지 센서(문 + 움직임 또는 사람 조작 기기)
   * @param {object[]} [p.deviceAvailability] - 설정에 매핑된 기기의 online/offline/unknown/excluded 관측
   * @returns {{ type, subType?, severity?, reason, timestamp }[]}
   */
  process({ snap, roomState, reservation, now, sensorsOff = [], entrySensorsOff = sensorsOff, cleaning = null, vacantEnergySources = null, deviceAvailability = [] }) {
    // 모션·도어는 상태와 무관하게 항상 추적 (에너지낭비·문열림 감지용)
    this._trackMotion(snap.motionDetected, now);
    this._trackDoor(snap.doorOpen, now);

    const main = roomState?.mainStatus;
    const sub  = roomState?.subStatus;

    // 워처를 다시 켠 첫 판단 — 꺼져 있던 동안이 짧으면(10분 안) 문·움직임 감지를 이어 간다(문을 닫고 나가던 담당자·손님을 잊지 않게).
    // 길면 그사이 일을 모르니 처음부터 본다(워처는 시작할 때 HA 기록을 다시 읽지 않는다)
    if (this._restoredSensorGen !== undefined) {
      if (this._suspicion.resumesWithinGap(now)) this._sensorGen.restore(this._restoredSensorGen);
      this._restoredSensorGen = undefined;
    }

    // Layer 1: EXIT/ENTRY 시맨틱 이벤트 감지
    const sensorResult = this._sensorGen.update(snap, now, SENSOR_CFG);

    // Layer 2: 의심 → 확신 (체크인/아웃, 청소 시작/완료)
    const occupancyEvents = this._suspicion.evaluate({
      sensorResult,
      roomState,
      reservation,
      motionNow:  !!snap.motionDetected,
      acPower:    snap.acPower    ?? null,
      noiseLevel: snap.noiseLevel ?? null,
      now,
      cfg: SUSPICION_CFG,
      sensorsOff,
      entrySensorsOff,
      presenceEvidence: snap.presenceEvidence ?? null,
      cleaning,
    });
    const noiseAnomalyEvents = this._noiseAnomaly.evaluate({
      noiseLevel: snap.noiseLevel,
      stayId: reservation?.stayId ?? null,
      eligible: main === 'OCCUPIED' && this._suspicion.stayEntryConfirmed,
      now,
    });
    // 청소 끝 뒤 담당자가 나간 것을 확인하기 전(기다리는 중, 또는 못 봐 운영자에게 넘김 — 다음 일정까지)엔 빈방이 아니다 — 정비·청소 중처럼
    // 빈방 에너지 낭비를 보지 않고 그동안 세던 시간도 버린다. 나간 것을 확인하면 처음부터 30분을 센다(PREP-07)
    const vacancyUnconfirmed = this._suspicion.vacancyUnconfirmed;
    if (vacancyUnconfirmed) this._vacantEnergyAnomaly.discardUndetected();
    const vacantEnergyEvents = this._vacantEnergyAnomaly.evaluate({
      activeSources: vacantEnergySources,
      eligible: main === 'VACANT' && ['CLEANING_FINISHED', 'ENERGY_WASTE'].includes(sub) && !vacancyUnconfirmed,
      targetEnded: main === 'OCCUPIED',
      now,
    });
    const deviceOfflineEvents = this._deviceOfflineAnomaly.evaluate({ devices: deviceAvailability, now });
    const seas = season(snap.outdoorTemp);
    const iTemp = indoorTemp(snap);
    const iHum = indoorHum(snap);
    const environmentSensorEvents = this._environmentSensorAnomaly.evaluate({
      issueTopics: environmentIssueTopics(seas, iTemp, iHum),
      stayId: reservation?.stayId ?? null,
      eligible: main === 'OCCUPIED' && this._suspicion.stayEntryConfirmed,
      observed: iTemp !== null && seas !== 'unknown',
      now,
    });

    // All preparation outcomes permit check-in. Sensor optimization has its own
    // controller and keeps running when guests arrive before it finishes.
    if (main === 'PRE_STAY_READY' || main === 'VACANT') {
      return [...occupancyEvents, ...noiseAnomalyEvents, ...vacantEnergyEvents, ...deviceOfflineEvents, ...environmentSensorEvents]; // scheduled_checkin_reached, early_checkin_suspected or []
    }

    // CLEANING: 청소 시작/완료 감지만
    if (main === 'CLEANING') {
      return [...occupancyEvents, ...noiseAnomalyEvents, ...vacantEnergyEvents, ...deviceOfflineEvents, ...environmentSensorEvents]; // 청소 일정 전환·실제 청소 기록·담당자 미감지, 또는 (일정 없으면) cleaning_started/finished
    }

    // OCCUPIED: 체크아웃(새 로직) + 기존 이벤트 통합
    if (main === 'OCCUPIED') {
      // 입실 시각에 체류로 바뀌어도 손님이 들어온 것이 확인되기 전엔 빈방이다 — 입실 준비로 켜 둔 에어컨이
      // "체류 중 에너지 낭비"로 잡히지 않게, 그동안은 안전 점검(연기·문 열림)만 한다
      if (!this._suspicion.stayEntryConfirmed) {
        this.energyWasteStart = null; this.energyNormalStart = null;
        this.envIssueStart = null; this.envNormalStart = null;
        this.noiseWindow = []; this.noiseSilentStart = null;
        return [...occupancyEvents, ...noiseAnomalyEvents, ...vacantEnergyEvents, ...deviceOfflineEvents, ...environmentSensorEvents, ...this._smoke(snap, sub, now), ...this._doorOpen(sub, now)];
      }
      return [
        ...occupancyEvents,   // scheduled_checkout_reached (먼저 배치 — 우선 상태 전환)
        ...noiseAnomalyEvents,
        ...vacantEnergyEvents,
        ...deviceOfflineEvents,
        ...environmentSensorEvents,
        ...this._smoke(snap, sub, now),
        ...this._noise(snap, sub, now),
        ...this._environment(seas, iTemp, iHum, sub, now),
        ...this._energyWaste(snap, sub, seas, iTemp, now),
        ...this._doorOpen(sub, now),
      ];
    }

    return [...noiseAnomalyEvents, ...vacantEnergyEvents, ...deviceOfflineEvents, ...environmentSensorEvents];
  }

  // ── 1. 연기 감지 ─────────────────────────────────────────────────────────
  _smoke(snap, sub, now) {
    const on = snap.smokeDetected;
    const was = this.lastSmoke;
    this.lastSmoke = on;

    if (on && !was) {
      return [{ type: 'complaint_detected', subType: 'smoke', severity: 'CRITICAL',
        reason: '연기 감지기 작동 — 화재 또는 연기 발생', timestamp: now }];
    }
    if (!on && was && (sub === 'ISSUE_COMPLAINT' || sub === 'ISSUE_AND_ENERGY')) {
      return [{ type: 'complaint_resolved', subType: 'smoke',
        reason: '연기 감지 해제', timestamp: now }];
    }
    return [];
  }

  // ── 2. 소음 민원 (슬라이딩 윈도우 10분, 가중치 점수) ──────────────────────
  _noise(snap, sub, now) {
    if (snap.noiseLevel === null || snap.noiseLevel === undefined) return [];

    const WINDOW_MS     = 10 * MIN;
    const SCORE_TRIGGER = 8;
    const hasComplaint  = sub === 'ISSUE_COMPLAINT' || sub === 'ISSUE_AND_ENERGY';

    // 슬라이딩 윈도우 갱신: 현재 측정값 추가 후 10분 초과 항목 제거
    this.noiseWindow.push({ dB: snap.noiseLevel, timestamp: now });
    this.noiseWindow = this.noiseWindow.filter(e => now - e.timestamp < WINDOW_MS);

    const score = this.noiseWindow.reduce((s, e) => s + noiseWeight(e.dB), 0);

    if (score >= SCORE_TRIGGER) {
      this.noiseSilentStart = null;
      if (!hasComplaint) {
        const maxDB    = Math.max(...this.noiseWindow.map(e => e.dB));
        const severity = maxDB > 85 ? 'CRITICAL' : maxDB > 75 ? 'HIGH' : 'WARN';
        return [{ type: 'complaint_detected', subType: 'noise', severity,
          reason: `소음 민원 — ${Math.round(maxDB)}dB (10분 누적 점수 ${score})`,
          timestamp: now }];
      }
    } else {
      if (score === 0) {
        if (this.noiseSilentStart === null) this.noiseSilentStart = now;
        if (hasComplaint && elapsed(this.noiseSilentStart, now) >= WINDOW_MS) {
          return [{ type: 'complaint_resolved', subType: 'noise',
            reason: '소음 10분간 정상 범위(65dB 미만) 유지', timestamp: now }];
        }
      } else {
        // score > 0 이지만 임계값 미달 — 침묵 타이머 리셋
        this.noiseSilentStart = null;
      }
    }
    return [];
  }

  // ── 4. 실내 환경 (온습도 적정범위) ────────────────────────────────────────
  _environment(seas, iTemp, iHum, sub, now) {
    if (iTemp === null || seas === 'unknown') return [];

    let reasons = [];
    if (seas === 'summer')      reasons = summerReasons(iTemp, iHum);
    else if (seas === 'winter') reasons = winterReasons(iTemp, iHum);

    const isIssue     = reasons.length > 0;
    const hasComplaint = sub === 'ISSUE_COMPLAINT' || sub === 'ISSUE_AND_ENERGY';

    if (isIssue) {
      if (this.envIssueStart === null) this.envIssueStart = now;
      this.envNormalStart = null;
      if (!hasComplaint && elapsed(this.envIssueStart, now) >= T.ENERGY_DETECT) {
        return [{ type: 'complaint_detected', subType: 'environment', severity: 'HIGH',
          reason: reasons.join(' / '), timestamp: now }];
      }
    } else {
      this.envIssueStart = null;
      if (this.envNormalStart === null) this.envNormalStart = now;
      if (hasComplaint && elapsed(this.envNormalStart, now) >= T.ENERGY_RESOLVE) {
        return [{ type: 'complaint_resolved', subType: 'environment',
          reason: '실내 온습도 정상 범위 복귀', timestamp: now }];
      }
    }
    return [];
  }

  // ── 5. 에너지 낭비 ────────────────────────────────────────────────────────
  _energyWaste(snap, sub, seas, iTemp, now) {
    // noMotionStart=null 은 "모션 있음"을 의미 → 0ms 로 처리
    const awayMs  = this.noMotionStart !== null ? elapsed(this.noMotionStart, now) : 0;
    const reasons = snap.acPower !== null
      ? powerWasteReasons(snap, awayMs)
      : fallbackWasteReasons(snap, seas, iTemp);

    const isWaste  = reasons.length > 0;
    const hasWaste = sub === 'ENERGY_WASTE' || sub === 'ISSUE_AND_ENERGY';

    this._tickWasteTimers(isWaste, now);

    if (isWaste && !hasWaste && elapsed(this.energyWasteStart, now) >= T.ENERGY_DETECT) {
      return [{ type: 'energy_waste_detected', reason: reasons.join(' / '), timestamp: now }];
    }
    if (!isWaste && hasWaste && elapsed(this.energyNormalStart, now) >= T.ENERGY_RESOLVE) {
      return [{ type: 'energy_waste_resolved', reason: '에너지 낭비 조건 해소', timestamp: now }];
    }
    return [];
  }

  _tickWasteTimers(isWaste, now) {
    if (isWaste) {
      if (this.energyWasteStart === null) this.energyWasteStart = now;
      this.energyNormalStart = null;
    } else {
      this.energyWasteStart = null;
      if (this.energyNormalStart === null) this.energyNormalStart = now;
    }
  }

  // ── 6. 장시간 문열림 ─────────────────────────────────────────────────────
  _doorOpen(sub, now) {
    const open = elapsed(this.doorOpenStart, now);
    const hasComplaint = sub === 'ISSUE_COMPLAINT' || sub === 'ISSUE_AND_ENERGY';

    if (!hasComplaint && this.doorOpenStart !== null && open >= T.DOOR_OPEN) {
      this.doorOpenComplaintActive = true;
      const min = Math.round(open / MIN);
      return [{ type: 'complaint_detected', subType: 'door_open', severity: 'WARN',
        reason: `현관문 ${min}분 이상 열림`, timestamp: now }];
    }
    // door_open으로 complaint가 발생했고, 문이 닫혔으며, 민원 상태가 유지 중 → 해소
    if (this.doorOpenComplaintActive && hasComplaint && this.doorOpenStart === null) {
      this.doorOpenComplaintActive = false;
      return [{ type: 'complaint_resolved', subType: 'door_open',
        reason: '현관문 닫힘', timestamp: now }];
    }
    return [];
  }

  // ── 내부 트래킹 ──────────────────────────────────────────────────────────
  _trackMotion(detected, now) {
    if (detected) { this.noMotionStart = null; }
    else if (this.noMotionStart === null) { this.noMotionStart = now; }
  }

  _trackDoor(open, now) {
    if (open) {
      if (this.doorOpenStart === null) this.doorOpenStart = now;
    } else {
      if (this.doorOpenStart !== null) this.doorOpenedAt = now; // 닫힌 시각 기록
      this.doorOpenStart = null;
    }
  }
}
