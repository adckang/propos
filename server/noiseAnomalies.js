/** RF-25 두 번째 정본 감지기 — 체류 중 소음 임계값 초과 3분 지속. */
import { AppError } from '../src/domain/appError.js';
import { formatAnomalyTimingCriterion } from '../src/domain/anomalyPolicyDomain.js';
import {
  NOISE_ANOMALY_DETECTION_MINUTES as NOISE_DETECTION_MINUTES,
  NOISE_ANOMALY_THRESHOLD_DB as NOISE_THRESHOLD_DB,
} from '../src/application/noiseAnomalyDetector.js';
import {
  buildAnomalyIncidentKey,
  confirmAnomalyStabilized,
  endAnomaly,
  markAnomalyConditionCleared,
  openAnomaly,
} from './anomalyRepository.js';

// 기준값은 Pi 감지기가 정한다 — 서버는 받은 기록이 같은 기준인지 확인만 한다. 숫자를 여기 따로 적지 않는다(봇 지도 STA.4.1, MP-7 K9)
const DETECTION_MS = NOISE_DETECTION_MINUTES * 60_000;

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}이 필요합니다`);
  return value.trim();
}

function iso(value, label) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error(`${label} 시각이 올바르지 않습니다`);
  return new Date(time).toISOString();
}

const shown = value => (Number.isFinite(Number(value)) ? Number(value) : '?');
// 기준이 다르면 422 — Pi 는 그 기록만 따로 두고 다음 기록을 보낸다(500 이면 대기열 맨 앞에서 뒤의 기록을 모두 막는다).
// 오류 경계가 서버 오류 기록에 남겨 밤 결산 한 줄로 사람에게 넘긴다 — 기준을 바꾼 뒤 Pi 파일을 옮기기 전에 생긴다(DEC-41)
function validateCriterion(data) {
  if (Number(data?.thresholdDb) !== NOISE_THRESHOLD_DB
    || Number(data?.detectionMinutes) !== NOISE_DETECTION_MINUTES) {
    throw new AppError('ANOMALY_CRITERION_MISMATCH',
      `소음 감지 기준이 서버와 달라요 — Pi ${shown(data?.thresholdDb)}dB·${shown(data?.detectionMinutes)}분, 서버 ${NOISE_THRESHOLD_DB}dB·${NOISE_DETECTION_MINUTES}분`,
      { status: 422 });
  }
}

export function formatNoiseCriterion(stabilizationMinutes) {
  return `${NOISE_THRESHOLD_DB}dB 초과 · ${formatAnomalyTimingCriterion({
    detectionMinutes: NOISE_DETECTION_MINUTES,
    stabilizationMinutes: Number(stabilizationMinutes),
  })}`;
}

function incidentKey(propertyId, stayId) {
  return buildAnomalyIncidentKey({ type: 'noise', propertyId, stayId });
}

/**
 * events 표에 저장된 Pi 신호를 이상 생명주기에 반영한다. 같은 eventId 재처리는
 * 이력의 sourceEventKey 중복 방지로 안전하다.
 */
export async function reconcileNoiseSignal(pool, input) {
  const eventId = required(input?.eventId, '이벤트');
  const propertyId = required(input?.propertyId, '숙소');
  const type = required(input?.type, '이벤트 유형');
  const observedAt = iso(input?.occurredAt, '관측');
  const data = input?.data ?? {};
  const stayId = required(data.stayId, '내부 숙박');
  const key = incidentKey(propertyId, stayId);

  if (type === 'noise_threshold_sustained') {
    validateCriterion(data);
    const startedAt = iso(data.thresholdStartedAt, '임계값 초과 시작');
    const detectedAt = new Date(Date.parse(startedAt) + DETECTION_MS).toISOString();
    if (Date.parse(detectedAt) > Date.parse(observedAt)) throw new Error('소음 지속 관측 시간이 감지 기준보다 짧습니다');
    const opened = await openAnomaly(pool, {
      propertyId,
      type: 'noise',
      stayId,
      sourceType: 'event',
      sourceRef: eventId,
      sourceEventKey: `noise-sustained:${eventId}`,
      occurredAt: detectedAt,
    });
    return {
      complete: false,
      opened: opened.created,
      resumed: opened.resumed,
      anomalyId: opened.anomaly.id,
      alertLabel: opened.created || opened.resumed
        ? `소음 이상 — ${formatNoiseCriterion(opened.anomaly.stabilization_minutes)}`
        : null,
    };
  }

  if (type === 'noise_threshold_normal') {
    validateCriterion(data);
    const normalStartedAt = iso(data.normalStartedAt, '정상 시작');
    if (Date.parse(normalStartedAt) > Date.parse(observedAt)) throw new Error('정상 시작이 관측 시각보다 늦습니다');
    const cleared = await markAnomalyConditionCleared(pool, {
      incidentKey: key,
      sourceEventKey: `noise-normal-start:${eventId}`,
      occurredAt: normalStartedAt,
      restartStabilization: data.restartStabilization === true,
    });
    if (!cleared.found) return { complete: true, resolved: false };
    if (cleared.ignored === 'OUT_OF_ORDER') return { complete: true, resolved: false, ignored: 'OUT_OF_ORDER' };
    if (cleared.resolved) return { complete: true, resolved: true };
    const confirmed = await confirmAnomalyStabilized(pool, {
      incidentKey: key,
      sourceEventKey: `noise-normal-observed:${eventId}`,
      observedAt,
    });
    if (confirmed.resolved) return { complete: true, resolved: true };
    if (confirmed.state && confirmed.state !== 'STABILIZING') {
      return { complete: true, resolved: false, ignored: confirmed.state };
    }
    return {
      complete: false,
      resolved: false,
      eligibleAt: confirmed.eligibleAt
        ?? new Date(Date.parse(normalStartedAt) + Number(cleared.stabilizationMinutes ?? 0) * 60_000).toISOString(),
    };
  }

  if (type === 'noise_tracking_ended') {
    const ended = await endAnomaly(pool, {
      incidentKey: key,
      state: 'UNRESOLVED_ENDED',
      sourceEventKey: `noise-stay-ended:${eventId}`,
      occurredAt: observedAt,
      details: { reason: 'STAY_ENDED' },
    });
    return { complete: true, ended: ended.ended === true, resolved: false };
  }

  throw new Error(`알 수 없는 소음 이상 신호: ${type}`);
}
