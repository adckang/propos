// 시험 목록(tests/tc-registry.yaml) 검사 규칙 — TCR-02.
// 목록이 실제 시험 파일과 어긋나거나(빠짐·없는 파일·겹치는 id), 파일 위치로 정해지는 값(실행기·검증 단계)과
// 다르거나, 운영에 닿는 시험이 명시적 허락 없이 도는 것처럼 적혀 있으면 문제로 돌려준다.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import { LIVE_OPT_IN_VARS } from './verificationReport.mjs';

export const DOMAINS = {
  SCH: '일정봇', DEV: '기기봇', STA: '상태봇', WRK: '작업봇', RPT: '레포트봇', // 봇 — 가상 현장관리자(documentation_traceability.md 4절 제목과 같다)
  REC: '기록', AUTH: '권한', ALR: '알림', CLK: '시계',
  UI: '화면', DEMO: 'v1 데모', UNUSED: '쓰이지 않는 코드', RUNTIME: '실행 보조', TEST: '기반 시험', EXT: '외부 연결',
};
export const LEVELS = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6'];
export const MODES = ['isolated', 'live-read', 'live-write'];
// DB 를 어떻게 격리하는지 — 통합·운영 연결 시험만 적는다(TCR-04)
export const DB_MODES = {
  integration: ['pglite', 'pglite-or-temp-schema', 'none'],
  live: ['production-read-only', 'none'],
};

// 파일 내용으로 본 DB 사용 방식 — 목록의 db 칸이 이것과 같아야 한다
export function dbModeOf(dir, source) {
  if (dir === 'integration') {
    if (source.includes('createCleaningSqlFixture')) return 'pglite-or-temp-schema';
    return source.includes('PGLITE_TEST_ROOT') ? 'pglite' : 'none';
  }
  if (dir === 'live') return /POSTGRES_URL/.test(source) ? 'production-read-only' : 'none';
  return null;
}
// 수준별 폴더(TCR-03, refactoring_TC.md 5.3절). browser/ 아래는 두 단계 이름을 하나의 폴더로 본다.
export const TEST_DIRS = ['contract', 'unit', 'handler', 'functional', 'integration', 'browser/smoke', 'browser/e2e', 'live'];

const ID = /^TC-([A-Z]+)-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const REQUIRED = ['id', 'file', 'title', 'domain', 'levels', 'runner', 'gate', 'mode'];
const CASE_TITLE = /^(?:E2E-\d{3} )?\[(TC-[A-Z0-9-]+-\d{3})\](?:\s|$)/;
const CASE_TEST_MODIFIERS = new Set(['only', 'skip', 'todo', 'fixme']);

function caseIdsOf(source) {
  if (!source.includes('[TC-')) return [];
  const ids = [];
  const ast = parse(source, { sourceType: 'unambiguous', plugins: ['jsx'], attachComment: false });
  // Inspect literal test calls. A comment or a string containing an example isn't a test declaration.
  JSON.stringify(ast, (_key, node) => {
    if (node?.type !== 'CallExpression') return node;
    const { callee, arguments: [title] } = node;
    const direct = callee.type === 'Identifier' && /^(test|it)$/.test(callee.name);
    const modified = callee.type === 'MemberExpression' && !callee.computed &&
      /^(test|it)$/.test(callee.object.name) && CASE_TEST_MODIFIERS.has(callee.property.name);
    if ((direct || modified) && title?.type === 'StringLiteral') {
      const match = title.value.match(CASE_TITLE);
      if (match) ids.push(match[1]);
    }
    return node;
  });
  return ids;
}

function checkCaseIds(entry, source, recordId) {
  const { id, case_ids: expected } = entry;
  const problems = [];
  if (expected !== undefined && !isStringList(expected)) return ['case_ids 는 비어 있지 않은 문자열 목록이어야 함'];

  const actual = caseIdsOf(source);
  const actualIds = new Set();
  const expectedIds = new Set(expected);
  for (const caseId of expected ?? []) {
    if (!caseId.startsWith(id + '-') || !/^\d{3}$/.test(caseId.slice(id.length + 1))) {
      problems.push(`케이스 ID ${caseId} 는 ${id}-<3자리 순번> 형식이어야 함`);
    }
    recordId(caseId);
  }
  for (const caseId of actual) {
    if (actualIds.has(caseId)) problems.push(`같은 케이스 ID가 여러 시험 제목에 있음: ${caseId}`);
    actualIds.add(caseId);
    if (!expectedIds.has(caseId)) problems.push(`목록에 없는 케이스 ID: ${caseId}`);
  }
  for (const caseId of expectedIds) {
    if (!actualIds.has(caseId)) problems.push(`시험 제목에 없는 케이스 ID: ${caseId}`);
  }
  return problems;
}

// 파일 위치가 정하는 값 — package.json·Playwright 설정이 폴더 단위로 시험을 모으므로 목록과 어긋나면 안 된다.
//   node:test 폴더(contract·unit·handler·functional·integration·live): npm 명령이 `tests/<폴더>/*.test.js` 로 맨 위 단계만 모은다.
//   browser/e2e: Playwright 가 `**/*.spec.js` 를 하위 폴더까지 모은다. browser/smoke: Playwright 기본값 — .spec.js·.test.js 를 하위 폴더까지.
// collected 가 false 면 어느 실행기도 그 파일을 돌리지 않는다.
const PLAYWRIGHT_DIRS = { 'browser/e2e': /\.spec\.js$/, 'browser/smoke': /\.(spec|test)\.js$/ };

export function locationOf(file) {
  const parts = file.split('/');
  const dir = parts[1] === 'browser' ? `browser/${parts[2]}` : parts[1];
  const depth = dir.split('/').length; // tests/<dir>/<파일> 이면 맨 위 단계
  const nested = parts.length > 2 + depth;
  const playwright = PLAYWRIGHT_DIRS[dir];
  return {
    dir,
    runner: playwright ? 'playwright' : 'node-test',
    gate: dir === 'live' ? 'live' : (dir === 'integration' || dir === 'browser/e2e') ? 'full' : 'pr',
    collected: TEST_DIRS.includes(dir) && (playwright ? playwright.test(file) : (!nested && file.endsWith('.test.js'))),
  };
}

// 폴더별로 있을 수 있는 수준 — 폴더 이름이 그 파일이 하는 가장 무거운 일(I/O)을 말한다.
// 글자 검사(T0)가 섞인 파일은 동작 수준의 폴더에 두고 levels 에 T0 를 함께 적는다(쪼개기는 TCR-05).
const LEVEL_RULE = {
  contract: { allowed: ['T0'], needsOneOf: ['T0'] },
  unit: { allowed: ['T0', 'T1'], needsOneOf: ['T1'] },
  handler: { allowed: ['T0', 'T1', 'T2'], needsOneOf: ['T2'] },
  functional: { allowed: ['T0', 'T1', 'T2'], needsOneOf: ['T1', 'T2'] },
  integration: { allowed: ['T0', 'T1', 'T2', 'T3'], needsOneOf: ['T3'] },
  'browser/smoke': { allowed: ['T4'], needsOneOf: ['T4'] },
  'browser/e2e': { allowed: ['T5', 'T6'], needsOneOf: ['T5'] },
  live: { allowed: ['T6'], needsOneOf: ['T6'] },
};

// 시험 모양 파일(*.test.js·*.spec.js)을 하위 폴더까지 모은다 — 실행기가 하위 폴더를 모으는 곳(e2e·smoke)도 있다.
export function listTestFiles(root) {
  const files = [];
  const walk = (rel) => {
    for (const name of readdirSync(path.join(root, rel))) {
      const child = `${rel}/${name}`;
      if (statSync(path.join(root, child)).isDirectory()) walk(child);
      else if (/\.(test|spec)\.js$/.test(name)) files.push(child);
    }
  };
  // 알려진 폴더 밖(tests/e2e 처럼 예전 위치)에 남은 시험 파일도 찾아 "아무도 돌리지 않음"으로 알린다 — tests/helpers 는 제외.
  for (const name of readdirSync(path.join(root, 'tests'))) {
    if (name !== 'helpers' && statSync(path.join(root, 'tests', name)).isDirectory()) walk(`tests/${name}`);
  }
  return files.sort();
}

// 파일과 그 파일이 바로 불러오는 로컬 도우미들 안에서 실연동 허락 값을 실제로 읽는지 본다.
// 검증 명령(verify:pr·full)은 LIVE_OPT_IN_VARS 를 지우고 돌리므로, 그 이름으로 막혀 있어야 셸에 남은 값이 새지 않는다.
const READS_LIVE_OPT_IN = new RegExp(`\\benv(?:\\.|\\[['"])(?:${LIVE_OPT_IN_VARS.join('|')})\\b`);

function readsLiveOptIn(file, readSource) {
  let own = '';
  try { own = readSource(file); } catch { return false; }
  const sources = [own];
  for (const m of own.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
    try { sources.push(readSource(path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])))); } catch { /* 없는 파일은 넘어간다 */ }
  }
  return sources.some(text => READS_LIVE_OPT_IN.test(text));
}

const isStringList = value => Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'string');

// entries: 목록. files: 실제 시험 파일 경로들. readSource(file): 파일 내용(허락 검사 확인용).
export function checkRegistry(entries, { files, readSource }) {
  const problems = [];
  if (!Array.isArray(entries)) return ['목록 최상위가 배열이 아님'];

  const ids = new Map();
  const listed = new Map();
  for (const file of files) {
    if (!locationOf(file).collected) problems.push(`어느 실행기도 돌리지 않는 시험 파일: ${file}`);
  }
  entries.forEach((entry, index) => {
    const where = `${index + 1}번째(${entry?.id ?? entry?.file ?? '?'})`;
    if (!entry || typeof entry !== 'object') { problems.push(`${where}: 항목이 객체가 아님`); return; }
    const missing = REQUIRED.filter(key => entry[key] === undefined || entry[key] === '');
    if (missing.length) { problems.push(`${where}: 빠진 칸 ${missing.join(', ')}`); return; }

    const { id, file, title, domain, levels, runner, gate, mode } = entry;
    const idMatch = typeof id === 'string' ? id.match(ID) : null;
    if (!idMatch) problems.push(`${where}: id 모양이 TC-<영역>-<계약> 이 아님`);
    else if (idMatch[1] !== domain) problems.push(`${where}: id 의 영역(${idMatch[1]})과 domain(${domain})이 다름`);
    if (typeof id === 'string' && /-(?:RF|DEC|ACT|D|S|UC|IT)\d+(?:-|$)/.test(id)) {
      problems.push(`${where}: id 에 변경 이력·옛 시나리오 번호(RF·DEC·ACT·D·S·UC·IT)가 들어 있음 — legacy_ids 로 옮긴다`);
    }
    const recordId = value => {
      if (ids.has(value)) problems.push(`${where}: id 가 ${ids.get(value)}번째와 겹침: ${value}`);
      else ids.set(value, index + 1);
    };
    if (typeof id === 'string') recordId(id);

    if (typeof title !== 'string' || !title.trim()) problems.push(`${where}: title 이 비어 있음`);
    if (!(domain in DOMAINS)) problems.push(`${where}: 모르는 domain ${domain}`);

    if (typeof file !== 'string' || !/^tests\/[a-z0-9]+\/(?:[^/]+\/)*[^/]+\.(test|spec)\.js$/.test(file)) {
      problems.push(`${where}: file 이 tests/<폴더>/…/<이름>.test.js|.spec.js 꼴이 아님`);
      return;
    }
    if (listed.has(file)) problems.push(`${where}: 같은 파일이 ${listed.get(file)}번째에도 있음`); else listed.set(file, index + 1);
    if (!files.includes(file)) { problems.push(`${where}: 없는 파일 ${file}`); return; }

    const location = locationOf(file);
    if (!location.collected || !(location.dir in LEVEL_RULE)) {
      problems.push(`${where}: 어느 실행기도 이 위치·이름의 파일을 돌리지 않음(${location.dir} 폴더) — 수준 폴더로 옮긴다`);
      return;
    }
    if (runner !== location.runner) problems.push(`${where}: runner 는 ${location.runner} 여야 함(파일 종류)`);
    if (gate !== location.gate) problems.push(`${where}: gate 는 ${location.gate} 여야 함(${location.dir} 폴더는 그 검증에서 돈다)`);

    if (!isStringList(levels) || levels.some(l => !LEVELS.includes(l)) || new Set(levels).size !== levels.length) {
      problems.push(`${where}: levels 는 T0~T6 중 겹치지 않는 목록이어야 함`);
    } else {
      const rule = LEVEL_RULE[location.dir];
      const wrong = levels.filter(l => !rule.allowed.includes(l));
      if (wrong.length) problems.push(`${where}: ${location.dir} 폴더에 맞지 않는 수준 ${wrong.join(', ')}`);
      if (rule.needsOneOf && !levels.some(l => rule.needsOneOf.includes(l))) {
        problems.push(`${where}: ${location.dir} 폴더 시험은 ${rule.needsOneOf.join(' 또는 ')} 를 포함해야 함`);
      }
    }

    const levelList = Array.isArray(levels) ? levels : [];
    if (!isStringList(mode) || mode.some(m => !MODES.includes(m)) || new Set(mode).size !== mode.length) {
      problems.push(`${where}: mode 는 ${MODES.join('·')} 중 겹치지 않는 목록이어야 함`);
    } else {
      const live = mode.filter(m => m !== 'isolated');
      if (location.dir === 'live' && mode.includes('isolated')) problems.push(`${where}: tests/live 시험은 isolated 일 수 없음`);
      if (location.dir === 'live' && !live.length) problems.push(`${where}: tests/live 시험은 live-read 또는 live-write 여야 함`);
      if (live.length && !levelList.includes('T6')) problems.push(`${where}: 운영에 닿는 mode(${live.join(', ')})면 levels 에 T6 가 있어야 함`);
      if (levelList.includes('T6') && !live.length) problems.push(`${where}: T6(실연동)가 있으면 mode 에 live-read 또는 live-write 가 있어야 함`);
      if (live.length && location.dir !== 'live' && !readsLiveOptIn(file, readSource)) {
        problems.push(`${where}: 운영에 닿는 시험인데 파일(또는 바로 불러오는 도우미)이 허락 값(${LIVE_OPT_IN_VARS.join('·')})을 읽지 않음`);
      }
    }

    let source = '';
    try { source = readSource(file); } catch { /* 파일 인벤토리는 위에서 대조한다 */ }
    try {
      for (const problem of checkCaseIds(entry, source, recordId)) problems.push(`${where}: ${problem}`);
    } catch (error) {
      problems.push(`${where}: 케이스 ID를 읽지 못함: ${error.message}`);
    }

    const allowedDb = DB_MODES[location.dir];
    if (!allowedDb && entry.db !== undefined) problems.push(`${where}: db 칸은 통합·운영 연결 시험에만 적는다`);
    if (allowedDb) {
      const expected = dbModeOf(location.dir, source);
      if (!allowedDb.includes(entry.db)) problems.push(`${where}: db 는 ${allowedDb.join('·')} 중 하나여야 함`);
      else if (entry.db !== expected) problems.push(`${where}: db 가 ${entry.db} 인데 파일은 ${expected} 로 보인다`);
      if (expected === 'production-read-only' && !/BEGIN READ ONLY/.test(source)) {
        problems.push(`${where}: 운영 DB 를 쓰는데 읽기 전용 거래(BEGIN READ ONLY)가 없음`);
      }
      // Pool 로 열면 거래 없이 바로 쓰는 문장을 보낼 수 있다 — 운영 DB 는 읽기 전용 거래를 연 Client 로만
      if (expected === 'production-read-only' && /\bPool\s*\(/.test(source)) {
        problems.push(`${where}: 운영 DB 를 Pool 로 연다 — 읽기 전용 거래를 연 연결로만 조회한다`);
      }
      if (entry.db === 'production-read-only' && Array.isArray(mode) && !mode.includes('live-read')) {
        problems.push(`${where}: 운영 DB 를 읽는 시험이면 mode 에 live-read 가 있어야 함`);
      }
    }

    const legacy = file.split('/').pop().match(/^(s\d+)\./)?.[1];
    const legacyIds = entry.legacy_ids ?? [];
    if (!Array.isArray(legacyIds) || legacyIds.some(v => typeof v !== 'string')) problems.push(`${where}: legacy_ids 는 글자 목록이어야 함`);
    else if (legacy && !legacyIds.includes(legacy)) problems.push(`${where}: legacy_ids 에 파일 번호 ${legacy} 가 없음`);
  });

  for (const file of files) {
    if (!listed.has(file)) problems.push(`목록에 없는 시험 파일: ${file}`);
  }
  return problems;
}

export function summarize(entries) {
  const count = (key) => {
    const out = {};
    for (const entry of entries) for (const value of [].concat(entry[key])) out[value] = (out[value] ?? 0) + 1;
    return out;
  };
  return { total: entries.length, domain: count('domain'), levels: count('levels'), gate: count('gate'), mode: count('mode') };
}

export function loadRegistryText(root) {
  return readFileSync(path.join(root, 'tests', 'tc-registry.yaml'), 'utf8');
}
