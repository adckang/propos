#!/usr/bin/env node
/**
 * 구조 관찰 지표 보기 — docs/maintainability_plan.md 3.1절(MP-1)
 *
 *   node scripts/check-structure.mjs   지금 숫자와, 2026-12-21 기록(tests/structure-baseline.json) 대비 늘고 준 항목을 보여 준다
 *
 * 관찰용이라 늘어도 실패하지 않는다(종료 코드 0). 무엇을 세는지·한계는 scripts/lib/structureCheck.mjs 머리말.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINE_PATH, KINDS, compare, formatChanges, readRepo } from './lib/structureCheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { current, baseline } = readRepo(ROOT);
if (!baseline) {
  console.error(`[structure] 기록이 없다: ${BASELINE_PATH}`);
  process.exit(1);
}
for (const { key, label } of KINDS) console.log(`[structure] ${label}: 지금 ${current[key].length} · 기록(${baseline['기준일']}) ${baseline[key].length}`);
for (const line of formatChanges(compare(current, baseline))) console.log(`[structure] ${line}`);
