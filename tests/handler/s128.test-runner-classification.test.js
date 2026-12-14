// s128 — 시험 실행기끼리 섞이지 않고(Playwright 화면 시험 · node:test 운영 연결 시험),
// 실제 외부 서비스·집 HA를 건드리는 시험은 명시적으로 허락했을 때만 돈다(ACT-08, TCR-01).
//
// 소스 글자만 보면 "허락 검사가 있다"는 것만 알 수 있고 모든 묶음이 그 검사를 거치는지는 모른다 —
// 실제로 IT-S37-09(운영 API)만 검사를 건너뛰고 있었다. 그래서 파일을 실제로 실행해 본다.
// 운영 연결 시험은 tests/live 에서 읽기(RUN_LIVE_CONNECTIVITY=1)와 쓰기(+ LIVE_WRITE_CONFIRM=yes)로 나뉜다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LIVE_READ = 'tests/live/s37.live-read.test.js';
const LIVE_WRITE = 'tests/live/s37.live-write.test.js';
const read = relative => readFileSync(new URL(`../../${relative}`, import.meta.url), 'utf8');

// 자식 프로세스의 fetch 를 바꿔 시도한 요청을 stderr 에 남긴다 — 기본은 전부 막고, answer 모드면 가짜로 답한다.
const FAKE_FETCH = new URL('../helpers/fakeLiveServices.js', import.meta.url).href;

// 허락 검사가 빠지면 실제로 돌아 버릴 값들. 접속 대상은 모두 가짜(로컬 닫힌 포트 등)라 새도 밖으로 가지 않는다.
const FAKE_SERVICE_ENV = {
  POSTGRES_URL: 'postgres://s128:s128@127.0.0.1:1/s128',
  GOOGLE_CLIENT_ID: 's128', GOOGLE_CLIENT_SECRET: 's128',
  GOOGLE_REFRESH_TOKEN: 's128', GOOGLE_CALENDAR_REFRESH_TOKEN: 's128',
  KV_REST_API_URL: 'http://127.0.0.1:1/kv', KV_REST_API_TOKEN: 's128',
  PROPOS_SMS_GW_ID: 's128', PROPOS_SMS_GW_PWD: 's128',
  FIREBASE_SERVICE_ACCOUNT_JSON: '{}',
  PROPOS_SLACK_WEBHOOK: 'http://127.0.0.1:1/slack',
};

function runLive(file, extraEnv) {
  // 사용자 셸의 실제 비밀값이 섞이지 않도록 최소 환경으로 띄운다.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv };
  const r = spawnSync(process.execPath, ['--import', FAKE_FETCH, '--test-reporter=tap', file], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 30_000,
  });
  const count = name => Number(r.stdout.match(new RegExp(`^# ${name} (\\d+)$`, 'm'))?.[1] ?? NaN);
  return {
    status: r.status,
    tests: count('tests'),
    pass: count('pass'),
    fail: count('fail'),
    skipped: count('skipped'),
    fetches: (r.stderr.match(/^FETCH_ATTEMPT .*$/gm) ?? []).map(line => line.slice('FETCH_ATTEMPT '.length)),
    stdout: r.stdout,
    output: `${r.stdout}\n${r.stderr}`.slice(-3000),
  };
}

function assertNothingRan(r, reason) {
  assert.ok(r.tests > 0, `건너뜀이 하나도 기록되지 않았다 — "0개 실행 · 통과"로 보인다:\n${r.output}`);
  assert.equal(r.skipped, r.tests, `허락 없이 실행된 시험이 있다:\n${r.output}`);
  assert.equal(r.pass, 0, r.output);
  assert.equal(r.fail, 0, r.output);
  assert.deepEqual(r.fetches, [], `허락 없이 네트워크 요청을 시도했다:\n${r.output}`);
  assert.equal(r.status, 0, r.output);
  const skipped = [...r.stdout.matchAll(/^ok \d+ - .+ # SKIP (.+)$/gm)].map(([, message]) => message);
  assert.equal(skipped.length, r.tests, r.output);
  for (const message of skipped) assert.match(message, reason, '건너뛴 이유가 각 시험 결과에 남아야 한다');
}

test('운영 연결 시험(읽기·쓰기)은 RUN_LIVE_CONNECTIVITY=1 없이는 서비스 환경변수가 다 있어도 아무 확인도·요청도 하지 않고 이유를 남긴다', () => {
  for (const file of [LIVE_READ, LIVE_WRITE]) {
    assertNothingRan(runLive(file, FAKE_SERVICE_ENV), /RUN_LIVE_CONNECTIVITY=1 미설정/);
  }
});

test('쓰기 시험은 RUN_LIVE_CONNECTIVITY=1 만으로는 돌지 않는다 — LIVE_WRITE_CONFIRM=yes 까지 있어야 한다', () => {
  for (const confirm of [undefined, '1', 'true', 'YES ']) {
    const env = { ...FAKE_SERVICE_ENV, RUN_LIVE_CONNECTIVITY: '1', ...(confirm === undefined ? {} : { LIVE_WRITE_CONFIRM: confirm }) };
    assertNothingRan(runLive(LIVE_WRITE, env), /LIVE_WRITE_CONFIRM=yes 미설정/);
  }
});

test('읽기 시험은 허락해도 운영에 쓰는 요청을 보내지 않는다 — GET 과 구글 토큰 발급만', () => {
  // 가짜로 답해야 앞 요청이 실패해 뒤 요청을 건너뛰는 일 없이 묶음의 모든 요청이 나간다.
  const r = runLive(LIVE_READ, { ...FAKE_SERVICE_ENV, RUN_LIVE_CONNECTIVITY: '1', S128_FETCH_MODE: 'answer' });
  assert.ok(r.fetches.length > 0, `허락했는데 요청 시도가 없다 — 차단 장치나 실행 방식이 바뀌었는지 확인:\n${r.output}`);
  const writes = r.fetches.filter(line => !line.startsWith('GET ') && line !== 'POST https://oauth2.googleapis.com/token');
  assert.deepEqual(writes, [], `읽기 시험이 쓰는 요청을 보냈다:\n${r.output}`);
  const dashboardCalls = r.fetches.filter(line => line.startsWith('GET https://www.proposonline.com'));
  assert.deepEqual(dashboardCalls.sort(), ['/api/auth/me', '/api/cleaning/cleaners', '/api/cleaning/jobs', '/api/d/XXXXXX']
    .map(path => `GET https://www.proposonline.com${path}`).sort());
});

test('(대조) 둘 다 허락하면 쓰기 시험이 운영 캐시·Slack·운영 웹훅에 요청하고, 남긴 것과 정리 결과를 한 번에 알린다', () => {
  const r = runLive(LIVE_WRITE, {
    ...FAKE_SERVICE_ENV, RUN_LIVE_CONNECTIVITY: '1', LIVE_WRITE_CONFIRM: 'yes', S128_FETCH_MODE: 'answer',
  });
  assert.equal(r.fail, 0, r.output);
  assert.equal(r.pass, 6, r.output);
  const kvCalls = r.fetches.filter(line => line.includes('127.0.0.1:1/kv/')).map(line => line.replace(/propos:smoke-test:\d+/, 'KEY'));
  // 쓴 키는 2분 뒤 저절로 사라지게 쓰고, 지운 뒤 다시 읽어 확인한다.
  assert.deepEqual(kvCalls.map(line => line.replace(/\/smoke-\d+/, '/VAL')), [
    'GET http://127.0.0.1:1/kv/set/KEY/VAL/EX/120',
    'GET http://127.0.0.1:1/kv/get/KEY',
    'GET http://127.0.0.1:1/kv/del/KEY',
    'GET http://127.0.0.1:1/kv/get/KEY',
  ]);
  assert.deepEqual(r.fetches.filter(line => line.startsWith('POST ')).sort(), [
    'POST http://127.0.0.1:1/slack',
    'POST https://www.proposonline.com/api/calendar/webhook',
    'POST https://www.proposonline.com/api/gmail/webhook',
  ]);

  const summary = r.stdout.slice(r.stdout.indexOf('이번 실행이 운영에 남긴 것'));
  assert.match(summary, /운영 캐시 키 propos:smoke-test:\d+: .* → 정리: 지움 \(다시 읽어 없음 확인\)/);
  assert.match(summary, /운영 Slack 채널: 시험 메시지 1건 보냄 .* → 정리: 지울 수 없음/);
  assert.match(summary, /운영 캘린더 웹훅: .* → 정리: 지울 수 없음/);
  assert.match(summary, /운영 Gmail 웹훅: .* → 정리: 지울 수 없음/);
});

const WRITE_ALLOWED = { ...FAKE_SERVICE_ENV, RUN_LIVE_CONNECTIVITY: '1', LIVE_WRITE_CONFIRM: 'yes', S128_FETCH_MODE: 'answer' };

test('쓰기 시험의 운영 캐시 키를 지우지 못하면 그 사실과 자동 만료를 남기고 실행을 실패로 만든다', () => {
  const r = runLive(LIVE_WRITE, { ...WRITE_ALLOWED, S128_KV_DEL_FAIL: '1' });
  assert.match(r.stdout, /운영 캐시 키 propos:smoke-test:\d+: .* → 정리: 지우기 확인 실패 \(DEL HTTP 500, 남은 값 "smoke-\d+"\) — 2분 뒤 저절로 사라짐/, r.output);
  assert.equal(r.fail, 1, r.output);
  assert.equal(r.pass, 5, r.output);
  assert.equal(r.status, 1, r.output);
});

test('쓰기 요청을 보낸 뒤 답을 못 받아도 "보냈는지 알 수 없음"으로 남기고, 운영 캐시 키는 그래도 지운다', () => {
  const slack = runLive(LIVE_WRITE, { ...WRITE_ALLOWED, S128_THROW_ON: '/slack' });
  assert.match(slack.stdout, /운영 Slack 채널: 시험 메시지 1건 보냈는지 알 수 없음 \(connection reset \(s128\)\) → 정리: 지울 수 없음/, slack.output);

  const kvSet = runLive(LIVE_WRITE, { ...WRITE_ALLOWED, S128_THROW_ON: '/kv/set/' });
  assert.match(kvSet.stdout, /운영 캐시 키 propos:smoke-test:\d+: 시험 키 쓰기 보냈는지 알 수 없음 .* → 정리: 지움 \(다시 읽어 없음 확인\)/, kvSet.output);
  assert.ok(kvSet.fetches.some(line => line.includes('/kv/del/')), `쓰기 답을 못 받았다고 지우기를 건너뛰었다:\n${kvSet.output}`);
});

test('쓰기 시험의 시작 안내는 실제로 돌 대상만 적는다', () => {
  const { PROPOS_SLACK_WEBHOOK, ...withoutSlack } = WRITE_ALLOWED;
  const r = runLive(LIVE_WRITE, withoutSlack);
  assert.match(r.stdout, /대상: 운영 캐시 시험 키 \/ 운영 웹훅 2곳\n/, r.output);
  assert.doesNotMatch(r.stdout, /대상: [^\n]*Slack/, r.output);
  assert.ok(!r.fetches.some(line => line.includes('/slack')), r.output);
});

// ── tests/live 의 다른 실연동 시험(TCR-03 에서 통합 폴더에서 옮김) — 운영 주소 차단 장치 없이 도므로 파일마다 좁힌다 ──

const LIVE_HA = 'tests/live/s30.watcher-ha-live.test.js';

function runFile(file, env, extra = []) {
  const r = spawnSync(process.execPath, ['--import', FAKE_FETCH, '--test-reporter=tap', ...extra, file], {
    cwd: ROOT, env: {
      PATH: process.env.PATH, HOME: process.env.HOME, PROPOS_HA_WS_URL: 'ws://127.0.0.1:1/api/websocket', ...env,
    }, encoding: 'utf8', timeout: 30_000,
  });
  return { status: r.status, stdout: r.stdout, fetches: r.stderr.match(/^FETCH_ATTEMPT .*$/gm) ?? [], output: `${r.stdout}\n${r.stderr}`.slice(-3000) };
}

test('실제 HA 시험: HA 주소가 집 HA 가 아닌 운영 쪽 주소면 허락이 있어도 건너뛰고 아무 요청도 보내지 않는다', () => {
  for (const target of ['https://www.proposonline.com', 'https://watcher.proposonline.com', 'https://propos-project-v2.vercel.app']) {
    const r = runFile(LIVE_HA, { RUN_LIVE_HA: '1', LIVE_WRITE_CONFIRM: 'yes', PROPOS_HA_BASE_URL: target, PROPOS_HA_TOKEN: 's128' });
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /# SKIP HA 주소가 집 HA 가 아닌 운영 쪽 주소/, r.output);
    assert.doesNotMatch(r.stdout, /^ok \d+ - IT-00\d(?! .*# SKIP)/m, `실제 HA 시험이 돌았다:\n${r.output}`);
    assert.deepEqual(r.fetches, [], r.output);
  }
});

test('실제 HA 시험: 시험 스위치를 바꾸는 IT-002 는 RUN_LIVE_HA=1 만으로는 돌지 않는다 — LIVE_WRITE_CONFIRM=yes 까지', () => {
  // 연결 확인(IT-001)은 실제로 연결을 시도하므로 이름 거르기로 IT-002 만 본다. 대상은 닫힌 로컬 포트라 새도 밖으로 가지 않는다.
  const env = { RUN_LIVE_HA: '1', PROPOS_HA_BASE_URL: 'http://127.0.0.1:1', PROPOS_HA_TOKEN: 's128' };
  for (const confirm of [undefined, '1', 'true']) {
    const r = runFile(LIVE_HA, { ...env, ...(confirm ? { LIVE_WRITE_CONFIRM: confirm } : {}) }, ['--test-name-pattern=IT-002']);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /ok \d+ - IT-002 HA 이벤트 수신 → 처리 # SKIP LIVE_WRITE_CONFIRM=yes 미설정/, r.output);
    assert.deepEqual(r.fetches, [], r.output);
  }
});

function importAndFetch(file, requests) {
  // 시험 파일을 불러오면(허락 값이 없어 시험은 건너뜀) 그 파일이 건 좁히기 장치가 남는다 — 그 상태로 요청을 보내 본다.
  const source = new URL(`../../${file}`, import.meta.url).href;
  const script = `await import(${JSON.stringify(source)});
for (const [method, url] of ${JSON.stringify(requests)}) {
  try { await fetch(url, { method }); console.log('SENT ' + method + ' ' + url); }
  catch (e) { console.log('REFUSED ' + method + ' ' + url + ' :: ' + e.message); }
}`;
  const cwd = mkdtempSync(join(tmpdir(), 'propos-live-guard-'));
  try {
    const r = spawnSync(process.execPath, ['--import', FAKE_FETCH, '--input-type=module', '-e', script], {
      cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, S128_FETCH_MODE: 'answer' }, encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stderr);
    return { sent: r.stdout.match(/^SENT .*$/gm) ?? [], refused: r.stdout.match(/^REFUSED .*$/gm) ?? [], output: `${r.stdout}\n${r.stderr}`.slice(-3000) };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('운영 DB·구글 진단(s85)은 구글 토큰 발급과 캘린더 일정 읽기만 보낼 수 있고, s95 는 요청을 하나도 보내지 못한다', () => {
  const events = 'https://www.googleapis.com/calendar/v3/calendars/cal%40group.calendar.google.com/events';
  const s85 = importAndFetch('tests/live/s85.real-cleaner-assignment.test.js', [
    ['POST', 'https://oauth2.googleapis.com/token'], ['GET', events],
    ['POST', events], ['DELETE', `${events}/e1`], ['POST', 'https://fcm.googleapis.com/v1/projects/x/messages:send'],
    ['GET', 'https://www.proposonline.com/api/auth/me'],
  ]);
  assert.deepEqual(s85.sent, [`SENT POST https://oauth2.googleapis.com/token`, `SENT GET ${events}`], s85.output);
  assert.equal(s85.refused.length, 4, s85.output);
  assert.ok(s85.refused.every(line => line.includes('s85: 이 시험에 허용하지 않은 요청')), s85.output);

  const s95 = importAndFetch('tests/live/s95.pre-stay-context.test.js', [['GET', 'https://www.proposonline.com/api/auth/me'], ['GET', 'http://127.0.0.1:1/x']]);
  assert.deepEqual(s95.sent, [], s95.output);
  assert.deepEqual(s95.refused, [
    'REFUSED GET https://www.proposonline.com/api/auth/me :: s95: 이 시험에 허용하지 않은 요청 GET https://www.proposonline.com/api/auth/me',
    'REFUSED GET http://127.0.0.1:1/x :: s95: 이 시험에 허용하지 않은 요청 GET http://127.0.0.1:1/x',
  ]);
});

test('Playwright E2E 설정은 *.spec.js 만 수집하고, 화면 시험 폴더에는 Playwright spec 만 있다', () => {
  // --list 는 시험을 실행하지 않고 개발 서버도 띄우지 않는다. 예전 설정은 이 단계에서 s37 파일을 불러와 실행했다.
  const r = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.e2e.config.mjs', '--list'], {
    cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME }, encoding: 'utf8', timeout: 60_000,
  });
  const output = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 0, output.slice(-2000));
  assert.doesNotMatch(output, /IT-S37|s37\.live/, '외부 연결 시험 파일이 Playwright 수집 중에 실행됐다');
  assert.match(output, /s40\.dashboard\.spec\.js/);
  // node:test 운영 연결 시험이 화면 시험 폴더로 돌아오면 Playwright 목록 조회와 섞일 수 있다(TC-R01).
  const nonSpec = readdirSync(new URL('../browser/e2e/', import.meta.url)).filter(name => name.endsWith('.js') && !name.endsWith('.spec.js'));
  assert.deepEqual(nonSpec, []);
});

// 설정 파일을 실제로 불러와 어떤 개발 서버를 띄우는지 본다(환경변수는 불러올 때 읽히므로 자식 프로세스로).
function e2eWebServer(extraEnv) {
  const script = "const { default: c } = await import('./playwright.e2e.config.mjs'); console.log(JSON.stringify({ webServer: c.webServer, baseURL: c.use.baseURL }));";
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv }, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('Playwright E2E 서버는 기본으로 데모 프로필 전용 서버다 — 운영에 연결된 기존 개발 서버를 재사용하지 않는다', () => {
  // 개발 서버의 기본(hybrid)은 /api 를 운영으로 넘겨, 대시보드가 열리면 운영 iCal 동기화(POST)가 나간다.
  const liveEnv = { RUN_LIVE_HA: '1', PROPOS_DATA_PROFILE: 'real' };
  for (const env of [{}, { PROPOS_DATA_PROFILE: 'hybrid' }, { PROPOS_DATA_PROFILE: 'real' }, liveEnv, { ...liveEnv, LIVE_WRITE_CONFIRM: '1' }]) {
    const { webServer, baseURL } = e2eWebServer(env);
    assert.equal(webServer.env?.PROPOS_DATA_PROFILE, 'demo', `${JSON.stringify(env)} 에서 데모가 아닌 서버를 띄운다`);
    assert.equal(webServer.reuseExistingServer, false, '이미 떠 있는 (운영 연결) 서버를 재사용하면 안 된다');
    assert.doesNotMatch(webServer.command, /--port 5173\b/, '평소 개발 서버 포트(5173)를 쓰면 안 된다');
    assert.equal(baseURL, 'http://127.0.0.1:5174');
    assert.equal(webServer.url, baseURL);
  }
  assert.equal(e2eWebServer({ ...liveEnv, LIVE_WRITE_CONFIRM: 'yes' }).webServer.env.PROPOS_DATA_PROFILE, 'real');
});

test('Playwright smoke 서버도 전용 포트의 데모 서버다 — 이미 떠 있는 미리보기 서버(4173)를 재사용하지 않는다', () => {
  // 브라우저가 /api 를 전부 가로채도, 재사용한 서버가 옛 빌드거나 운영 연결(hybrid) 미리보기면 엉뚱한 화면을 시험한다.
  const script = "const { default: c } = await import('./playwright.config.mjs'); console.log(JSON.stringify({ webServer: c.webServer, baseURL: c.use.baseURL }));";
  for (const env of [{}, { PROPOS_DATA_PROFILE: 'hybrid' }, { PROPOS_DATA_PROFILE: 'real' }]) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stderr);
    const { webServer, baseURL } = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(webServer.env?.PROPOS_DATA_PROFILE, 'demo', `${JSON.stringify(env)} 에서 데모가 아닌 서버를 띄운다`);
    assert.equal(webServer.reuseExistingServer, false, '이미 떠 있는 서버를 재사용하면 안 된다');
    assert.doesNotMatch(webServer.command, /--port 4173\b/, '평소 미리보기 포트(4173)를 쓰면 안 된다');
    assert.equal(baseURL, 'http://127.0.0.1:4174');
    assert.equal(webServer.url, baseURL);
  }
});

test('데모 화면 시험은 브라우저에서도 운영 주소·쓰기 요청을 막고, 실제 HA 시험 실행에서는 건너뛴다', () => {
  const dashboard = read('tests/browser/e2e/s40.dashboard.spec.js');
  const guard = dashboard.match(/test\.beforeEach\(async \(\{ page \}, testInfo\) => \{([\s\S]*?)\n\}\);/)?.[1] ?? '';
  assert.ok(guard, '화면 시험용 beforeEach 차단이 있어야 한다');
  assert.match(guard, /test\.skip\(LIVE_HA_RUN,/);
  assert.match(guard, /page\.route\('\*\*\/\*'/);
  assert.match(guard, /isProductionHost\(url\.hostname\)/);
  assert.match(guard, /request\.method\(\) !== 'GET'/);
  assert.match(dashboard, /test\.skip\(!LIVE_HA_RUN,/);
});

test('package.json 은 운영 연결 시험을 별도 명령으로만 노출한다', () => {
  const pkg = JSON.parse(read('package.json'));
  const live = {
    'test:connectivity': `node --test ${LIVE_READ} ${LIVE_WRITE}`,
    'test:live': 'node --test tests/live/*.test.js',
    'test:live:read': `node --test ${LIVE_READ}`,
    'test:live:write': `node --test ${LIVE_WRITE}`,
  };
  for (const [name, command] of Object.entries(live)) assert.equal(pkg.scripts[name], command, name);
  for (const [name, command] of Object.entries(pkg.scripts)) {
    if (name in live) continue;
    assert.doesNotMatch(command, /s37|tests\/live|tests\/browser\/e2e\/\*\.test/, `${name} 이(가) 운영 연결 시험을 함께 돌린다`);
  }
});

test('실제 HA E2E는 명시적 허락·환경변수만 쓰고, 실패해도 도어·워처 설정을 모두 되돌린다', () => {
  // 일반 검증에서도 실연동 시험의 허락과 복원 경로를 확인한다.
  const dashboard = read('tests/browser/e2e/s40.dashboard.spec.js');
  assert.match(dashboard, /const LIVE_HA_RUN = RUN_LIVE_HA && process\.env\.LIVE_WRITE_CONFIRM === 'yes'/);
  assert.match(dashboard, /process\.env\.PROPOS_E2E_ADMIN_PASSWORD/);
  assert.doesNotMatch(dashboard, /privateConfig|propos\.config\.json/, '로컬 비공개 설정 파일만 있어도 실제 HA 시험이 켜지면 안 된다');

  const finallyBody = dashboard.match(/\} finally \{([\s\S]*?)\n {2}\}\n/)?.[1] ?? '';
  assert.ok(finallyBody, 'E2E-003 에 finally 복원 블록이 있어야 한다');
  assert.match(finallyBody, /toggle\(originalDoorState === 'on'\)/);
  assert.match(finallyBody, /await setWatcherArea\(originalArea\);\s*\} catch/);
  const observedRestore = finallyBody.match(/await expect\.poll\(([\s\S]*?)\s*\} catch/)?.[1] ?? '';
  assert.match(observedRestore, /getEntityState\(switchEntityId\)\)\.state/);
  assert.match(observedRestore, /getEntityState\(doorEntityId\)\)\.state/);
  assert.match(observedRestore, /\.toEqual\(\[originalDoorState, originalDoorState\]\);/);
});
