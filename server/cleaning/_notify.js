/**
 * NotificationService — 채널 선택 · 발송 · 기록 단일 진입점
 * Vercel 함수 수에 포함되지 않도록 server/ 아래에 둔다.
 *
 * 채널 결정 우선순위:
 *   1. fcm_status='active' + fcm_token 있음  → FCM
 *   2. FCM 확정 실패(UNREGISTERED/INVALID)    → SMS 폴백 (channel='SMS_FALLBACK') — 그 밖의 실패(응답 잃음·한도)는 앱 알림이
 *      이미 갔을 수 있어 문자로 넘기지 않는다(DEC-38, 최초 요청과 같은 규칙)
 *   3. 그 외 (uninstalled/inactive/invalid 등) → SMS 직접 발송 (channel='SMS')
 *   4. phone도 없음                            → NONE
 *
 * 호출자(_dispatch.js)는 반드시 smsText를 함께 전달할 것.
 * smsText 없으면 FCM 실패 시 폴백 불가 → channel='NONE' 반환.
 */

import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { sendPush } from "./_push.js";
import { sendSms, isSmsConfigured } from "./_sms.js";
import { postSlack } from "./_slack.js";
import { cleanerLabel } from "./_cleanerLabel.js";
import { RUNBOOK } from "./_runbook.js";

const DEFINITE_FCM_FAILURES = ['UNREGISTERED', 'INVALID_ARGUMENT']; // 앱으로 가지 않은 게 확실한 실패

// 실패한 그 토큰일 때만 표시한다 — 그사이 앱이 토큰을 바꿨으면 새 토큰은 살아 있다. 이 표시는 앱 재등록(DEC-09)이
// "옛 토큰이 죽었다"는 근거로 쓰므로, 남의 살아 있는 토큰을 죽었다고 적으면 그 번호를 가로챌 수 있게 된다
async function handleFcmFailure(db, cleaner, errorCode) {
  if (errorCode === "UNREGISTERED") {
    await db.query(
      `UPDATE cleaners SET fcm_status='unregistered' WHERE id=$1 AND fcm_token=$2`,
      [cleaner.id, cleaner.fcm_token]
    ).catch(() => {});
    await postSlack(
      `[PROPOS] ⚠️ ${cleanerLabel(cleaner)} 앱 삭제 감지 — 푸시 전달 실패`, { runbook: RUNBOOK.workerApp }
    );
  } else if (errorCode === "INVALID_ARGUMENT") {
    await db.query(
      `UPDATE cleaners SET fcm_status='invalid' WHERE id=$1 AND fcm_token=$2`,
      [cleaner.id, cleaner.fcm_token]
    ).catch(() => {});
    await postSlack(
      `[PROPOS] ⚠️ ${cleanerLabel(cleaner)} FCM 토큰 오류 — 재설치 필요`, { runbook: RUNBOOK.workerApp }
    );
  } else {
    console.error(`[notify] FCM 알 수 없는 오류 (cleaner=${cleaner.id}):`, errorCode);
  }
}

export function selectChannel(cleaner) {
  if (cleaner.fcm_status === "active" && cleaner.fcm_token) return "FCM";
  if (cleaner.phone) return "SMS";
  return "NONE";
}

/**
 * 이 담당자에게 청소 요청이 실제로 닿을 수 있는가(RF-56, 사용자 결정 c) — 살아 있는 앱 연결이 있거나, 문자 설정이 있고 번호가 있을 때.
 * 닿을 수 없는 담당자는 요청 대상에서 건너뛰고 운영자에게 알린다. 운영에는 문자 설정이 없으니 앱 연결이 없으면 건너뛴다.
 */
export function canReachInitially(cleaner, env = process.env) {
  const channel = selectChannel(cleaner);
  return channel === "FCM" || (channel === "SMS" && isSmsConfigured(env));
}

/**
 * @param {object} db           - Postgres Pool (cleaning_notifs.channel 기록 + fcm_status 업데이트용)
 * @param {object} cleaner      - { id, fcm_token, fcm_status, phone, name }
 * @param {object} payload
 * @param {string} payload.title     - FCM 알림 제목
 * @param {string} payload.body      - FCM 알림 본문
 * @param {object} payload.data      - FCM data payload
 * @param {string} payload.smsText   - SMS 문자 내용 (폴백용, 필수)
 * @param {string} [payload.notifId] - cleaning_notifs.id (channel 컬럼 업데이트용)
 * @returns {{ ok: boolean, channel: 'FCM'|'SMS'|'SMS_FALLBACK'|'NONE' }}
 */
async function notifyInitial(db, cleaner, { title, body, data, tag, smsText, deliveryFallbackCode }) {
  let fallbackCode = DEFINITE_FCM_FAILURES.includes(deliveryFallbackCode) ? deliveryFallbackCode : null;
  const channel = fallbackCode && cleaner.phone ? 'SMS' : selectChannel(cleaner);
  let result, deliveredChannel = channel;
  if (channel === 'SMS' && fallbackCode) deliveredChannel = 'SMS_FALLBACK';
  if (channel === 'FCM') {
    result = await sendPush(cleaner.fcm_token, { title, body, data, tag }, { detailed: true });
    if (result.outcome === 'FAILED' && DEFINITE_FCM_FAILURES.includes(result.errorCode)) {
      fallbackCode = result.errorCode;
      try { await handleFcmFailure(db, cleaner, result.errorCode); } catch { /* SMS remains safe after a definite rejection */ }
      if (smsText && cleaner.phone) {
        result = await sendSms(cleaner.phone, smsText, { detailed: true });
        deliveredChannel = 'SMS_FALLBACK';
      }
    }
  } else if (channel === 'SMS' && smsText) {
    result = await sendSms(cleaner.phone, smsText, { detailed: true });
  } else {
    result = { outcome: 'FAILED', errorCode: 'DELIVERY_CHANNEL_UNAVAILABLE' };
  }
  // Durable receipt/channel recording belongs to the request owner, not this
  // transport function. Unknown FCM outcomes must not trigger an SMS action.
  return { ...result, ok: result.outcome === 'ACCEPTED', attemptedChannel: deliveredChannel,
    ...(fallbackCode ? { fcmFailureCode: fallbackCode } : {}), channel: result.outcome === 'ACCEPTED' ? deliveredChannel : 'NONE' };
}

export async function notify(db, cleaner, { title, body, data = {}, tag, smsText, notifId, deliveryId, deliveryFallbackCode }) {
  if (deliveryId) return notifyInitial(db, cleaner, { title, body, data, tag, smsText, deliveryFallbackCode });
  const channel = selectChannel(cleaner);
  let resultChannel = "NONE";

  if (channel === "FCM") {
    const result = await sendPush(cleaner.fcm_token, { title, body, data, tag });
    if (result.success) {
      resultChannel = "FCM";
    } else {
      await handleFcmFailure(db, cleaner, result.errorCode);
      // 확정 실패일 때만 문자로 — 응답을 잃은 알림은 이미 갔을 수 있어 앱·문자로 두 번 가지 않게. 못 보낸 것은
      // { ok: false }로 돌려준다 — 하루 전 알림은 운영자에게 "직접 연락해 주세요"로 넘기고, 다른 호출부는 로그만 남긴다
      if (DEFINITE_FCM_FAILURES.includes(result.errorCode) && smsText && cleaner.phone) {
        const ok = await sendSms(cleaner.phone, smsText);
        resultChannel = ok ? "SMS_FALLBACK" : "NONE";
      }
    }
  } else if (channel === "SMS") {
    if (!smsText) {
      console.warn(`[notify] smsText 없음 — cleaner=${cleaner.id} 발송 불가`);
      resultChannel = "NONE";
    } else {
      const ok = await sendSms(cleaner.phone, smsText);
      resultChannel = ok ? "SMS" : "NONE";
    }
  }

  // cleaning_notifs.channel 기록 (notifId 있을 때만)
  if (notifId && resultChannel !== "NONE") {
    await db.query(
      `UPDATE cleaning_notifs SET channel=$1 WHERE id=$2`,
      [resultChannel, notifId]
    ).catch((e) => console.error("[notify] channel 기록 실패:", e.message));
  }

  return { ok: resultChannel !== "NONE", channel: resultChannel };
}
