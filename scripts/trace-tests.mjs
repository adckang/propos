// 매니저 지도의 "닿는 시험" 칸 — TCR-07
//   npm run trace:tests    칸을 다시 계산해 documentation_traceability.md 에 쓴다
//   npm run verify:trace   칸이 계산과 같은지 확인만 한다(verify:pr·verify:full). 다르면 실패
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { rewriteDoc } from './lib/traceTests.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = path.join(root, 'documentation_traceability.md');
const write = process.argv.includes('--write');

const registry = parse(readFileSync(path.join(root, 'tests', 'tc-registry.yaml'), 'utf8'));
const filesById = new Map();
for (const entry of registry) {
  const file = path.resolve(root, entry.file);
  for (const id of [entry.id, ...(entry.case_ids ?? [])]) filesById.set(id, file);
}
const evidenceDocs = [
  'actor_ui_scenarios.md',
  'runtime_interfaces_and_collaboration.md',
  'error_observability.md',
  'docs/ui-test-guide.md',
];
let evidenceCount = 0;
for (const relativeDoc of evidenceDocs) {
  const file = path.join(root, relativeDoc);
  const links = [...readFileSync(file, 'utf8').matchAll(/\[(TC-[A-Z0-9-]+)\]\(([^ )]+)\)/g)];
  if (!links.length) {
    console.error(`[verify:trace] ${relativeDoc}: 시험 근거 링크가 없습니다.`);
    process.exitCode = 1;
  }
  for (const [, id, target] of links) {
    if (path.resolve(path.dirname(file), target) !== filesById.get(id)) {
      console.error(`[verify:trace] ${relativeDoc}: ${id} 링크(${target})가 시험 목록과 다릅니다.`);
      process.exitCode = 1;
    }
  }
  evidenceCount += links.length;
}
if (process.exitCode) process.exit(process.exitCode);
console.log(`[trace] 문서의 시험 근거 링크 ${evidenceCount}개가 시험 목록과 같습니다.`);

const doc = readFileSync(DOC, 'utf8');
const { doc: next, changed, rows } = rewriteDoc(doc, registry, file => readFileSync(path.join(root, file), 'utf8'));

if (!changed.length) {
  console.log(`[trace] 매니저 지도의 "닿는 시험" ${rows.length}칸이 계산과 같습니다.`);
  process.exit(0);
}

if (write) {
  writeFileSync(DOC, next);
  console.log(`[trace] "닿는 시험" ${changed.length}칸을 다시 계산해 썼습니다: ${changed.map(c => c.key).join(', ')}`);
  process.exit(0);
}

console.error(`[verify:trace] 매니저 지도의 "닿는 시험" ${changed.length}칸이 계산과 다릅니다 — npm run trace:tests 로 다시 계산하세요.`);
for (const { key, before, after } of changed) {
  const b = new Set(before.split(' · ')), a = new Set(after.split(' · '));
  const added = [...a].filter(id => !b.has(id) && id !== '—');
  const removed = [...b].filter(id => !a.has(id) && id !== '—');
  const diff = `${added.length ? `더할 것 ${added.join(', ')}` : ''}${added.length && removed.length ? ' / ' : ''}${removed.length ? `뺄 것 ${removed.join(', ')}` : ''}`;
  console.error(`  - ${key}: ${diff || `같은 시험이지만 순서·모양이 다름 (지금 "${before}" → 계산 "${after}")`}`);
}
process.exit(1);
