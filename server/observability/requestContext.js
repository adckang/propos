/**
 * 요청 하나의 맥락(요청 번호·service·operation·호출자) — error_observability.md 8절 3·6번.
 *
 * 오류 경계(withErrorBoundary)가 핸들러를 이 맥락 안에서 실행한다. 그 요청이 부르는 모든 함수(크론 한 번이 도는
 * 예약 동기화·청소 요청·문자·구글 호출 등)의 로그가 같은 요청 번호를 달고 남는다 — 한 실행의 로그를 이어 찾는 번호.
 * 실행을 넘는 흐름(예약 → 청소 일정 → 나중 크론의 요청)은 업무 ID(jobId·propertyId)로 잇는다. DB 에는 남기지 않는다
 * (2026-12-06 사용자 결정 "요청 번호는 로그·응답에만").
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();

/** 맥락 안에서 fn 을 실행한다(그 안에서 시작한 비동기 작업까지 같은 맥락) */
export function runWithRequestContext(ctx, fn) {
  return storage.run(ctx, fn);
}

/**
 * 요청 맥락 밖에서 fn 을 실행한다 — 여러 요청이 같이 기다리는 조회·공용 연결의 오류처럼, 처음 시작한 요청의 것이
 * 아닌 일이 그 요청의 번호·호출자를 달고 남지 않게.
 */
export function runOutsideRequestContext(fn) {
  return storage.exit(fn);
}

/** 지금 실행 중인 요청의 맥락 — 요청 밖(스크립트·시험·Pi)이면 null */
export function currentRequestContext() {
  return storage.getStore() ?? null;
}

export const ACTOR_TYPES = Object.freeze(['admin', 'operator', 'anonymous', 'pi', 'cron', 'worker', 'google', 'cleaner-link', 'cloudflare', 'monitor']);

/**
 * 누가 부른 요청인지 — 자격을 확인한 곳(로그인 문지기·크론 키·Pi 키·담당자 앱·구글 알림·담당자 문자 링크·Cloudflare 터널 알림·외부 감시 서비스)이
 * `req.actorType = 'pi'` 처럼 요청 객체에 적고, 경계가 그 값을 로그의 actorType 칸으로 읽는다.
 * (핸들러에 새 함수 이름을 들이지 않으려고 요청 객체에 적는다 — 핸들러 본문을 떼어 실행하는 시험이 그대로 돈다.)
 * 정해진 이름만 받는다(사람 이름·계정 ID 는 남기지 않는다). 그 밖의 값이면 비운다.
 */
export function actorTypeOf(req) {
  const value = req?.actorType;
  return ACTOR_TYPES.includes(value) ? value : undefined;
}
