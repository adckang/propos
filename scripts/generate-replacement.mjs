#!/usr/bin/env node
/**
 * 현장관리자의 일 표(field_manager_replacement.md) → 대체율
 *
 *   npm run replacement              문서 안 결과 자리(업무 개수·시간 가중 × 코드·운영·실물, 봇별)를 표에서 다시 계산해 쓴다
 *   npm run replacement -- --check   결과가 표와 같은지만 본다(다르면 종료 코드 1) — npm test(s186)도 같은 검사를 한다
 *
 * 표가 정본이다. 결과를 손으로 고치지 않는다. 검사 규칙은 scripts/lib/fieldManager.mjs 머리말.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTOR_PATH, DOC_PATH, TRACE_PATH, buildReplacement, checkReplacement } from './lib/fieldManager.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const input = { doc: read(DOC_PATH), traceDoc: read(TRACE_PATH), actorDoc: read(ACTOR_PATH) };

if (process.argv.includes('--check')) {
  const { errors, stale } = checkReplacement(input);
  for (const e of errors) console.error(`[replacement] ${e}`);
  if (stale) console.error(`[replacement] 결과가 표와 다르다: ${DOC_PATH} — npm run replacement 로 다시 계산한다`);
  if (errors.length || stale) process.exit(1);
  console.log('[replacement] 대체율 결과가 표와 같다.');
  process.exit(0);
}

const out = buildReplacement(input);
if (out.errors.length) {
  for (const e of out.errors) console.error(`[replacement] ${e}`);
  console.error('[replacement] 표를 먼저 고친다 — 결과는 쓰지 않았다.');
  process.exit(1);
}
if (out.doc === input.doc.replace(/\r\n/g, '\n')) console.log(`그대로: ${DOC_PATH}`);
else { writeFileSync(path.join(ROOT, DOC_PATH), out.doc); console.log(`다시 계산함: ${DOC_PATH}`); }
const { count, time } = out.result.overall;
console.log(`일 ${out.tasks.length}개 · 업무 개수 기준 코드 ${Math.round(count.code * 100)}% · 운영 ${Math.round(count.ops * 100)}% · 실물 ${Math.round(count.real * 100)}%`);
console.log(`시간 가중 코드 ${Math.round(time.code * 100)}% · 운영 ${Math.round(time.ops * 100)}% · 실물 ${Math.round(time.real * 100)}%`);
