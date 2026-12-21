// s186 — 가상 현장관리자 대체율은 field_manager_replacement.md "현장관리자의 일" 표에서 계산한 값이고,
// 봇 이름은 봇 지도 4절 제목·actor_ui_scenarios.md 2.5절·시험 목록 domain 이름표에서 같다.
// 시나리오: 누가 일의 등급·횟수를 고치고 npm run replacement 를 잊는다 → 이 시험이 실패하고 다시 계산하라고 알려 준다.
// 봇 이름을 한 문서에서만 바꾸거나, 일을 다른 봇의 하위 기능에 붙이거나, 운영에 없는 것을 실물 확인으로 적으면 계산 전에 막는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTOR_PATH, BEGIN, DOC_PATH, END, TRACE_PATH,
  botNamesFromActors, botNamesFromTrace, buildReplacement, checkReplacement, computeRates,
} from '../../scripts/lib/fieldManager.mjs';
import { DOMAINS } from '../../scripts/lib/tcRegistry.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');

test('지금 문서의 대체율은 일 표와 같고, 봇 이름은 세 곳에서 같다 — 다르면 npm run replacement', () => {
  const input = { doc: read(DOC_PATH), traceDoc: read(TRACE_PATH), actorDoc: read(ACTOR_PATH) };
  const { errors, stale, result } = checkReplacement(input);
  assert.deepEqual(errors, []);
  assert.equal(stale, false);
  const expected = { SCH: '일정봇', DEV: '기기봇', STA: '상태봇', WRK: '작업봇', RPT: '레포트봇' };
  assert.deepEqual(botNamesFromTrace(input.traceDoc), expected);
  assert.deepEqual(botNamesFromActors(input.actorDoc), expected);
  for (const [key, name] of Object.entries(expected)) assert.equal(DOMAINS[key], name);
  // 맡는 봇이 없는 일도 계산에 들어간다 — 빼면 대체율이 부풀려진다
  assert.ok(result.byBot.some((g) => g.bot === '없음' && g.tasks > 0));
});

// ── 작은 가짜 문서 ────────────────────────────────────────────────────

const TRACE = `# 봇 지도
## 4. 봇별 지도
### 4.1 SCH 일정봇
| <a id="sch-1"></a>\`SCH.1\` | 예약 |
### 4.2 DEV 기기봇
| <a id="dev-1"></a>\`DEV.1\` | 기기 |
### 4.3 STA 상태봇
| <a id="sta-1"></a>\`STA.1\` | 상태 |
### 4.4 WRK 작업봇
| <a id="wrk-1"></a>\`WRK.1\` | 담당자 |
### 4.5 RPT 레포트봇
| <a id="rpt-1"></a>\`RPT.1\` | 레포트 |
### 4.6 REC 기록 (공통 기반)
| <a id="rec-1"></a>\`REC.1\` | 원장 |
`;

const ACTORS = `# 액터
<a id="actor-catalog"></a>
| AC-01 | ADMIN | 관리 |
<a id="virtual-actors"></a>
| ID | 봇 | 일 |
| --- | --- | --- |
| BOT-SCH | 일정봇 | 예약 |
| BOT-DEV | 기기봇 | 기기 |
| BOT-STA | 상태봇 | 상태 |
| BOT-WRK | 작업봇 | 청소 |
| BOT-RPT | 레포트봇 | 보고 |
<a id="permission-matrix"></a>
`;

const row = (n, bot, keys, perMonth, minutes, [code, ops, real], evidence = '근거') =>
  `| <a id="fm-${n}"></a>\`FM-${n}\` | 일 ${n} | ${bot} | ${keys} | ${perMonth} | ${minutes} | ${code} | ${ops} | ${real} | ${evidence} |`;

const ROWS = [
  row('01', '일정봇', '`SCH.1`', 2, 30, [3, 2, 1]),
  row('02', '기기봇', '`DEV.1`', 1, 30, [3, 3, 3]),
  row('03', '상태봇', '`STA.1`', 1, 30, [3, 3, 3]),
  row('04', '작업봇', '`WRK.1`', 1, 30, [3, 3, 3]),
  row('05', '레포트봇', '`RPT.1`', 1, 30, [3, 3, 3]),
  row('06', '없음', '—', 1, 180, [0, 0, 0]),
];

function fakeDoc(rows = ROWS, { result = '' } = {}) {
  return `# 대체율
<a id="fm-tasks"></a>

| ID | 일 | 봇 | 키 | 한 달 횟수 | 한 번(분) | 코드 | 운영 | 실물 | 근거 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join('\n')}

- 표 밖 글

${BEGIN}
${result}
${END}

## 다음 절
`;
}

const build = (doc, extra = {}) => buildReplacement({ doc, traceDoc: TRACE, actorDoc: ACTORS, ...extra });
const errorsOf = (doc, extra) => build(doc, extra).errors;
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test('대체 정도 = 등급 ÷ 3 — 업무 개수는 평균, 시간 가중은 (한 달 횟수 × 분) 가중 평균, 근거 단계마다 따로', () => {
  const tasks = [
    { bot: 'A', perMonth: 2, minutes: 30, grades: { code: 3, ops: 2, real: 1 } }, // 무게 60
    { bot: 'B', perMonth: 1, minutes: 180, grades: { code: 0, ops: 0, real: 0 } }, // 무게 180
  ];
  const { overall, byBot } = computeRates(tasks);
  close(overall.count.code, 0.5);
  close(overall.count.ops, 1 / 3);
  close(overall.count.real, 1 / 6);
  close(overall.time.code, 60 / 240);
  close(overall.time.ops, (2 / 3) * 60 / 240);
  close(overall.time.real, (1 / 3) * 60 / 240);
  close(overall.hoursPerMonth, 4);
  assert.deepEqual(byBot.map((g) => [g.bot, g.tasks]), [['A', 1], ['B', 1]]);
  close(byBot[0].count.ops, 2 / 3);
});

test('결과 자리에 전체 두 줄(업무 개수·시간 가중)과 봇별 표를 쓰고, 표 밖 글은 그대로 둔다', () => {
  const out = build(fakeDoc());
  assert.deepEqual(out.errors, []);
  assert.match(out.doc, /^\| 업무 개수 \(일 6개\) \| 83% \| 78% \| 72% \|$/m);
  assert.match(out.doc, /^\| 시간 가중 \(한 달 6\.0시간\) \| 50% \| 44% \| 39% \|$/m); // (60+120)/360 · (40+120)/360 · (20+120)/360
  // 봇 지도 순서(SCH·DEV·STA·WRK·RPT), 맡는 봇 없음은 끝
  const order = [...out.doc.matchAll(/^\| (일정봇|기기봇|상태봇|작업봇|레포트봇|맡는 봇 없음) \| \d/gm)].map((m) => m[1]);
  assert.deepEqual(order, ['일정봇', '기기봇', '상태봇', '작업봇', '레포트봇', '맡는 봇 없음']);
  assert.match(out.doc, /^\| 일정봇 \| 1 \| 1\.0시간 \| 100% · 67% · 33% \| 100% · 67% · 33% \|$/m);
  assert.ok(out.doc.includes('- 표 밖 글') && out.doc.includes('## 다음 절'));
});

test('표를 고치고 다시 계산하지 않으면 stale — 다시 계산하면 같아진다(CRLF 로 받아도)', () => {
  const fresh = build(fakeDoc()).doc;
  const input = { traceDoc: TRACE, actorDoc: ACTORS };
  assert.equal(checkReplacement({ ...input, doc: fresh }).stale, false);
  assert.equal(checkReplacement({ ...input, doc: fresh.replace(/\n/g, '\r\n') }).stale, false);
  const edited = fresh.replace('| 일정봇 | `SCH.1` | 2 | 30 | 3 | 2 | 1 |', '| 일정봇 | `SCH.1` | 2 | 30 | 3 | 3 | 1 |');
  assert.notEqual(edited, fresh);
  assert.equal(checkReplacement({ ...input, doc: edited }).stale, true);
  assert.equal(checkReplacement({ ...input, doc: build(edited).doc }).stale, false);
});

test('봇 이름이 봇 지도·actor 2.5절·시험 목록 이름표 중 한 곳만 달라도 막는다', () => {
  const renamed = errorsOf(fakeDoc(), { actorDoc: ACTORS.replace('| BOT-WRK | 작업봇 |', '| BOT-WRK | 청소봇 |') });
  assert.ok(renamed.some((e) => e.startsWith('WRK: 봇 이름이 문서마다 다르다') && e.includes('"청소봇"')));
  const domains = { ...DOMAINS, STA: '상태' };
  assert.ok(errorsOf(fakeDoc(), { domains }).some((e) => e.startsWith('STA: 봇 이름이 문서마다 다르다')));
  const missing = errorsOf(fakeDoc(), { traceDoc: TRACE.replace('### 4.5 RPT 레포트봇', '### 4.5 RPT') });
  assert.ok(missing.some((e) => e === 'RPT: 봇 지도 4절 제목에 봇 이름이 없다'));
});

test('키는 그 봇의 하위 기능이어야 하고, 봇 지도에 있어야 하고, 봇 이름은 지도의 이름 그대로다', () => {
  const otherBot = errorsOf(fakeDoc([...ROWS.slice(0, 5), row('06', '작업봇', '`STA.1`', 1, 30, [1, 1, 0])]));
  assert.ok(otherBot.some((e) => e.startsWith('FM-06: STA.1는 작업봇(WRK)의 하위 기능이 아니다')));
  const unknownKey = errorsOf(fakeDoc([...ROWS.slice(0, 5), row('06', '작업봇', '`WRK.9`', 1, 30, [1, 1, 0])]));
  assert.ok(unknownKey.includes('FM-06: WRK.9는 봇 지도 4절에 없는 하위 기능이다'));
  const baseKey = errorsOf(fakeDoc([...ROWS.slice(0, 5), row('06', '작업봇', '`REC.1`', 1, 30, [1, 1, 0])]));
  assert.ok(baseKey.some((e) => e.startsWith('FM-06: REC.1는 작업봇(WRK)의 하위 기능이 아니다')), '공통 기반은 봇이 아니다');
  const unknownBot = errorsOf(fakeDoc([...ROWS.slice(0, 5), row('06', '청소봇', '`WRK.1`', 1, 30, [1, 1, 0])]));
  assert.ok(unknownBot.some((e) => e.startsWith('FM-06: "청소봇"은 봇 이름이 아니다')));
  const noKey = errorsOf(fakeDoc([...ROWS.slice(0, 5), row('06', '작업봇', '—', 1, 30, [1, 1, 0])]));
  assert.ok(noKey.some((e) => e.startsWith('FM-06: 작업봇의 어느 하위 기능인지')));
});

test('등급은 0~3 정수이고 실물 ≤ 운영 ≤ 코드 — 맡는 봇이 없으면 키는 — 이고 등급은 모두 0', () => {
  const order = errorsOf(fakeDoc([row('01', '일정봇', '`SCH.1`', 1, 10, [2, 1, 2]), ...ROWS.slice(1)]));
  assert.ok(order.includes('FM-01: 등급은 실물 ≤ 운영 ≤ 코드여야 한다(지금 2·1·2)'));
  const range = errorsOf(fakeDoc([row('01', '일정봇', '`SCH.1`', 1, 10, [4, 1, 0]), ...ROWS.slice(1)]));
  assert.ok(range.some((e) => e.startsWith('FM-01: 코드(저장소) 등급은 0~3 정수')));
  const noBotGrade = errorsOf(fakeDoc([...ROWS.slice(0, 5), row('06', '없음', '—', 1, 10, [1, 0, 0])]));
  assert.ok(noBotGrade.includes('FM-06: 맡는 봇이 없는 일의 등급은 모두 0이다'));
  const noBotKey = errorsOf(fakeDoc([...ROWS.slice(0, 5), row('06', '없음', '`SCH.1`', 1, 10, [0, 0, 0])]));
  assert.ok(noBotKey.includes('FM-06: 맡는 봇이 없으면 키 칸은 — 이다'));
});

test('횟수·분·근거·ID·칸 모양이 틀리거나 봇 하나가 일이 없으면 계산하지 않고 알려 준다', () => {
  const bad = errorsOf(fakeDoc([row('01', '일정봇', '`SCH.1`', 0, 'x', [3, 3, 3], '—'), ...ROWS.slice(1)]));
  assert.ok(bad.includes('FM-01: 한 달 횟수는 0보다 큰 수여야 한다'));
  assert.ok(bad.includes('FM-01: 한 번 걸리는 분은 0보다 큰 수여야 한다'));
  assert.ok(bad.some((e) => e.startsWith('FM-01: 근거 칸이 비었다')));
  assert.ok(errorsOf(fakeDoc([...ROWS, ROWS[0]])).includes('FM-01: ID가 두 번 나온다'));
  assert.ok(errorsOf(fakeDoc([...ROWS, '| `FM-07` | 일 | 일정봇 | `SCH.1` | 1 | 1 | 0 | 0 | 0 | 근거 |'])).some((e) => e.startsWith('일 표의 ID 칸은')));
  assert.ok(errorsOf(fakeDoc([...ROWS, '| <a id="fm-07"></a>`FM-07` | 일 | 일정봇 | `SCH.1` | 1 | 1 | 0 | 0 |'])).some((e) => e.startsWith('FM-07: 칸이 10개가 아니다')));
  const noReport = errorsOf(fakeDoc(ROWS.filter((r) => !r.includes('레포트봇'))));
  assert.ok(noReport.includes('RPT 레포트봇: 맡은 일이 일 표에 하나도 없다'));
  const noMarker = build(fakeDoc().replace(END, ''));
  assert.ok(noMarker.errors.some((e) => e.startsWith('결과 자리 표시가 없다')));
  assert.equal(noMarker.doc, undefined, '오류가 있으면 결과를 쓰지 않는다');
});
