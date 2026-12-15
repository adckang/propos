/**
 * 외부 토큰/연동(구글 OAuth, Watch 채널 등) 상태 추적 — 단일 진입점.
 * 2026-11 Google Calendar 리프레시 토큰 만료 사고(콘솔 로그만 남고 아무도 못 알아챔) 재발 방지용.
 * Vercel 함수 수에 포함되지 않도록 server/ 아래에 둔다.
 *
 * kv는 호출부가 인자로 주입한다(CLAUDE.md: @vercel/kv는 api/ 폴더에서만 import — 이 파일은
 * server/에 있으므로 직접 import하지 않고 함수 인자로 받는다).
 *
 * 설계:
 *  - 호출부마다 try/catch + Slack 코드를 반복하지 않도록, 토큰을 "발급하는 함수" 자신이
 *    이 모듈을 거치게 한다(getGoogleToken/getGmailToken 내부에서 호출) — 호출부가 몇 곳이든
 *    전부 자동으로 혜택을 받는다.
 *  - 끊긴 동안 실패 알림은 처음 한 번만(DEC-33) — 고칠 때까지는 아침 브리핑 한 줄(googleBriefingLines)이 대신한다.
 *  - 실패 후 복구되면 "복구됨" 알림 1회(장애 지속 시간 포함) — 사람이 확인하러 안 가도 됨.
 *  - checkStaleness(): "갱신 시도 자체가 실패"가 아니라 "누가 언제 마지막으로 성공 갱신했는지"를
 *    별도로 추적해, 7일 만료형 연동(Gmail/Calendar Watch)이 주기 renewal을 조용히 몇 번 건너뛰어도
 *    실제 만료 전에 미리 경고할 수 있게 한다.
 */

import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { postSlack } from "./_slack.js";
import { RUNBOOK } from "./_runbook.js";
import { toKstDateKey } from "../../src/domain/monthlyCalendarDomain.js";

const STATE_TTL_SEC = 60 * 24 * 60 * 60; // KV 키 TTL. 장애 중엔 매번 갱신되므로 사실상 "장애 지속 중엔 안 만료"

function stateKeys(name) {
  return {
    failingSince: `token_health:${name}:failing_since`,
    lastAlertAt: `token_health:${name}:last_alert_at`,
  };
}

/**
 * 지금 끊겨 있으면 끊긴 시각, 아니면 null. 그 뒤에 갱신됐으면(직접 다시 등록) 기록이 남아 있어도 이미 풀린 것이다.
 * @param {string} [renewedName]  갱신 시각을 볼 이름 — 지연 기록(_stale)은 본래 이름의 갱신 시각을 본다
 */
async function outageSince(kv, name, renewedName = name) {
  const [since, renewed] = await Promise.all([
    kv.get(stateKeys(name).failingSince),
    kv.get(`token_health:${renewedName}:last_renewed_at`),
  ]);
  return since && Number(since) > Number(renewed) ? Number(since) : null;
}

// 알렸지만 KV 에 기록을 남기지 못한 이름 — 한 실행이 토큰을 여러 번 부르므로 같은 서버 인스턴스에서는 한 번만 알린다
const alertedWithoutRecord = new Set();

/**
 * 토큰 발급/연동 시도가 실패했을 때 호출. 끊긴 뒤 처음 한 번만 Slack 발송(DEC-33) — Slack 이 받지 않았으면 다음 실패 때 다시.
 * KV 가 안 되면 이미 알렸는지 알 수 없으므로 알린다.
 * @param {{ text?: string, runbook?: string }} [options]  text: 기본 문장 대신 보낼 문장, runbook: 안내 링크 앵커(DEC-36)
 */
export async function reportTokenFailure(kv, name, label, error, { text, runbook } = {}) {
  const { failingSince, lastAlertAt } = stateKeys(name);
  const startedAt = Date.now();
  let alerted = false, unrecorded = false;
  try {
    // failingSince 값은 유지하되, 실패가 계속되는 한 TTL은 매번 갱신한다.
    // (한 번만 set하면 장애가 STATE_TTL_SEC보다 길어질 때 키가 사라져 "장애 지속 시간"이
    //  복구 시 잘못 계산된다 — 이 기능이 막으려는 사고 자체가 장기 침묵 장애라 특히 중요)
    const since = await outageSince(kv, name) ?? startedAt;
    await kv.set(failingSince, since, { ex: STATE_TTL_SEC });

    const lastAlert = await kv.get(lastAlertAt);
    // 이번 장애가 시작된 뒤의 기록만 "알렸다"로 본다 — 복구 때 지우지 못한 옛 기록이 새 장애를 가리지 않게
    alerted = Boolean(lastAlert) && Number(lastAlert) >= Number(since);
    // 장애가 길어져도 알린 기록이 먼저 사라져 다시 알리지 않게 보관 기간만 늘린다
    if (alerted) await kv.set(lastAlertAt, lastAlert, { ex: STATE_TTL_SEC });
  } catch (e) {
    console.error(`[token-health] ${name} 실패 기록 중 오류:`, e.message);
    unrecorded = true;
    alerted ||= alertedWithoutRecord.has(name);
  }
  if (alerted) return;
  if (!await postSlack(text ??
    `🚨 [PROPOS] ${label} 실패\n` +
    `사유: ${error?.message ?? error}\n` +
    `→ 자동 갱신이 안 되는 종류면 수동 갱신 필요(scripts/get-refresh-token.mjs 등)`, runbook ? { runbook } : undefined)) return;
  try {
    // KV 가 잠깐 흔들렸어도 끊긴 시각을 남긴다 — 없으면 다음 실패가 새 장애로 보여 또 알리고, 브리핑에서도 빠진다
    if (unrecorded) await kv.set(failingSince, startedAt, { ex: STATE_TTL_SEC, nx: true });
    // 보낸 뒤의 시각 — 동시에 실패한 다른 요청이 시작 시각을 조금 늦게 덮어써도 그보다 앞서지 않는다
    await kv.set(lastAlertAt, Date.now(), { ex: STATE_TTL_SEC });
    alertedWithoutRecord.delete(name);
  } catch (e) {
    console.error(`[token-health] ${name} 알린 기록 저장 실패:`, e.message);
    alertedWithoutRecord.add(name);
  }
}

/** 토큰 발급/연동 성공 시 호출. 직전까지 실패 상태였을 때만 "복구됨" 1회 알림 + 상태 초기화. */
export async function reportTokenSuccess(kv, name, label) {
  const { failingSince, lastAlertAt } = stateKeys(name);
  alertedWithoutRecord.delete(name);
  try {
    const since = await kv.get(failingSince);
    if (since) {
      const downMin = Math.round((Date.now() - Number(since)) / 60_000);
      await postSlack(`✅ [PROPOS] ${label} 복구됨 (장애 지속 약 ${downMin}분)`);
      await kv.del(failingSince);
      await kv.del(lastAlertAt);
    }
  } catch (e) {
    console.error(`[token-health] ${name} 복구 보고 중 오류:`, e.message);
  }
}

/** 주기 갱신형 연동이 마지막으로 성공 갱신된 시각을 기록. */
export async function markRenewed(kv, name) {
  try {
    await kv.set(`token_health:${name}:last_renewed_at`, Date.now(), { ex: STATE_TTL_SEC });
  } catch (e) {
    console.error(`[token-health] ${name} 갱신 시각 기록 실패:`, e.message);
  }
}

/**
 * 주기 갱신형 연동(예: 7일마다 갱신해야 하는 Watch 채널)을 "지금 시도해야 하는지" 판단.
 * 기록이 없으면(최초 배포 등) true — 한 번도 안 갱신됐으면 당연히 시도해야 한다.
 * checkStaleness(경고용, 기록 없으면 건너뜀)와 반대로 이 함수는 "시도 여부" 판단이라
 * 기록 없음을 안전하게 true로 다룬다. 호출 자체가 실패해도 true(시도해보는 쪽이 안전).
 */
export async function isRenewalDue(kv, name, thresholdMs) {
  try {
    const lastRenewed = await kv.get(`token_health:${name}:last_renewed_at`);
    if (!lastRenewed) return true;
    return Date.now() - Number(lastRenewed) > thresholdMs;
  } catch (e) {
    console.error(`[token-health] ${name} 갱신 필요 여부 확인 실패:`, e.message);
    return true;
  }
}

/**
 * 주기 갱신형 연동(예: 7일마다 갱신해야 하는 Watch 채널)이 staleMs 이상 갱신 안 됐으면
 * 사전 경고(reportTokenFailure와 같은 "처음 한 번" 규칙, 별도 name으로 상태 분리). 갱신을 시도했다가 실패한 것은
 * 갱신 실패 알림이 맡고, 여기서는 시도조차 못 한 경우(설정 빠짐 등)를 잡는다.
 * 기록이 아예 없으면(처음 배포 등) 조용히 건너뛴다 — 오탐 방지.
 */
export async function checkStaleness(kv, name, label, staleMs) {
  try {
    const lastRenewed = await kv.get(`token_health:${name}:last_renewed_at`);
    if (!lastRenewed) return;
    const elapsedMs = Date.now() - Number(lastRenewed);
    if (elapsedMs <= staleMs) {
      await reportTokenSuccess(kv, `${name}_stale`, label);
      return;
    }
    if (await outageSince(kv, name)) return; // 갱신 실패로 이미 알린 일이다 — 같은 아침에 지연 경고를 겹쳐 보내지 않는다
    const elapsedDays = (elapsedMs / 86_400_000).toFixed(1);
    await reportTokenFailure(
      kv,
      `${name}_stale`,
      `${label} 갱신 지연`,
      new Error(`마지막 성공 갱신 후 ${elapsedDays}일 경과 — 만료 전 확인 필요`),
      { runbook: RUNBOOK.googleWatch }, // 지연 점검은 Watch 에만 쓴다
    );
  } catch (e) {
    console.error(`[token-health] ${name} 지연 점검 실패:`, e.message);
  }
}

// 아침 브리핑이 보는 연결 — 이름은 실패 알림과 같은 말. Watch 는 "갱신 실패"와 "갱신 지연"(_stale)을 한 항목으로 본다.
// Calendar Watch 는 캘린더마다 따로라(DEC-37, _calendarWatch.js) 부르는 쪽이 캘린더 목록을 넘긴다 — 여기 calendar_watch_list 는 목록을 못 읽은 날의 이름
// (예전 하나로 묶은 이름 calendar_watch 는 2026-12-15 부터 쓰지 않는다 — 운영 KV 에 끊긴 기록이 없는 것을 확인하고 바꿨다)
const CONNECTIONS = [
  { name: "google_calendar", label: "Google Calendar 토큰 발급" },
  { name: "google_gmail", label: "Gmail 토큰 발급" },
  { name: "gmail_watch", label: "Gmail Watch 갱신" },
  { name: "calendar_watch_list", label: "Calendar Watch 캘린더 목록 읽기" },
];

async function failingConnections(kv, extra = []) {
  const states = await Promise.all([...CONNECTIONS, ...extra].map(async ({ name, label }) => {
    const since = (await Promise.all([outageSince(kv, name), outageSince(kv, `${name}_stale`, name)])).filter(Boolean);
    return since.length ? { name, label, since: Math.min(...since) } : null;
  }));
  return states.filter(Boolean);
}

/**
 * 구글 연결이 끊긴 동안 아침 브리핑에 넣을 한 줄(DEC-33). 정상이면 빈 배열, 예외를 던지지 않는다.
 * 토큰은 쓸 일이 있을 때만 발급해 봐서, 고친 뒤에도 기록이 며칠 남을 수 있다 — 끊겼다고 적기 전에 recheck 로 지금도 안 되는지
 * 다시 확인하고, 되면 적지 않는다("복구됨"은 발급 함수가 보낸다). 구글이 답하지 않아도 브리핑을 붙잡지 않게 시간을 제한한다.
 * @param {Record<string, () => Promise<unknown>>} recheck  연결 이름 → 새 토큰 발급(기억해 둔 토큰을 돌려주면 안 된다)
 * @param {{ timeoutMs?: number, calendarWatches?: { name: string, label: string }[] }} [options]
 *   calendarWatches: 캘린더마다의 구독 이름·숙소 이름표(DEC-37 — calendarWatchName·calendarWatchLabel)
 */
export async function googleBriefingLines(kv, recheck = {}, { timeoutMs = 5_000, calendarWatches = [] } = {}) {
  try {
    const recorded = await failingConnections(kv, calendarWatches);
    const works = await Promise.all(recorded.map(({ name }) => {
      if (!recheck[name]) return false;
      let timer;
      return Promise.race([
        recheck[name]().then(() => true),
        new Promise(resolve => { timer = setTimeout(resolve, timeoutMs, false); }),
      ]).catch(() => false).finally(() => clearTimeout(timer));
    }));
    const failing = recorded.filter((_, i) => !works[i]);
    if (!failing.length) return [];
    return [`🔌 구글 연결 실패 중 — ${failing.map(c => `${c.label}(${toKstDateKey(c.since)}부터)`).join(" · ")}`];
  } catch (e) {
    console.error("[token-health] 브리핑용 상태 확인 실패:", e.message);
    return ["🔌 구글 연결 상태를 확인하지 못했어요"];
  }
}
