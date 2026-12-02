// npm run verify:tc — 시험 목록(tests/tc-registry.yaml)이 실제 시험 파일과 규칙에 맞는지 확인한다(TCR-02).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { checkRegistry, listTestFiles, loadRegistryText, summarize } from './lib/tcRegistry.mjs';

const root = process.cwd();
let entries;
try {
  entries = parse(loadRegistryText(root));
} catch (error) {
  console.error(`[verify:tc] 시험 목록을 읽지 못했습니다: ${error.message}`);
  process.exit(1);
}

const problems = checkRegistry(entries, {
  files: listTestFiles(root),
  readSource: file => readFileSync(path.join(root, file), 'utf8'),
});

if (problems.length) {
  console.error(`[verify:tc] 시험 목록 문제 ${problems.length}건:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

const s = summarize(entries);
const caseCount = entries.reduce((total, entry) => total + (entry.case_ids?.length ?? 0), 0);
const line = obj => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ');
console.log(`[verify:tc] 시험 파일 ${s.total}개가 모두 목록에 있고 규칙에 맞습니다.`);
console.log(`  케이스 ID: ${caseCount}개`);
console.log(`  영역: ${line(s.domain)}`);
console.log(`  수준: ${line(s.levels)}`);
console.log(`  검증: ${line(s.gate)} · 방식: ${line(s.mode)}`);
