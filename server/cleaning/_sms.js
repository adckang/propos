// SMS 발송 유틸 (android-sms-gateway, server 전용 모듈)
// 환경변수: PROPOS_SMS_GW_ID, PROPOS_SMS_GW_PWD

import { console } from "../observability/console.js"; // 가린 구조화 로그 한 줄(error_observability 10절)
import { maskPhone, maskText } from "../observability/redact.js";

const GW_BASE = "https://api.sms-gate.app/3rdparty/v1";

/** 문자 게이트웨이 설정이 다 있는가 — 운영에는 없다(ACT-11 "문자는 쓰지 않는다"). 청소 요청 대상 고르기가 이 값을 본다(RF-56) */
export function isSmsConfigured(env = process.env) {
  return Boolean(env.PROPOS_SMS_GW_ID && env.PROPOS_SMS_GW_PWD);
}

export function toE164(phone) {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("82")) return `+${digits}`;
  if (digits.startsWith("0")) return `+82${digits.slice(1)}`;
  return `+${digits}`;
}

// 게이트웨이가 알려 준 "이만큼 뒤에 다시"(초 또는 날짜) — 알 수 없으면 undefined
function retryAfterMsOf(response) {
  const retryHeader = response.headers?.get?.('retry-after');
  if (retryHeader == null || String(retryHeader).trim() === '') return undefined;
  const seconds = Number(retryHeader);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const retryAt = Date.parse(retryHeader);
  return Number.isFinite(retryAt) && retryAt > Date.now() ? retryAt - Date.now() : undefined;
}

async function sendInitialSms(phone, message, { timeoutMs = 10_000 } = {}) {
  const gwId = process.env.PROPOS_SMS_GW_ID, gwPwd = process.env.PROPOS_SMS_GW_PWD;
  const failed = errorCode => ({ outcome: 'FAILED', provider: 'SMS', errorCode });
  if (!gwId || !gwPwd) return failed('SMS_CONFIG_MISSING');
  if (typeof phone !== 'string' || !message) return failed('SMS_INPUT_INVALID');
  const number = toE164(phone);
  if (!/^\+[1-9]\d{6,14}$/.test(number)) return failed('SMS_INPUT_INVALID');
  try {
    // No automatic retry: a lost response can follow an accepted message.
    // Keep the existing gateway endpoint/body until its ID contract is verified.
    const response = await fetch(`${GW_BASE}/message`, {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${gwId}:${gwPwd}`).toString('base64')}` },
      body: JSON.stringify({ phoneNumbers: [number], message }),
    });
    if (response.ok) {
      const body = await response.json().catch(() => null);
      const id = body?.id ?? body?.messageId;
      return { outcome: 'ACCEPTED', provider: 'SMS', providerMessageId: typeof id === 'string' ? id : null };
    }
    const retryAfterMs = retryAfterMsOf(response) || undefined;
    return { outcome: response.status === 429 ? 'RETRYABLE' : response.status >= 400 && response.status < 500 ? 'FAILED' : 'UNKNOWN',
      provider: 'SMS', errorCode: `SMS_HTTP_${response.status}`, ...(retryAfterMs ? { retryAfterMs } : {}) };
  } catch { return { outcome: 'UNKNOWN', provider: 'SMS', errorCode: 'SMS_RESPONSE_UNKNOWN' }; }
}

const LEGACY_ATTEMPTS = 3, LEGACY_RETRY_WAIT_MS = 2_000, LEGACY_RETRY_WAIT_CAP_MS = 10_000;

/**
 * 옛 알림 경로(단체 요청·재안내·배정 완료·취소·하루 전)의 문자 — 최초 요청과 같은 규칙(DEC-38):
 * 게이트웨이가 "아직 안 보냈다"고 확실히 말하는 429만 다시 보낸다(최대 3번, Retry-After 또는 2초, 길어도 10초 기다림).
 * 5xx·연결 끊김·시간 초과는 이미 보냈을 수 있어 다시 보내지 않고 실패로 돌린다 — 호출부가 운영자에게 넘긴다.
 */
export async function sendSms(phone, message, options = {}) {
  if (options.detailed) return sendInitialSms(phone, message, options);
  const gwId  = process.env.PROPOS_SMS_GW_ID;
  const gwPwd = process.env.PROPOS_SMS_GW_PWD;
  if (!gwId || !gwPwd) {
    console.warn("[sendSms] SMS gateway 환경변수 미설정 — 건너뜀");
    return false;
  }
  const e164 = toE164(phone);
  for (let attempt = 1; ; attempt++) {
    let r;
    try {
      r = await fetch(`${GW_BASE}/message`, {
        method: "POST", signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Basic ${Buffer.from(`${gwId}:${gwPwd}`).toString("base64")}`,
        },
        body: JSON.stringify({ phoneNumbers: [e164], message }),
      });
    } catch (err) {
      // 전화번호는 끝 4자리만, 게이트웨이 응답 본문은 남기지 않는다(error_observability.md 7.4)
      console.error(`SMS 오류 (${maskPhone(phone)}):`, maskText(err.message));
      return false;
    }
    if (r.ok) return true;
    if (r.status !== 429 || attempt >= LEGACY_ATTEMPTS) {
      console.error(`SMS 발송 실패 (${maskPhone(phone)}): ${r.status}`);
      return false;
    }
    const waitMs = Math.min(retryAfterMsOf(r) ?? LEGACY_RETRY_WAIT_MS, LEGACY_RETRY_WAIT_CAP_MS);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
