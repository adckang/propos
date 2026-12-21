// s187 — 구조 기준선(docs/maintainability_plan.md MP-1). 봇 영역끼리 직접 부르기·청소 작업 상태 값 직접 해석·표에 직접 쓰기가
// 기준선(tests/structure-baseline.json)보다 늘지 않는다. 줄면 기준선에서 지워 숫자가 내려가기만 하게 한다.
// 시나리오: AI가 작업봇 코드에서 레포트봇 파일의 날짜 도구를 새로 불러 쓰거나, 새 파일에서 'ASSIGNED'를 직접 비교하거나,
// 청소 작업 표에 쓰는 SQL 을 새 파일에 만든다 → 이 시험이 무엇이 새로 생겼고 어떻게 고칠지 알려 준다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  BASELINE_PATH, KINDS,
  areaOwners, collect, compare, crossBotImports, formatProblems, importsOf, jobStatusFiles, readRepo, shrink, tableWriters, tablesFromErd,
} from '../../scripts/lib/structureCheck.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// 봇 지도 4절 모양의 작은 문서 — 행마다 하위 기능 키와 코드 칸
const row = (key, code) => `| <a id="${key.toLowerCase().replace('.', '-')}"></a>\`${key}\` | 이름 | 하는 일 | ${code} | — | — |`;
const traceDoc = (rows) => ['## 4. 봇별 지도', '', '| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |', '| --- | --- | --- | --- | --- | --- |', ...rows, '', '## 5. 진입점'].join('\n');
const repo = (files) => ({ readSource: (f) => files[f], isFile: (f) => Object.hasOwn(files, f) });

test('지금 저장소는 기준선과 같다 — 새로 생기면 고치거나 사용자 확인 뒤 기준선에 더하고, 줄면 --shrink', () => {
  const { current, baseline } = readRepo(ROOT);
  assert.ok(baseline, `${BASELINE_PATH} 가 없다`);
  const diff = compare(current, baseline);
  assert.deepEqual(formatProblems(diff), []);
  // 기준선이 비어 있으면 검사가 아무것도 지키지 않는다 — 2026-12-21 측정값(15·24·36)이 들어 있어야 한다
  for (const { key } of KINDS) assert.ok(baseline[key].length > 0, `${key} 기준선이 비었다`);
});

test('기준선 파일 모양 — 세 목록 모두 정렬돼 있고 겹치지 않으며, 기준일이 있다', () => {
  const { baseline } = readRepo(ROOT);
  assert.match(baseline['기준일'], /^\d{4}-\d{2}-\d{2}$/);
  for (const { key } of KINDS) {
    const list = baseline[key];
    assert.ok(Array.isArray(list), key);
    assert.deepEqual(list, [...new Set(list)].sort(), `${key} 는 정렬·중복 없음`);
  }
});

test('봇 영역끼리 직접 부르기 — 다른 봇 영역 파일을 부르면 센다. 같은 영역·공통 기반·두 영역이 함께 가진 파일은 세지 않는다', () => {
  const doc = traceDoc([
    row('SCH.1', '[a](server/sch/a.js) · [shared](server/shared.js)'),
    row('SCH.2', '[a2](server/sch/a2.js)'),
    row('WRK.1', '[b](server/wrk/b.js) · [shared](server/shared.js)'),
    row('REC.1', '[rec](server/rec.js)'),
    row('RPT.1', '`src/rpt/r.mjs`'),
  ]);
  const files = {
    'server/sch/a.js': [
      "import { x } from '../wrk/b.js';", // 다른 봇 → 센다
      "import { y } from './a2';", // 같은 영역 → 안 센다 (확장자 생략도 .js 로 찾는다)
      "import { z } from '../rec.js';", // 공통 기반 → 안 센다
      "import { s } from '../shared.js';", // 두 영역이 함께 가진 파일 → 안 센다
      "import pg from 'pg';", // 바깥 꾸러미 → 안 센다
      "const late = await import('../../src/rpt/r');", // 동적 import·확장자 생략 → 센다
    ].join('\n'),
    'server/sch/a2.js': "export { q } from '../wrk/b.js';", // export … from → 센다
    'server/wrk/b.js': "import {\n  multi,\n} from '../sch/a.js';", // 여러 줄 import → 센다
    'server/rec.js': "import { a } from './sch/a.js';", // 공통 기반이 봇을 부르는 것 → 안 센다
    'server/shared.js': "import './rec.js';",
    'src/rpt/r.mjs': "import '../../server/sch/a2.js';", // 부작용 import → 센다
  };
  const { readSource, isFile } = repo(files);
  const owners = areaOwners(doc, isFile);
  assert.deepEqual([...owners.get('server/shared.js')].sort(), ['SCH', 'WRK']);
  assert.deepEqual(importsOf('server/sch/a.js', files['server/sch/a.js'], isFile),
    ['server/rec.js', 'server/sch/a2.js', 'server/shared.js', 'server/wrk/b.js', 'src/rpt/r.mjs']);
  assert.deepEqual(crossBotImports({ owners, readSource, isFile }), [
    'server/sch/a.js -> server/wrk/b.js',
    'server/sch/a.js -> src/rpt/r.mjs',
    'server/sch/a2.js -> server/wrk/b.js',
    'server/wrk/b.js -> server/sch/a.js',
    'src/rpt/r.mjs -> server/sch/a2.js',
  ]);
});

test('청소 작업 상태 값 — 청소 작업에만 쓰는 상태 글자가 따옴표째 나오면 센다. 이름의 일부나 다른 기록도 쓰는 글자는 세지 않는다', () => {
  const files = {
    'a.js': "if (job.status === 'ASSIGNED') {}",
    'b.js': 'const s = "ESCALATED";',
    'c.js': 'sql`WHERE status IN (\'NOTIFYING_VIP_2\')`',
    'd.js': 'const t = `BULK_REMINDED`;',
    'e.js': "import { ASSIGNED_STATUSES } from './x.js'; const done = 'COMPLETED'; const gone = 'CANCELLED';",
    'f.js': "const label = 'UNASSIGNED';",
  };
  assert.deepEqual(jobStatusFiles(Object.keys(files), (f) => files[f]), ['a.js', 'b.js', 'c.js', 'd.js']);
});

test('표에 직접 쓰기 — INSERT INTO·UPDATE·DELETE FROM 만 센다. 읽기·DO UPDATE SET·FOR UPDATE·모르는 표는 세지 않는다', () => {
  const erd = 'entity "cleaning_jobs\\n<size:11>청소</size>" as cleaning_jobs {\n}\nentity "cleaners\\n" as cleaners {\n}\nentity "events" as events {\n}';
  assert.deepEqual(tablesFromErd(erd), ['cleaners', 'cleaning_jobs', 'events']);
  const files = {
    'w1.js': 'await db.query(`UPDATE cleaning_jobs j SET status = $1`);',
    'w2.js': "db.query('insert into cleaners (phone) values ($1) ON CONFLICT (phone) DO UPDATE SET name = $2');",
    'w3.js': 'DELETE FROM "events" WHERE id = $1',
    'w4.js': 'UPDATE CLEANING_JOBS SET status = $1', // 따옴표 없는 이름은 Postgres 가 소문자로 읽는다
    'r1.js': 'SELECT * FROM cleaning_jobs FOR UPDATE SKIP LOCKED; -- ON UPDATE CASCADE',
    'r2.js': 'INSERT INTO temp_table VALUES (1)',
  };
  assert.deepEqual(tableWriters(Object.keys(files), (f) => files[f], tablesFromErd(erd)),
    ['cleaners: w2.js', 'cleaning_jobs: w1.js', 'cleaning_jobs: w4.js', 'events: w3.js']);
});

test('collect 는 src·server·api 의 코드 파일만 본다 — 시험·스크립트·문서는 세지 않는다', () => {
  const files = {
    'src/a.js': "const s = 'ASSIGNED';",
    'api/b.jsx': "const s = 'ESCALATED';",
    'tests/unit/c.test.js': "const s = 'ASSIGNED';",
    'scripts/d.mjs': "const s = 'ASSIGNED';",
    'src/README.md': "'ASSIGNED'",
  };
  const { readSource, isFile } = repo(files);
  const result = collect({ traceDoc: traceDoc([]), erd: '', sourceFiles: Object.keys(files), readSource, isFile });
  assert.deepEqual(result, { crossBotImports: [], jobStatusFiles: ['api/b.jsx', 'src/a.js'], tableWriters: [] });
});

test('비교와 --shrink — 새로 생긴 것은 실패로 알리고, 없어진 것은 지우되 새 항목은 기준선에 더하지 않는다', () => {
  const baseline = { 설명: '유지', crossBotImports: ['a -> b', 'c -> d'], jobStatusFiles: ['x.js'], tableWriters: [] };
  const current = { crossBotImports: ['a -> b', 'e -> f'], jobStatusFiles: ['x.js'], tableWriters: ['t: y.js'] };
  const diff = compare(current, baseline);
  assert.deepEqual(diff.added, { crossBotImports: ['e -> f'], jobStatusFiles: [], tableWriters: ['t: y.js'] });
  assert.deepEqual(diff.gone, { crossBotImports: ['c -> d'], jobStatusFiles: [], tableWriters: [] });
  const lines = formatProblems(diff);
  assert.ok(lines.some((l) => l.startsWith('새로 생긴 봇 영역끼리 직접 부르기 1건') && l.includes('사용자 확인')));
  assert.ok(lines.includes('  + e -> f') && lines.includes('  - c -> d') && lines.includes('  + t: y.js'));
  assert.ok(lines.some((l) => l.startsWith('줄어든 봇 영역끼리 직접 부르기 1건') && l.includes('--shrink')));
  assert.deepEqual(shrink(baseline, current), { 설명: '유지', crossBotImports: ['a -> b'], jobStatusFiles: ['x.js'], tableWriters: [] });
});
