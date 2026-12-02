// 검증 명령(verify:pr · verify:full)의 단계 목록과 결과 판정 규칙 (TCR-06, TC-R04·R05).
//
// 판정 원칙 — 종료 코드 0 만으로 "통과"라고 하지 않는다.
//   - 시험을 돌리는 단계인데 실제로 실행된 시험이 0개면 실패.
//   - 건너뛴 시험은 이유를 함께 남긴다. 이유에 RUN_LIVE_ 가 있으면 "실연동 미실행(예상됨)",
//     그 밖의 건너뜀(이유 없음 포함)은 "예상 밖 건너뜀"으로 실패.
//   - 결과 요약을 읽지 못하면 실패.
import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export const STEPS = {
  unit: { id: 'unit-functional', label: '단위·기능 시험', kind: 'node-test', command: 'npm', args: ['test'] },
  integration: { id: 'integration', label: '통합 시험(연습용 DB)', kind: 'node-test', command: 'npm', args: ['run', 'test:integration'] },
  scenario: { id: 'scenario-sync', label: '시나리오 연결 검사', kind: 'check', command: 'npm', args: ['run', 'verify:scenarios'] },
  tc: { id: 'tc-registry', label: '시험 목록 검사', kind: 'check', command: 'npm', args: ['run', 'verify:tc'] },
  trace: { id: 'trace-tests', label: '매니저 지도 닿는 시험 검사', kind: 'check', command: 'npm', args: ['run', 'verify:trace'] },
  deploy: { id: 'deploy-ready', label: '배포 준비 검사', kind: 'check', command: 'npm', args: ['run', 'verify:deploy'] },
  dist: { id: 'dist-sync', label: '빌드 결과 일치 검사', kind: 'check', command: 'npm', args: ['run', 'verify:dist'] },
  smoke: { id: 'smoke', label: '화면 smoke(가짜 API)', kind: 'playwright', command: 'npm', args: ['run', 'test:smoke', '--', '--reporter=list,json'] },
  e2e: { id: 'e2e', label: '화면 E2E(데모 서버)', kind: 'playwright', command: 'npm', args: ['run', 'test:e2e', '--', '--reporter=list,json'] },
};

// pr: 변경할 때마다 돌리는 빠른 격리 검사. full: 여기에 통합 시험과 화면 E2E 를 더한 전체 격리 검사.
// 어느 쪽도 운영 연결 시험(tests/live)은 돌리지 않는다.
export const PROFILES = {
  pr: [STEPS.unit, STEPS.tc, STEPS.trace, STEPS.scenario, STEPS.deploy, STEPS.dist, STEPS.smoke],
  full: [STEPS.unit, STEPS.integration, STEPS.tc, STEPS.trace, STEPS.scenario, STEPS.deploy, STEPS.dist, STEPS.smoke, STEPS.e2e],
};

const LIVE_SKIP_REASON = /RUN_LIVE_/;
const LIVE_HA_CASE = 'TC-UI-DASHBOARD-003';

// 검증 단계에는 실연동 허락 값을 넘기지 않는다 — 셸에 지난 HA 시험의 RUN_LIVE_HA=1 등이 남아 있어도
// verify 가 집 HA·Pi 워처·운영 DB 에 닿지 않게 한다. 실연동은 tests/live 나 해당 파일을 직접 실행할 때만.
export const LIVE_OPT_IN_VARS = [
  'RUN_LIVE_HA', 'RUN_LIVE_DB', 'RUN_LIVE_GOOGLE', 'RUN_LIVE_CONNECTIVITY', 'LIVE_WRITE_CONFIRM', 'PROPOS_DATA_PROFILE',
];

export function isolatedEnv(env) {
  const clean = { ...env };
  const removed = LIVE_OPT_IN_VARS.filter(name => name in clean);
  for (const name of removed) delete clean[name];
  return { env: clean, removed };
}

const ANSI = /\x1b\[[0-9;]*m/g;

function lastCount(output, name) {
  const matches = [...output.matchAll(new RegExp(`^(?:ℹ|#) ${name} (\\d+)\\s*$`, 'gm'))];
  return matches.length ? Number(matches.at(-1)[1]) : null;
}

// node:test 출력(spec 또는 tap)에서 개수와 건너뛴 시험·이유를 읽는다. 요약을 찾지 못하면 null.
export function parseNodeTestOutput(rawOutput) {
  const output = rawOutput.replace(ANSI, ''); // FORCE_COLOR 등으로 색이 들어가도 같은 글자로 읽는다
  const tests = lastCount(output, 'tests');
  if (tests === null) return null;
  const skips = [];
  for (const m of output.matchAll(/^\s*﹣ (.+?) \([\d.]+m?s\) # (.*)$/gm)) {
    skips.push({ name: m[1], reason: m[2] === 'SKIP' ? '' : m[2].trim() });
  }
  for (const m of output.matchAll(/^\s*ok \d+ - (.+?) # SKIP\b ?(.*)$/gm)) {
    skips.push({ name: m[1], reason: m[2].trim() });
  }
  return {
    tests,
    pass: lastCount(output, 'pass') ?? 0,
    fail: lastCount(output, 'fail') ?? 0,
    cancelled: lastCount(output, 'cancelled') ?? 0,
    skipped: lastCount(output, 'skipped') ?? 0,
    quarantined: lastCount(output, 'todo') ?? 0,
    skips,
  };
}

function playwrightTests(suite) {
  return [
    ...(suite.suites ?? []).flatMap(playwrightTests),
    ...(suite.specs ?? []).flatMap(spec => (spec.tests ?? []).map(test => ({ ...test, title: spec.title }))),
  ];
}

// Playwright JSON 보고서에서 개수와 건너뛴 시험·이유를 읽는다.
export function parsePlaywrightReport(report) {
  if (!report || typeof report !== 'object') return null;
  const tests = playwrightTests(report);
  const skippedTests = tests.filter(t => t.status === 'skipped');
  const skips = skippedTests.filter(t => !t.annotations?.some(annotation => annotation.type === 'fixme'));
  return {
    tests: tests.length,
    pass: tests.filter(t => t.status === 'expected' || t.status === 'flaky').length,
    fail: tests.filter(t => t.status === 'unexpected').length,
    cancelled: 0,
    skipped: skips.length,
    quarantined: skippedTests.length - skips.length,
    skips: skips.map(t => ({
      name: t.title,
      reason: (t.annotations ?? []).filter(a => a.type === 'skip').map(a => a.description ?? '').join('; ').trim(),
    })),
  };
}

export async function readLatestLiveHaResult(baseDir) {
  const liveDir = path.join(baseDir, 'live-ha');
  let dirs;
  try {
    dirs = await readdir(liveDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const runs = dirs.filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(entry.name))
    .map(entry => entry.name).sort().reverse();
  for (const run of runs) {
    const reportPath = `live-ha/${run}/e2e-003.json`;
    let report;
    try {
      report = JSON.parse(await readFile(path.join(baseDir, reportPath), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) continue;
      throw error;
    }
    if (report?.config?.webServer?.env?.PROPOS_DATA_PROFILE !== 'real' || !Array.isArray(report.suites)) continue;
    const tests = playwrightTests(report).filter(test => test.title?.includes(`[${LIVE_HA_CASE}]`));
    if (tests.length !== 1 || !Number.isFinite(Date.parse(report.stats?.startTime))) continue;
    const [test] = tests;
    const passed = test.results?.at(-1)?.status === 'passed';
    const status = report.errors?.length ? 'failed' : ({
      expected: passed ? 'passed' : 'failed', unexpected: 'failed', flaky: passed ? 'flaky' : 'failed', skipped: 'skipped',
    })[test.status];
    if (status) return {
      id: LIVE_HA_CASE, status, startedAt: report.stats.startTime, reportPath,
      doorObservation: test.annotations?.some(annotation => annotation.type === 'verdict' && annotation.description === 'door-observation') ?? false,
    };
  }
  return null;
}

export function classifySkips(skips) {
  const live = [];
  const unexpected = [];
  for (const skip of skips) (LIVE_SKIP_REASON.test(skip.reason) ? live : unexpected).push(skip);
  return { live, unexpected };
}

// 한 단계의 결과를 판정한다. counts 는 parse* 의 결과(시험 단계), check 단계는 없음.
export function judgeStep({ kind, exitCode, counts }) {
  const problems = [];
  if (exitCode !== 0) problems.push(`종료 코드 ${exitCode}`);
  if (kind !== 'check') {
    if (!counts) {
      problems.push('시험 결과 요약을 읽지 못함');
    } else {
      if (counts.pass + counts.fail === 0) problems.push('실제로 실행된 시험이 0개');
      if (counts.fail > 0) problems.push(`실패 ${counts.fail}개`);
      if (counts.cancelled > 0) problems.push(`중단 ${counts.cancelled}개`);
      if (kind === 'playwright' && counts.quarantined > 0) problems.push(`격리된 화면 시험 ${counts.quarantined}개`);
      const { unexpected } = classifySkips(counts.skips);
      if (unexpected.length) problems.push(`예상 밖 건너뜀 ${unexpected.length}개`);
      // 묶음 단위 건너뜀은 이유 목록에만 들어가고 건너뜀 수에는 안 들어가므로, 다 읽었다면 목록이 수보다 적을 수 없다.
      if (counts.skips.length < counts.skipped) {
        problems.push(`건너뜀 ${counts.skipped - counts.skips.length}개의 이유를 읽지 못함`);
      }
    }
  }
  return { status: problems.length ? 'failed' : 'passed', problems };
}

export function describeRun({ profile, env = process.env, removedLiveVars = [], cwd = process.cwd() } = {}) {
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const head = git('rev-parse', '--short', 'HEAD');
  const dirty = git('status', '--porcelain');
  const steps = PROFILES[profile] ?? [];
  return {
    profile,
    commit: head.status === 0 ? head.stdout.trim() : 'unknown',
    workingTreeChanged: dirty.status === 0 ? dirty.stdout.trim().length > 0 : null,
    network: '운영 주소 차단 — 단위·통합 시험은 차단 장치, 화면 시험은 가짜 API·데모 서버. 운영 연결 시험(tests/live)은 돌리지 않음'
      + (removedLiveVars.length ? ` · 셸의 실연동 허락 값을 빼고 실행: ${removedLiveVars.join(', ')}` : ''),
    database: steps.includes(STEPS.integration)
      ? (env.CLEANING_TEST_DATABASE_URL ? '격리 Postgres(127.0.0.1 시험 전용 DB) + PGlite(PGlite 전용 시험)' : 'PGlite(연습용 내장 DB)')
      : '없음(통합 시험 제외)',
    liveWrites: '없음',
  };
}

function formatDuration(durationMs) {
  const seconds = (durationMs / 1000).toFixed(durationMs >= 10000 ? 1 : 2);
  return `${seconds}s`;
}

const STATUS_LABEL = { passed: '통과', failed: '실패' };
const LIVE_STATUS_LABEL = { ...STATUS_LABEL, flaky: '재시도 후 통과', skipped: '미실행' };

export function buildSummaryMarkdown(summary, { liveReportPrefix = '../' } = {}) {
  const { run, liveHa } = summary;
  const lines = [
    `# 검증 결과 — ${summary.profile}`,
    '',
    `- 실행 ID: \`${summary.runId}\``,
    `- 기준 커밋: \`${run.commit}\`${run.workingTreeChanged ? ' (커밋하지 않은 변경 포함)' : ''}`,
    `- 격리 검증 판정: **${STATUS_LABEL[summary.status]}**`,
  ];
  if (liveHa) {
    const time = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'medium',
    }).format(new Date(liveHa.startedAt));
    lines.push(`- 최근 실제 HA E2E-003: **${LIVE_STATUS_LABEL[liveHa.status]}** · ${time} KST · [실행 기록](${liveReportPrefix}${liveHa.reportPath})`);
    if (!liveHa.doorObservation) lines.push('- 이 실연동 기록은 종전 판정 기준입니다. 동일 도어 처리 판정의 운영 기록은 아직 없습니다.');
  }
  lines.push(
    `- 걸린 시간: ${formatDuration(summary.durationMs)}`,
    `- 외부 네트워크: ${run.network}`,
    `- 데이터베이스: ${run.database}`,
    `- 격리 검증 중 운영 쓰기: ${run.liveWrites}`,
    '',
    '## 격리 검증 단계',
    '',
    '| 단계 | 판정 | 실행 | 통과 | 실패 | 별도 실연동 대상 | 예상 밖 건너뜀 | 격리 | 시간 | 로그 |',
    '|------|------|-----:|-----:|-----:|-----:|-----:|-----:|------|-----|',
  );
  for (const step of summary.steps) {
    const c = step.counts;
    const cell = value => (c ? String(value) : '—');
    const { live, unexpected } = c ? classifySkips(c.skips) : { live: [], unexpected: [] };
    lines.push(`| ${step.label} | ${STATUS_LABEL[step.status]} | ${cell(c && c.pass + c.fail)} | ${cell(c?.pass)} | ${cell(c?.fail)} | ${cell(live.length)} | ${cell(unexpected.length)} | ${cell(c?.quarantined ?? 0)} | ${formatDuration(step.durationMs)} | \`${step.id}.log\` |`);
  }
  lines.push('', '"실행"은 실제로 돈 시험 수(통과 + 실패)다. 건너뛴 시험은 실행으로 세지 않는다.', '');
  lines.push('격리는 node:test의 TODO와 Playwright의 fixme 수다. 격리된 화면 시험이 있으면 필수 화면 검증은 실패한다.', '');

  const problems = summary.steps.filter(step => step.problems.length);
  if (problems.length) {
    lines.push('## 문제', '');
    for (const step of problems) lines.push(`- ${step.label}: ${step.problems.join(', ')}`);
    lines.push('');
  }

  const skipped = [];
  for (const step of summary.steps) {
    const { live, unexpected } = classifySkips(step.counts?.skips ?? []);
    for (const s of unexpected) skipped.push(`- [예상 밖] ${step.label} · ${s.name} — ${s.reason || '이유 없음'}`);
    for (const s of live) {
      if (step.id === STEPS.e2e.id && liveHa && s.name.includes(`[${liveHa.id}]`)) continue;
      skipped.push(`- [실연동 기록 없음] ${step.label} · ${s.name} — ${s.reason}`);
    }
  }
  if (skipped.length) lines.push('## 건너뛴 시험과 이유', '', ...skipped, '');

  lines.push('## 읽는 법', '', '- 이 파일을 먼저 본다.', '- 실패한 단계는 같은 이름의 `*.log`를 연다.');
  return `${lines.join('\n')}\n`;
}
