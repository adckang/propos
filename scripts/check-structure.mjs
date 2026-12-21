#!/usr/bin/env node
/**
 * 구조 기준선 보기 — docs/maintainability_plan.md MP-1
 *
 *   node scripts/check-structure.mjs            지금 모습을 기준선(tests/structure-baseline.json)과 비교해 보여 준다
 *                                               (새로 생긴 것이 있으면 종료 코드 1 — npm test(s187)도 같은 검사를 한다)
 *   node scripts/check-structure.mjs --shrink   없어진 항목을 기준선에서 지운다. 새 항목은 더하지 않는다
 *
 * 무엇을 세는지는 scripts/lib/structureCheck.mjs 머리말.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINE_PATH, KINDS, compare, formatProblems, readRepo, shrink } from './lib/structureCheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { current, baseline } = readRepo(ROOT);
if (!baseline) {
  console.error(`[structure] 기준선이 없다: ${BASELINE_PATH}`);
  process.exit(1);
}

let target = baseline;
if (process.argv.includes('--shrink')) {
  target = shrink(baseline, current);
  writeFileSync(path.join(ROOT, BASELINE_PATH), `${JSON.stringify(target, null, 2)}\n`);
  console.log(`[structure] 기준선에서 없어진 항목을 지웠다: ${BASELINE_PATH}`);
}

const diff = compare(current, target);
for (const { key, label } of KINDS) console.log(`[structure] ${label}: 지금 ${current[key].length} · 기준선 ${target[key].length}`);
const problems = formatProblems(diff);
for (const line of problems) console.error(`[structure] ${line}`);
process.exit(KINDS.some(({ key }) => diff.added[key].length) ? 1 : 0);
