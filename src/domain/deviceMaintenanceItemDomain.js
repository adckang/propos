/**
 * 정비 항목의 일생 — docs/device_maintenance.md 10.2절.
 *
 * 점검 결과 하나(점검 번호 × 대상)가 들어오면, 그 문제의 진행 중인 항목과 최근 끝난 항목을 보고 무엇을 할지 정한다.
 * 순수 함수다 — DB 에 쓰는 일은 server/deviceHealthStore.js 가 한다.
 *
 *   열림 ─▶ 예정 ─▶ 조치함(원인 고르기) ─▶ 확인됨(다음 점검이 정상)
 *     ├─▶ 정상 복귀(화면에서 조치하지 않았는데 돌아옴 — 누가 고쳤는지는 이력의 recovery_actor: HA가 재시작·사람이 조치·조치자 미상)
 *     ├─▶ 보류(사유 + 만료일, 만료되면 다시 열림)
 *     └── 30일 안 같은 기기·같은 증상 ◀── 재발로 이어 붙임
 *
 * - 같은 문제는 한 항목이다. 진행 중인 항목이 있으면 새로 만들지 않고 그 항목을 고친다.
 * - 끝난 항목은 다시 열지 않는다. 재발은 새 항목이 recurrenceOf 로 잇는다.
 * - 측정 불가·제외는 항목을 바꾸지 않는다 — 값을 못 받았다고 열린 문제를 닫지 않는다.
 */
import { VERDICT } from './deviceHealthDomain.js';

const DAY = 24 * 60 * 60 * 1000;

export const ITEM_STATUS = Object.freeze({
  open: '열림', scheduled: '예정', acted: '조치함', deferred: '보류', confirmed: '확인됨', auto_recovered: '정상 복귀 · 조치자 미상',
});
export const LIVE_ITEM_STATUSES = Object.freeze(['open', 'scheduled', 'acted', 'deferred']);
export const CLOSED_ITEM_STATUSES = Object.freeze(['confirmed', 'auto_recovered']);

/** 닫을 때 고르는 원인 여섯(10.2). "모름"도 기록이다. */
export const CLOSE_CAUSES = Object.freeze({
  battery_replaced: '배터리 교체', reconnected: '재연결·재시작', relocated: '위치 옮김',
  power_replaced: '전원·어댑터 교체', turned_off_by_person: '사람이 꺼 둠', unknown: '모름',
});

/** 같은 기기·같은 증상이 이 기간 안에 다시 생기면 재발로 잇는다. */
export const RECURRENCE_WINDOW_DAYS = 30;
/** 정해진 주기로 돌아오는 사람 점검(연기감지기 시험·분기 현장 점검) — 다시 생겨도 재발이 아니다. */
export const PERIODIC_CHECK_IDS = Object.freeze(['DM-21', 'DM-22']);

const timeMs = value => {
  if (value instanceof Date) return value.getTime();
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};
const iso = value => {
  const ms = timeMs(value);
  return ms == null ? null : new Date(ms).toISOString();
};
const isProblem = verdict => verdict === VERDICT.WARN || verdict === VERDICT.ACTION;

/**
 * 점검 결과 하나로 할 일을 정한다.
 * @param {object} input
 * @param {object|null} input.live        같은 숙소·대상·점검의 진행 중 항목(status 가 LIVE_ITEM_STATUSES 중 하나) 또는 null
 * @param {object|null} input.lastClosed  같은 숙소·대상·점검의 가장 최근에 끝난 항목 또는 null
 * @param {object} input.result           { checkId, targetRef, verdict, reason, todo, dueAt? }
 * @param {number|string|Date} input.now  결과를 관측한 시각
 * @returns {{ op: 'none'|'open'|'update'|'close', status?, patch?, event?, recurrenceOf? }}
 *   patch: 바꿀 칸(camelCase). event: 이력에 붙일 한 줄 { at, event, verdict?, reason? } — 없으면 이력을 늘리지 않는다.
 */
export function planItemUpdate({ live = null, lastClosed = null, result, now }) {
  const at = iso(now);
  if (!at) throw new Error('관측 시각이 필요해요');
  const verdict = result?.verdict;

  if (isProblem(verdict)) {
    const fields = { verdict, reason: result.reason, todo: result.todo ?? null, lastSeenAt: at, dueAt: iso(result.dueAt) };
    if (!live) {
      const closedMs = timeMs(lastClosed?.closedAt);
      const periodic = PERIODIC_CHECK_IDS.includes(result.checkId);
      const recurrenceOf = !periodic && closedMs != null && timeMs(now) - closedMs <= RECURRENCE_WINDOW_DAYS * DAY ? lastClosed.id : null;
      return {
        op: 'open', status: 'open', recurrenceOf,
        patch: { ...fields, openedAt: at },
        event: { at, event: recurrenceOf ? 'recurred' : 'opened', verdict, reason: result.reason },
      };
    }
    // 조치했다고 표시했는데 다음 점검에도 같은 문제가 있으면 다시 연다(10.2 조치 확인).
    if (live.status === 'acted') {
      return { op: 'update', status: 'open', patch: { ...fields, status: 'open' }, event: { at, event: 'reopened_after_action', verdict, reason: result.reason } };
    }
    // 보류 만료일이 지났으면 다시 연다.
    const until = timeMs(live.deferredUntil);
    if (live.status === 'deferred' && until != null && until <= timeMs(now)) {
      return {
        op: 'update', status: 'open',
        patch: { ...fields, status: 'open', deferredUntil: null, deferReason: null },
        event: { at, event: 'defer_expired', verdict, reason: result.reason },
      };
    }
    const changed = live.verdict !== verdict;
    return {
      op: 'update', status: live.status, patch: fields,
      event: changed ? { at, event: verdict === VERDICT.ACTION ? 'escalated' : 'eased', verdict, reason: result.reason } : null,
    };
  }

  if (verdict === VERDICT.OK && live) {
    // 조치한 뒤 정상이 확인되면 "확인됨", 화면에서 조치하지 않았는데 돌아왔으면 "정상 복귀"(auto_recovered — 조치자 미상) — 기록은 남고 재발 판단에 쓴다.
    const status = live.status === 'acted' ? 'confirmed' : 'auto_recovered';
    return { op: 'close', status, patch: { status, closedAt: at, lastSeenAt: at }, event: { at, event: status, reason: result.reason } };
  }

  return { op: 'none' };
}

/** 실행 한 번의 판정별 수 — 안심 줄(10.4)과 점검 실행 기록에 쓴다. */
export function countVerdicts(results = []) {
  const counts = { checksTotal: 0, ok: 0, warn: 0, action: 0, unmeasurable: 0, excluded: 0 };
  for (const r of results) {
    if (!Object.hasOwn(counts, r?.verdict)) continue;
    counts[r.verdict] += 1;
    counts.checksTotal += 1;
  }
  return counts;
}
