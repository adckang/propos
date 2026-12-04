// s162 — 검증 명령(verify:pr · verify:full)이 "종료 코드 0"만 보고 통과라고 하지 않는다(TCR-06, TC-R04·R05).
// 예전 verify:all 은 이름과 달리 통합 시험·화면 E2E 를 돌리지 않았고, 통합 시험은 연습용 DB 가 없으면
// 166개 중 161개를 건너뛰고도 성공으로 끝났다. 운영 연결 시험은 0개 실행인데 성공으로 끝났다.
//
// node:test 출력은 실제로 작은 시험 파일을 돌려 만든 것을 읽힌다(형식이 바뀌면 이 시험이 먼저 깨진다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  LIVE_OPT_IN_VARS, PROFILES, STEPS, buildSummaryMarkdown, classifySkips, isolatedEnv, judgeStep, parseNodeTestOutput,
  parsePlaywrightReport, readLatestLiveHaResult,
} from '../../scripts/lib/verificationReport.mjs';

function runNodeTest(source, reporter, extraEnv = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 's162-'));
  try {
    const file = path.join(dir, 'sample.test.mjs');
    writeFileSync(file, source);
    const args = ['--test', ...(reporter ? [`--test-reporter=${reporter}`] : []), file];
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH, ...extraEnv } });
    return `${r.stdout}\n${r.stderr}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SAMPLE = `
import { describe, test } from 'node:test';
test('통과 하나', () => {});
test('실패 하나', () => { throw new Error('시험 결과 파서 확인용 실패'); });
test('실연동 시험 (괄호 있는 이름)', { skip: 'RUN_LIVE_DB=1 필요' }, () => {});
test('이유 없는 건너뜀', { skip: true }, () => {});
test.todo('수동으로 격리한 시험');
describe('실장치 묶음', { skip: 'RUN_LIVE_HA=1 및 HA 설정 필요' }, () => { test('안쪽', () => {}); });
`;

for (const [reporter, env] of [[null, {}], ['spec', {}], ['tap', {}], [null, { FORCE_COLOR: '1' }]]) {
  test(`node:test 출력(${reporter ?? '기본'}${env.FORCE_COLOR ? ', 색 강제' : ''})에서 개수와 건너뛴 시험·이유를 읽는다`, () => {
    const counts = parseNodeTestOutput(runNodeTest(SAMPLE, reporter, env));
    assert.ok(counts, '요약을 읽지 못했다');
    assert.equal(counts.pass, 1);
    assert.equal(counts.fail, 1);
    assert.equal(counts.skipped, 2);
    assert.equal(counts.quarantined, 1);
    const byName = Object.fromEntries(counts.skips.map(s => [s.name, s.reason]));
    assert.equal(byName['실연동 시험 (괄호 있는 이름)'], 'RUN_LIVE_DB=1 필요');
    assert.equal(byName['이유 없는 건너뜀'], '');
    assert.equal(byName['실장치 묶음'], 'RUN_LIVE_HA=1 및 HA 설정 필요');
  });
}

test('요약 줄이 없는 출력(실행기가 죽음 등)은 읽지 못함(null)으로 돌려준다', () => {
  assert.equal(parseNodeTestOutput('Error: Cannot find module x\n'), null);
});

test('Playwright 보고서에서 통과·실패·건너뜀과 건너뛴 이유를 읽는다', () => {
  const report = { suites: [{ suites: [{ specs: [
    { title: 'E2E-001', tests: [{ status: 'expected', annotations: [] }] },
    { title: 'E2E-002', tests: [{ status: 'unexpected', annotations: [] }] },
    { title: 'E2E-005', tests: [{ status: 'flaky', annotations: [] }] },
    { title: 'E2E-003', tests: [{ status: 'skipped', annotations: [{ type: 'skip', description: 'RUN_LIVE_HA=1, real 프로필, HA 환경변수 필요' }] }] },
    { title: 'E2E 격리', tests: [{ status: 'skipped', annotations: [{ type: 'fixme', description: 'fixture 없음' }] }] },
  ] }] }] };
  assert.deepEqual(parsePlaywrightReport(report), {
    tests: 5, pass: 2, fail: 1, cancelled: 0, skipped: 1, quarantined: 1,
    skips: [{ name: 'E2E-003', reason: 'RUN_LIVE_HA=1, real 프로필, HA 환경변수 필요' }],
  });
  assert.equal(parsePlaywrightReport(null), null);
});

test('건너뜀은 이유에 RUN_LIVE_ 가 있을 때만 "실연동 미실행"이고, 나머지(이유 없음 포함)는 예상 밖이다', () => {
  const { live, unexpected } = classifySkips([
    { name: 'a', reason: 'RUN_LIVE_DB=1 필요' }, { name: 'b', reason: '' }, { name: 'c', reason: '환경 없음' },
  ]);
  assert.deepEqual(live.map(s => s.name), ['a']);
  assert.deepEqual(unexpected.map(s => s.name), ['b', 'c']);
});

const counts = (over = {}) => ({ tests: 10, pass: 10, fail: 0, cancelled: 0, skipped: 0, skips: [], ...over });

test('판정: 종료 코드 0 이어도 실행 0개·예상 밖 건너뜀·요약 없음이면 실패, 실연동 미실행만 있으면 통과', () => {
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 0, counts: counts() }), { status: 'passed', problems: [] });

  // 통합 시험이 연습용 DB 없이 돌던 모습 — 5개 통과, 161개 이유 없이 건너뜀
  const noDb = counts({ tests: 166, pass: 5, skipped: 161, skips: Array.from({ length: 161 }, (_, i) => ({ name: `sql ${i}`, reason: '' })) });
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 0, counts: noDb }), { status: 'failed', problems: ['예상 밖 건너뜀 161개'] });

  // 운영 연결 시험이 허락 없이 돌던 모습 — 0개 실행
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 0, counts: counts({ tests: 0, pass: 0 }) }).problems, ['실제로 실행된 시험이 0개']);
  const allSkipped = counts({ tests: 3, pass: 0, skipped: 3, skips: [1, 2, 3].map(i => ({ name: `${i}`, reason: 'RUN_LIVE_CONNECTIVITY=1 미설정' })) });
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 0, counts: allSkipped }).problems, ['실제로 실행된 시험이 0개']);

  const liveOnly = counts({ tests: 189, pass: 186, skipped: 3, skips: ['s85 db', 's85 google', 's95'].map(name => ({ name, reason: 'RUN_LIVE_DB=1 필요' })) });
  assert.equal(judgeStep({ kind: 'node-test', exitCode: 0, counts: liveOnly }).status, 'passed');

  assert.deepEqual(judgeStep({ kind: 'playwright', exitCode: 0, counts: null }).problems, ['시험 결과 요약을 읽지 못함']);
  assert.deepEqual(judgeStep({ kind: 'playwright', exitCode: 0, counts: counts({ quarantined: 1 }) }).problems, ['격리된 화면 시험 1개']);
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 0, counts: counts({ skipped: 2 }) }).problems, ['건너뜀 2개의 이유를 읽지 못함']);
  // 일부만 읽힌 경우도 — 읽힌 1개는 실연동이라 통과처럼 보이면 안 된다
  const partly = counts({ skipped: 3, skips: [{ name: 's85', reason: 'RUN_LIVE_DB=1 필요' }] });
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 0, counts: partly }).problems, ['건너뜀 2개의 이유를 읽지 못함']);
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 1, counts: counts({ pass: 9, fail: 1 }) }).problems, ['종료 코드 1', '실패 1개']);
  assert.deepEqual(judgeStep({ kind: 'node-test', exitCode: 0, counts: counts({ cancelled: 1 }) }).problems, ['중단 1개']);
  // 시험을 돌리지 않는 검사 단계는 종료 코드만 본다
  assert.equal(judgeStep({ kind: 'check', exitCode: 0, counts: null }).status, 'passed');
  assert.equal(judgeStep({ kind: 'check', exitCode: 2, counts: null }).status, 'failed');
});

test('verify:pr 은 빠른 격리 검사, verify:full 은 여기에 통합 시험·화면 E2E 를 더하고, 어느 쪽도 운영 연결 시험은 돌리지 않는다', () => {
  assert.deepEqual(PROFILES.pr.map(s => s.id), ['unit-functional', 'tc-registry', 'trace-tests', 'scenario-sync', 'deploy-ready', 'dist-sync', 'smoke']);
  assert.deepEqual(PROFILES.full.map(s => s.id), ['unit-functional', 'integration', 'tc-registry', 'trace-tests', 'scenario-sync', 'deploy-ready', 'dist-sync', 'smoke', 'e2e']);
  for (const step of Object.values(STEPS)) {
    assert.doesNotMatch(step.args.join(' '), /live|connectivity/, step.id);
  }
  // 화면 시험은 판정에 쓸 JSON 보고서를 함께 남긴다
  for (const step of [STEPS.smoke, STEPS.e2e]) assert.ok(step.args.includes('--reporter=list,json'), step.id);

  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['verify:pr'], 'node scripts/run-verification.mjs pr');
  assert.equal(pkg.scripts['verify:full'], 'node scripts/run-verification.mjs full');
  assert.equal(pkg.scripts['verify:all'], pkg.scripts['verify:full'], 'verify:all 은 이름대로 전체 격리 검사');
  // 통합 시험은 따로 설정하지 않아도 프로젝트에 설치된 연습용 DB(PGlite)로 돈다
  assert.match(pkg.scripts['test:integration'], /^PGLITE_TEST_ROOT=\$\{PGLITE_TEST_ROOT:-\.\} /);
  assert.ok(pkg.devDependencies['@electric-sql/pglite'], 'PGlite 가 개발용 의존성에 있어야 한다');
});

test('검증 단계에는 셸에 남은 실연동 허락 값을 넘기지 않고, 무엇을 뺐는지 알려 준다', () => {
  const shell = { PATH: '/bin', RUN_LIVE_HA: '1', PROPOS_DATA_PROFILE: 'real', LIVE_WRITE_CONFIRM: 'yes', POSTGRES_URL: 'x' };
  const { env, removed } = isolatedEnv(shell);
  assert.deepEqual(removed, ['RUN_LIVE_HA', 'LIVE_WRITE_CONFIRM', 'PROPOS_DATA_PROFILE']);
  for (const name of LIVE_OPT_IN_VARS) assert.equal(name in env, false, name);
  assert.equal(env.PATH, '/bin');
  assert.equal(shell.RUN_LIVE_HA, '1', '원래 환경은 바꾸지 않는다');
  // 이 목록이 실제 허락 값을 모두 덮는지 — 시험 코드가 읽는 RUN_LIVE_* 이름이 목록에 다 있어야 한다
  const used = new Set();
  for (const dir of ['tests/integration', 'tests/integration/helpers', 'tests/browser/e2e', 'tests/live']) {
    for (const name of readdirSync(new URL(`../../${dir}/`, import.meta.url))) {
      if (!name.endsWith('.js')) continue;
      const text = readFileSync(new URL(`../../${dir}/${name}`, import.meta.url), 'utf8');
      for (const m of text.matchAll(/\b(RUN_LIVE_[A-Z_]+)\b/g)) used.add(m[1]);
    }
  }
  for (const name of used) assert.ok(LIVE_OPT_IN_VARS.includes(name), `${name} 을(를) 검증 단계에서 빼지 않는다`);
});

test('결과 요약에는 실행·통과·실패 수, 건너뛴 이유, 기준 커밋, 네트워크·DB·운영 쓰기 여부가 남는다', () => {
  const md = buildSummaryMarkdown({
    runId: 'r1', profile: 'full', status: 'failed', durationMs: 1234,
    run: { commit: 'abc1234', workingTreeChanged: true, network: '운영 주소 차단', database: 'PGlite(연습용 내장 DB)', liveWrites: '없음' },
    steps: [
      { id: 'integration', label: '통합 시험(연습용 DB)', status: 'failed', problems: ['예상 밖 건너뜀 1개'], durationMs: 5000,
        counts: counts({ tests: 7, pass: 2, skipped: 2, quarantined: 3, skips: [{ name: 's85', reason: 'RUN_LIVE_DB=1 필요' }, { name: 'sql', reason: '' }] }) },
      { id: 'dist-sync', label: '빌드 결과 일치 검사', status: 'passed', problems: [], durationMs: 10, counts: null },
    ],
  });
  assert.match(md, /기준 커밋: `abc1234` \(커밋하지 않은 변경 포함\)/);
  assert.match(md, /격리 검증 판정: \*\*실패\*\*/);
  assert.match(md, /외부 네트워크: 운영 주소 차단/);
  assert.match(md, /데이터베이스: PGlite/);
  assert.match(md, /격리 검증 중 운영 쓰기: 없음/);
  assert.match(md, /\| 통합 시험\(연습용 DB\) \| 실패 \| 2 \| 2 \| 0 \| 1 \| 1 \| 3 \|/);
  assert.match(md, /\| 빌드 결과 일치 검사 \| 통과 \| — \| — \| — \| — \| — \|/);
  assert.match(md, /- 통합 시험\(연습용 DB\): 예상 밖 건너뜀 1개/);
  assert.match(md, /- \[예상 밖\] 통합 시험\(연습용 DB\) · sql — 이유 없음/);
  assert.match(md, /- \[실연동 기록 없음\] 통합 시험\(연습용 DB\) · s85 — RUN_LIVE_DB=1 필요/);
});

test('가장 최근의 실제 HA 결과를 격리 요약에 표시하고 그 시험을 건너뜀 목록에서 뺀다', async t => {
  const baseDir = mkdtempSync(path.join(tmpdir(), 's162-live-ha-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  assert.equal(await readLatestLiveHaResult(baseDir), null);

  const name = 'E2E-003 [TC-UI-DASHBOARD-003] 도어 토글';
  const startedAt = '2026-12-02T06:35:20.000Z';
  const saveRun = (id, profile, status, result, annotations = []) => {
    const dir = path.join(baseDir, 'live-ha', id);
    mkdirSync(dir, { recursive: true });
    const report = {
      config: { webServer: { env: { PROPOS_DATA_PROFILE: profile } } },
      stats: { startTime: startedAt },
      suites: [{ specs: [{ title: name, tests: [{ status, annotations, results: [{ status: result }] }] }] }],
    };
    writeFileSync(path.join(dir, 'e2e-003.json'), JSON.stringify(report));
  };
  saveRun('2026-12-02_15-35-20', 'real', 'expected', 'passed');
  saveRun('2026-12-02_15-35-21', 'demo', 'expected', 'passed');

  const summary = {
    runId: 'r1', profile: 'full', status: 'passed', durationMs: 1234,
    run: { commit: 'abc1234', network: '운영 주소 차단', database: 'PGlite', liveWrites: '없음' },
    liveHa: await readLatestLiveHaResult(baseDir),
    steps: [{
      ...STEPS.e2e, status: 'passed', problems: [], durationMs: 5000,
      counts: counts({ tests: 11, skipped: 1, skips: [{ name, reason: 'RUN_LIVE_HA=1 필요' }] }),
    }],
  };
  const md = buildSummaryMarkdown(summary);
  assert.match(md, /최근 실제 HA E2E-003: \*\*통과\*\* · 2026-12-02 15:35:20 KST/);
  assert.match(md, /실행 기록\]\(\.\.\/live-ha\/2026-12-02_15-35-20\/e2e-003\.json\)/);
  assert.match(md, /종전 판정 기준.*동일 도어 처리 판정의 운영 기록은 아직 없습니다/);
  assert.match(md, /\| 화면 E2E\(데모 서버\) \| 통과 \| 10 \| 10 \| 0 \| 1 \|/);
  assert.doesNotMatch(md, /건너뛴 시험과 이유/);
  assert.match(buildSummaryMarkdown({ ...summary, liveHa: null }), /\[실연동 기록 없음\].*TC-UI-DASHBOARD-003/);

  saveRun('2026-12-02_15-35-22', 'real', 'unexpected', 'failed', [{ type: 'verdict', description: 'door-observation' }]);
  const liveHa = await readLatestLiveHaResult(baseDir);
  assert.equal(liveHa.reportPath, 'live-ha/2026-12-02_15-35-22/e2e-003.json');
  const updated = buildSummaryMarkdown({ ...summary, liveHa });
  assert.match(updated, /최근 실제 HA E2E-003: \*\*실패\*\*/);
  assert.doesNotMatch(updated, /종전 판정 기준/);
});
