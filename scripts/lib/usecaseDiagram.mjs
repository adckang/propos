// 유스케이스 그림 — actor_ui_scenarios.md 의 "핵심 유스케이스" 표가 정본이다.
//
// 그림은 이 표에서만 만든다(손으로 고치지 않는다). "어디서" 칸(운영 웹·Worker App·자동 실행)마다 한 장씩:
//   - 같은 문서 안의 Mermaid 그림(표 바로 아래, BEGIN·END 표시 사이)
//   - myPlantUML/propos-usecase.uml (UML 모양 그대로 — 막대 사람, 타원, «include»·«extend». 한 파일에 여러 장)
// 한 장에 모두 넣으면 액터 12개·유스케이스 12개의 선이 서로 가로질러 읽을 수 없어 나눴다(2026-12-20 그려 보고 정함).
// 다른 장의 유스케이스와 이어지는 관계는 양쪽 장 모두에 회색 참조 상자로 그린다.
//
// 함께 검사한다(문서가 바뀌면 그림·표가 따라오는지):
//   - 액터 칸의 이름이 같은 문서 2.3~2.5절 액터 목록(사람·시스템·봇)에 있는지, 사람과 봇이 모두 어느 유스케이스에 나오는지
//   - 시나리오 링크가 그 시나리오 절(### SCN-xx 바로 위의 <a id>)을 가리키는지, 모든 시나리오가 어느 유스케이스에 나오는지
//   - 유스케이스가 지나가는 시나리오마다 "시나리오의 시험 근거" 표에 시험 링크가 있는지
//     (그 링크가 시험 목록과 맞는지는 npm run verify:trace 가 본다)
//   - 관계(포함·확장)가 있는 유스케이스를 가리키는지, 주 액터도 관계도 없는 외톨이가 없는지
//
// 실행: npm run usecase (그림 다시 그리기) · 어긋남은 npm test(s185)가 잡는다.

export const DOC_PATH = 'actor_ui_scenarios.md';
export const UML_PATH = 'myPlantUML/propos-usecase.uml';
export const BEGIN = '<!-- usecase-diagram:begin — 자동 생성. 위 표를 고치고 npm run usecase -->';
export const END = '<!-- usecase-diagram:end -->';

const NONE = '—';
const SEP = ' · ';
const RELATION = { 포함: 'include', 확장: 'extend' };
const RELATION_WORD = { include: '포함', extend: '확장' };
const SCN_LINK = /\[(SCN-\d{2})\]\(#([^)\s]+)\)/g;

function slice(text, start, end) {
  const from = text.indexOf(start);
  if (from < 0) return null;
  const to = end ? text.indexOf(end, from + start.length) : -1;
  return text.slice(from, to < 0 ? undefined : to);
}

const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const listOf = (cell) => (cell === NONE || cell === '' ? [] : cell.split(SEP).map((s) => s.trim()));

// ── 읽기 ────────────────────────────────────────────────────────────

const isDataRow = (line, header) => line.startsWith('|') && !/^\|\s*-/.test(line) && !line.startsWith(header);

// 액터 ID 모양 → 종류. 사람 AC-NN · 시스템 AC-SNN · 봇(가상 현장관리자) BOT-<봇 키>.
// 봇만 BOT- 로 시작한다 — 사람·시스템 번호와 한눈에 갈리게(2026-12-21 사용자 제안).
// 봇 키는 봇 지도(documentation_traceability.md 4절)의 다섯 키다 — 시험 id·시험 목록 domain 에 박혀 있어 바꾸지 않는다.
export const BOT_KEYS = ['SCH', 'DEV', 'STA', 'WRK', 'RPT'];
const ACTOR_KIND = [
  [/^AC-\d{2}$/, 'person'],
  [/^AC-S\d{2}$/, 'system'],
  [new RegExp(`^BOT-(?:${BOT_KEYS.join('|')})$`), 'bot'],
];
const kindOf = (id) => ACTOR_KIND.find(([re]) => re.test(id))?.[1] ?? null;
const KIND_WORD = { person: '사람', system: '시스템', bot: '봇' };

// 2.3 사람 액터 · 2.4 시스템 액터 · 2.5 봇. 모양이 틀린 줄은 조용히 빠지지 않게 errors 에 남긴다.
export function parseActors(doc, errors = []) {
  const part = slice(doc, '<a id="actor-catalog"></a>', '<a id="permission-matrix"></a>') ?? '';
  const actors = [];
  for (const line of part.split('\n').filter((l) => /^\| (?:AC|BOT)-/.test(l))) {
    const m = line.match(/^\| ((?:AC|BOT)-[A-Z0-9]+) \| ([^|]+?) \|/);
    const kind = m && kindOf(m[1]);
    if (!kind) { errors.push(`액터 목록 줄이 "| AC-NN | 이름 |"·"| AC-SNN | 이름 |"·"| BOT-<봇 키> | 이름 |" 모양이 아니라 그림에서 빠진다: ${line.slice(0, 40)}`); continue; }
    const name = m[2].trim();
    if (/["<>]/.test(name)) errors.push(`${m[1]}: 액터 이름에 " < > 는 쓰지 않는다(그림 글자가 깨진다)`);
    actors.push({ id: m[1], name, kind });
  }
  return actors;
}

// ### SCN-xx 제목과 그 바로 위의 <a id>
export function parseScenarios(doc) {
  const anchored = [...doc.matchAll(/<a id="([^"]+)"><\/a>[ \t]*\n(?:[ \t]*\n)*### (SCN-\d{2}) · ([^\n]+)/g)]
    .map((m) => ({ anchor: m[1], id: m[2], title: m[3].trim() }));
  const headings = [...doc.matchAll(/^### (SCN-\d{2}) · /gm)].map((m) => m[1]);
  const malformed = [...doc.matchAll(/^### SCN-[^\n]*$/gm)].map((m) => m[0]).filter((h) => !/^### SCN-\d{2} · /.test(h));
  return { anchored, headings, malformed };
}

// "시나리오의 시험 근거" 표: 시나리오 → 시험 id
export function parseScenarioTests(doc, errors = []) {
  const part = slice(doc, '<a id="scenario-tests"></a>', '\n---') ?? '';
  const rows = [];
  for (const line of part.split('\n').filter((l) => isDataRow(l, '| 시나리오 |'))) {
    const m = line.match(/^\| \[(SCN-\d{2})\]\(#([^)\s]+)\) \| (.+) \|$/);
    if (!m) { errors.push(`시험 근거 표 줄이 "| [SCN-NN](#앵커) | 시험 링크 |" 모양이 아니다: ${line.slice(0, 40)}`); continue; }
    rows.push({ id: m[1], anchor: m[2], tests: [...m[3].matchAll(/\[(TC-[A-Z0-9-]+)\]\(/g)].map((t) => t[1]) });
  }
  return rows;
}

function parseUseCaseRow(line, errors) {
  const cells = cellsOf(line);
  if (cells.length !== 7) { errors.push(`유스케이스 표의 칸 수가 7이 아니다: ${line.slice(0, 60)}`); return null; }
  const [idCell, name, area, primary, secondary, relation, scenario] = cells;
  const idMatch = idCell.match(/^<a id="(ucd-\d{2})"><\/a>`(UCD-\d{2})`$/);
  if (!idMatch || idMatch[1] !== idMatch[2].toLowerCase()) {
    errors.push(`ID 칸은 <a id="ucd-NN"></a>\`UCD-NN\` 모양이고 두 번호가 같아야 한다: ${idCell}`);
    return null;
  }
  const id = idMatch[2];
  const relations = [];
  for (const item of listOf(relation)) {
    const m = item.match(/^(포함|확장) (UCD-\d{2})$/);
    if (m) relations.push({ kind: RELATION[m[1]], target: m[2] });
    else errors.push(`${id}: 관계 칸은 "포함 UCD-NN" 또는 "확장 UCD-NN"을 " · "로 잇는다 — "${item}"`);
  }
  const scenarios = [...scenario.matchAll(SCN_LINK)].map((m) => ({ id: m[1], anchor: m[2] }));
  const leftover = scenario.replaceAll(SCN_LINK, '').replaceAll('·', '').trim();
  if (leftover) errors.push(`${id}: 시나리오 칸에는 [SCN-NN](#앵커) 링크만 " · "로 잇는다 — "${leftover}"`);
  return { id, name, area, primary: listOf(primary), secondary: listOf(secondary), relations, scenarios };
}

export function parseUseCases(doc) {
  const part = slice(doc, '<a id="use-cases"></a>', BEGIN) ?? '';
  const errors = [];
  // 머리줄·구분줄 말고는 모두 읽는다 — ID 칸 모양이 틀린 줄이 조용히 그림에서 빠지지 않게
  const rows = part.split('\n').filter((line) => isDataRow(line, '| ID |'))
    .map((line) => parseUseCaseRow(line, errors)).filter(Boolean);
  return { rows, errors };
}

// ── 검사 ────────────────────────────────────────────────────────────

function checkScenarioTable(ctx) {
  const { scenarios, scenarioTests, anchorOf, errors } = ctx;
  for (const h of scenarios.malformed) errors.push(`시나리오 제목은 "### SCN-NN · 제목" 모양이어야 한다(아니면 검사에서 빠진다): ${h}`);
  const seen = new Set();
  for (const id of scenarios.headings) {
    if (seen.has(id)) errors.push(`${id}: 시나리오 제목이 두 번 나온다`);
    seen.add(id);
    if (!anchorOf.has(id)) errors.push(`${id}: 제목 바로 위에 <a id="..."></a>가 없다 — 링크가 그 절로 가지 않는다`);
  }
  for (const row of scenarioTests) {
    if (!seen.has(row.id)) errors.push(`시험 근거 표의 ${row.id}라는 시나리오 절이 없다`);
    else if (anchorOf.has(row.id) && anchorOf.get(row.id) !== row.anchor) {
      errors.push(`시험 근거 표의 ${row.id} 링크가 #${row.anchor}을 가리킨다 — 그 시나리오 절은 #${anchorOf.get(row.id)}`);
    }
  }
}

function checkRow(uc, ctx) {
  const { byName, anchorOf, testsOf, usedActors, coveredScenarios, errors } = ctx;
  if (!uc.name || uc.name === NONE) errors.push(`${uc.id}: 유스케이스 이름이 비었다`);
  if (/["<>]/.test(uc.name)) errors.push(`${uc.id}: 이름에 " < > 는 쓰지 않는다(그림 글자가 깨진다)`);
  if (!uc.area || uc.area === NONE || /["<>]/.test(uc.area)) errors.push(`${uc.id}: "어디서" 칸이 비었거나 " < > 가 들어 있다 — 그림을 나누는 기준이다`);
  for (const name of [...uc.primary, ...uc.secondary]) {
    const actor = byName.get(name);
    if (actor) usedActors.add(actor.id);
    else errors.push(`${uc.id}: "${name}"은 2.3~2.5절 액터 목록에 없는 이름이다 — 목록의 이름 그대로 쓴다`);
  }
  const both = uc.primary.filter((n) => uc.secondary.includes(n));
  if (both.length) errors.push(`${uc.id}: ${both.join(', ')}이 주 액터와 보조 액터에 함께 있다`);
  if (!uc.scenarios.length) errors.push(`${uc.id}: 시나리오 링크가 없다 — 어느 SCN에서 나온 일인지 적는다`);
  for (const s of uc.scenarios) {
    coveredScenarios.add(s.id);
    if (!anchorOf.has(s.id)) errors.push(`${uc.id}: ${s.id}라는 시나리오 절이 없다`);
    else if (anchorOf.get(s.id) !== s.anchor) errors.push(`${uc.id}: ${s.id} 링크가 #${s.anchor}을 가리킨다 — 그 시나리오 절은 #${anchorOf.get(s.id)}`);
    if (!testsOf.get(s.id)?.tests.length) errors.push(`${uc.id}: ${s.id}의 시험 근거가 "시나리오의 시험 근거" 표에 없다`);
  }
}

function checkRelations(useCases, errors) {
  const ids = new Set();
  for (const uc of useCases) {
    if (ids.has(uc.id)) errors.push(`${uc.id}: ID가 두 번 나온다`);
    ids.add(uc.id);
  }
  const reached = new Set(useCases.flatMap((uc) => uc.relations.map((r) => r.target)));
  for (const uc of useCases) {
    for (const r of uc.relations) {
      if (r.target === uc.id) errors.push(`${uc.id}: 자기 자신을 ${RELATION_WORD[r.kind]}한다`);
      else if (!ids.has(r.target)) errors.push(`${uc.id}: 관계 대상 ${r.target}가 표에 없다`);
    }
    if (!uc.primary.length && !uc.relations.length && !reached.has(uc.id)) {
      errors.push(`${uc.id}: 주 액터도 관계도 없다 — 누가 시작하는지, 또는 어느 유스케이스에 포함·확장되는지 적는다`);
    }
  }
  const next = new Map(useCases.map((uc) => [uc.id, uc.relations.map((r) => r.target).filter((t) => t !== uc.id)]));
  const done = new Set();
  const walk = (id, trail) => {
    if (trail.includes(id)) { errors.push(`${trail.slice(trail.indexOf(id)).join(' → ')} → ${id}: 포함·확장이 돌고 돈다`); return; }
    if (done.has(id)) return;
    for (const t of next.get(id) ?? []) walk(t, [...trail, id]);
    done.add(id);
  };
  for (const uc of useCases) walk(uc.id, []);
}

export function buildModel(doc) {
  const { rows: useCases, errors } = parseUseCases(doc);
  const actors = parseActors(doc, errors);
  const scenarios = parseScenarios(doc);
  const scenarioTests = parseScenarioTests(doc, errors);

  if (!actors.length) errors.push('2.3~2.5절 액터 목록을 찾지 못했다(<a id="actor-catalog"></a> ~ <a id="permission-matrix"></a>)');
  if (!useCases.length) errors.push('핵심 유스케이스 표를 찾지 못했다(<a id="use-cases"></a> 아래, 그림 시작 표시 위)');
  if (!doc.includes(BEGIN) || !doc.includes(END) || doc.indexOf(BEGIN) > doc.indexOf(END)) {
    errors.push(`그림 자리 표시가 없다 — 표 아래에 ${BEGIN} 와 ${END} 를 둔다`);
  }

  const ctx = {
    scenarios, scenarioTests, errors,
    byName: new Map(actors.map((a) => [a.name, a])),
    anchorOf: new Map(scenarios.anchored.map((s) => [s.id, s.anchor])),
    testsOf: new Map(scenarioTests.map((s) => [s.id, s])),
    usedActors: new Set(),
    coveredScenarios: new Set(),
  };
  checkScenarioTable(ctx);
  for (const uc of useCases) checkRow(uc, ctx);
  checkRelations(useCases, errors);
  // 사람과 봇은 모두 어느 유스케이스엔가 있어야 한다 — 봇이 빠지면 가상 현장관리자가 하는 일이 그림에서 사라진다
  for (const a of actors) {
    if (a.kind !== 'system' && !ctx.usedActors.has(a.id)) errors.push(`${a.id} ${a.name}: ${KIND_WORD[a.kind]} 액터인데 어느 유스케이스에도 없다`);
  }
  for (const id of scenarios.headings) if (!ctx.coveredScenarios.has(id)) errors.push(`${id}: 어느 유스케이스에도 연결되지 않았다`);

  const actorId = (name) => ctx.byName.get(name)?.id;
  return {
    actors: actors.filter((a) => ctx.usedActors.has(a.id)),
    useCases: useCases.map((uc) => ({
      ...uc,
      primary: uc.primary.map(actorId).filter(Boolean),
      secondary: uc.secondary.map(actorId).filter(Boolean),
    })),
    errors,
  };
}

// ── 그리기 ──────────────────────────────────────────────────────────

const nodeId = (id) => id.replaceAll('-', '');
const scenarioLabel = (uc) => `SCN-${uc.scenarios.map((s) => s.id.slice(4)).join('·')}`;
// 긴 이름은 가운데에 가까운 띄어쓰기에서 한 번 줄을 바꾼다 — 그림 도구가 알아서 줄을 바꾸면 "보낸/다"처럼 글자 사이에서 끊긴다.
const WRAP_AT = 14;
function wrapLine(text) {
  if (text.length <= WRAP_AT) return [text];
  const spaces = [...text.matchAll(/ /g)].map((m) => m.index);
  if (!spaces.length) return [text];
  const cut = spaces.reduce((best, i) => (Math.abs(i - text.length / 2) < Math.abs(best - text.length / 2) ? i : best));
  return [text.slice(0, cut), text.slice(cut + 1)];
}
const nameLines = (name) => name.replace(' (', '\n(').split('\n').flatMap(wrapLine);
const useCaseLines = (uc) => [...nameLines(uc.name), `${uc.id} · ${scenarioLabel(uc)}`];
const refLines = (uc) => [...nameLines(uc.name), `${uc.id} · ${uc.area} 그림`];

// "어디서" 칸마다 한 장. 표에 처음 나온 순서대로.
// 배치: 그 장에서 어느 일이든 시작하는 액터는 왼쪽, 함께 쓰이기만 하는 액터는 오른쪽.
// 왼쪽 액터의 선은 늘 "액터 → 유스케이스" 순서로 적는다(그림 도구는 적힌 순서로 좌우를 정한다).
export function views(model) {
  const byId = new Map(model.useCases.map((uc) => [uc.id, uc]));
  const areas = [...new Set(model.useCases.map((uc) => uc.area))];
  return areas.map((area) => {
    const useCases = model.useCases.filter((uc) => uc.area === area);
    const here = new Set(useCases.map((uc) => uc.id));
    // 이 장에서 나가는 관계와, 다른 장에서 이 장으로 들어오는 관계 — 어느 쪽 장을 봐도 이어짐이 보이게
    const outgoing = useCases.flatMap((uc) => uc.relations.map((r) => ({ from: uc.id, to: r.target, kind: r.kind })));
    const incoming = model.useCases.filter((uc) => uc.area !== area)
      .flatMap((uc) => uc.relations.filter((r) => here.has(r.target)).map((r) => ({ from: uc.id, to: r.target, kind: r.kind })));
    const relations = [...outgoing, ...incoming];
    const refIds = new Set([...outgoing.map((r) => r.to), ...incoming.map((r) => r.from)].filter((id) => !here.has(id)));
    const refs = model.useCases.filter((uc) => refIds.has(uc.id));
    const starters = new Set(useCases.flatMap((uc) => uc.primary));
    const used = new Set(useCases.flatMap((uc) => [...uc.primary, ...uc.secondary]));
    const actors = model.actors.filter((a) => used.has(a.id));
    const links = [];
    for (const uc of useCases) {
      for (const a of uc.primary) links.push({ from: a, to: uc.id, kind: 'start' });
      for (const a of uc.secondary) links.push(starters.has(a) ? { from: a, to: uc.id, kind: 'use' } : { from: uc.id, to: a, kind: 'use' });
    }
    const left = actors.filter((a) => starters.has(a.id));
    // 시작하는 액터가 없는 유스케이스(확장으로만 일어나는 일)는 그대로 두면 액터 줄에 섞여 그려진다.
    // 왼쪽 액터마다 보이지 않는 선을 이어 액터 줄 오른쪽에 둔다(하나만 이으면 나머지 액터가 가운데로 끌려온다).
    const incomingRefs = refs.filter((uc) => incoming.some((r) => r.from === uc.id));
    const floating = [...useCases.filter((uc) => !uc.primary.length), ...incomingRefs].flatMap((uc) => left.map((a) => ({ from: a.id, to: uc.id })));
    return { area, useCases, refs, actors: [...left, ...actors.filter((a) => !starters.has(a.id))], links, relations, floating };
  });
}

function mermaidView(view) {
  const lines = [
    '```mermaid',
    'flowchart LR',
    '  classDef person fill:#eff6ff,stroke:#2563eb,color:#1e3a8a',
    '  classDef system fill:#f8fafc,stroke:#64748b,color:#334155,stroke-dasharray:4 3',
    '  classDef bot fill:#f0fdf4,stroke:#16a34a,color:#14532d',
    '  classDef usecase fill:#ffffff,stroke:#0f766e,color:#134e4a',
    '  classDef ref fill:#f1f5f9,stroke:#94a3b8,color:#64748b,stroke-dasharray:4 3',
  ];
  for (const a of view.actors) {
    const label = { person: ['👤 ' + a.name, a.id], system: ['«시스템»', a.name, a.id], bot: ['🤖 ' + a.name, '가상 현장관리자', a.id] }[a.kind];
    lines.push(`  ${nodeId(a.id)}["${label.join('<br/>')}"]:::${a.kind}`);
  }
  // PROPOS 상자(subgraph)는 그리지 않는다 — Mermaid 는 상자 바깥 액터를 상자 아래로 밀어 선이 상자를 가로지른다. 장 제목이 그 역할을 한다.
  for (const uc of view.useCases) lines.push(`  ${nodeId(uc.id)}(["${useCaseLines(uc).join('<br/>')}"]):::usecase`);
  for (const uc of view.refs) lines.push(`  ${nodeId(uc.id)}(["${refLines(uc).join('<br/>')}"]):::ref`);
  for (const l of view.links) lines.push(`  ${nodeId(l.from)} ${l.kind === 'start' ? '-->' : '---'} ${nodeId(l.to)}`);
  for (const r of view.relations) lines.push(`  ${nodeId(r.from)} -. «${r.kind}» .-> ${nodeId(r.to)}`);
  for (const f of view.floating) lines.push(`  ${nodeId(f.from)} ~~~ ${nodeId(f.to)}`);
  lines.push('```');
  return lines.join('\n');
}

export function renderMermaid(model) {
  return views(model)
    .map((view) => `**PROPOS · ${view.area}** — ${view.useCases.map((uc) => uc.id).join(' · ')}\n\n${mermaidView(view)}`)
    .join('\n\n');
}

function plantUmlView(view) {
  const q = (lines) => `"${lines.join(String.raw`\n`)}"`;
  const lines = [
    '@startuml',
    `title PROPOS 유스케이스 — ${view.area}`,
    '!pragma layout smetana',
    'left to right direction',
    'skinparam shadowing false',
    'skinparam usecaseBackgroundColor #ffffff',
    'skinparam usecaseBorderColor #0f766e',
    'skinparam actorBorderColor #2563eb',
    'skinparam rectangleBorderColor #94a3b8',
    '',
  ];
  const stereotype = { person: '', system: ' <<시스템>>', bot: ' <<가상 현장관리자>>' };
  for (const a of view.actors) lines.push(`actor ${q([a.name, a.id])} as ${nodeId(a.id)}${stereotype[a.kind]}`);
  lines.push('', `rectangle "PROPOS · ${view.area}" {`);
  for (const uc of view.useCases) lines.push(`  usecase ${q(useCaseLines(uc))} as ${nodeId(uc.id)}`);
  for (const uc of view.refs) lines.push(`  usecase ${q(refLines(uc))} as ${nodeId(uc.id)} #f1f5f9;line:94a3b8;line.dashed`);
  lines.push('}', '');
  for (const l of view.links) lines.push(`${nodeId(l.from)} ${l.kind === 'start' ? '-->' : '--'} ${nodeId(l.to)}`);
  for (const r of view.relations) lines.push(`${nodeId(r.from)} ..> ${nodeId(r.to)} : <<${r.kind}>>`);
  lines.push('@enduml');
  return lines.join('\n');
}

export function renderPlantUml(model) {
  const head = [
    `' 자동 생성 — ${DOC_PATH} "핵심 유스케이스" 표에서 npm run usecase 가 만든다. 이 파일을 직접 고치지 않는다.`,
    `' "어디서" 칸마다 한 장(@startuml ~ @enduml). Graphviz 없이도 그려지게 PlantUML 내장 배치(smetana)를 쓴다.`,
  ];
  return `${[...head, ...views(model).map(plantUmlView)].join('\n\n')}\n`;
}

// ── 문서·파일 ───────────────────────────────────────────────────────

// 문서와 .uml 의 "있어야 할 모습"을 만든다. errors 가 있으면 그림을 믿지 않는다.
const lf = (text) => text.replaceAll('\r\n', '\n'); // Windows 줄바꿈으로 받아도 같은 표로 읽는다

export function buildOutputs(rawDoc) {
  const doc = lf(rawDoc);
  const model = buildModel(doc);
  if (model.errors.length) return { errors: model.errors, model };
  const from = doc.indexOf(BEGIN);
  const to = doc.indexOf(END) + END.length;
  const nextDoc = `${doc.slice(0, from)}${BEGIN}\n${renderMermaid(model)}\n${END}${doc.slice(to)}`;
  return { errors: [], model, doc: nextDoc, uml: renderPlantUml(model) };
}

// 지금 문서·.uml 이 표와 같은지. stale 에는 다시 그려야 하는 파일 이름.
export function checkOutputs(doc, umlText) {
  const out = buildOutputs(doc);
  if (out.errors.length) return { errors: out.errors, stale: [] };
  const stale = [];
  if (out.doc !== lf(doc)) stale.push(DOC_PATH);
  if (out.uml !== lf(umlText)) stale.push(UML_PATH);
  return { errors: [], stale };
}
