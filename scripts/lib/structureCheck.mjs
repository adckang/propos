// 구조 기준선 — docs/maintainability_plan.md MP-1.
//
// 봇 영역(일정·기기·상태·작업·레포트)이 서로의 안을 얼마나 건드리는지 세 가지로 센다.
// 지금 있는 것은 기준선(tests/structure-baseline.json)에 등록돼 있고, 새로 생기면 npm test(s187)가 실패한다.
// 줄어들면 기준선에서 지워야 한다(숫자는 내려가기만 한다).
//
//   1. 봇 영역끼리 직접 부르기 — 한 봇 영역의 코드 파일이 다른 봇 영역의 코드 파일을 import 한다.
//      영역은 봇 지도(documentation_traceability.md) 4절의 "코드" 칸이 정한다. 공통 기반(REC·AUTH·ALR·CLK)을
//      쓰거나 공통 기반이 봇을 부르는 것은 세지 않는다. 두 영역이 함께 가진 파일 사이도 세지 않는다.
//   2. 청소 작업 상태 값을 직접 해석하는 파일 — 청소 작업에만 쓰는 상태 글자('ASSIGNED' 등)가 따옴표째 나온다.
//      "배정됨"의 뜻이 여러 곳에 흩어지는 것을 본다(봇 지도 BND-01 △).
//   3. 표에 직접 쓰는 곳 — (표, 파일) 쌍. SQL 로 그 표에 INSERT·UPDATE·DELETE 한다. 표 목록은 DB 카탈로그에서 만든
//      ERD(myPlantUML/propos-db-erd-full.uml)에서 읽는다. 허락 없는 데이터 변경을 본다.
//
// 한계: 글자로 찾으므로 변수로 만든 SQL 표 이름, DB 함수를 거친 쓰기(배정 이력은 record_cleaning_assignment_history()로
// 쓴다), 함수 인자나 DB 표를 거쳐 생기는 결합은 놓친다.
// 위반이 아니라 "지금 모습"을 등록한 목록이다 — 무엇이 위반인지는 MP-2(배정 의미)·MP-4(리팩터링)에서 정하고 목록을 줄인다.
// 실행: node scripts/check-structure.mjs (보기) · --shrink (없어진 항목을 기준선에서 지운다. 더하지는 않는다).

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
  { key: 'crossBotImports', label: '봇 영역끼리 직접 부르기', fix: '부르는 쪽이 정말 그 영역의 일을 해야 하는지, 공통 기반(시계·기록)으로 옮길 도구인지 먼저 본다' },
  { key: 'jobStatusFiles', label: '청소 작업 상태 값을 직접 해석하는 파일', fix: '상태 글자를 직접 비교하지 말고 이미 있는 판단 함수를 쓴다(배정 의미는 MP-2에서 정한다)' },
  { key: 'tableWriters', label: '표에 직접 쓰는 곳(표·파일 쌍)', fix: '그 표에 이미 쓰는 파일의 함수를 거쳐 쓴다' },
];
const SOURCE_EXT = /\.(?:js|mjs|jsx)$/;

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

// 실제 저장소에서 읽기
export function readRepo(root) {
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  const isFile = (file) => { const p = path.join(root, file); return existsSync(p) && statSync(p).isFile(); };
  const sourceFiles = [];
  const walk = (dir) => {
    for (const name of readdirSync(path.join(root, dir))) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const rel = `${dir}${name}`;
      if (statSync(path.join(root, rel)).isDirectory()) walk(`${rel}/`);
      else sourceFiles.push(rel);
    }
  };
  for (const dir of SOURCE_ROOTS) if (existsSync(path.join(root, dir))) walk(dir);
  const current = collect({ traceDoc: read(TRACE_PATH), erd: read(ERD_PATH), sourceFiles: sourceFiles.sort(), readSource: read, isFile });
  const baseline = existsSync(path.join(root, BASELINE_PATH)) ? JSON.parse(read(BASELINE_PATH)) : null;
  return { current, baseline };
}

// 지금 모습과 기준선 비교 — added 는 새로 생긴 것(실패), gone 은 없어진 것(기준선에서 지운다)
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

// 없어진 항목만 지운다. 새 항목은 더하지 않는다 — 더하는 것은 사람이 확인하고 손으로 한다
export function shrink(baseline, current) {
  const next = { ...baseline };
  for (const { key } of KINDS) {
    const now = new Set(current[key] ?? []);
    next[key] = (baseline[key] ?? []).filter((x) => now.has(x));
  }
  return next;
}

export function formatProblems({ added, gone }) {
  const lines = [];
  for (const { key, label, fix } of KINDS) {
    if (added[key].length) lines.push(`새로 생긴 ${label} ${added[key].length}건 — ${fix}. 꼭 필요하면 사용자 확인 뒤 ${BASELINE_PATH}에 더한다:`, ...added[key].map((x) => `  + ${x}`));
    if (gone[key].length) lines.push(`줄어든 ${label} ${gone[key].length}건 — node scripts/check-structure.mjs --shrink 로 기준선에서 지운다:`, ...gone[key].map((x) => `  - ${x}`));
  }
  return lines;
}
