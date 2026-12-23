// node --test tests/contract/s191.decision-rules.test.js
//
// MP-6 (MP-Q9, 2026-12-23 사용자 확정) — 결정 기록은 목차(.claude/rules/decisions.md, 매 세션 읽힘)와
// 봇 지도 영역별 본문 파일(.claude/rules/decisions-*.md, `paths:` 머리말의 파일을 읽거나 고칠 때만 읽힘)로 나뉜다.
// 시나리오: 누가 레포트 코드를 고치면 레포트 결정 본문이 함께 읽혀야 한다. 그러려면
//  - 목차가 모든 결정을 한 줄씩, 본문이 있는 파일 아래에 적고
//  - 결정 본문은 한 파일에만 있고
//  - 봇 지도(documentation_traceability.md 4절)에서 그 결정을 근거로 적은 줄의 코드 파일, 그리고 5절에서 그 줄의 키로 가는 진입점 파일
//    (예: 청소 API 의 operators → AUTH.2 → D-034), 5절 머리대로 모든 진입점이 먼저 거치는 `AUTH>진입점`의 결정까지
//    모두 그 본문 파일의 `paths:`에 걸리고
//  - `paths:`의 모든 경로가 실제 파일에 걸려야 한다(파일 이름이 바뀌어 조용히 안 읽히는 일이 없게).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { matchesGlob } from 'node:path';

const ROOT = new URL('../../', import.meta.url);
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8');
const RULES_DIR = '.claude/rules/';
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'artifacts', 'test-results', 'playwright-report']);

function listFiles(dir = '') {
  const out = [];
  for (const entry of readdirSync(new URL(dir || '.', ROOT), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.isSymbolicLink()) out.push(...listFiles(`${dir}${entry.name}/`));
    } else out.push(`${dir}${entry.name}`);
  }
  return out;
}

function frontmatterPaths(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) return null;
  assert.match(match[1], /^paths:\n(  - "[^"\n]+"\n?)+$/, '머리말은 paths 목록 하나 — Claude Code는 paths만 읽고, 못 읽으면 항상 읽는다');
  return [...match[1].matchAll(/^ {2}- "([^"]+)"$/gm)].map(m => m[1]);
}

function topicFiles() {
  return readdirSync(new URL(RULES_DIR, ROOT)).filter(name => /^decisions-[a-z]+\.md$/.test(name)).sort().map(name => {
    const text = read(RULES_DIR + name);
    return { name, paths: frontmatterPaths(text), decisions: [...text.matchAll(/^## \[(D-\d{3})\]/gm)].map(m => m[1]) };
  });
}

// 목차: "## 제목 — [decisions-xxx.md](decisions-xxx.md)" 아래의 "- **D-NNN** ..." 줄
function indexEntries() {
  const text = read(`${RULES_DIR}decisions.md`);
  const entries = [];
  let file = null;
  for (const line of text.split('\n')) {
    const heading = line.match(/^## .*\[(decisions-[a-z]+\.md)\]\(\1\)\s*$/);
    if (heading) { file = heading[1]; continue; }
    if (line.startsWith('## ')) file = null;
    const entry = line.match(/^- \*\*(D-\d{3})\*\* \S/);
    if (entry) entries.push({ key: entry[1], file });
  }
  return { text, entries };
}

// 봇 지도 4절 표의 줄: 코드 칸의 파일 링크와 근거 규칙 칸의 D 번호
function botMapRows() {
  const text = read('documentation_traceability.md');
  const section = text.slice(text.indexOf('## 4. 봇별 지도'), text.indexOf('## 5. '));
  return section.split('\n').filter(line => line.startsWith('| <a id="')).map(line => {
    const cells = line.split('|');
    const key = cells[1].match(/`([A-Z]+\.\d+)`/)?.[1];
    const code = [...cells[4].matchAll(/\]\(([^)#\s]+)\)/g)].map(m => decodeURIComponent(m[1]));
    const decisions = [...cells[5].matchAll(/\bD-\d{3}\b/g)].map(m => m[0]);
    return { key, code, decisions };
  });
}

// 봇 지도 5절 진입점 표: 진입점 파일과 그 요청이 가는 키(`RPT.1`~`RPT.6` 같은 범위는 펼친다)
function entryRows() {
  const text = read('documentation_traceability.md');
  const section = text.slice(text.indexOf('## 5. 진입점'), text.indexOf('## 6. '));
  return section.split('\n').filter(line => line.startsWith('| [')).map(line => {
    const cells = line.split('|');
    const file = decodeURIComponent(cells[1].match(/\]\(([^)#\s]+)\)/)[1]);
    const keys = new Set([...cells[3].matchAll(/`([A-Z]+)\.(\d+)`(?:~`\1\.(\d+)`)?/g)].flatMap(([, bot, from, to]) =>
      Array.from({ length: (to ? Number(to) : Number(from)) - Number(from) + 1 }, (_, i) => `${bot}.${Number(from) + i}`)));
    return { file, keys: [...keys] };
  });
}

test('[TC-TEST-DECISION-RULES-001] 목차는 머리말 없이 매 세션 읽히고, 결정마다 한 줄씩 본문이 있는 파일 아래에 적는다', () => {
  const { text, entries } = indexEntries();
  assert.equal(frontmatterPaths(text), null, '목차에 paths가 있으면 매 세션 읽히지 않는다');
  const topics = topicFiles();
  assert.ok(topics.length >= 2, '본문 파일이 있다');
  const where = new Map();
  for (const topic of topics) for (const key of topic.decisions) {
    assert.ok(!where.has(key), `${key} 본문이 ${where.get(key)}와 ${topic.name} 두 곳에 있다`);
    where.set(key, topic.name);
  }
  assert.ok(!/^## \[D-\d{3}\]/m.test(text), '목차에는 결정 본문을 두지 않는다');
  assert.deepEqual(entries.map(e => e.key).sort(), [...where.keys()].sort(), '목차의 결정 = 본문 파일의 결정');
  assert.equal(new Set(entries.map(e => e.key)).size, entries.length, '목차에 같은 결정이 두 줄');
  for (const { key, file } of entries) assert.equal(file, where.get(key), `${key}는 ${where.get(key)} 아래에 적는다`);
});

// 패턴의 글롭 문자 앞 폴더만 훑는다(저장소 전체를 훑지 않게)
const listed = new Map();
function filesFor(pattern) {
  const fixed = pattern.slice(0, pattern.search(/[*?[{]/) === -1 ? pattern.length : pattern.search(/[*?[{]/));
  const dir = fixed.includes('/') ? fixed.slice(0, fixed.lastIndexOf('/') + 1) : '';
  if (!listed.has(dir)) {
    try { listed.set(dir, dir ? listFiles(dir) : readdirSync(ROOT, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name)); }
    catch { listed.set(dir, []); }
  }
  return listed.get(dir);
}

test('[TC-TEST-DECISION-RULES-002] 본문 파일마다 paths가 있고, 모든 경로가 실제 파일에 걸린다', () => {
  for (const { name, paths } of topicFiles()) {
    assert.ok(paths?.length, `${name}: paths가 없으면 매 세션 읽힌다`);
    for (const pattern of paths) {
      assert.ok(filesFor(pattern).some(file => matchesGlob(file, pattern)), `${name}: "${pattern}"에 걸리는 파일이 없다 — 이름이 바뀌었나`);
    }
  }
});

test('[TC-TEST-DECISION-RULES-003] 봇 지도에서 결정을 근거로 적은 줄의 코드 파일과 그 줄로 가는 진입점 파일은 그 결정 본문 파일의 paths에 걸린다', () => {
  const topics = topicFiles();
  const holder = new Map(topics.flatMap(topic => topic.decisions.map(key => [key, topic])));
  const rows = botMapRows();
  assert.ok(rows.some(row => row.decisions.length), '봇 지도에서 D 번호를 근거로 적은 줄을 찾아야 한다');
  const missing = [];
  for (const row of rows) for (const key of row.decisions) {
    const topic = holder.get(key);
    assert.ok(topic, `봇 지도 ${row.key}가 적은 ${key}의 본문 파일이 없다`);
    for (const file of row.code) {
      if (!topic.paths.some(pattern => matchesGlob(file, pattern))) missing.push(`${row.key} ${key} → ${topic.name}: ${file}`);
    }
  }
  const decisionsOf = new Map(rows.map(row => [row.key, row.decisions]));
  const entries = entryRows();
  assert.ok(entries.some(entry => entry.keys.includes('AUTH.2') && entry.keys.includes('RPT.5')), '5절 진입점 표에서 여러 봇으로 가는 진입점(청소 API)을 읽어야 한다');
  for (const entry of entries) for (const key of entry.keys) for (const decision of decisionsOf.get(key) ?? []) {
    const topic = holder.get(decision);
    if (!topic.paths.some(pattern => matchesGlob(entry.file, pattern))) missing.push(`5절 ${entry.file} ${key} ${decision} → ${topic.name}`);
  }
  // 5절 머리: 진입점은 모두 먼저 `AUTH>진입점`을 거친다 → 그 출입 확인 코드가 있는 4절 줄의 결정도 모든 진입점 파일에 걸려야 한다
  const map = read('documentation_traceability.md');
  assert.match(map.slice(map.indexOf('## 5. 진입점'), map.indexOf('## 6. ')), /먼저 `AUTH>진입점`을 거친다/);
  const gateRow = map.split('\n').find(line => line.startsWith('| <a id="i-auth"></a>'));
  assert.ok(gateRow, '3절 `AUTH>진입점` 줄을 찾아야 한다');
  const gateFiles = [...gateRow.split('|')[3].matchAll(/\]\(([^)#\s]+)\)/g)].map(([, link]) => decodeURIComponent(link));
  const gateDecisions = rows.filter(row => row.code.some(file => gateFiles.includes(file))).flatMap(row => row.decisions);
  assert.ok(gateDecisions.length, '`AUTH>진입점` 코드가 있는 4절 줄의 결정을 찾아야 한다');
  for (const entry of entries) for (const decision of gateDecisions) {
    const topic = holder.get(decision);
    if (!topic.paths.some(pattern => matchesGlob(entry.file, pattern))) missing.push(`5절 ${entry.file} AUTH>진입점 ${decision} → ${topic.name}`);
  }
  assert.deepEqual(missing, []);
});

test('[TC-TEST-DECISION-RULES-004] 화면 → API 표(MAP-01)에서 화면이 쓰는 hook은 그 화면 파일을 읽는 결정 본문 파일이 함께 읽는다', () => {
  // 봇 지도 7절: 화면은 지도 밖이고, 화면 → 봇 연결은 actor_ui_scenarios.md 화면 → API 표에 있다
  const text = read('actor_ui_scenarios.md');
  const start = text.indexOf('<a id="screen-data-map"></a>');
  assert.ok(start >= 0, 'actor_ui_scenarios.md 화면 → API 표를 찾아야 한다');
  const table = text.slice(start, text.indexOf('\n\n', text.indexOf('| --- |', start)));
  const topics = topicFiles();
  const missing = [];
  let checked = 0;
  for (const line of table.split('\n').filter(row => row.startsWith('| ') && !row.startsWith('| ---'))) {
    const cells = line.split('|');
    const screen = cells[5]?.match(/\]\((src\/[^)#\s]+)\)/)?.[1];
    if (!screen) continue;
    // 경로를 이어 붙여 만든다 — 글자 그대로 쓰면 trace:tests가 이 시험을 화면 시험으로 센다. 화면 안에만 있는 hook(파일 없음)은 건너뛴다
    const hooks = [...cells[2].matchAll(/`(use[A-Z]\w+)`/g)].map(m => ['src', 'hooks', `${m[1]}.js`].join('/')).filter(file => filesFor(file).includes(file));
    for (const topic of topics.filter(t => t.paths.some(pattern => matchesGlob(screen, pattern)))) {
      for (const hook of hooks) {
        checked += 1;
        if (!topic.paths.some(pattern => matchesGlob(hook, pattern))) missing.push(`${screen} → ${topic.name}: ${hook}`);
      }
    }
  }
  assert.ok(checked > 0, '화면 → API 표에서 hook을 쓰는 화면을 찾아야 한다');
  assert.deepEqual(missing, []);
});
