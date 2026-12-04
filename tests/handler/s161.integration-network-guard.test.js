// s161 — 통합 시험(npm run test:integration)에도 단위 시험과 같은 운영 주소 차단 장치가 걸린다(TC-R06).
// 예전에는 `npm test` 에만 걸려 있어, 통합 폴더에 새로 넣은 시험이 운영 사이트·Slack·집 HA 로 요청해도 막지 못했다.
// TCR-03 에서 실제 HA·운영 DB·구글을 쓰는 시험(s30 실장치·s85·s95)을 tests/live 로 옮겨, 통합 폴더에는 예외가 필요 없다 —
// 실연동 허락 값(RUN_LIVE_*)이 있어도 아무 운영 주소도 열지 않는다.
//
// 장치를 실제로 걸고 요청을 보내 본다. 장치 아래의 "진짜 fetch" 자리에는 기록만 하는 가짜를 먼저 깔아 두어,
// 장치가 통과시켜도 실제 네트워크로는 나가지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TRAP = './tests/helpers/productionFetchTrap.js';
const RECORD_ONLY_FETCH = 'data:text/javascript,' + encodeURIComponent(
  'globalThis.fetch = async (u) => { process.stderr.write("NETWORK " + String(u?.url ?? u) + "\\n"); return new Response("{}"); };',
);

function request(url, env = {}, method = 'GET') {
  const r = spawnSync(process.execPath, ['--import', RECORD_ONLY_FETCH, '--import', TRAP, '--input-type=module', '-e',
    `const r = await fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)} }); console.log('STATUS ' + r.status);`], {
    cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: 'utf8', timeout: 30_000,
  });
  return {
    exit: r.status,
    reached: r.stderr.includes(`NETWORK ${url}`),
    blocked: /운영 쪽 주소로 요청하려 해서 막았습니다/.test(r.stderr),
    output: `${r.stdout}\n${r.stderr}`,
  };
}

const HA = 'http://192.168.45.76:8123/api/states';
const GOOGLE = 'https://oauth2.googleapis.com/token';
const CALENDAR_EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/cal%40group.calendar.google.com/events?maxResults=1';
const SITE = 'https://www.proposonline.com/api/events/write';

test('격리 시험 명령(npm test · 수준별 명령 · 통합 시험)은 모두 시험 파일보다 먼저 같은 차단 장치와 격리 감시 장치(TCR-04)를 불러온다', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  for (const name of ['test', 'test:contract', 'test:unit', 'test:handler', 'test:functional', 'test:integration']) {
    assert.match(pkg.scripts[name], /^(\S+=\S+ )*node --import \.\/tests\/helpers\/productionFetchTrap\.js --import \.\/tests\/helpers\/isolationGuard\.js --test tests\//, name);
  }
  assert.match(pkg.scripts['test:integration'], / --test tests\/integration\/\*\.test\.js$/);
  // 운영 연결 시험 폴더(tests/live)는 격리 명령에 들어가지 않는다
  for (const name of ['test', 'test:contract', 'test:unit', 'test:handler', 'test:functional', 'test:integration']) {
    assert.doesNotMatch(pkg.scripts[name], /tests\/live/, name);
  }
});

test('차단 장치는 운영 사이트·집 HA·구글로 가는 요청을 막고 실패로 끝나며, 운영이 아닌 주소는 그대로 둔다', () => {
  for (const [url, method] of [[SITE, 'POST'], [HA, 'GET'], [GOOGLE, 'POST'], [CALENDAR_EVENTS, 'GET'], ['https://www.proposonline.com./x', 'GET']]) {
    const r = request(url, {}, method);
    assert.equal(r.reached, false, `${url} 이(가) 네트워크로 나갔다:\n${r.output}`);
    assert.ok(r.blocked && r.exit === 1, r.output);
    assert.match(r.output, /^STATUS 599$/m);
  }
  const local = request('http://127.0.0.1:9/fixture');
  assert.ok(local.reached && local.exit === 0, local.output);
});

test('실연동 허락 값(RUN_LIVE_HA·RUN_LIVE_DB·RUN_LIVE_GOOGLE)이 있어도 아무 운영 주소도 열지 않는다 — 운영 연결은 tests/live 에서만', () => {
  const env = { RUN_LIVE_HA: '1', RUN_LIVE_DB: '1', RUN_LIVE_GOOGLE: '1', RUN_LIVE_CONNECTIVITY: '1', PROPOS_HA_BASE_URL: 'http://192.168.45.76:8123' };
  for (const [url, method] of [[HA, 'POST'], [GOOGLE, 'POST'], [CALENDAR_EVENTS, 'GET'], [SITE, 'GET']]) {
    const r = request(url, env, method);
    assert.ok(!r.reached && r.blocked && r.exit === 1, `${method} ${url}\n${r.output}`);
    assert.match(r.output, /^STATUS 599$/m);
  }
});
