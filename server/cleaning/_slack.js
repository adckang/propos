/**
 * 서버 운영자 Slack 의 출구 하나(봇 지도 ALR.1.1). 청소·정기 작업 알림과 Pi 가 보낸 이벤트·기기 점검 알림이 모두 여기서 가린 뒤 나간다.
 * Pi 의 입실 준비 안전 알림은 서버에 닿지 못할 때의 길이라 따로다(server/slackNotifier.js — Pi 와 같이 쓰는 파일).
 * Vercel 함수 수에 포함되지 않도록 server/ 아래에 둔다.
 */
import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { maskText } from "../observability/redact.js";
import { OPERATOR_ALERT_LABELS } from "../../src/config/eventTypes.js";
import { hasOperatorAlertWebhook } from "../slackNotifier.js";
import { runbookLine } from "./_runbook.js";

// Slack 이 40,000자를 넘는 메시지는 자른다 — 그 안에서만 자르고 보통 알림은 길이를 건드리지 않는다
const SLACK_MAX_TEXT = 39_000;

/**
 * 보내기 전 마지막 가리기(error_observability.md 7.4, DEC-30) — 문장을 만드는 쪽이 오류 원문(토큰·Watch 실패의 "사유:")을
 * 끼워 넣어도 URL 은 출처만, 이메일은 첫 글자 + 도메인(DEC-31), 전화는 끝 4자리, Bearer 값은 지운다.
 * 이름·숙소·날짜·건수·경로 없는 대시보드 주소는 그대로다.
 */
export function slackSafeText(text) {
  return maskText(text, SLACK_MAX_TEXT);
}

/**
 * 보내졌으면 true — 실패해도 예외를 던지지 않는다(기존 호출부는 결과를 쓰지 않음, RF-16 알림은 실패 시 다음에 다시 보냄)
 * @param {{ runbook?: string|string[], link?: string, signal?: AbortSignal }} [options]
 *   runbook: 사람이 움직여야 하는 알림의 안내 앵커(_runbook.js RUNBOOK, DEC-36) — 가리기 뒤에 `할 일:` 링크 한 줄을 붙인다
 *   (경로 있는 URL 이라 가리기 앞에 붙이면 지워진다). 조치할 일이 둘이면 목록으로 — 한 줄씩.
 *   link: 첫 줄 끝에 가리기 뒤 ` → 링크`로 붙는다(이벤트 링크). signal: 제한 시간 — 부른 쪽이 정한다
 */
export async function postSlack(text, { runbook, link, signal } = {}) {
  const slackWebhook = process.env.PROPOS_SLACK_WEBHOOK; // 보낼 때 읽는다 — 기기 알림의 "설정 없음" 판단(hasOperatorAlertWebhook)과 같은 때
  if (!slackWebhook) return false;
  try {
    const body = [slackSafeText(text) + (link ? ` → ${link}` : ""), ...[runbook ?? []].flat().map(runbookLine)].join("\n");
    const response = await fetch(slackWebhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: body }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) console.error("Slack 발송 실패:", response.status);
    return response.ok;
  } catch (e) {
    console.error("Slack 발송 실패:", e.message);
    return false;
  }
}

// PROPOS_BASE_URL 우선, 그 다음 Vercel 자동 주입 URL, 마지막 localhost
function baseUrl() {
  if (process.env.PROPOS_BASE_URL) return process.env.PROPOS_BASE_URL;
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:5173";
}

/**
 * Pi 가 보낸 이벤트를 알린다 — `[숙소] 무엇이 안 됐고 무엇을 해 달라는지 → 이벤트 링크`. 기록 내용은 넣지 않는다
 * (reporting-feature-design.md 섹션 1, DEC-11·16). 링크는 경로가 있어 가린 뒤에 붙인다.
 * 웹훅이 없거나 못 보내면 { sent:false } — 부른 쪽이 로그로 남긴다.
 * @param {string} eventId - Postgres events.id (UUID)
 * @param {{ signal?: AbortSignal, label?: string }} [options] - 제한 시간과 이상 사건의 실제 기준 문구
 */
export async function notifyEvent(eventId, propertyId, type, { signal, label } = {}) {
  const text = `[${propertyId}] ${label ?? OPERATOR_ALERT_LABELS[type] ?? type}`;
  return { sent: await postSlack(text, { link: `${baseUrl()}/events/${eventId}`, signal }) };
}

/**
 * 기기 넘기기(docs/device_maintenance.md 10.1) — 지금 바로 1회 알림 한 줄(감시 멈춤·안전 기기 이상·감시 다시 정상).
 * 기기 이름·증상·할 일만 담는다(손님 정보 없음). 5초 제한 — Pi 요청 제한(10초) 안에 응답한다. 못 보내면 { sent:false } — 부른 쪽이 다시 보내게 한다.
 * 웹훅이 설정돼 있지 않으면 { sent:false, skipped:true } — 부른 쪽이 "실패"와 구분해 다시 보내지 않는다.
 */
export async function notifyDeviceAlert(text, { signal, runbook } = {}) {
  if (!hasOperatorAlertWebhook()) return { sent: false, skipped: true };
  return { sent: await postSlack(text, { signal: signal ?? AbortSignal.timeout(5_000), ...(runbook ? { runbook } : {}) }) };
}
