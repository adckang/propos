// tests/live 의 운영 연결 시험(T6 live probe)이 언제 실제로 도는지 정하는 한 곳.
//
// - 읽기 시험: RUN_LIVE_CONNECTIVITY=1 일 때만.
// - 쓰기 시험(운영 캐시·Slack·운영 웹훅에 흔적을 남김): 위에 더해 LIVE_WRITE_CONFIRM=yes 까지 있어야만.
// - 허락이 없거나 환경변수가 모자라면 묶음 대신 "이유를 단 건너뜀" 시험 하나를 등록한다.
//   예전처럼 묶음만 비워 두면 결과가 "0개 실행 · 통과"로 보여, 실제로 확인했다고 오해하게 된다.
import { describe, test } from 'node:test';

export const READ_FLAG = 'RUN_LIVE_CONNECTIVITY';
export const WRITE_FLAG = 'LIVE_WRITE_CONFIRM';

export function liveSkipReason({ write = false, env = [] } = {}, source = process.env) {
  if (source[READ_FLAG] !== '1') return `${READ_FLAG}=1 미설정 — 운영 연결 시험을 건너뜀`;
  if (write && source[WRITE_FLAG] !== 'yes') {
    return `${WRITE_FLAG}=yes 미설정 — 운영에 흔적을 남기는 쓰기 시험을 건너뜀`;
  }
  const missing = env.filter(name => !source[name]);
  if (missing.length) return `환경변수 미설정 (${missing.join(', ')}) — 이 묶음을 건너뜀`;
  return null;
}

export function liveSuite(name, options, body) {
  const reason = liveSkipReason(options);
  if (reason) {
    test(name, { skip: reason }, () => {});
    return;
  }
  describe(name, body);
}
