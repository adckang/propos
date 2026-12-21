// 가상 현장관리자 대체율 — field_manager_replacement.md 의 "현장관리자의 일" 표가 정본이다.
//
// PROPOS 는 숙소 현장관리자의 일을 봇 다섯(일정봇·기기봇·상태봇·작업봇·레포트봇)으로 나눠 맡는다.
// 일마다 봇이 얼마나 대신하는지(등급 0~3)를 근거 단계 셋(코드·운영·실물)으로 적으면,
// 업무 개수 기준과 시간 가중 기준의 대체율을 이 모듈이 계산해 같은 문서의 결과 자리에 쓴다.
//
// 함께 검사한다(이름과 경계가 문서마다 같은지):
//   - 봇 이름: 봇 지도 4절 제목(### 4.N SCH 일정봇) = actor_ui_scenarios.md 2.5절(| BOT-SCH | 일정봇 |) = 시험 목록 domain 이름표(DOMAINS)
//   - 일 표의 봇 칸은 그 이름, 키 칸은 그 봇의 하위 기능(봇 지도 4절에 있는 SCH.1 등)
//   - 등급은 0~3 정수이고 실물 ≤ 운영 ≤ 코드(운영에 없는 것을 실물로 확인할 수 없다)
//   - 맡는 봇이 없는 일("없음")은 키가 — 이고 등급이 모두 0, 봇마다 일이 하나는 있다
//
// 실행: npm run replacement (결과 다시 쓰기) · 어긋남은 npm test(s186)가 잡는다.

import { BOT_KEYS } from './usecaseDiagram.mjs';
import { DOMAINS } from './tcRegistry.mjs';

export const DOC_PATH = 'field_manager_replacement.md';
export const TRACE_PATH = 'documentation_traceability.md';
export const ACTOR_PATH = 'actor_ui_scenarios.md';
export const BEGIN = '<!-- replacement:begin — 자동 생성. 위 표를 고치고 npm run replacement -->';
export const END = '<!-- replacement:end -->';
export const NO_BOT = '없음';
export const STAGES = [
  { key: 'code', label: '코드(저장소)' },
  { key: 'ops', label: '운영 반영' },
  { key: 'real', label: '실물 확인' },
];
const TASKS_ANCHOR = '<a id="fm-tasks"></a>';
const MAX_GRADE = 3;
const NONE = '—';
const SEP = ' · ';

const lf = (text) => text.replace(/\r\n/g, '\n');
const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());

// ── 봇 이름 세 곳 ────────────────────────────────────────────────────

// 봇 지도 4절 제목 "### 4.1 SCH 일정봇"
export function botNamesFromTrace(traceDoc) {
  const names = {};
  for (const m of lf(traceDoc).matchAll(/^### 4\.\d+ ([A-Z]+) (\S+)$/gm)) if (BOT_KEYS.includes(m[1])) names[m[1]] = m[2];
  return names;
}

// actor_ui_scenarios.md 2.5절 "| BOT-SCH | 일정봇 |"
export function botNamesFromActors(actorDoc) {
  const doc = lf(actorDoc);
  const from = doc.indexOf('<a id="virtual-actors"></a>');
  const part = from < 0 ? '' : doc.slice(from, doc.indexOf('<a id="permission-matrix"></a>', from));
  const names = {};
  for (const m of part.matchAll(/^\| BOT-([A-Z]+) \| ([^|]+?) \|/gm)) if (BOT_KEYS.includes(m[1])) names[m[1]] = m[2].trim();
  return names;
}

// 봇 지도 4절의 하위 기능 키(SCH.1 …)
export function subFunctionKeys(traceDoc) {
  return new Set([...lf(traceDoc).matchAll(/^\| <a id="[^"]+"><\/a>`([A-Z]+\.[0-9A-Z]+)`/gm)].map((m) => m[1]));
}

export function checkBotNames({ traceDoc, actorDoc, domains = DOMAINS }) {
  const errors = [];
  const sources = [
    ['봇 지도 4절 제목', botNamesFromTrace(traceDoc)],
    ['actor_ui_scenarios.md 2.5절', botNamesFromActors(actorDoc)],
    ['시험 목록 domain 이름표(tcRegistry.mjs)', Object.fromEntries(BOT_KEYS.map((k) => [k, domains[k]]))],
  ];
  for (const key of BOT_KEYS) {
    const seen = sources.map(([where, names]) => [where, names[key]]);
    for (const [where, name] of seen) if (!name) errors.push(`${key}: ${where}에 봇 이름이 없다`);
    const distinct = new Set(seen.map(([, name]) => name).filter(Boolean));
    if (distinct.size > 1) errors.push(`${key}: 봇 이름이 문서마다 다르다 — ${seen.map(([where, name]) => `${where} "${name ?? ''}"`).join(', ')}`);
  }
  return { errors, names: sources[0][1] };
}

// ── 일 표 ────────────────────────────────────────────────────────────

const GRADE_COLUMNS = { code: 6, ops: 7, real: 8 };

export function parseTasks(doc, errors = []) {
  const text = lf(doc);
  const from = text.indexOf(TASKS_ANCHOR);
  if (from < 0) { errors.push(`일 표를 찾지 못했다(${TASKS_ANCHOR} 아래 표)`); return []; }
  const lines = text.slice(from).split('\n').slice(1);
  const start = lines.findIndex((l) => l.startsWith('|'));
  const tasks = [];
  for (const line of lines.slice(start < 0 ? lines.length : start)) {
    if (!line.startsWith('|')) break;
    if (/^\|\s*-/.test(line) || line.startsWith('| ID ')) continue;
    const cells = cellsOf(line);
    const id = cells[0]?.match(/^<a id="fm-\d{2}"><\/a>`(FM-\d{2})`$/)?.[1];
    if (!id) { errors.push(`일 표의 ID 칸은 <a id="fm-NN"></a>\`FM-NN\` 모양이어야 한다: ${line.slice(0, 50)}`); continue; }
    if (cells.length !== 10) { errors.push(`${id}: 칸이 10개가 아니다(${cells.length}개) — ID·일·봇·키·한 달 횟수·한 번(분)·코드·운영·실물·근거`); continue; }
    const number = (cell) => (/^\d+(?:\.\d+)?$/.test(cell) ? Number(cell) : NaN);
    const grade = (cell) => (/^[0-9]$/.test(cell) ? Number(cell) : NaN);
    tasks.push({
      id,
      name: cells[1],
      bot: cells[2],
      keys: cells[3] === NONE ? [] : cells[3].split(SEP).map((k) => k.replace(/`/g, '').trim()),
      perMonth: number(cells[4]),
      minutes: number(cells[5]),
      grades: Object.fromEntries(Object.entries(GRADE_COLUMNS).map(([stage, col]) => [stage, grade(cells[col])])),
      evidence: cells[9],
    });
  }
  return tasks;
}

export function checkTasks(tasks, { names, keys }) {
  const errors = [];
  const keyOfName = new Map(Object.entries(names).map(([key, name]) => [name, key]));
  const seen = new Set();
  for (const t of tasks) {
    if (seen.has(t.id)) errors.push(`${t.id}: ID가 두 번 나온다`);
    seen.add(t.id);
    if (!t.name || t.name === NONE) errors.push(`${t.id}: 일 이름이 비었다`);
    if (!(t.perMonth > 0)) errors.push(`${t.id}: 한 달 횟수는 0보다 큰 수여야 한다`);
    if (!(t.minutes > 0)) errors.push(`${t.id}: 한 번 걸리는 분은 0보다 큰 수여야 한다`);
    if (!t.evidence || t.evidence === NONE) errors.push(`${t.id}: 근거 칸이 비었다 — 등급을 왜 그렇게 매겼는지 적는다`);
    const g = t.grades;
    const bad = STAGES.filter(({ key }) => !Number.isInteger(g[key]) || g[key] < 0 || g[key] > MAX_GRADE);
    if (bad.length) errors.push(`${t.id}: ${bad.map((s) => s.label).join('·')} 등급은 0~${MAX_GRADE} 정수여야 한다`);
    else if (!(g.real <= g.ops && g.ops <= g.code)) errors.push(`${t.id}: 등급은 실물 ≤ 운영 ≤ 코드여야 한다(지금 ${g.code}·${g.ops}·${g.real})`);
    if (t.bot === NO_BOT) {
      if (t.keys.length) errors.push(`${t.id}: 맡는 봇이 없으면 키 칸은 — 이다`);
      if (!bad.length && (g.code || g.ops || g.real)) errors.push(`${t.id}: 맡는 봇이 없는 일의 등급은 모두 0이다`);
      continue;
    }
    const botKey = keyOfName.get(t.bot);
    if (!botKey) { errors.push(`${t.id}: "${t.bot}"은 봇 이름이 아니다 — 봇 지도 4절 제목의 이름이나 "${NO_BOT}"`); continue; }
    if (!t.keys.length) errors.push(`${t.id}: ${t.bot}의 어느 하위 기능인지 키 칸에 적는다(예: ${botKey}.1)`);
    for (const k of t.keys) {
      if (!keys.has(k)) errors.push(`${t.id}: ${k}는 봇 지도 4절에 없는 하위 기능이다`);
      else if (!k.startsWith(`${botKey}.`)) errors.push(`${t.id}: ${k}는 ${t.bot}(${botKey})의 하위 기능이 아니다 — 다른 봇의 일이면 봇 칸을 바꾸거나 일을 나눈다`);
    }
  }
  if (!tasks.length) errors.push('일 표에 줄이 없다');
  // 봇마다 일이 하나는 있어야 한다 — 일이 없는 봇은 현장관리자의 어떤 일도 대신하지 않는다는 뜻이라 지도와 어긋난다
  const used = new Set(tasks.map((t) => t.bot));
  for (const [key, name] of Object.entries(names)) if (!used.has(name)) errors.push(`${key} ${name}: 맡은 일이 일 표에 하나도 없다`);
  return errors;
}

// ── 계산 ─────────────────────────────────────────────────────────────

// 일 하나의 대체 정도 = 등급 / 3. 업무 개수 기준은 평균, 시간 가중은 (한 달 횟수 × 한 번 분)으로 가중 평균.
export function computeRates(tasks) {
  const weightOf = (t) => t.perMonth * t.minutes;
  const summarize = (list) => {
    const totalWeight = list.reduce((sum, t) => sum + weightOf(t), 0);
    const rate = (stage, weighted) => {
      if (!list.length) return 0;
      const part = (t) => t.grades[stage] / MAX_GRADE;
      return weighted
        ? list.reduce((sum, t) => sum + part(t) * weightOf(t), 0) / totalWeight
        : list.reduce((sum, t) => sum + part(t), 0) / list.length;
    };
    return {
      tasks: list.length,
      hoursPerMonth: totalWeight / 60,
      count: Object.fromEntries(STAGES.map(({ key }) => [key, rate(key, false)])),
      time: Object.fromEntries(STAGES.map(({ key }) => [key, rate(key, true)])),
    };
  };
  const groups = [...new Set(tasks.map((t) => t.bot))];
  return { overall: summarize(tasks), byBot: groups.map((bot) => ({ bot, ...summarize(tasks.filter((t) => t.bot === bot)) })) };
}

const pct = (x) => `${Math.round(x * 100)}%`;
const hours = (h) => `${h.toFixed(1)}시간`;

export function renderResult(result, { botOrder = [] } = {}) {
  const { overall, byBot } = result;
  const order = (bot) => (bot === NO_BOT ? Infinity : botOrder.indexOf(bot) < 0 ? botOrder.length : botOrder.indexOf(bot));
  const stagesOf = (rates) => STAGES.map(({ key }) => pct(rates[key])).join(' · ');
  return [
    `| 기준 | ${STAGES.map((s) => s.label).join(' | ')} |`,
    `| --- | ${STAGES.map(() => '---:').join(' | ')} |`,
    `| 업무 개수 (일 ${overall.tasks}개) | ${STAGES.map(({ key }) => pct(overall.count[key])).join(' | ')} |`,
    `| 시간 가중 (한 달 ${hours(overall.hoursPerMonth)}) | ${STAGES.map(({ key }) => pct(overall.time[key])).join(' | ')} |`,
    '',
    `| 봇 | 일 | 한 달 시간 | 업무 개수 기준 (${STAGES.map((s) => s.label).join(' · ')}) | 시간 가중 (같은 순서) |`,
    '| --- | ---: | ---: | --- | --- |',
    ...[...byBot].sort((a, b) => order(a.bot) - order(b.bot)).map((g) =>
      `| ${g.bot === NO_BOT ? '맡는 봇 없음' : g.bot} | ${g.tasks} | ${hours(g.hoursPerMonth)} | ${stagesOf(g.count)} | ${stagesOf(g.time)} |`),
  ].join('\n');
}

// ── 문서 한 번에 ─────────────────────────────────────────────────────

export function buildReplacement({ doc: rawDoc, traceDoc, actorDoc, domains = DOMAINS }) {
  const doc = lf(rawDoc);
  const { errors, names } = checkBotNames({ traceDoc, actorDoc, domains });
  const tasks = parseTasks(doc, errors);
  errors.push(...checkTasks(tasks, { names, keys: subFunctionKeys(traceDoc) }));
  if (!doc.includes(BEGIN) || !doc.includes(END) || doc.indexOf(BEGIN) > doc.indexOf(END)) {
    errors.push(`결과 자리 표시가 없다 — 표 아래에 ${BEGIN} 와 ${END} 를 둔다`);
  }
  if (errors.length) return { errors, tasks };
  const result = computeRates(tasks);
  const block = renderResult(result, { botOrder: BOT_KEYS.map((k) => names[k]) });
  const from = doc.indexOf(BEGIN);
  const to = doc.indexOf(END) + END.length;
  return { errors: [], tasks, result, doc: `${doc.slice(0, from)}${BEGIN}\n${block}\n${END}${doc.slice(to)}` };
}

export function checkReplacement(input) {
  const out = buildReplacement(input);
  if (out.errors.length) return { errors: out.errors, stale: false };
  return { errors: [], stale: out.doc !== lf(input.doc), result: out.result };
}
