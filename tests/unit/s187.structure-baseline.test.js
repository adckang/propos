// s187 — 구조 관찰 지표(docs/maintainability_plan.md 3.1절, MP-1). 봇 영역끼리 직접 부르기·청소 작업 상태 값 직접 해석·
// 표에 직접 쓰기를 세는 도구가 맞게 세는지 본다. 관찰용이라 저장소의 숫자가 늘거나 줄어도 이 시험은 실패하지 않는다 —
// 실패 조건은 사용자와 합의한 구체적 규칙만 따로 둔다(MP-3).
// 시나리오: 효과를 잴 때 node scripts/check-structure.mjs 로 2026-12-21 기록과 비교한다 → 봇 지도나 ERD 모양이 바뀌어
// 도구가 조용히 0을 세면 측정이 틀어진다. 이 시험이 그것과 세는 규칙(무엇을 세고 무엇을 세지 않나)을 지킨다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASELINE_PATH, BOT_AREAS, ERD_PATH, KINDS, TRACE_PATH,
  areaOwners, collect, compare, crossBotImports, formatChanges, importsOf, jobStatusFiles, readRepo, tableWriters, tablesFromErd,
} from '../../scripts/lib/structureCheck.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const readRoot = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const isRootFile = (file) => { const p = path.join(ROOT, file); return existsSync(p) && statSync(p).isFile(); };

// 봇 지도 4절 모양의 작은 문서 — 행마다 하위 기능 키와 코드 칸
const row = (key, code) => `| <a id="${key.toLowerCase().replace('.', '-')}"></a>\`${key}\` | 이름 | 하는 일 | ${code} | — | — |`;
const traceDoc = (rows, outside = []) => [
  '## 4. 봇별 지도', '', '| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |', '| --- | --- | --- | --- | --- | --- |', ...rows,
  '', '## 7. 지도 밖', '', '| 무엇 | 파일 | 닿는 시험 | 이유 |', '| --- | --- | --- | --- |', ...outside, '', '## 8. 이전 키',
].join('\n');
const repo = (files) => ({ readSource: (f) => files[f], isFile: (f) => Object.hasOwn(files, f) });

test('지금 저장소에서 세 지표를 잴 수 있다 — 봇 지도·ERD를 못 읽어 조용히 0을 세지 않는다', () => {
  const { current, baseline } = readRepo(ROOT);
  assert.ok(baseline, `${BASELINE_PATH} 가 없다`);
  for (const { key } of KINDS) assert.ok(Array.isArray(current[key]), key);
  const owners = areaOwners(readRoot(TRACE_PATH), isRootFile);
  for (const area of BOT_AREAS) assert.ok([...owners.values()].some((areas) => areas.has(area)), `봇 지도 4절에서 ${area} 영역 파일을 못 읽었다`);
  assert.ok(tablesFromErd(readRoot(ERD_PATH)).includes('cleaning_jobs'), 'ERD에서 표 이름을 못 읽었다');
});

test('기록 파일 모양 — 세 목록 모두 정렬돼 있고 겹치지 않으며, 기준일이 있다', () => {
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
  ], ['| 실행 보조 | [out](server/outside.js) | — | 지도 밖 파일은 어느 영역에도 속하지 않는다 |']);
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
    'server/outside.js': "import { b } from './wrk/b.js';", // 지도 밖 → 영역이 없어 세지 않는다
    'src/rpt/r.mjs': "import '../../server/sch/a2.js';", // 부작용 import → 센다
  };
  const { readSource, isFile } = repo(files);
  const owners = areaOwners(doc, isFile);
  assert.deepEqual([...owners.keys()].sort(), ['server/rec.js', 'server/sch/a.js', 'server/sch/a2.js', 'server/shared.js', 'server/wrk/b.js', 'src/rpt/r.mjs']);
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

test('비교 — 기록 뒤 늘어난 것과 줄어든 것을 보여 준다', () => {
  const baseline = { crossBotImports: ['a -> b', 'c -> d'], jobStatusFiles: ['x.js'], tableWriters: [] };
  const current = { crossBotImports: ['a -> b', 'e -> f'], jobStatusFiles: ['x.js'], tableWriters: ['t: y.js'] };
  const diff = compare(current, baseline);
  assert.deepEqual(diff.added, { crossBotImports: ['e -> f'], jobStatusFiles: [], tableWriters: ['t: y.js'] });
  assert.deepEqual(diff.gone, { crossBotImports: ['c -> d'], jobStatusFiles: [], tableWriters: [] });
  assert.deepEqual(formatChanges(diff), [
    '기록 뒤 늘어난 봇 영역끼리 직접 부르기 1건:', '  + e -> f',
    '기록 뒤 줄어든 봇 영역끼리 직접 부르기 1건:', '  - c -> d',
    '기록 뒤 늘어난 표에 직접 쓰는 곳(표·파일 쌍) 1건:', '  + t: y.js',
  ]);
  assert.deepEqual(formatChanges(compare(baseline, baseline)), []);
});
