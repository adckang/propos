// s165 — 시험끼리 상태가 새지 않게 지키는 장치(tests/helpers/isolationGuard.js)와 되돌리기 도우미(sandbox.js) (TCR-04).
// 2026-12-01 측정: 다음 시험에 흔적을 남기는 곳이 단위·핸들러 8개 파일, 통합 5개 파일 있었다 — 대부분 가짜 fetch 를
// 깔고 되돌리지 않거나, 한 시험에서 두 번 깐 것을 깐 순서대로 되돌려 중간 값이 남은 것. 시험 폴더를 만드는 도우미는
// 폴더를 지우지 않아 임시 폴더에 5천 개 넘게 쌓여 있었다. 닫지 않은 타이머가 남으면 node --test 는 영원히 기다린다.
//
// 장치를 실제로 걸고 작은 시험 파일을 돌려 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keepEnv, onCleanup, useEnv, useFetch, useGlobal } from '../helpers/sandbox.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const GUARD = path.join(ROOT, 'tests/helpers/isolationGuard.js');
const SANDBOX = path.join(ROOT, 'tests/helpers/sandbox.js');
const ISOLATE = path.join(ROOT, 'tests/helpers/isolateDataDir.js');

function runUnderGuard(source, extraEnv = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 's165-'));
  try {
    const file = path.join(dir, 'sample.test.mjs');
    writeFileSync(file, source.replaceAll('@SANDBOX@', JSON.stringify(SANDBOX)).replaceAll('@ISOLATE@', JSON.stringify(ISOLATE)));
    const parentTmp = mkdtempSync(path.join(dir, 'tmp-'));
    const r = spawnSync(process.execPath, ['--import', GUARD, '--test', file], {
      encoding: 'utf8', timeout: 30_000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: parentTmp, ...extraEnv },
    });
    return { status: r.status, out: `${r.stdout}\n${r.stderr}`, tmpLeft: readdirSync(parentTmp) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const HEADER = "import { test, describe, after } from 'node:test';\nimport { useFetch, useEnv } from @SANDBOX@;\n";

test('앞 시험이 바꾸고 되돌리지 않은 환경변수·fetch 를 다음 시험이 시작할 때 잡아 실패로 만든다', () => {
  const r = runUnderGuard(`${HEADER}
test('env 를 남김', () => { process.env.S165_LEFT = '1'; });
test('fetch 를 남김', () => { globalThis.fetch = async () => new Response('x'); });
test('마지막', () => {});
`);
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.out.match(/^  ".*" 이\(가\) 되돌리지 않음:.*$/gm), [
    '  "env 를 남김" 이(가) 되돌리지 않음: 환경변수 S165_LEFT',
    '  "fetch 를 남김" 이(가) 되돌리지 않음: fetch',
  ]);
  assert.match(r.out, /ℹ pass 3/, '시험 자체는 통과해도 파일은 실패로 끝난다');
});

test('되돌리는 시험(t.after·도우미·파일의 afterEach)과 묶음의 before/after 훅은 잡지 않고, 맨 위 마지막 시험도 본다', () => {
  const clean = runUnderGuard(`${HEADER}
test('t.after 로 되돌림', t => { const saved = globalThis.fetch; globalThis.fetch = async () => null; t.after(() => { globalThis.fetch = saved; }); });
test('도우미로 되돌림', t => { useEnv(t, { S165_ENV: 'x' }); useFetch(t, async () => null); });
describe('묶음', () => { test('하나', t => useEnv(t, { S165_IN: '1' })); test('둘', () => {}); });
import { before, beforeEach, afterEach } from 'node:test';
describe('묶음 훅', () => {
  before(() => { process.env.S165_SUITE = '1'; });
  after(() => { delete process.env.S165_SUITE; });
  beforeEach(() => { process.env.S165_EACH = '1'; });
  afterEach(() => { delete process.env.S165_EACH; });
  test('셋', () => {}); test('넷', () => {});
});
const realFetch = globalThis.fetch;
describe('묶음 훅이 fetch 를 바꿈', () => {
  before(() => { globalThis.fetch = async () => 'suite'; });
  after(() => { globalThis.fetch = realFetch; });
  test('다섯', () => {});
});
test('마지막', () => {});
`);
  assert.equal(clean.status, 0, clean.out);
  assert.doesNotMatch(clean.out, /isolationGuard/);

  const last = runUnderGuard(`${HEADER}
test('처음', () => {});
test('맨 위 마지막이 남김', () => { process.env.S165_LAST = '1'; });
`);
  assert.equal(last.status, 1, last.out);
  assert.match(last.out, /"맨 위 마지막이 남김" 이\(가\) 되돌리지 않음: 환경변수 S165_LAST/);
});

test('묶음 안의 마지막 시험이 남긴 것도 잡고, 탓은 실제로 남긴 시험에 돌린다', () => {
  const lastInSuite = runUnderGuard(`${HEADER}
describe('A', () => { test('하나', () => {}); test('남김', () => { process.env.S165_A = '1'; globalThis.fetch = async () => null; }); });
describe('B', () => { test('b1', () => {}); });
`);
  assert.equal(lastInSuite.status, 1, lastInSuite.out);
  assert.match(lastInSuite.out, /"A > 남김" 이\(가\) 되돌리지 않음: 환경변수 S165_A, fetch/);

  const blame = runUnderGuard(`${HEADER}
test('무고함', () => {});
describe('A', () => { test('하나', () => {}); test('범인', () => { process.env.S165_B = '1'; }); });
test('맨 위 마지막', () => {});
`);
  assert.equal(blame.status, 1, blame.out);
  assert.match(blame.out, /"A > 범인" 이\(가\) 되돌리지 않음: 환경변수 S165_B/);
  assert.doesNotMatch(blame.out, /"무고함"/);
});

test('한 시험에서 같은 값을 두 번 바꾸고 깐 순서대로 되돌리면 잡고, 도우미는 나중 것부터 되돌려 통과한다', () => {
  const fifo = runUnderGuard(`${HEADER}
test('손으로 두 번', t => {
  for (let i = 0; i < 2; i++) { const saved = globalThis.fetch; globalThis.fetch = async () => i; t.after(() => { globalThis.fetch = saved; }); }
});
test('다음', () => {});
`);
  assert.equal(fifo.status, 1, fifo.out);
  assert.match(fifo.out, /"손으로 두 번" 이\(가\) 되돌리지 않음: fetch/);

  const fifoEnv = runUnderGuard(`${HEADER}
test('환경변수를 손으로 두 번', t => {
  for (const v of ['a', 'b']) { const had = 'S165_MID' in process.env, saved = process.env.S165_MID; process.env.S165_MID = v;
    t.after(() => { if (had) process.env.S165_MID = saved; else delete process.env.S165_MID; }); }
});
test('다음', () => {});
`);
  assert.equal(fifoEnv.status, 1, fifoEnv.out);
  assert.match(fifoEnv.out, /"환경변수를 손으로 두 번" 이\(가\) 되돌리지 않음: 환경변수 S165_MID/);

  const helper = runUnderGuard(`${HEADER}
test('도우미로 두 번', t => { useFetch(t, async () => 1); useFetch(t, async () => 2); useEnv(t, { S165_TWICE: 'a' }); useEnv(t, { S165_TWICE: 'b' }); });
test('다음', () => {});
`);
  assert.equal(helper.status, 0, helper.out);
});

test('라이브러리가 불러올 때 스스로 켜는 환경변수(UPSTASH_DISABLE_TELEMETRY)는 시험이 바꾼 것으로 보지 않는다', () => {
  const r = runUnderGuard(`${HEADER}
test('라이브러리 흉내', () => { process.env.UPSTASH_DISABLE_TELEMETRY = '1'; });
test('다음', () => {});
`);
  assert.equal(r.status, 0, r.out);
});

test('임시 폴더는 시험 파일마다 따로 두고, 남긴 임시 파일이 있으면 실패한다 — 시험 폴더 도우미는 스스로 지운다', () => {
  const left = runUnderGuard(`${HEADER}
import { writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
test('임시 파일을 남김', () => { writeFileSync(join(tmpdir(), 'left.txt'), 'x'); });
`);
  assert.equal(left.status, 1, left.out);
  assert.match(left.out, /임시 파일을 지우지 않음: left\.txt/);
  assert.deepEqual(left.tmpLeft, [], '장치가 자기 임시 폴더를 지운다 — 바깥 임시 폴더에는 아무것도 남지 않는다');

  const isolated = runUnderGuard(`${HEADER}
import { TEST_DATA_DIR } from @ISOLATE@; import { writeFileSync } from 'node:fs'; import { join } from 'node:path';
test('시험 폴더에 기록', () => { writeFileSync(join(TEST_DATA_DIR, 'monitoring-state.json'), '{}'); });
`);
  assert.equal(isolated.status, 0, isolated.out);
  assert.deepEqual(isolated.tmpLeft, []);
});

test('시험 폴더 도우미는 시험 밖(자식 프로세스 등)에서 불러도 시험 요약을 출력하지 않고, 끝나면 폴더를 지운다', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { TEST_DATA_DIR } = await import(${JSON.stringify(new URL('../helpers/isolateDataDir.js', import.meta.url).href)}); console.log('DIR ' + TEST_DATA_DIR);`], {
    encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /ℹ tests|# tests/, '시험 요약이 출력됐다');
  const dir = r.stdout.match(/^DIR (.+)$/m)?.[1];
  assert.ok(dir, r.stdout);
  assert.equal(existsSync(dir), false, '시험 폴더가 남았다');
});

test('청소 API 가짜 환경을 여러 개 겹쳐 만들고 아무 순서로 되돌려도 원래 fetch·환경변수로 돌아간다', async () => {
  const { cleaningDeclineFixture } = await import('../helpers/cleaningDeclineFixture.js');
  const originalFetch = globalThis.fetch;
  delete process.env.S165_FX;
  const a = await cleaningDeclineFixture({ environment: { S165_FX: 'a' } });
  const b = await cleaningDeclineFixture();
  const c = await cleaningDeclineFixture({ environment: { S165_FX: 'c' } });
  assert.equal(process.env.S165_FX, 'c');
  a.restore(); // 맨 아래를 먼저 — 살아 있는 c 의 값은 그대로여야 한다
  assert.equal(process.env.S165_FX, 'c', '아직 살아 있는 위 도구의 값을 덮어썼다');
  b.restore();
  c.restore();
  assert.equal('S165_FX' in process.env, false);
  assert.equal(globalThis.fetch, originalFetch);
});

test('시험이 끝났는데 닫지 않은 타이머가 프로세스를 붙잡으면, 기다리지 않고 남은 것을 출력하며 실패한다', () => {
  const started = Date.now();
  const r = runUnderGuard(`${HEADER}
test('타이머를 남김', () => { setInterval(() => {}, 1000); });
`, { PROPOS_TEST_EXIT_GRACE_MS: '300' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /프로세스가 끝나지 않았습니다 — 닫지 않은 것: .*Timeout/);
  assert.ok(Date.now() - started < 20_000, '영원히 기다리지 않는다');
});

// ── 되돌리기 도우미 ──

test('useEnv·keepEnv: 바꾼 환경변수를 시험이 끝나면 원래대로(없던 것은 삭제)', async () => {
  process.env.S165_KEEP = 'original';
  delete process.env.S165_NEW;
  const after = [];
  const t = { after: fn => after.push(fn) };
  useEnv(t, { S165_KEEP: 'changed', S165_NEW: 'added' });
  keepEnv(t, 'S165_LIB');
  process.env.S165_LIB = 'set-by-library';
  assert.equal(process.env.S165_KEEP, 'changed');
  for (const fn of after) await fn();
  assert.equal(process.env.S165_KEEP, 'original');
  assert.equal('S165_NEW' in process.env, false);
  assert.equal('S165_LIB' in process.env, false);
  delete process.env.S165_KEEP;
});

test('useGlobal·onCleanup: 나중에 바꾼 것부터 되돌리고, 없던 속성은 지운다', async () => {
  const target = { a: 1 };
  const after = [];
  const order = [];
  const t = { after: fn => after.push(fn) };
  useGlobal(t, target, 'a', 2);
  onCleanup(t, () => order.push({ ...target }));
  useGlobal(t, target, 'a', 3);
  useGlobal(t, target, 'b', 'new');
  onCleanup(t, () => order.push({ ...target }));
  assert.deepEqual(target, { a: 3, b: 'new' });
  assert.equal(after.length, 1, 't.after 는 한 번만 등록한다');
  await after[0]();
  assert.deepEqual(target, { a: 1 });
  assert.deepEqual(order, [{ a: 3, b: 'new' }, { a: 2 }]);
});

test('useFetch: 시험이 끝나면 원래 fetch 로 돌아간다', async () => {
  const original = globalThis.fetch;
  const after = [];
  const fetchFixture = async () => 'fake';
  try {
    assert.equal(useFetch({ after: fn => after.push(fn) }, fetchFixture), fetchFixture);
    assert.equal(globalThis.fetch, fetchFixture);
    assert.equal(await globalThis.fetch('https://fixture.invalid/'), 'fake');
  } finally {
    for (const fn of after) await fn();
  }
  assert.equal(globalThis.fetch, original);
  assert.equal(existsSync(GUARD), true);
});
