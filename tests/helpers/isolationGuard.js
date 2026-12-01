// TCR-04: 시험끼리 상태가 새지 않게 지키는 장치. `npm test`·`npm run test:integration` 이 `node --import` 로
// 모든 시험 파일보다 먼저 불러온다(productionFetchTrap 다음). 시험 파일마다 따로 걸린다.
//
// 1) 앞 시험의 흔적 — 시험이 본문에서 바꾼 환경변수·fetch·WebSocket·시계(Date)·타이머 함수·console 이
//    다음 시험이 시작할 때(마지막 시험이면 파일이 끝날 때)까지 그대로 남아 있으면 그 시험이 되돌리지 않은 것이다
//    (뒤 시험이 그 상태에 기대어 통과하거나, 순서를 바꾸면 실패한다). 묶음(describe)과 상관없이 바로 앞에 끝난
//    시험을 본다. 묶음의 before/after 훅이 바꾸는 값은 시험이 바꾼 것이 아니라 보지 않는다. 되돌리기는 sandbox.js.
// 2) 끝나지 않는 프로세스 — 파일의 시험이 다 끝난 뒤 60초 안에 프로세스가 끝나야 한다. 닫지 않은 서버·연결·
//    타이머가 남으면 node --test 는 시험이 모두 통과해도 영원히 기다린다(CI 는 작업 제한 시간까지 멈춘다).
//    그 경우 남은 것을 출력하고 실패로 끝낸다. 60초는 파일의 마무리 정리(DB 닫기 등)까지 넉넉히 기다리는 시간.
// 3) 남은 임시 파일 — 임시 폴더(TMPDIR)를 시험 파일마다 따로 두고, 끝날 때 남은 파일이 있으면 실패한다.
//
// 문제가 있으면 시험이 모두 통과했더라도 그 파일을 실패(종료 코드 1)로 만든다 — 운영 주소 차단 장치와 같은 방식.
import { beforeEach, afterEach, after } from 'node:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 라이브러리가 불러오는 순간 스스로 켜는 환경변수 — 시험이 바꾼 것이 아니다.
const LIBRARY_ENV = new Set(['UPSTASH_DISABLE_TELEMETRY']);
// 시험이 끝난 뒤 프로세스가 끝나기를 기다리는 시간. 이 장치를 시험할 때만 짧게 바꾼다(s165).
const EXIT_GRACE_MS = Number(process.env.PROPOS_TEST_EXIT_GRACE_MS) || 60_000;

const problems = [];
const fileLabel = () => path.relative(process.cwd(), process.argv[1] ?? '') || '(시험 파일)';

// 3) 파일마다 임시 폴더 — os.tmpdir() 는 TMPDIR 을 읽는다. 자식 프로세스도 물려받는다.
const ownTmp = mkdtempSync(path.join(tmpdir(), 'propos-test-'));
process.env.TMPDIR = ownTmp;

// 1) 앞 시험의 흔적
const identities = () => ({
  fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, Date: globalThis.Date, 'Date.now': Date.now,
  setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, clearTimeout: globalThis.clearTimeout,
  'console.log': console.log, 'console.warn': console.warn, 'console.error': console.error, 'console.info': console.info,
});
const snapshot = () => ({ env: { ...process.env }, ids: identities() });

// 시험이 시작할 때(start)와 본문을 끝낸 직후(end) 사이에 시험이 바꾼 값 중, 지금(now) 원래 값으로 돌아와 있지 않은 것
// (바뀐 값이 남았거나, 두 번 바꾸고 순서를 잘못 되돌려 중간 값이 남은 경우 모두). 시험이 건드리지 않은 값은 보지 않는다.
export function leftBehind(start, end, now) {
  const out = [];
  for (const key of new Set([...Object.keys(start.env), ...Object.keys(end.env), ...Object.keys(now.env)])) {
    if (LIBRARY_ENV.has(key) || start.env[key] === end.env[key]) continue;
    if (now.env[key] !== start.env[key]) out.push(`환경변수 ${key}`);
  }
  for (const key of Object.keys(start.ids)) {
    if (start.ids[key] !== end.ids[key] && now.ids[key] !== start.ids[key]) out.push(key);
  }
  return out;
}

const started = new Map(); // 시험 이름 → 시작 상태
let lastFinished = null;   // { name, start, end } — 바로 앞에 본문을 끝낸 시험
const nameOf = t => t.fullName ?? t.name;

function checkLastFinished() {
  if (!lastFinished) return;
  const diff = leftBehind(lastFinished.start, lastFinished.end, snapshot());
  if (diff.length) problems.push(`"${lastFinished.name}" 이(가) 되돌리지 않음: ${diff.join(', ')}`);
  lastFinished = null;
}

beforeEach((t) => {
  checkLastFinished();
  started.set(nameOf(t), snapshot());
});

// 이 훅은 시험 본문 직후, 그 시험의 t.after·파일의 afterEach 보다 먼저 돈다 — 그래서 "본문이 바꾼 값"을 잡고,
// 판정은 그 정리들이 다 돈 뒤인 다음 시험 시작(또는 파일 끝)에 한다.
afterEach((t) => {
  const name = nameOf(t);
  const start = started.get(name);
  started.delete(name);
  if (start) lastFinished = { name, start, end: snapshot() };
});

after(() => {
  checkLastFinished();
  // 2) 이 장치의 타이머는 프로세스를 붙잡지 않는다(unref). 제때 끝나면 아무 일도 없다.
  setTimeout(() => {
    const left = process.getActiveResourcesInfo().filter(type => !['TTYWrap', 'PipeWrap'].includes(type));
    process.stderr.write(`[isolationGuard] ${fileLabel()}: 시험이 끝났는데 ${EXIT_GRACE_MS / 1000}초 동안 프로세스가 끝나지 않았습니다 — 닫지 않은 것: ${left.join(', ') || '(알 수 없음)'}\n`);
    process.exit(1);
  }, EXIT_GRACE_MS).unref();
});

process.on('exit', (code) => {
  let leftover = [];
  try { leftover = readdirSync(ownTmp); } catch { /* 이미 없음 */ }
  if (leftover.length) problems.push(`임시 파일을 지우지 않음: ${leftover.slice(0, 5).join(', ')}${leftover.length > 5 ? ` 외 ${leftover.length - 5}개` : ''}`);
  try { rmSync(ownTmp, { recursive: true, force: true }); } catch { /* 지우지 못해도 시험 결과와는 무관 */ }
  if (!problems.length) return;
  process.stderr.write(`[isolationGuard] ${fileLabel()}: 시험끼리 상태가 샜습니다 (${problems.length}건):\n${problems.map(p => `  ${p}`).join('\n')}\n`);
  if (code === 0) process.exitCode = 1;
});
