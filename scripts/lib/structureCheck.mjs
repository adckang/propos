// 구조 관찰 지표 — docs/maintainability_plan.md 3.1절(MP-1).
//
// 봇 영역(일정·기기·상태·작업·레포트)이 서로의 안을 얼마나 건드리는지 세 가지로 센다. **관찰용이다 — 시험을 실패시키지 않는다.**
// 센 것은 위반이 아니라 "다시 볼 후보"다. 다른 봇의 공개 함수를 부르는 것은 허용이고(계획 2.1절), 숫자를 줄이는 것은 목표가 아니다
// (여러 일을 한 파일에 합치면 숫자는 줄지만 유지보수는 나빠진다). 실패 조건은 사용자와 합의한 구체적 규칙만 따로 시험으로 둔다(MP-3).
// tests/structure-baseline.json 은 2026-12-21(커밋 21987a7) 모습의 기록이다 — 측정할 때 이것과 비교해 무엇이 늘고 줄었는지 본다.
//
//   1. 봇 영역끼리 직접 부르기 — 한 봇 영역의 코드 파일이 다른 봇 영역의 코드 파일을 import 한다.
//      영역은 봇 지도(documentation_traceability.md) 4절의 "코드" 칸이 정한다. 공통 기반(REC·AUTH·ALR·CLK)을
//      쓰거나 공통 기반이 봇을 부르는 것은 세지 않는다. 두 영역이 함께 가진 파일 사이도 세지 않는다.
//   2. 청소 작업 상태 값을 직접 해석하는 파일 — 청소 작업에만 쓰는 상태 글자('ASSIGNED' 등)가 따옴표째 나온다.
//      "배정됨"의 뜻이 여러 곳에 흩어지는 것을 본다(봇 지도 BND-01 △).
//   3. 표에 직접 쓰는 곳 — (표, 파일) 쌍. SQL 로 그 표에 INSERT·UPDATE·DELETE 한다. 표 목록은 DB 카탈로그에서 만든
//      ERD(myPlantUML/propos-db-erd-full.uml)에서 읽는다.
//
//   4. 같은 규칙이 적힌 자리 — 봇 지도 3.4절의 규칙(RULES)마다 같은 뜻을 적은 줄을 코드·시험·문서로 나눠 센다.
//      셋을 더하지 않는다 — 시험의 독립 기대값과 운영 문서의 안내는 있어야 할 수 있다. 정본 하나만 남기는 것은 코드 쪽 일이다.
//
// 한계: 글자로 찾으므로 1~3번은 주석 속 글자도 세고, 변수로 만든 SQL 표 이름, DB 함수를 거친 쓰기(배정 이력은
// record_cleaning_assignment_history()로 쓴다), 함수 인자나 DB 표를 거쳐 생기는 결합은 놓친다. 봇 지도 4절에 없는 파일은
// 어느 영역에도 속하지 않아 1번에서 세지 않는다. 4번은 규칙마다 정해 둔 글자 모양만 찾는다 — 다른 모양으로 적은 곳
// (예: 12시간을 43200000 으로)은 놓친다.
// 이 숫자는 구조와 변경 범위를 보는 것이지 사람이나 AI의 유지보수 성능을 직접 재지 않는다.
// 실행: node scripts/check-structure.mjs [--list] [--root <폴더>] — 지금 숫자와 기록 대비 늘고 준 항목을 보여 준다.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseMapRows } from './traceTests.mjs';

export const BASELINE_PATH = 'tests/structure-baseline.json';
export const TRACE_PATH = 'documentation_traceability.md';
export const ERD_PATH = 'myPlantUML/propos-db-erd-full.uml';
export const SOURCE_ROOTS = ['src/', 'server/', 'api/'];
export const BOT_AREAS = ['SCH', 'DEV', 'STA', 'WRK', 'RPT'];
// 청소 작업에만 쓰는 상태 글자. 'PENDING'·'COMPLETED'·'CANCELLED'는 다른 기록(예약 등)도 써서 뺐다.
export const JOB_STATUS_LITERALS = ['NOTIFYING_VIP_1', 'NOTIFYING_VIP_2', 'NOTIFYING_VIP_3', 'NOTIFYING_BULK', 'BULK_REMINDED', 'ESCALATED', 'ASSIGNED'];
export const KINDS = [
  { key: 'crossBotImports', label: '봇 영역끼리 직접 부르기' },
  { key: 'jobStatusFiles', label: '청소 작업 상태 값을 직접 해석하는 파일' },
  { key: 'tableWriters', label: '표에 직접 쓰는 곳(표·파일 쌍)' },
];
const SOURCE_EXT = /\.(?:js|mjs|jsx)$/;

// 4번 — 봇 지도 3.4절 규칙. code 는 코드·시험 줄에, docs 는 문서 줄에 쓴다.
export const RULES = [
  {
    key: 'WRK.6.1', label: '미배정 이상 기준 — 다음 체크인 12시간 전',
    code: /CHECKIN_WINDOW_MS\s*=\s*12\b|check_in\s*-\s*INTERVAL\s*'12 hours'|체크인[^|\n]{0,8}12 ?시간/i,
    docs: /체크인[^|\n]{0,8}12 ?시간/,
  },
  {
    key: 'WRK.4.1', label: '배정됨 — ASSIGNED·COMPLETED 두 상태',
    // 두 상태만 담은 배열·IN 목록, 또는 === 'ASSIGNED' || === 'COMPLETED' 비교
    code: /[[(]\s*['"](?:ASSIGNED['"]\s*,\s*['"]COMPLETED|COMPLETED['"]\s*,\s*['"]ASSIGNED)['"]\s*\\?[\])]|===\s*['"](?:ASSIGNED['"]\s*\|\|[^|\n]*?===\s*['"]COMPLETED|COMPLETED['"]\s*\|\|[^|\n]*?===\s*['"]ASSIGNED)['"]/,
    docs: /ASSIGNED`?\s*[·+/]\s*`?COMPLETED|\(\s*'ASSIGNED'\s*,\s*'COMPLETED'\s*\)/,
  },
  {
    key: 'WRK.2.1', label: '전체 요청 3시간 뒤 배정 실패',
    // 넘김 후보를 고르는 SQL의 3시간(MP-7 K1, 2026-12-22)
    code: /INTERVAL\s*'3 hours'/,
    // 문서: "전체 요청(BULK) … 3시간"과 상태 그림의 "… --> ESCALATED : 3시간 경과". 13시간 같은 다른 값은 세지 않는다
    docs: /(?:(?:전체 요청|BULK)[^|\n]{0,20}|ESCALATED[^|\n]*)(?<!\d)3 ?시간/,
  },
  {
    key: 'WRK.2.2', label: '같은 날 요청 하나 — 담당자 한 명에게 한국 날짜 하루 한 건',
    // 그 담당자의 다른 청소가 같은 날(한국 날짜)인지 비교하는 SQL(MP-7 K2, 2026-12-22)
    code: /to_char\(\s*j2?\.checkout_at AT TIME ZONE 'Asia\/Seoul', 'YYYY-MM-DD'\)\s*=\s*to_char\(/,
    docs: /그날 다른 청소로 바쁨|같은 날[^|\n]{0,12}요청은 하나/,
  },
  {
    key: 'WRK.2.3', label: '요청 중 — 끝난 네 상태(배정 완료·청소 완료·배정 실패·취소)가 아닌 청소',
    // 네 상태를 한 줄에 함께 적은 목록(MP-7 K3, 2026-12-22). 요청 단계 상태가 같이 있으면 다른 묶음이라 세지 않는다.
    // 요청 단계를 하나씩 적는 "들어가는" 목록은 여러 줄이라 세지 못한다. 정리 뒤(MP-Q8) 정본은 src/domain/cleaningRequestStatus.js
    code: /^(?=.*'ASSIGNED')(?=.*'COMPLETED')(?=.*'ESCALATED')(?=.*'CANCELLED')(?!.*'(?:PENDING|NOTIFYING_[A-Z0-9_]+|BULK_REMINDED)')/,
    docs: /(?:배정 완료|`?ASSIGNED`?)[·,/ ]{1,3}(?:청소 완료|`?COMPLETED`?)[·,/ ]{1,3}(?:배정 실패|`?ESCALATED`?)[·,/ ]{1,3}(?:취소|`?CANCELLED`?)/,
  },
  {
    key: 'SCH.3.1', label: '청소 일정은 청소 의무 하나에 하나 — 예약 가져오기가 만든다',
    // 청소 일정을 새로 만드는 SQL의 "없으면 만든다" 줄(MP-7 K7, 2026-12-23). 시험의 미리 넣는 데이터(INSERT만)는 세지 않는다
    code: /ON CONFLICT \(property_id,\s*checkout_at\) DO NOTHING/,
    docs: /청소 일정 만들기|POST \/api\/cleaning\/jobs\b(?!\/)/,
  },
  {
    key: 'ALR.1.1', label: '운영자 Slack은 보내기 전에 가린다 — 보내는 곳마다 챙긴다',
    // Slack 웹훅으로 보내는 줄(MP-7 K8, 2026-12-23) — 보내는 곳마다 가리기를 챙겨야 한다. 시험은 fetch 를 가짜로 바꿔 세지 않는다
    code: /fetch\(\s*(?:SLACK_WEBHOOK|WEBHOOK_URL|slackWebhook|process\.env\.PROPOS_SLACK_WEBHOOK)\b/,
    // 문서: 어느 Slack 출구가 무엇을 보내고 가리는지 적은 줄
    docs: /slackNotifier|notify(?:Event|DeviceAlert)\b|Slack 출구/,
  },
  {
    key: 'STA.4.1', label: '이상 기준값 — 소음 65dB·3분, 빈방 기기 가동 30분, 기기 꺼짐 30분',
    // 기준값을 숫자로 적은 줄(MP-7 K9, 2026-12-23) — 상수 정의(= 30)와 시험의 고정(NAME, 30). 이름으로 불러 쓰는 줄은 세지 않는다
    code: /\b(?:NOISE(?:_ANOMALY)?_(?:THRESHOLD_DB|DETECTION_MINUTES)|VACANT_ENERGY_DETECTION_MINUTES|DEVICE_OFFLINE_DETECTION_MINUTES)\s*[=,]\s*\d/,
    // 문서: 소음 기준 숫자나 기준값 상수 이름을 적은 줄
    docs: /65 ?dB 초과|소음 65 ?dB|\b(?:NOISE(?:_ANOMALY)?_THRESHOLD_DB|(?:NOISE(?:_ANOMALY)?|VACANT_ENERGY|DEVICE_OFFLINE)_DETECTION_MINUTES)\b/,
  },
];
export const PLACE_KINDS = [
  { key: 'code', label: '코드' },
  { key: 'tests', label: '시험' },
  { key: 'docs', label: '문서' },
];
export const DOCS_ROOT = 'docs/';
// 문서에서 빼는 것: 닫힌 지난 기록(규칙이 바뀌어도 고치지 않는다), 규칙을 인용하는 이 계획 자체
export const DOCS_EXCLUDED = ['docs/refactoring.md', 'docs/maintainability_plan.md'];
// 이 도구의 시험은 가짜 입력으로 규칙 글자를 담고 있어 세지 않는다
export const SELF_TEST = 'tests/unit/s187.structure-baseline.test.js';
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

const sorted = (items) => [...new Set(items)].sort();

// 봇 지도 4절: 코드 파일 → 그 파일을 가진 영역들
export function areaOwners(traceDoc, isFile) {
  const owners = new Map();
  for (const row of parseMapRows(traceDoc)) {
    if (!row.cells || row.testCell !== 5) continue; // 4절 하위 기능 행만
    const area = row.key.split('.')[0];
    for (const ref of row.refs) {
      if (!isFile(ref)) continue;
      if (!owners.has(ref)) owners.set(ref, new Set());
      owners.get(ref).add(area);
    }
  }
  return owners;
}

// 파일 안의 상대 경로 import(정적·동적·export from) → 저장소 경로
export function importsOf(file, source, isFile) {
  const dir = file.split('/').slice(0, -1);
  const found = [];
  for (const m of source.matchAll(/(?:\bimport\b[^'"`;]*?\bfrom\s*|\bexport\b[^'"`;]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const parts = [...dir];
    for (const seg of m[1].split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    const base = parts.join('/');
    const hit = [base, `${base}.js`, `${base}.mjs`, `${base}.jsx`, `${base}/index.js`].find(isFile);
    if (hit) found.push(hit);
  }
  return sorted(found);
}

export function crossBotImports({ owners, readSource, isFile }) {
  const edges = [];
  for (const [file, areas] of owners) {
    const mine = [...areas].filter((a) => BOT_AREAS.includes(a));
    if (!mine.length) continue;
    for (const target of importsOf(file, readSource(file), isFile)) {
      const theirs = owners.get(target);
      if (!theirs || [...theirs].some((a) => areas.has(a))) continue;
      if ([...theirs].some((a) => BOT_AREAS.includes(a))) edges.push(`${file} -> ${target}`);
    }
  }
  return sorted(edges);
}

const STATUS_RE = new RegExp(`['"\`](?:${JOB_STATUS_LITERALS.join('|')})['"\`]`);

export function jobStatusFiles(files, readSource) {
  return sorted(files.filter((file) => STATUS_RE.test(readSource(file))));
}

export function tablesFromErd(umlText) {
  return sorted([...umlText.matchAll(/^entity "([a-z_][a-z0-9_]*)/gm)].map((m) => m[1]));
}

export function tableWriters(files, readSource, tables) {
  const known = new Set(tables);
  const found = [];
  for (const file of files) {
    for (const m of readSource(file).matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/gi)) {
      const table = m[1].toLowerCase();
      if (known.has(table)) found.push(`${table}: ${file}`);
    }
  }
  return sorted(found);
}

export function collect({ traceDoc, erd, sourceFiles, readSource, isFile }) {
  const files = sourceFiles.filter((f) => SOURCE_ROOTS.some((root) => f.startsWith(root)) && SOURCE_EXT.test(f));
  return {
    crossBotImports: crossBotImports({ owners: areaOwners(traceDoc, isFile), readSource, isFile }),
    jobStatusFiles: jobStatusFiles(files, readSource),
    tableWriters: tableWriters(files, readSource, tablesFromErd(erd)),
  };
}

// 4번 — 파일이 코드·시험·문서 중 어디인가(어디에도 아니면 null)
export function placeKind(file) {
  if (SOURCE_ROOTS.some((root) => file.startsWith(root)) && SOURCE_EXT.test(file)) return 'code';
  if (file.startsWith('tests/') && SOURCE_EXT.test(file) && file !== SELF_TEST) return 'tests';
  if (file.endsWith('.md') && (!file.includes('/') || file.startsWith(DOCS_ROOT)) && !DOCS_EXCLUDED.includes(file)) return 'docs';
  return null;
}

// 4번 — 규칙마다 { code, tests, docs }: 'file:줄' 목록. 코드·시험은 주석 줄을, 문서는 그 규칙의 장부 줄
// (봇 지도 3.4절에서 그 규칙 키로 시작하는 표 줄)을 세지 않는다 — 장부를 만든 것만으로 숫자가 늘지 않게.
export function rulePlaces(files, readSource) {
  const places = Object.fromEntries(RULES.map((rule) => [rule.key, { code: [], tests: [], docs: [] }]));
  for (const file of files) {
    const kind = placeKind(file);
    if (!kind) continue;
    readSource(file).split('\n').forEach((line, i) => {
      if (kind !== 'docs' && COMMENT_LINE.test(line)) return;
      for (const rule of RULES) {
        if (kind === 'docs' && line.startsWith(`| \`${rule.key}\``)) continue;
        if ((kind === 'docs' ? rule.docs : rule.code).test(line)) places[rule.key][kind].push(`${file}:${i + 1}`);
      }
    });
  }
  return places;
}

export function formatRulePlaces(places, { list = false } = {}) {
  const lines = [];
  for (const rule of RULES) {
    const found = places[rule.key];
    const counts = PLACE_KINDS.map(({ key, label }) => {
      const files = new Set(found[key].map((place) => place.slice(0, place.lastIndexOf(':'))));
      return `${label} ${found[key].length}줄(${files.size}개 파일)`;
    });
    lines.push(`같은 규칙이 적힌 자리 ${rule.key} ${rule.label}: ${counts.join(' · ')}`);
    if (!found.code.length) lines.push('  코드에서 못 찾았다 — 정본의 글자 모양이 바뀌었으면 scripts/lib/structureCheck.mjs 의 RULES 를 고친다');
    if (list) for (const { key, label } of PLACE_KINDS) lines.push(...found[key].map((place) => `  ${label} ${place}`));
  }
  return lines;
}

export function readBaseline(root) {
  const file = path.join(root, BASELINE_PATH);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

// 실제 저장소에서 읽기 — root 의 모습을 잰다. 기록은 baselineRoot 에서 읽는다(다른 커밋을 풀어 둔 폴더를 잴 때).
export function readRepo(root, { baselineRoot = root } = {}) {
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  const isFile = (file) => { const p = path.join(root, file); return existsSync(p) && statSync(p).isFile(); };
  const files = readdirSync(root).filter((name) => name.endsWith('.md') && statSync(path.join(root, name)).isFile());
  const walk = (dir) => {
    for (const name of readdirSync(path.join(root, dir))) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const rel = `${dir}${name}`;
      if (statSync(path.join(root, rel)).isDirectory()) walk(`${rel}/`);
      else files.push(rel);
    }
  };
  for (const dir of [...SOURCE_ROOTS, 'tests/', DOCS_ROOT]) if (existsSync(path.join(root, dir))) walk(dir);
  files.sort();
  const current = collect({ traceDoc: read(TRACE_PATH), erd: read(ERD_PATH), sourceFiles: files, readSource: read, isFile });
  return { current, baseline: readBaseline(baselineRoot), rules: rulePlaces(files, read) };
}

// 지금 모습과 기록 비교 — added 는 기록 뒤 새로 생긴 것, gone 은 없어진 것
export function compare(current, baseline) {
  const added = {};
  const gone = {};
  for (const { key } of KINDS) {
    const now = new Set(current[key] ?? []);
    const base = new Set(baseline[key] ?? []);
    added[key] = [...now].filter((x) => !base.has(x)).sort();
    gone[key] = [...base].filter((x) => !now.has(x)).sort();
  }
  return { added, gone };
}

export function formatChanges({ added, gone }) {
  const lines = [];
  for (const { key, label } of KINDS) {
    if (added[key].length) lines.push(`기록 뒤 늘어난 ${label} ${added[key].length}건:`, ...added[key].map((x) => `  + ${x}`));
    if (gone[key].length) lines.push(`기록 뒤 줄어든 ${label} ${gone[key].length}건:`, ...gone[key].map((x) => `  - ${x}`));
  }
  return lines;
}
