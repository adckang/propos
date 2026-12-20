#!/usr/bin/env node
/**
 * 유스케이스 표(actor_ui_scenarios.md "핵심 유스케이스") → 그림
 *
 *   npm run usecase              문서 안 Mermaid 그림과 myPlantUML/propos-usecase.uml 을 표에서 다시 그린다
 *   npm run usecase -- --check   그림이 표와 같은지만 본다(다르면 종료 코드 1) — npm test(s185)도 같은 검사를 한다
 *
 * 표가 정본이다. 그림을 손으로 고치지 않는다. 검사 규칙은 scripts/lib/usecaseDiagram.mjs 머리말.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOC_PATH, UML_PATH, buildOutputs, checkOutputs } from './lib/usecaseDiagram.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docFile = path.join(ROOT, DOC_PATH);
const umlFile = path.join(ROOT, UML_PATH);
const doc = readFileSync(docFile, 'utf8');
const uml = existsSync(umlFile) ? readFileSync(umlFile, 'utf8') : '';

if (process.argv.includes('--check')) {
  const { errors, stale } = checkOutputs(doc, uml);
  for (const e of errors) console.error(`[usecase] ${e}`);
  if (stale.length) console.error(`[usecase] 그림이 표와 다르다: ${stale.join(', ')} — npm run usecase 로 다시 그린다`);
  if (errors.length || stale.length) process.exit(1);
  console.log('[usecase] 유스케이스 그림이 표와 같다.');
  process.exit(0);
}

const out = buildOutputs(doc);
if (out.errors.length) {
  for (const e of out.errors) console.error(`[usecase] ${e}`);
  console.error('[usecase] 표를 먼저 고친다 — 그림은 그리지 않았다.');
  process.exit(1);
}
for (const [file, before, after] of [[docFile, doc, out.doc], [umlFile, uml, out.uml]]) {
  const name = path.relative(ROOT, file);
  if (before === after) { console.log(`그대로: ${name}`); continue; }
  writeFileSync(file, after);
  console.log(`다시 그림: ${name}`);
}
console.log(`유스케이스 ${out.model.useCases.length}개 · 액터 ${out.model.actors.length}개`);
