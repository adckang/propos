/**
 * 외부 하트비트 — docs/device_maintenance.md 13절 9번·11.4(3단계).
 *
 * Pi 워처가 5분마다 외부 하트비트 서비스 주소에 내용 없는 접속을 한 번 보낸다. 접속이 끊기면 그 서비스가 운영자에게 알린다 —
 * 서버 정기 작업은 하루 두 번뿐이라 밤에 Pi 가 멈추면 아침에야 알기 때문이다.
 *
 * - 주소는 환경변수 PROPOS_HEARTBEAT_URL(https 만). 비어 있으면 꺼진다. 주소에 비밀 토큰이 들어 있으므로 로그에 남기지 않는다.
 * - 워처가 HA 에 붙어 있을 때만 보낸다(isHealthy) — HA 에 못 붙으면 감시가 멈춘 것이므로 하트비트가 끊겨 운영자가 알게 한다.
 * - 보내는 데이터는 없다(GET 한 번). 실패는 끊긴 동안 한 번, 다시 될 때 한 번만 로그에 남긴다.
 */
export const HEARTBEAT_POLICY = Object.freeze({ intervalMs: 5 * 60_000, timeoutMs: 10_000 });

/**
 * 환경변수의 하트비트 주소 — https 주소가 아니면 null(꺼짐).
 * 값이 있는데 쓸 수 없으면 한 번 경고한다 — 켜 둔 줄 알았는데 꺼져 있으면 Pi 가 멈춰도 아무도 모른다. 주소는 찍지 않는다.
 */
export function resolveHeartbeatUrl(env = process.env, log = null) {
  const raw = typeof env?.PROPOS_HEARTBEAT_URL === 'string' ? env.PROPOS_HEARTBEAT_URL.trim() : '';
  if (!raw) return null;
  let url = null;
  try { url = new URL(raw); } catch { url = null; }
  if (url?.protocol === 'https:') return url.toString();
  log?.warn?.('[Heartbeat] PROPOS_HEARTBEAT_URL 이 https 주소가 아니라 하트비트를 껐어요 — 하트비트 서비스가 준 https 주소를 넣으세요');
  return null;
}

/**
 * @param {object} deps
 * @param {string|null} deps.url            resolveHeartbeatUrl 결과 — null 이면 아무것도 하지 않는다
 * @param {() => boolean} [deps.isHealthy]  워처가 HA 에 붙어 있나 — false 면 이번 칸은 보내지 않는다
 */
export function createHeartbeat({ url, isHealthy = () => true, fetchImpl = (...args) => fetch(...args), log = console } = {}) {
  let timer = null;
  let failing = false;
  let skipping = false;

  async function beat() {
    if (!url) return { sent: false, reason: 'off' };
    let healthy = false;
    try { healthy = isHealthy() === true; } catch { healthy = false; }
    if (!healthy) {
      if (!skipping) log.warn('[Heartbeat] 워처가 HA에 붙어 있지 않아 하트비트를 보내지 않아요 — 길어지면 하트비트 서비스가 알려요');
      skipping = true;
      return { sent: false, reason: 'unhealthy' };
    }
    if (skipping) log.log('[Heartbeat] 워처가 다시 HA에 붙어 하트비트를 보내요');
    skipping = false;
    try {
      const response = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(HEARTBEAT_POLICY.timeoutMs) });
      if (!response.ok) throw new Error(`응답 ${response.status}`);
      if (failing) log.log('[Heartbeat] 하트비트가 다시 전달돼요');
      failing = false;
      return { sent: true };
    } catch (err) {
      if (!failing) log.warn('[Heartbeat] 하트비트를 보내지 못했어요:', err.message);
      failing = true;
      return { sent: false, reason: 'failed' };
    }
  }

  return {
    enabled: Boolean(url),
    beat,
    /** 5분 간격만 건다 — 첫 신호는 워처가 HA 에 붙는 순간 보낸다(붙기 전에 보내면 늘 "안 붙어 있음"으로 건너뛴다). */
    start() {
      if (!url || timer) return;
      timer = setInterval(() => { beat(); }, HEARTBEAT_POLICY.intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) { clearInterval(timer); timer = null; }
    },
  };
}
