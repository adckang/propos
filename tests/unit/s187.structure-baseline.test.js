// s187 — 구조 관찰 지표(docs/maintainability_plan.md 3.1절·4절). 봇 영역끼리 직접 부르기·청소 작업 상태 값 직접 해석·
// 표에 직접 쓰기·같은 규칙이 적힌 자리(봇 지도 3.4절)를 세는 도구가 맞게 세는지 본다. 관찰용이라 저장소의 숫자가 늘거나 줄어도 이 시험은 실패하지 않는다 —
// 실패 조건은 사용자와 합의한 구체적 규칙만 따로 둔다(MP-3).
// 시나리오: 효과를 잴 때 node scripts/check-structure.mjs 로 2026-12-21 기록과 비교한다 → 봇 지도나 ERD 모양이 바뀌어
// 도구가 조용히 0을 세면 측정이 틀어진다. 이 시험이 그것과 세는 규칙(무엇을 세고 무엇을 세지 않나)을 지킨다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASELINE_PATH, BOT_AREAS, ERD_PATH, KINDS, RULES, SELF_TEST, TRACE_PATH,
  areaOwners, collect, compare, crossBotImports, formatChanges, formatRulePlaces, importsOf, jobStatusFiles, placeKind, readRepo,
  rulePlaces, tableWriters, tablesFromErd,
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
  const { current, baseline, rules } = readRepo(ROOT);
  assert.ok(baseline, `${BASELINE_PATH} 가 없다`);
  for (const { key } of KINDS) assert.ok(Array.isArray(current[key]), key);
  assert.ok(isRootFile(SELF_TEST), '이 시험 파일 경로(SELF_TEST)가 맞아야 가짜 입력을 세지 않는다');
  // 규칙이 적힌 자리는 모양만 본다 — 몇 곳인지는 관찰값이라 단언하지 않는다. 어느 폴더를 훑는지는 아래 가짜 저장소 시험이 본다
  for (const rule of RULES) for (const kind of ['code', 'tests', 'docs']) assert.ok(Array.isArray(rules[rule.key][kind]), `${rule.key} ${kind}`);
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

test('같은 규칙이 적힌 자리 — 규칙 글자를 코드·시험·문서로 나눠 센다. 주석 줄·다른 12시간·다른 상태 묶음·닫힌 기록·이 계획·루트와 docs 밖 문서·그 규칙의 장부 줄은 세지 않는다', () => {
  const files = {
    'server/cleaning/w.js': [
      '// 다음 체크인 12시간 전부터', // 주석 → 안 센다
      'const CHECKIN_WINDOW_MS = 12 * 60 * 60 * 1000;', // 센다
      "  AND n.check_in - INTERVAL '12 hours' <= $1", // 센다
      'const expiresAt = issuedAt + 12 * 60 * 60 * 1000;', // 다른 뜻의 12시간 → 안 센다
      "if (['COMPLETED', 'ASSIGNED'].includes(s)) {}", // 순서가 바뀐 같은 묶음 → 센다
      "WHERE status IN ('ASSIGNED','COMPLETED','ESCALATED')", // 다른 묶음 → 안 센다
      "const ALL = ['PENDING', 'ASSIGNED', 'COMPLETED'];", // 앞에 다른 상태가 붙은 묶음 → 안 센다
      ' * status IN (\'ASSIGNED\',\'COMPLETED\')', // 블록 주석 줄 → 안 센다
    ].join('\n'),
    'src/a.jsx': 'const DONE = new Set(["ASSIGNED", "COMPLETED"]);',
    'tests/unit/x.test.js': "assert.match(sql, /NOT IN \\('ASSIGNED','COMPLETED'\\)/);\nassert.equal(text, '기준: 체크인 12시간 이내');\nassert.equal(VACANT_ENERGY_DETECTION_MINUTES, 30);",
    [SELF_TEST]: "['ASSIGNED', 'COMPLETED'] 체크인 12시간", // 이 도구의 시험 → 안 센다
    'scripts/s.mjs': "['ASSIGNED', 'COMPLETED']", // 코드·시험·문서 어디도 아님
    'README.md': '"청소 미배정"은 체크인까지 12시간이 안 남았는데',
    'docs/d.md': '| 배정 | `ASSIGNED`·`COMPLETED` |\n| `PENDING`, `ASSIGNED`, `COMPLETED`, `CANCELLED` | 상태 |\n체크인 24시간 전',
    'docs/refactoring.md': '체크인 12시간 이내', // 닫힌 기록 → 안 센다
    'docs/maintainability_plan.md': '체크인 12시간 이내', // 이 계획 → 안 센다
    'docs/sub/e.md': "status NOT IN ('ASSIGNED','COMPLETED')",
    'etc/f.md': '체크인 12시간 이내', // 루트·docs 밖 → 안 센다
    'src/b.js': [
      "if (item.status === 'ASSIGNED' || item.status === 'COMPLETED') return 0;", // 비교로 쓴 같은 묶음 → 센다
      "const done = s === 'COMPLETED' || s === 'ASSIGNED';", // 순서가 바뀐 비교 → 센다
      "const busy = s === 'ASSIGNED' || s === 'ESCALATED';", // 다른 묶음 → 안 센다
      "  AND n.first_sent < NOW() - INTERVAL '3 hours'", // 전체 요청 3시간 → 센다
      "  AND n.sent_at < NOW() - INTERVAL '30 hours'", // 다른 시간 → 안 센다
      "  AND to_char(j2.checkout_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') = to_char($1::timestamptz AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD')", // 같은 날 비교 → 센다
      "  AND to_char(j.cleaning_start_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') = $2", // 다른 칸의 날짜 → 안 센다
      "  AND j.status NOT IN ('ASSIGNED','COMPLETED','ESCALATED','CANCELLED')", // 끝난 네 상태 → 센다
      "if (['CANCELLED','ASSIGNED','COMPLETED','ESCALATED','PENDING'].includes(s)) {}", // 요청 단계가 섞인 다른 묶음 → 안 센다
      '       ON CONFLICT (property_id,checkout_at) DO NOTHING`,', // 청소 일정을 새로 만든다 → 센다
      '       ON CONFLICT (property_id,checkout_at) DO UPDATE SET', // 데이터를 덮어 넣는다 → 안 센다
      '    const response = await fetch(SLACK_WEBHOOK, {', // Slack 웹훅으로 보낸다 → 센다
      '    const response = await fetch(url, {', // 다른 주소 → 안 센다
      'export const NOISE_THRESHOLD_DB = 65;', // 이상 기준값을 숫자로 적는다 → 센다
      'import { NOISE_ANOMALY_THRESHOLD_DB as NOISE_THRESHOLD_DB } from "./x.js";', // 이름으로 불러 쓴다 → 안 센다
    ].join('\n'),
    'T.md': [
      '| `WRK.6.1` | 다음 체크인 12시간 전부터 연다 | … |', // 봇 지도 3.4절의 그 규칙 장부 줄 → 그 규칙으로는 안 센다
      '| `WRK.4.1` | 배정됨 `ASSIGNED`·`COMPLETED` | … |', // 같은 까닭으로 안 센다
      '| 다른 표 | 체크인 12시간 이내 |', // 장부 줄이 아니다 → 센다
      '| `WRK.2.1` | 전체 요청 3시간 뒤 배정 실패 | … |', // 장부 줄 → 안 센다
      '| 다른 표 | BULK 발송 후 3시간 |', // 센다
      '| 다른 표 | BULK 발송 후 13시간 |', // 다른 값 → 안 센다
      'BULK_REMINDED --> ESCALATED : 3시간 경과', // 상태 그림의 넘김 → 센다
      '| `WRK.2.2` | 같은 날 요청 하나 — 그날 다른 청소로 바쁨 | … |', // 장부 줄 → 안 센다
      '- 그날 다른 청소로 바쁨이면 건너뛴다', // 센다
      '| 끝 | 배정 완료·청소 완료·배정 실패·취소 |', // 센다
      '| `SCH.3.1` | 청소 일정 만들기는 예약 가져오기 한 곳 | … |', // 장부 줄 → 안 센다
      '- 매월 15일: 다음 달 청소 일정 만들기', // 센다
      '| `ALR.1.1` | Slack 출구가 가린다 | … |', // 장부 줄 → 안 센다
      '- 기기 알림은 notifyDeviceAlert 로 보낸다', // 센다
      '| `STA.4.1` | 이상 기준값 | … |', // 장부 줄 → 안 센다
      '- 체류 중 65dB 초과가 3분 이어지면 연다', // 센다
    ].join('\n'),
  };
  assert.deepEqual(Object.keys(files).map(placeKind),
    ['code', 'code', 'tests', null, null, 'docs', 'docs', null, null, 'docs', null, 'code', 'docs']);
  const places = rulePlaces(Object.keys(files).sort(), (f) => files[f]);
  assert.deepEqual(places, {
    'WRK.6.1': { code: ['server/cleaning/w.js:2', 'server/cleaning/w.js:3'], tests: ['tests/unit/x.test.js:2'], docs: ['README.md:1', 'T.md:3'] },
    'WRK.4.1': {
      code: ['server/cleaning/w.js:5', 'src/a.jsx:1', 'src/b.js:1', 'src/b.js:2'], tests: ['tests/unit/x.test.js:1'], docs: ['docs/d.md:1', 'docs/sub/e.md:1'],
    },
    'WRK.2.1': { code: ['src/b.js:4'], tests: [], docs: ['T.md:5', 'T.md:7'] },
    'WRK.2.2': { code: ['src/b.js:6'], tests: [], docs: ['T.md:9'] },
    'WRK.2.3': { code: ['src/b.js:8'], tests: [], docs: ['T.md:10'] },
    'SCH.3.1': { code: ['src/b.js:10'], tests: [], docs: ['T.md:12'] },
    'ALR.1.1': { code: ['src/b.js:12'], tests: [], docs: ['T.md:14'] },
    'STA.4.1': { code: ['src/b.js:14'], tests: ['tests/unit/x.test.js:3'], docs: ['T.md:16'] },
  });
  // 합계는 내지 않는다 — 셋을 따로 보여 준다
  assert.deepEqual(formatRulePlaces(places), [
    '같은 규칙이 적힌 자리 WRK.6.1 미배정 이상 기준 — 다음 체크인 12시간 전: 코드 2줄(1개 파일) · 시험 1줄(1개 파일) · 문서 2줄(2개 파일)',
    '같은 규칙이 적힌 자리 WRK.4.1 배정됨 — ASSIGNED·COMPLETED 두 상태: 코드 4줄(3개 파일) · 시험 1줄(1개 파일) · 문서 2줄(2개 파일)',
    '같은 규칙이 적힌 자리 WRK.2.1 전체 요청 3시간 뒤 배정 실패: 코드 1줄(1개 파일) · 시험 0줄(0개 파일) · 문서 2줄(1개 파일)',
    '같은 규칙이 적힌 자리 WRK.2.2 같은 날 요청 하나 — 담당자 한 명에게 한국 날짜 하루 한 건: 코드 1줄(1개 파일) · 시험 0줄(0개 파일) · 문서 1줄(1개 파일)',
    '같은 규칙이 적힌 자리 WRK.2.3 요청 중 — 끝난 네 상태(배정 완료·청소 완료·배정 실패·취소)가 아닌 청소: 코드 1줄(1개 파일) · 시험 0줄(0개 파일) · 문서 1줄(1개 파일)',
    '같은 규칙이 적힌 자리 SCH.3.1 청소 일정은 청소 의무 하나에 하나 — 예약 가져오기가 만든다: 코드 1줄(1개 파일) · 시험 0줄(0개 파일) · 문서 1줄(1개 파일)',
    '같은 규칙이 적힌 자리 ALR.1.1 운영자 Slack은 보내기 전에 가린다 — 보내는 곳마다 챙긴다: 코드 1줄(1개 파일) · 시험 0줄(0개 파일) · 문서 1줄(1개 파일)',
    '같은 규칙이 적힌 자리 STA.4.1 이상 기준값 — 소음 65dB·3분, 빈방 기기 가동 30분, 기기 꺼짐 30분: 코드 1줄(1개 파일) · 시험 1줄(1개 파일) · 문서 1줄(1개 파일)',
  ]);
  assert.deepEqual(formatRulePlaces(places, { list: true }).slice(0, 7), [
    formatRulePlaces(places)[0],
    '  코드 server/cleaning/w.js:2', '  코드 server/cleaning/w.js:3', '  시험 tests/unit/x.test.js:2', '  문서 README.md:1', '  문서 T.md:3',
    formatRulePlaces(places)[1],
  ]);
  // 코드에서 못 찾으면 0으로 넘기지 않고 알린다(실패시키지는 않는다)
  const lines = formatRulePlaces(rulePlaces([], () => ''));
  assert.equal(lines.length, 16);
  assert.match(lines[1], /^  코드에서 못 찾았다/);
});

test('readRepo — 루트 문서와 src·server·api·tests·docs 를 훑고 node_modules·점 폴더·그 밖 폴더는 건너뛴다. 기록은 baselineRoot 에서 읽는다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 's187-'));
  try {
    const put = (file, text) => { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); };
    put(TRACE_PATH, traceDoc([row('WRK.6', '[w](src/w.js)')]));
    put(ERD_PATH, 'entity "cleaning_jobs" as cleaning_jobs {\n}');
    const window = 'const CHECKIN_WINDOW_MS = 12 * 60 * 60 * 1000;';
    put('src/w.js', window);
    put('server/node_modules/x.js', window); // 꾸러미 → 건너뛴다
    put('api/.cache/y.js', window); // 점 폴더 → 건너뛴다
    put('tests/unit/t.test.js', "const done = ['ASSIGNED', 'COMPLETED'];");
    put('docs/sub/d.md', '체크인 12시간 이내');
    put('docs/refactoring.md', '체크인 12시간 이내'); // 닫힌 기록 → 세지 않는다
    put('R.md', '`ASSIGNED`·`COMPLETED`');
    put('notes/n.md', '체크인 12시간 이내'); // 루트·docs 밖 → 훑지 않는다
    const measured = readRepo(dir);
    assert.deepEqual(measured.rules, {
      'WRK.6.1': { code: ['src/w.js:1'], tests: [], docs: ['docs/sub/d.md:1'] },
      'WRK.4.1': { code: [], tests: ['tests/unit/t.test.js:1'], docs: ['R.md:1'] },
      'WRK.2.1': { code: [], tests: [], docs: [] },
      'WRK.2.2': { code: [], tests: [], docs: [] },
      'WRK.2.3': { code: [], tests: [], docs: [] },
      'SCH.3.1': { code: [], tests: [], docs: [] },
      'ALR.1.1': { code: [], tests: [], docs: [] },
      'STA.4.1': { code: [], tests: [], docs: [] },
    });
    assert.equal(measured.baseline, null, '잰 폴더에 기록이 없으면 없다고 한다');
    assert.equal(readRepo(dir, { baselineRoot: ROOT }).baseline['기준일'], readRepo(ROOT).baseline['기준일']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
