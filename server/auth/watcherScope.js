/**
 * 운영자의 라즈베리파이 워처(모니터링·CCTV) 접근을 "자기 숙소에 연결된 워처"로 제한한다 (D-035).
 *
 * 숙소 ↔ 워처 연결은 Pi 가 가진 숙소 메타데이터({ id, watcherId, ... })에 있다 — 서버가 그 목록을 읽어
 * 운영자의 숙소(scope)에 해당하는 watcherId 만 허용한다. 관리자는 호출부에서 이 검사를 건너뛴다.
 * 한계: 워처 하나가 여러 숙소를 맡으면 그 워처의 데이터는 숙소별로 나눌 수 없다(현재는 숙소 1개 = 워처 1개).
 */
import { console } from '../observability/console.js'; // 가린 구조화 로그 한 줄(error_observability 10절)
import { runOutsideRequestContext } from '../observability/requestContext.js';
import { canAccessProperty } from './operatorAccounts.js';
import { WATCHER_SECRET_HEADER } from '../watcherAuth.js';
import { DependencyError } from '../../src/domain/appError.js';
import { sendInternalError } from '../observability/httpBoundary.js';

export function parseWatcherUrls(env = process.env) {
  let byId = {};
  try { byId = JSON.parse(env.PROPOS_WATCHER_URLS ?? '{}') || {}; } catch { byId = {}; }
  const defaultUrl = env.PROPOS_WATCHER_URL || null;
  const all = [...new Set([...Object.values(byId), defaultUrl].filter((u) => typeof u === 'string' && u))];
  return { byId, defaultUrl, all };
}

const normUrl = (u) => String(u ?? '').replace(/\/$/, '');

/**
 * 서버 → 워처 호출에 붙이는 헤더 (RF-21). 워처는 Pi → 서버 이벤트 전송과 같은 공유키(PROPOS_PI_SECRET, 헤더 x-pi-secret)를
 * 확인한다 — 키를 아는 쪽은 원래 서버와 Pi 두 곳뿐이라 새 키가 필요 없다. 키가 설정돼 있지 않으면 붙이지 않는다.
 */
export function watcherRequestHeaders(extra = {}, env = process.env) {
  const secret = env.PROPOS_PI_SECRET;
  return typeof secret === 'string' && secret ? { ...extra, [WATCHER_SECRET_HEADER]: secret } : { ...extra };
}

/**
 * 워처가 서버 요청을 거절했는가(키가 없거나 다름). 이 401/403 을 그대로 브라우저에 넘기면 화면이 "로그인 만료"로 알고
 * 로그인 화면으로 보내 5초 폴링마다 다시 로그아웃된다 — 서버와 Pi 의 공유키 문제이므로 502 로 바꿔 알린다.
 */
export const WATCHER_AUTH_REJECTED = { error: '워처가 서버 요청을 거절했어요 — 서버와 Pi 의 공유키를 확인하세요', code: 'WATCHER_AUTH' };
export function watcherRejectedServer(status) {
  return status === 401 || status === 403;
}

const WATCHER_NOT_READY = '워처가 아직 준비 중이에요 — 잠시 후 다시 시도해 주세요';

/**
 * 워처가 처리하지 못했을 때(RF-62) — 관리자·운영자 모두 고정 문장 + 요청 번호.
 * 원인(워처가 준 오류 문장)은 가린 서버 로그 한 줄에만 — Pi 의 파일 경로·주소가 화면에 가지 않게.
 * 워처가 503(시작·재처리·종료 중, 잠깐)이면 503 "준비 중 — 잠시 후 다시", 그 밖은 502.
 * @param {number} [upstreamStatus] 워처가 준 상태
 */
export function sendWatcherFailure(res, publicMessage, cause, upstreamStatus) {
  if (upstreamStatus === 503) {
    return sendInternalError(res, new DependencyError('DEPENDENCY_UNAVAILABLE', 'watcher not ready', { publicMessage: WATCHER_NOT_READY, cause }));
  }
  return sendInternalError(res, new DependencyError('UPSTREAM_BAD_RESPONSE', 'watcher request failed', { status: 502, publicMessage, cause }));
}

/** 워처에 닿지 못했을 때(연결 실패·시간 초과) — 503 "워처에 연결할 수 없어요" + 요청 번호. 연결 오류 문장(주소가 섞인다)은 로그에만 */
export function sendWatcherUnreachable(res, cause) {
  return sendInternalError(res, new DependencyError('DEPENDENCY_UNAVAILABLE', 'watcher unreachable', { publicMessage: '워처에 연결할 수 없어요', cause }));
}

/** 워처가 오류 상태로 답했을 때 로그에 남길 원인 — 상태와 워처의 오류 문장(있으면) */
export function watcherResponseError(status, body) {
  const said = typeof body?.error === 'string' && body.error ? `: ${body.error}` : '';
  return new Error(`watcher responded ${status}${said}`);
}

/** watcherId → 실제로 호출할 주소. (주소 맵에 없는 이름은 기본 워처로 폴백 — 기존 동작. 그래서 운영자 검사는 이 결과 주소를 쓴다) */
export function resolveWatcherUrl(watcherId, env = process.env) {
  const { byId, defaultUrl } = parseWatcherUrls(env);
  // 'constructor'·'__proto__' 같은 이름이 객체의 상속 멤버를 돌려주지 않도록 자기 속성인 문자열 주소만 인정한다
  if (typeof watcherId === 'string' && watcherId && Object.hasOwn(byId, watcherId) && typeof byId[watcherId] === 'string' && byId[watcherId]) return byId[watcherId];
  return defaultUrl ?? null;
}

/**
 * 운영자가 이 워처를 써도 되는가. 모두 맞아야 한다:
 *  ① 운영자의 숙소 중 하나가 이 watcherId 로 등록돼 있고,
 *  ② 우리가 실제로 호출할 주소(resolveUrl(watcherId))가 "그 숙소를 보고한 Pi 의 주소"와 같고(주소 맵에 없는 이름이 기본 Pi 로
 *     폴백돼 다른 숙소의 CCTV·상태가 보이는 우회 차단),
 *  ③ 그 워처가 **운영자 범위 밖의 숙소도 함께** 맡고 있지 않다 — 워처 하나가 여러 숙소를 맡으면 상태·스냅샷을 숙소별로 나눌 수 없어
 *     다른 숙소의 데이터가 섞여 보이므로 닫는 쪽으로 거절한다(설정 창이 새 숙소에 watcher1 을 미리 채워 두므로 실제로 생길 수 있다).
 */
export function operatorMayUseWatcher(scope, properties, watcherId, resolveUrl) {
  if (typeof watcherId !== 'string' || !watcherId) return false;
  const target = normUrl(resolveUrl(watcherId));
  if (!target) return false;
  const rows = (Array.isArray(properties) ? properties : []).filter((p) => p && typeof p.id === 'string' && p.watcherId === watcherId && normUrl(p.sourceUrl) === target);
  return rows.some((p) => canAccessProperty(scope, p.id)) && rows.every((p) => canAccessProperty(scope, p.id));
}

/**
 * 모든 워처의 숙소 메타데이터를 모아 돌려주는 조회기. 각 항목에 보고한 Pi 의 주소(sourceUrl)를 붙인다.
 * 워처(주소)별로 따로 캐시한다: 한 워처가 꺼져 있어도 나머지는 캐시를 쓰고(전체가 매번 5초씩 기다리지 않게),
 * 실패한 워처는 잠시(failBackoffMs) 다시 묻지 않으며 마지막으로 성공한 목록을 staleMs 안에서만 임시로 쓴다.
 * 동시에 여러 요청이 오면 진행 중인 조회 하나를 같이 기다린다. fetchImpl 은 테스트에서 주입한다.
 */
export function createWatcherPropertyLookup({ getUrls = () => parseWatcherUrls().all, fetchImpl = (...a) => fetch(...a), ttlMs = 60_000, timeoutMs = 5_000, failBackoffMs = 15_000, staleMs = 10 * 60_000, now = () => Date.now(), log = console.warn } = {}) {
  const state = new Map(); // url -> { good: { at, list }, failAt, inflight }
  async function loadOne(url) {
    const key = normUrl(url);
    const st = state.get(key) ?? {};
    state.set(key, st);
    const t = now();
    if (st.good && t - st.good.at < ttlMs) return st.good.list;
    const stale = () => (st.good && t - st.good.at < staleMs ? st.good.list : []); // 오래된 목록은 쓰지 않는다 — 꺼진 워처의 숙소는 안 보이는 쪽이 안전
    if (st.failAt != null && t - st.failAt < failBackoffMs) return stale();
    if (st.inflight) return st.inflight;
    // 같이 기다리는 조회 — 처음 부른 요청의 번호가 실패 로그에 붙지 않게 요청 맥락 밖에서 돈다
    const run = runOutsideRequestContext(async () => {
      await null; // 동기 예외가 나도 아래 try/finally 가 st.inflight 대입 **뒤에** 실행되게 한다(대입 전에 비워져 영원히 남는 문제 방지)
      try {
        const r = await fetchImpl(`${key}/api/properties`, { signal: AbortSignal.timeout(timeoutMs), headers: watcherRequestHeaders() });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = await r.json();
        if (!Array.isArray(body)) throw new Error('목록이 아님');
        const list = body.map((p) => (p && typeof p === 'object' ? { ...p, sourceUrl: key } : p));
        st.good = { at: now(), list }; st.failAt = null;
        return list;
      } catch (err) {
        st.failAt = now();
        log(`[watcherScope] 워처 숙소 목록 조회 실패 (${key}): ${err.message}`);
        return stale();
      } finally { st.inflight = null; }
    });
    st.inflight = run;
    return run;
  }
  return async function lookup() {
    return (await Promise.all(getUrls().map(loadOne))).flat();
  };
}
