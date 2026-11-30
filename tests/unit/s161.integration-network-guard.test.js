// s161 — 통합 시험(npm run test:integration)에도 운영 주소 차단 장치가 걸린다(TC-R06).
// 예전에는 `npm test` 에만 걸려 있어, 통합 폴더에 새로 넣은 시험이 운영 사이트·Slack·집 HA 로 요청해도 막지 못했다.
// 실연동을 명시적으로 고른 실행(RUN_LIVE_HA=1 / RUN_LIVE_DB=1 + RUN_LIVE_GOOGLE=1)에서만 그 대상 주소를 연다.
//
// 장치를 실제로 걸고 요청을 보내 본다. 장치 아래의 "진짜 fetch" 자리에는 기록만 하는 가짜를 먼저 깔아 두어,
// 장치가 통과시켜도 실제 네트워크로는 나가지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const UNIT_TRAP = './tests/helpers/productionFetchTrap.js';
const INTEGRATION_TRAP = './tests/helpers/integrationFetchTrap.js';
const RECORD_ONLY_FETCH = 'data:text/javascript,' + encodeURIComponent(
  'globalThis.fetch = async (u) => { process.stderr.write("NETWORK " + String(u?.url ?? u) + "\\n"); return new Response("{}"); };',
);

function request(trap, url, env = {}, method = 'GET') {
  const r = spawnSync(process.execPath, ['--import', RECORD_ONLY_FETCH, '--import', trap, '--input-type=module', '-e',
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

test('통합 시험 명령은 모든 시험 파일보다 먼저 통합용 차단 장치를 불러온다', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['test:integration'], /^(\S+=\S+ )*node --import \.\/tests\/helpers\/integrationFetchTrap\.js --test tests\/integration\/\*\.test\.js$/);
});

test('허락 없는 통합 시험 실행은 운영 사이트·집 HA·구글로 가는 요청을 막고 실패로 끝난다', () => {
  for (const url of [SITE, HA, GOOGLE]) {
    const r = request(INTEGRATION_TRAP, url);
    assert.equal(r.reached, false, `${url} 이(가) 네트워크로 나갔다:\n${r.output}`);
    assert.ok(r.blocked, r.output);
    assert.equal(r.exit, 1, r.output);
  }
  // 운영이 아닌 주소(로컬 가짜 서버 등)는 그대로 둔다
  const local = request(INTEGRATION_TRAP, 'http://127.0.0.1:9/fixture');
  assert.ok(local.reached && local.exit === 0, local.output);
});

test('RUN_LIVE_HA=1 이면 집 HA 만 열고, 운영 사이트는 계속 막는다 — HA 주소 환경변수가 운영 사이트를 가리켜도', () => {
  const env = { RUN_LIVE_HA: '1', PROPOS_HA_BASE_URL: 'https://www.proposonline.com' };
  const ha = request(INTEGRATION_TRAP, HA, env, 'POST'); // 실장치 시험은 HA 스위치를 켜고 끈다
  assert.ok(ha.reached && ha.exit === 0, ha.output);
  for (const url of [SITE, GOOGLE]) {
    const r = request(INTEGRATION_TRAP, url, env, 'POST');
    assert.ok(!r.reached && r.blocked, `${url}\n${r.output}`);
  }
});

test('구글은 RUN_LIVE_DB=1 과 RUN_LIVE_GOOGLE=1 을 함께 줄 때만, 토큰 발급과 캘린더 일정 읽기만 연다(s85 가 쓰는 요청)', () => {
  for (const env of [{ RUN_LIVE_GOOGLE: '1' }, { RUN_LIVE_DB: '1' }]) {
    const r = request(INTEGRATION_TRAP, GOOGLE, env, 'POST');
    assert.ok(!r.reached && r.blocked, `${JSON.stringify(env)}\n${r.output}`);
  }
  const both = { RUN_LIVE_DB: '1', RUN_LIVE_GOOGLE: '1' };
  assert.ok(request(INTEGRATION_TRAP, GOOGLE, both, 'POST').reached);
  assert.ok(request(INTEGRATION_TRAP, CALENDAR_EVENTS, both, 'GET').reached);
  // 캘린더 일정 만들기·지우기, 다른 구글 서비스, 운영 사이트는 그래도 막는다
  for (const [url, method] of [[CALENDAR_EVENTS, 'POST'], [CALENDAR_EVENTS, 'DELETE'],
    ['https://fcm.googleapis.com/v1/projects/x/messages:send', 'POST'], ['https://www.googleapis.com/calendar/v3/users/me/calendarList', 'GET'],
    [SITE, 'GET']]) {
    const r = request(INTEGRATION_TRAP, url, both, method);
    assert.ok(!r.reached && r.blocked, `${method} ${url}\n${r.output}`);
  }
});

test('단위·기능 시험(npm test)의 장치는 실연동 허락 값이 있어도 아무 운영 주소도 열지 않는다', () => {
  const env = { RUN_LIVE_HA: '1', RUN_LIVE_DB: '1', RUN_LIVE_GOOGLE: '1', PROPOS_HA_BASE_URL: 'http://192.168.45.76:8123' };
  for (const url of [HA, GOOGLE, SITE]) {
    const r = request(UNIT_TRAP, url, env);
    assert.ok(!r.reached && r.blocked && r.exit === 1, `${url}\n${r.output}`);
  }
});
