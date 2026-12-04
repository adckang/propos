// s163 — 시험 목록(tests/tc-registry.yaml)이 실제 시험 파일과 맞고, 목록 규칙이 어긋남을 잡는다(TCR-02).
// 파일 이름의 sNN 은 같은 번호를 여러 파일이 나눠 쓰고(s11·s30·s113 …), 운영에 닿는 시험과 아닌 시험이
// 섞여 있어, 번호만으로는 무엇을 지키는 시험인지·어디서 도는지 알 수 없었다(TC-R07·R08·R17).
// 새 시험 파일을 만들면 목록에도 한 줄을 넣어야 이 시험이 통과한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { checkRegistry, listTestFiles, locationOf, summarize } from '../../scripts/lib/tcRegistry.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const readSource = file => readFileSync(path.join(ROOT, file), 'utf8');
const registry = parse(readFileSync(path.join(ROOT, 'tests/tc-registry.yaml'), 'utf8'));
const files = listTestFiles(ROOT);

test('지금 저장소의 모든 시험 파일이 목록에 한 번씩 있고, 목록이 규칙에 맞는다', () => {
  assert.deepEqual(checkRegistry(registry, { files, readSource }), []);
  assert.equal(registry.length, files.length);
});

test('같은 sNN 번호를 쓰는 파일들도 서로 다른 id 로 구분된다', () => {
  const byLegacy = new Map();
  for (const entry of registry) for (const legacy of entry.legacy_ids ?? []) {
    if (/^s\d+$/.test(legacy)) byLegacy.set(legacy, [...(byLegacy.get(legacy) ?? []), entry.id]);
  }
  const shared = [...byLegacy].filter(([, ids]) => ids.length > 1);
  assert.ok(shared.length >= 20, `번호를 나눠 쓰는 묶음이 ${shared.length}개 — 예전 관측(32개 번호)과 크게 다르면 확인`);
  for (const [legacy, ids] of shared) assert.equal(new Set(ids).size, ids.length, `${legacy}: ${ids.join(', ')}`);
  // 예: s11 은 청소 배정(WRK)과 객실 상태(STA) 두 파일
  assert.deepEqual(byLegacy.get('s11').sort(), ['TC-STA-ROOM-STATE', 'TC-WRK-CLEANING-DISPATCH']);
});

test('운영에 닿는 시험은 tests/live 이거나 명시적 허락이 있는 파일뿐이고, 일반 검증(pr·full)에서는 허락 없이 돌지 않는다', () => {
  const live = registry.filter(entry => entry.mode.some(m => m !== 'isolated'));
  assert.deepEqual(Object.fromEntries(live.map(({ file, gate, mode, db }) => [file, { gate, mode, db }])), {
    'tests/browser/e2e/s40.dashboard.spec.js': { gate: 'full', mode: ['isolated', 'live-write'], db: undefined },
    'tests/live/s30.watcher-ha-live.test.js': { gate: 'live', mode: ['live-write'], db: 'none' },
    'tests/live/s37.live-read.test.js': { gate: 'live', mode: ['live-read'], db: 'production-read-only' },
    'tests/live/s37.live-write.test.js': { gate: 'live', mode: ['live-write'], db: 'none' },
    'tests/live/s85.real-cleaner-assignment.test.js': { gate: 'live', mode: ['live-read'], db: 'production-read-only' },
    'tests/live/s95.pre-stay-context.test.js': { gate: 'live', mode: ['live-read'], db: 'production-read-only' },
  });
  for (const entry of registry.filter(e => e.gate === 'live')) assert.ok(entry.file.startsWith('tests/live/'), entry.id);
});

// ── 규칙이 어긋남을 실제로 잡는지 — 작은 가짜 목록으로 ──

const FILES = ['tests/unit/s01.a.test.js', 'tests/integration/s02.b-sql.test.js', 'tests/live/s03.c.test.js', 'tests/browser/e2e/s04.d.spec.js'];
const SOURCES = {
  'tests/browser/e2e/s04.d.spec.js': "const LIVE = process.env.RUN_LIVE_HA === '1';",
  'tests/integration/s02.b-sql.test.js': "const sql = await createCleaningSqlFixture();",
  'tests/live/s03.c.test.js': "const c = new pg.Client({ connectionString: process.env.POSTGRES_URL }); await c.query('BEGIN READ ONLY');",
};
const readFake = f => { if (!(f in SOURCES)) throw new Error('no file'); return SOURCES[f]; };
const base = () => [
  { id: 'TC-WRK-A', file: FILES[0], title: '가', domain: 'WRK', levels: ['T1'], runner: 'node-test', gate: 'pr', mode: ['isolated'], legacy_ids: ['s01'] },
  { id: 'TC-SCH-B-SQL', file: FILES[1], title: '나', domain: 'SCH', levels: ['T3'], runner: 'node-test', gate: 'full', mode: ['isolated'], db: 'pglite-or-temp-schema', legacy_ids: ['s02'] },
  { id: 'TC-EXT-C', file: FILES[2], title: '다', domain: 'EXT', levels: ['T6'], runner: 'node-test', gate: 'live', mode: ['live-read'], db: 'production-read-only', legacy_ids: ['s03'] },
  { id: 'TC-UI-D', file: FILES[3], title: '라', domain: 'UI', levels: ['T5', 'T6'], runner: 'playwright', gate: 'full', mode: ['isolated', 'live-write'], legacy_ids: ['s04'] },
];
const check = (entries, files = FILES) => checkRegistry(entries, { files, readSource: readFake });
const broken = (mutate) => { const entries = base(); mutate(entries); return check(entries); };

test('가짜 목록 기준선은 문제가 없다', () => {
  assert.deepEqual(check(base()), []);
});

test('파일과 목록이 어긋나면 잡는다 — 목록에 없는 파일, 없는 파일, 같은 파일 두 번, 아무도 돌리지 않는 파일', () => {
  assert.match(check(base(), [...FILES, 'tests/browser/e2e/reports/monthly.spec.js']).join('\n'), /목록에 없는 시험 파일: tests\/browser\/e2e\/reports\/monthly\.spec\.js/);
  assert.match(check(base(), [...FILES, 'tests/unit/stray.spec.js']).join('\n'), /어느 실행기도 돌리지 않는 시험 파일: tests\/unit\/stray\.spec\.js/);
  // 예전 폴더(tests/e2e)에 남은 파일을 가리키는 항목도 검사기가 죽지 않고 문제로 알린다
  const stale = check([...base(), { id: 'TC-UI-OLD', file: 'tests/e2e/s40.old.spec.js', title: '옛', domain: 'UI', levels: ['T5'], runner: 'playwright',
    gate: 'full', mode: ['isolated'], legacy_ids: ['s40'] }], [...FILES, 'tests/e2e/s40.old.spec.js']).join('\n');
  assert.match(stale, /TC-UI-OLD\): 어느 실행기도 이 위치·이름의 파일을 돌리지 않음\(e2e 폴더\)/);
  assert.deepEqual(check(base(), [...FILES, 'tests/unit/s05.new.test.js']), ['목록에 없는 시험 파일: tests/unit/s05.new.test.js']);
  assert.match(broken(e => { e[0].file = 'tests/unit/s09.gone.test.js'; }).join('\n'), /없는 파일 tests\/unit\/s09\.gone/);
  assert.match(broken(e => { e.push({ ...e[0], id: 'TC-WRK-A2' }); }).join('\n'), /같은 파일이 1번째에도 있음/);
});

test('id 규칙: 모양, 겹침, 영역과 domain 일치, 변경 이력 번호 금지', () => {
  assert.match(broken(e => { e[1].id = 'TC-WRK-A'; e[1].domain = 'WRK'; }).join('\n'), /id 가 1번째와 겹침/);
  assert.match(broken(e => { e[0].id = 'tc-wrk-a'; }).join('\n'), /id 모양/);
  assert.match(broken(e => { e[0].domain = 'SCH'; }).join('\n'), /id 의 영역\(WRK\)과 domain\(SCH\)이 다름/);
  assert.match(broken(e => { e[0].id = 'TC-WRK-RF25-A'; }).join('\n'), /변경 이력·옛 시나리오 번호/);
  assert.match(broken(e => { e[0].id = 'TC-WRK-S01-A'; }).join('\n'), /변경 이력·옛 시나리오 번호/);
  assert.match(broken(e => { e[0].id = 'TC-XYZ-A'; e[0].domain = 'XYZ'; }).join('\n'), /모르는 domain XYZ/);
});

test('케이스 ID는 실제 시험 제목과 일치하고 묶음 ID와도 겹치지 않는다', () => {
  const entries = base();
  entries[0].case_ids = ['TC-WRK-A-001'];
  const declaration = "test('[TC-WRK-A-001] 정상 동작', () => {});";
  const checkCases = source => checkRegistry(entries, {
    files: FILES,
    readSource: file => file === FILES[0] ? source : readFake(file),
  });
  assert.deepEqual(checkCases(declaration), []);
  assert.deepEqual(checkCases("test.skip('E2E-001 [TC-WRK-A-001] 제목', () => {});"), []);
  assert.match(checkCases(declaration + declaration).join('\n'), /같은 케이스 ID가 여러 시험 제목에 있음: TC-WRK-A-001/);
  assert.match(checkCases('// ' + declaration).join('\n'), /시험 제목에 없는 케이스 ID: TC-WRK-A-001/);

  entries[0].case_ids = ['TC-WRK-A-001', 'TC-WRK-A-001'];
  assert.match(checkCases(declaration).join('\n'), /겹침: TC-WRK-A-001/);
  entries[0].case_ids = ['TC-UI-D-001'];
  assert.match(checkCases(declaration).join('\n'), /TC-WRK-A-<3자리 순번>/);
  entries[0].case_ids = ['TC-WRK-A-001'];
  entries[1].id = 'TC-WRK-A-001';
  entries[1].domain = 'WRK';
  assert.match(checkCases(declaration).join('\n'), /겹침: TC-WRK-A-001/);

  delete entries[0].case_ids;
  assert.match(checkCases(declaration).join('\n'), /목록에 없는 케이스 ID: TC-WRK-A-001/);
});

test('파일 위치가 정하는 값: 실행기와 검증 단계', () => {
  assert.match(broken(e => { e[3].runner = 'node-test'; }).join('\n'), /runner 는 playwright/);
  assert.match(broken(e => { e[1].gate = 'pr'; }).join('\n'), /gate 는 full 여야 함\(integration 폴더/);
  assert.match(broken(e => { e[2].gate = 'full'; }).join('\n'), /gate 는 live/);
  assert.deepEqual(locationOf('tests/browser/smoke/app.smoke.spec.js'), { dir: 'browser/smoke', runner: 'playwright', gate: 'pr', collected: true });
  assert.deepEqual(locationOf('tests/handler/s79.x.test.js'), { dir: 'handler', runner: 'node-test', gate: 'pr', collected: true });
  assert.equal(locationOf('tests/contract/s130.x.test.js').gate, 'pr');
  // 예전 위치(tests/e2e·tests/smoke)나 모르는 폴더에 남은 파일은 아무 실행기도 돌리지 않는다
  for (const file of ['tests/e2e/s40.old.spec.js', 'tests/smoke/app.smoke.spec.js', 'tests/misc/x.test.js']) {
    assert.equal(locationOf(file).collected, false, file);
  }
  // 어느 실행기도 돌리지 않는 위치 — npm 명령은 맨 위 단계의 .test.js 만, e2e 는 .spec.js 만 모은다
  for (const file of ['tests/unit/x.spec.js', 'tests/unit/sub/x.test.js', 'tests/browser/e2e/x.test.js', 'tests/integration/sub/x.test.js']) {
    assert.equal(locationOf(file).collected, false, file);
  }
  // Playwright 폴더는 하위 폴더도 모은다
  assert.equal(locationOf('tests/browser/e2e/reports/monthly.spec.js').collected, true);
  assert.deepEqual(locationOf('tests/browser/smoke/sub/x.test.js'), {
    dir: 'browser/smoke', runner: 'playwright', gate: 'pr', collected: true,
  });
});

test('수준 규칙: 폴더에 맞는 수준만, 통합은 T3, 실연동이면 T6 와 live mode 가 함께', () => {
  assert.match(broken(e => { e[0].levels = ['T3']; }).join('\n'), /unit 폴더에 맞지 않는 수준 T3/);
  // 폴더 이름이 그 파일의 가장 무거운 일을 말한다 — 가짜 I/O(T2)를 쓰면 handler, 글자 검사(T0)만이면 contract
  assert.match(broken(e => { e[0].levels = ['T2', 'T1']; }).join('\n'), /unit 폴더에 맞지 않는 수준 T2/);
  assert.match(broken(e => { e[0].levels = ['T0']; }).join('\n'), /unit 폴더 시험은 T1 를 포함해야 함/);
  assert.match(broken(e => { e[1].levels = ['T1']; }).join('\n'), /integration 폴더 시험은 T3 를 포함해야 함/);
  // 운영에 닿는 시험(T6)은 통합 폴더에 둘 수 없다 — tests/live 로(TCR-03)
  assert.match(broken(e => { e[1].levels = ['T3', 'T6']; e[1].mode = ['isolated', 'live-read']; }).join('\n'), /integration 폴더에 맞지 않는 수준 T6/);
  assert.match(broken(e => { e[0].levels = ['T1', 'T1']; }).join('\n'), /겹치지 않는 목록/);
  assert.match(broken(e => { e[3].mode = ['isolated']; }).join('\n'), /T6\(실연동\)가 있으면 mode 에/);
});

test('운영에 닿는 mode 규칙: tests/live 는 isolated 불가, 그 밖에서는 파일에 RUN_LIVE_* 허락 검사가 있어야 한다', () => {
  assert.match(broken(e => { e[2].mode = ['isolated', 'live-read']; }).join('\n'), /tests\/live 시험은 isolated 일 수 없음/);
  const withSource = (text, extra = {}) => checkRegistry(base(), { files: FILES, readSource: f => {
    if (f === 'tests/browser/e2e/s04.d.spec.js') return text;
    if (f in extra) return extra[f];
    throw new Error('no file');
  } }).join('\n');
  const NO_GATE = /4번째\(TC-UI-D\): 운영에 닿는 시험인데 파일\(또는 바로 불러오는 도우미\)이 허락 값/;
  assert.match(withSource(''), NO_GATE);
  // 글자만 있거나(주석), 검증 명령이 지우지 않는 이름으로 막으면 허락 검사로 치지 않는다
  assert.match(withSource('// RUN_LIVE_HA=1 일 때만 실제 HA'), NO_GATE);
  assert.match(withSource("const on = process.env.RUN_LIVE_SLACK === '1';"), NO_GATE);
  // 바로 불러오는 도우미가 허락 값을 읽으면 된다(통합 s30 의 helpers/setup.js 처럼)
  assert.doesNotMatch(withSource("import { HA } from './helpers/setup.js';", { 'tests/browser/e2e/helpers/setup.js': "const live = process.env.RUN_LIVE_HA === '1';" }), NO_GATE);
  assert.match(broken(e => { e[0].mode = ['live-write']; e[0].levels = ['T1']; }).join('\n'), /levels 에 T6 가 있어야 함/);
});

test('db 칸: 통합·운영 연결 시험만, 파일이 쓰는 방식과 같아야 하고, 운영 DB 는 읽기 전용 거래가 있어야 한다', () => {
  assert.match(broken(e => { delete e[1].db; }).join('\n'), /2번째.*db 는 pglite·pglite-or-temp-schema·none 중 하나여야 함/);
  assert.match(broken(e => { e[1].db = 'pglite'; }).join('\n'), /db 가 pglite 인데 파일은 pglite-or-temp-schema 로 보인다/);
  assert.match(broken(e => { e[0].db = 'none'; }).join('\n'), /1번째.*db 칸은 통합·운영 연결 시험에만 적는다/);
  assert.match(broken(e => { e[2].db = 'none'; }).join('\n'), /db 가 none 인데 파일은 production-read-only 로 보인다/);
  const noReadOnly = checkRegistry(base(), { files: FILES, readSource: f => f === 'tests/live/s03.c.test.js'
    ? 'new pg.Client({ connectionString: process.env.POSTGRES_URL })' : readFake(f) }).join('\n');
  assert.match(noReadOnly, /운영 DB 를 쓰는데 읽기 전용 거래\(BEGIN READ ONLY\)가 없음/);
  const pool = checkRegistry(base(), { files: FILES, readSource: f => f === 'tests/live/s03.c.test.js'
    ? "await c.query('BEGIN READ ONLY'); new Pool({ connectionString: process.env.POSTGRES_URL }).query('UPDATE x')" : readFake(f) }).join('\n');
  assert.match(pool, /운영 DB 를 Pool 로 연다/);
  assert.match(broken(e => { e[2].mode = ['live-write']; }).join('\n'), /운영 DB 를 읽는 시험이면 mode 에 live-read 가 있어야 함/);
});

test('빠진 칸·옛 번호 누락·형식 오류를 잡는다', () => {
  assert.match(broken(e => { e[3].levels = 6; }).join('\n'), /levels 는 T0~T6 중/); // 죽지 않고 문제로 보고
  assert.match(broken(e => { delete e[0].title; }).join('\n'), /빠진 칸 title/);
  assert.match(broken(e => { e[0].legacy_ids = []; }).join('\n'), /legacy_ids 에 파일 번호 s01 가 없음/);
  assert.deepEqual(checkRegistry({ not: 'a list' }, { files: FILES, readSource: () => '' }), ['목록 최상위가 배열이 아님']);
});

test('시험 파일 찾기는 하위 폴더까지 보고, 도우미 파일(.js)은 시험으로 치지 않는다', () => {
  const root = mkdtempSync(path.join(tmpdir(), 's163-'));
  try {
    for (const rel of ['tests/unit/s01.a.test.js', 'tests/browser/e2e/reports/monthly.spec.js', 'tests/integration/helpers/setup.js',
      'tests/browser/smoke/app.smoke.spec.js', 'tests/helpers/x.test.js']) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), '');
    }
    assert.deepEqual(listTestFiles(root), ['tests/browser/e2e/reports/monthly.spec.js', 'tests/browser/smoke/app.smoke.spec.js', 'tests/unit/s01.a.test.js']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('요약은 영역·수준·검증·방식별 개수를 센다', () => {
  assert.deepEqual(summarize(base()), {
    total: 4,
    domain: { WRK: 1, SCH: 1, EXT: 1, UI: 1 },
    levels: { T1: 1, T3: 1, T5: 1, T6: 2 },
    gate: { pr: 1, full: 2, live: 1 },
    mode: { isolated: 3, 'live-read': 1, 'live-write': 1 },
  });
});
