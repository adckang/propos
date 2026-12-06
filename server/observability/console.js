/**
 * 서버 전용 파일의 console — console.* 와 같은 모양으로 부르면 가린 구조화 로그 한 줄이 된다
 * (error_observability.md 8절 3번, ERR-L05·L06).
 *
 * 사용: 파일 맨 위에 `import { console } from '<경로>/server/observability/console.js';`
 *   그 파일 안의 console.error('[태그] 무엇이 실패 (숙소):', e.message) 가 그대로
 *   {"level":"ERROR","service":…,"operation":…,"requestId":…,"actorType":…,"tag":"태그","message":"무엇이 실패 (숙소): …"} 로 남는다.
 * - 문장은 maskText 로 가린다(URL 은 출처만, 전화 끝 4자리, 이메일 첫 글자, Bearer 값 제거). 객체 인자는 칸 이름으로 가린다.
 * - Error 인자는 error 칸에 요약(이름·가린 message·SQLSTATE·호출 위치)으로 — DETAIL·매개변수는 남지 않는다.
 * - 요청 안이면 그 요청 번호·호출자가 저절로 붙는다(requestContext.js).
 * Pi 와 같이 쓰는 파일(docs/runbooks/pi-watcher-rollout.md 목록)은 이 모듈을 쓰지 않는다 — Pi 로그 형식은 그대로다.
 */
import { logStructured } from './logger.js';

// 영문 태그만 검색용 칸으로 꺼낸다(숙소 이름 같은 값이 태그 자리에 오면 문장에 남아 가려진다)
const TAG_RE = /^\[([A-Za-z][\w .:/-]{0,39})\]\s*/;

function write(level, args) {
  const words = [];
  const details = [];
  let error;
  for (const arg of args) {
    if (arg instanceof Error) {
      if (error === undefined) error = arg;
      else words.push(arg.message);
    } else if (arg !== null && typeof arg === 'object') {
      details.push(arg);
    } else {
      words.push(String(arg));
    }
  }
  let message = words.join(' ');
  const tagged = TAG_RE.exec(message);
  if (tagged) message = message.slice(tagged[0].length);
  return logStructured(level, {
    ...(tagged ? { tag: tagged[1] } : {}),
    ...(message ? { message } : {}),
    ...(details.length ? { details: details.length === 1 ? details[0] : details } : {}),
    ...(error !== undefined ? { error } : {}),
  });
}

const structuredConsole = Object.freeze({
  debug: (...args) => write('debug', args),
  log: (...args) => write('info', args),
  info: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
});

export { structuredConsole as console };
