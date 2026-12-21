#!/usr/bin/env node
/**
 * 구조 관찰 지표 보기 — docs/maintainability_plan.md 3.1절(MP-1)·4절
 *
 *   node scripts/check-structure.mjs                 지금 숫자와, 2026-12-21 기록(tests/structure-baseline.json) 대비 늘고 준 항목,
 *                                                    봇 지도 3.4절 규칙이 적힌 자리(코드·시험·문서 따로)를 보여 준다
 *   node scripts/check-structure.mjs --list          규칙이 적힌 자리를 파일:줄로 모두 보여 준다
 *   node scripts/check-structure.mjs --root <폴더>   다른 커밋을 풀어 둔 폴더를 잰다(기록은 이 저장소 것과 비교)
 *
 * 관찰용이라 늘어도 실패하지 않는다(종료 코드 0). 무엇을 세는지·한계는 scripts/lib/structureCheck.mjs 머리말.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINE_PATH, KINDS, compare, formatChanges, formatRulePlaces, readRepo } from './lib/structureCheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const rootAt = args.indexOf('--root');
const target = rootAt >= 0 ? path.resolve(args[rootAt + 1] ?? '') : ROOT;
const { current, baseline, rules } = readRepo(target, { baselineRoot: ROOT });
if (!baseline) {
  console.error(`[structure] 기록이 없다: ${BASELINE_PATH}`);
  process.exit(1);
}
if (target !== ROOT) console.log(`[structure] 잰 폴더: ${target}`);
for (const { key, label } of KINDS) console.log(`[structure] ${label}: 지금 ${current[key].length} · 기록(${baseline['기준일']}) ${baseline[key].length}`);
for (const line of formatChanges(compare(current, baseline))) console.log(`[structure] ${line}`);
for (const line of formatRulePlaces(rules, { list: args.includes('--list') })) console.log(`[structure] ${line}`);
