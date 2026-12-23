/**
 * Pi 의 운영자 Slack 출구 — 입실 준비 안전 알림(server/preparationAdapters.js). Pi 와 같이 쓰는 파일이다.
 * 서버가 보내는 Slack(청소·정기 작업·이벤트·기기 점검)은 server/cleaning/_slack.js 하나로 가린 뒤 나간다(봇 지도 ALR.1.1).
 * 이 길은 서버에 닿지 못할 때를 위한 것이라 따로 둔다 — 서버 전용 로그 모듈을 가져오지 않는다(Pi 로 보내는 파일 목록이 늘지 않게).
 * PROPOS_SLACK_WEBHOOK 이 https 주소가 아니면 보내지 않는다.
 */

/** Independent operator channel when HA itself cannot deliver its own alert. */
export function hasOperatorAlertWebhook() {
  try { return new URL(process.env.PROPOS_SLACK_WEBHOOK).protocol === 'https:'; }
  catch { return false; }
}

export async function notifyPreparationSafety({ propertyId, message }) {
  if (!hasOperatorAlertWebhook()) return { sent: false };
  try {
    const response = await fetch(process.env.PROPOS_SLACK_WEBHOOK, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `[${propertyId ?? '숙소'}] ${message}` }), signal: AbortSignal.timeout(10_000),
    });
    return { sent: response.ok };
  } catch { return { sent: false }; }
}
