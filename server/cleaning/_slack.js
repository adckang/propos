/**
 * Slack 알림 단일 진입점. _dispatch.js와 _notify.js가 각자 복붙해서 쓰던 걸 통합.
 * Vercel 함수 수에 포함되지 않도록 server/ 아래에 둔다.
 */
import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { maskText } from "../observability/redact.js";

const SLACK_WEBHOOK = process.env.PROPOS_SLACK_WEBHOOK;
// Slack 이 40,000자를 넘는 메시지는 자른다 — 그 안에서만 자르고 보통 알림은 길이를 건드리지 않는다
const SLACK_MAX_TEXT = 39_000;

/**
 * 보내기 전 마지막 가리기(error_observability.md 7.4, DEC-30) — 문장을 만드는 쪽이 오류 원문(토큰·Watch 실패의 "사유:")을
 * 끼워 넣어도 URL 은 출처만, 전화는 끝 4자리, Bearer 값은 지운다. Slack 에 일부러 싣는 것이 없는 것만 가린다 —
 * 이름·숙소·날짜·건수·경로 없는 대시보드 주소는 그대로다. 이메일은 가리지 않는다: 미등록 담당자 알림이 등록할 사람을
 * 찾으라고 이메일을 싣는다(가릴지는 사용자 결정, error_observability.md 10.1).
 */
export function slackSafeText(text) {
  return maskText(text, SLACK_MAX_TEXT, { emails: false });
}

/** 보내졌으면 true — 실패해도 예외를 던지지 않는다(기존 호출부는 결과를 쓰지 않음, RF-16 알림은 실패 시 다음에 다시 보냄) */
export async function postSlack(text) {
  if (!SLACK_WEBHOOK) return false;
  try {
    const response = await fetch(SLACK_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: slackSafeText(text) }),
    });
    if (!response.ok) console.error("Slack 발송 실패:", response.status);
    return response.ok;
  } catch (e) {
    console.error("Slack 발송 실패:", e.message);
    return false;
  }
}
