// s185 — 유스케이스 그림은 actor_ui_scenarios.md "핵심 유스케이스" 표에서 만든 값이고, 표는 같은 문서의 액터 목록·시나리오·시험 근거와 맞는다.
// 시나리오: 누가 시나리오 절(SCN-xx)을 고치거나 액터 이름을 바꾸거나 표에 줄을 더한다 → 그림을 다시 그리지 않으면 이 시험이 실패하고
// "npm run usecase"를 알려 준다. 표가 없는 액터 이름·없는 시나리오·시험 근거가 없는 시나리오를 가리키면 그림을 그리기 전에 막는다.
// (그림만 고치는 길은 없다 — 그림은 표에서만 만든다.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BEGIN, END, DOC_PATH, UML_PATH, buildModel, buildOutputs, checkOutputs, renderMermaid, renderPlantUml, views,
} from '../../scripts/lib/usecaseDiagram.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');

test('지금 문서의 유스케이스 그림·.uml 은 표와 같다 — 다르면 npm run usecase', () => {
  const doc = read(DOC_PATH);
  const { errors, stale } = checkOutputs(doc, read(UML_PATH));
  assert.deepEqual(errors, []);
  assert.deepEqual(stale, []);
  const { model } = buildOutputs(doc);
  assert.ok(model.useCases.length >= 10, `표에서 찾은 유스케이스가 ${model.useCases.length}개뿐 — 표 모양이 바뀌었는지 확인`);
  // 사람 액터 다섯(ADMIN·OPERATOR·host·청소 담당자·게스트)과 시나리오 일곱이 모두 그림에 있다
  assert.deepEqual(model.actors.filter((a) => a.kind === 'person').map((a) => a.id), ['AC-01', 'AC-02', 'AC-03', 'AC-04', 'AC-05']);
  // 가상 현장관리자의 봇 다섯도 모두 그림에 있다 — 사람 없이 일어나는 일의 주 액터(2.5절)
  assert.deepEqual(model.actors.filter((a) => a.kind === 'bot').map((a) => a.id).sort(), ['BOT-DEV', 'BOT-RPT', 'BOT-SCH', 'BOT-STA', 'BOT-WRK']);
  // Pi watcher·Vercel cron 은 봇이 도는 곳·시계라 유스케이스 액터로 쓰지 않는다
  assert.deepEqual(model.actors.filter((a) => ['AC-S04', 'AC-S05'].includes(a.id)), []);
  const scenarios = new Set(model.useCases.flatMap((uc) => uc.scenarios.map((s) => s.id)));
  assert.equal(scenarios.size, 7);
});

// ── 작은 가짜 문서 ────────────────────────────────────────────────────

const ROW = {
  login: '| <a id="ucd-01"></a>`UCD-01` | 로그인한다 | 운영 웹 | ADMIN | — | — | [SCN-01](#admin-scenarios) |',
  manage: '| <a id="ucd-02"></a>`UCD-02` | 계정을 관리한다 | 운영 웹 | ADMIN | Slack | 포함 UCD-01 | [SCN-01](#admin-scenarios) |',
  sync: '| <a id="ucd-03"></a>`UCD-03` | 예약을 가져온다 | 자동 실행 | Vercel cron | Airbnb iCal | — | [SCN-02](#guest-scenarios) |',
  handOver: '| <a id="ucd-04"></a>`UCD-04` | 운영자에게 넘긴다 | 자동 실행 | — | Slack | 확장 UCD-03 | [SCN-02](#guest-scenarios) |',
  guest: '| <a id="ucd-05"></a>`UCD-05` | 입실을 확인한다 | 자동 실행 | Vercel cron | 게스트 | 포함 UCD-02 | [SCN-02](#guest-scenarios) |',
};

function fakeDoc({ rows = Object.values(ROW), scenarioTests, extraScenario = '', catalogExtra = '' } = {}) {
  return `# 가짜
<a id="actor-catalog"></a>

| ID | 액터 | 목표 |
| --- | --- | --- |
| AC-01 | ADMIN | 관리 |
| AC-05 | 게스트 | 체류 |
${catalogExtra}
<a id="system-actors"></a>

| ID | 시스템 액터 | 주는 것 |
| --- | --- | --- |
| AC-S01 | Airbnb iCal | 예약 |
| AC-S05 | Vercel cron | 시각 |
| AC-S07 | Slack | 알림 |
| AC-S08 | Postgres | 원장 |

<a id="permission-matrix"></a>

## 6. 시나리오

<a id="use-cases"></a>

| ID | 유스케이스 | 어디서 | 주 액터 | 보조 액터 | 관계 | 시나리오 |
| --- | --- | --- | --- | --- | --- | --- |
${rows.join('\n')}

${BEGIN}
${END}

<a id="admin-scenarios"></a>

### SCN-01 · 관리자가 관리한다

내용

<a id="guest-scenarios"></a>

### SCN-02 · 게스트가 묵는다

내용
${extraScenario}
<a id="scenario-tests"></a>

### 시나리오의 시험 근거

| 시나리오 | 대표 시험 |
| --- | --- |
${scenarioTests ?? '| [SCN-01](#admin-scenarios) | [TC-A-ONE](tests/a.test.js) |\n| [SCN-02](#guest-scenarios) | [TC-B-TWO](tests/b.test.js) · [TC-B-THREE](tests/c.test.js) |'}

---

## 7. 다음
`;
}

const errorsOf = (doc) => buildModel(doc).errors;

test('표 한 줄 = 유스케이스 하나 — 액터는 목록의 ID로, 관계·시나리오는 그대로 읽는다', () => {
  const model = buildModel(fakeDoc());
  assert.deepEqual(model.errors, []);
  const manage = model.useCases.find((uc) => uc.id === 'UCD-02');
  assert.deepEqual(manage.primary, ['AC-01']);
  assert.deepEqual(manage.secondary, ['AC-S07']);
  assert.deepEqual(manage.relations, [{ kind: 'include', target: 'UCD-01' }]);
  assert.equal(manage.area, '운영 웹');
  // 그림에는 쓰인 액터만 — 목록에 있어도 어느 줄에도 없는 Postgres 는 빠진다
  assert.deepEqual(model.actors.map((a) => a.id), ['AC-01', 'AC-05', 'AC-S01', 'AC-S05', 'AC-S07']);
});

test('"어디서"마다 한 장 — 시작하는 액터는 왼쪽(액터 → 유스케이스), 함께 쓰이기만 하는 액터는 오른쪽', () => {
  const model = buildModel(fakeDoc());
  const [web, auto] = views(model);
  assert.equal(web.area, '운영 웹');
  assert.deepEqual(web.useCases.map((uc) => uc.id), ['UCD-01', 'UCD-02']);
  assert.deepEqual(web.links, [
    { from: 'AC-01', to: 'UCD-01', kind: 'start' },
    { from: 'AC-01', to: 'UCD-02', kind: 'start' },
    { from: 'UCD-02', to: 'AC-S07', kind: 'use' },
  ]);
  assert.equal(auto.area, '자동 실행');
  assert.deepEqual(auto.actors.map((a) => a.id), ['AC-S05', 'AC-05', 'AC-S01', 'AC-S07']);
  // 다른 장의 유스케이스와 이어지는 관계는 양쪽 장 모두에 참조 상자로 — 나가는 쪽(자동 실행)과 들어오는 쪽(운영 웹)
  assert.deepEqual(auto.refs.map((uc) => uc.id), ['UCD-02']);
  assert.deepEqual(web.refs.map((uc) => uc.id), ['UCD-05']);
  assert.deepEqual(web.relations, [
    { from: 'UCD-02', to: 'UCD-01', kind: 'include' },
    { from: 'UCD-05', to: 'UCD-02', kind: 'include' },
  ]);
  // 시작하는 액터가 없는 유스케이스(확장으로만 일어남)와 들어오는 참조 상자는 왼쪽 액터마다 보이지 않는 선으로 민다
  assert.deepEqual(auto.floating, [{ from: 'AC-S05', to: 'UCD-04' }]);
  assert.deepEqual(web.floating, [{ from: 'AC-01', to: 'UCD-05' }]);
});

test('Mermaid·PlantUML 에 화살표(시작)·선(함께 쓰임)·«include»·«extend»·참조 상자가 모두 그려진다', () => {
  const model = buildModel(fakeDoc());
  const mermaid = renderMermaid(model);
  assert.equal(mermaid.match(/```mermaid/g).length, 2);
  assert.match(mermaid, /\*\*PROPOS · 운영 웹\*\* — UCD-01 · UCD-02/);
  assert.match(mermaid, /^ {2}AC01 --> UCD01$/m);
  assert.match(mermaid, /^ {2}UCD02 --- ACS07$/m);
  assert.match(mermaid, /^ {2}UCD02 -\. «include» \.-> UCD01$/m);
  assert.match(mermaid, /^ {2}UCD04 -\. «extend» \.-> UCD03$/m);
  assert.match(mermaid, /^ {2}UCD02\(\["계정을 관리한다<br\/>UCD-02 · 운영 웹 그림"\]\):::ref$/m);
  assert.match(mermaid, /^ {2}UCD05\(\["입실을 확인한다<br\/>UCD-05 · 자동 실행 그림"\]\):::ref$/m);
  assert.equal(mermaid.match(/UCD05 -\. «include» \.-> UCD02/g).length, 2, '두 장 모두에 같은 관계가 그려진다');
  assert.match(mermaid, /^ {2}ACS05 ~~~ UCD04$/m);
  assert.match(mermaid, /👤 ADMIN<br\/>AC-01/);
  const uml = renderPlantUml(model);
  assert.equal(uml.match(/^@startuml$/gm).length, 2);
  assert.equal(uml.match(/^@enduml$/gm).length, 2);
  assert.match(uml, /^actor "Vercel cron\\nAC-S05" as ACS05 <<시스템>>$/m);
  assert.match(uml, /^UCD02 \.\.> UCD01 : <<include>>$/m);
  assert.match(uml, /^UCD04 \.\.> UCD03 : <<extend>>$/m);
  assert.match(uml, /^ {2}usecase "계정을 관리한다\\nUCD-02 · 운영 웹 그림" as UCD02 #f1f5f9;line:94a3b8;line\.dashed$/m);
});

test('긴 이름은 가운데 띄어쓰기에서 한 번, 괄호 앞에서 한 번 줄을 바꾼다', () => {
  const rows = [
    '| <a id="ucd-01"></a>`UCD-01` | 예약을 가져와 Pi에 일정을 보낸다 | 운영 웹 | ADMIN | — | — | [SCN-01](#admin-scenarios) |',
    '| <a id="ucd-02"></a>`UCD-02` | 요청을 수락한다 (예약 화면을 연다) | 운영 웹 | ADMIN | — | — | [SCN-01](#admin-scenarios) |',
    '| <a id="ucd-03"></a>`UCD-03` | 입실을 본다 | 운영 웹 | 게스트 | — | — | [SCN-02](#guest-scenarios) |',
  ];
  const mermaid = renderMermaid(buildModel(fakeDoc({ rows })));
  assert.match(mermaid, /\(\["예약을 가져와 Pi에<br\/>일정을 보낸다<br\/>UCD-01 · SCN-01"\]\)/);
  assert.match(mermaid, /\(\["요청을 수락한다<br\/>\(예약 화면을 연다\)<br\/>UCD-02 · SCN-01"\]\)/);
});

test('그림을 안 다시 그리면 stale — 다시 그리면 같아지고, 그림 자리 밖의 글은 그대로다', () => {
  const doc = fakeDoc();
  const first = buildOutputs(doc);
  assert.deepEqual(checkOutputs(doc, ''), { errors: [], stale: [DOC_PATH, UML_PATH] });
  assert.deepEqual(checkOutputs(first.doc, first.uml), { errors: [], stale: [] });
  assert.equal(first.doc.slice(0, first.doc.indexOf(BEGIN)), doc.slice(0, doc.indexOf(BEGIN)));
  assert.equal(first.doc.slice(first.doc.indexOf(END)), doc.slice(doc.indexOf(END)));
  // 표에서 이름 하나를 바꾸고 그림은 그대로 두면 둘 다 stale
  const renamed = first.doc.replace('| 로그인한다 |', '| 로그인한다(이메일) |');
  assert.deepEqual(checkOutputs(renamed, first.uml).stale, [DOC_PATH, UML_PATH]);
});

test('액터 목록에 없는 이름·사람 액터 빠짐·주/보조 겹침은 그리기 전에 막는다', () => {
  const unknown = fakeDoc({ rows: [ROW.login.replace('| ADMIN |', '| 관리자 |'), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(unknown).some((e) => e.includes('"관리자"은 2.3~2.5절 액터 목록에 없는 이름')));
  assert.ok(errorsOf(unknown).some((e) => e.startsWith('AC-01 ADMIN: 사람 액터인데')));
  const noGuest = fakeDoc({ rows: [ROW.login, ROW.manage, ROW.sync, ROW.handOver] });
  assert.ok(errorsOf(noGuest).some((e) => e.startsWith('AC-05 게스트: 사람 액터인데')));
  const both = fakeDoc({ rows: [ROW.login.replace('| ADMIN | — |', '| ADMIN | ADMIN |'), ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(both).some((e) => e.includes('UCD-01: ADMIN이 주 액터와 보조 액터에 함께')));
  // 새 사람 액터를 목록에 더하면 어느 유스케이스에든 넣어야 한다
  assert.ok(errorsOf(fakeDoc({ catalogExtra: '| AC-06 | 정산 담당자 | 정산 |' })).some((e) => e.startsWith('AC-06 정산 담당자: 사람 액터인데')));
});

test('봇(가상 현장관리자) — BOT-<봇 키>로 읽고, 어느 유스케이스에도 없으면 막고, 🤖·«가상 현장관리자»로 그린다', () => {
  const botRow = '| BOT-WRK | 작업봇 | 청소 담당자를 구한다 |';
  assert.ok(errorsOf(fakeDoc({ catalogExtra: botRow })).some((e) => e.startsWith('BOT-WRK 작업봇: 봇 액터인데')));
  const rows = [ROW.login, ROW.manage, ROW.sync.replace('| Vercel cron |', '| 작업봇 |'), ROW.handOver, ROW.guest];
  const model = buildModel(fakeDoc({ catalogExtra: botRow, rows }));
  assert.deepEqual(model.errors, []);
  assert.equal(model.actors.find((a) => a.id === 'BOT-WRK').kind, 'bot');
  assert.match(renderMermaid(model), /^ {2}BOTWRK\["🤖 작업봇<br\/>가상 현장관리자<br\/>BOT-WRK"\]:::bot$/m);
  assert.match(renderMermaid(model), /^ {2}BOTWRK --> UCD03$/m);
  assert.match(renderPlantUml(model), /^actor "작업봇\\nBOT-WRK" as BOTWRK <<가상 현장관리자>>$/m);
  // 봇 키(SCH·DEV·STA·WRK·RPT)가 아닌 글자는 봇 ID가 아니다 — 새 봇은 봇 지도에 키부터 정한다
  assert.ok(errorsOf(fakeDoc({ catalogExtra: '| BOT-CLN | 청소봇 | 청소 |' })).some((e) => e.startsWith('액터 목록 줄이')));
  // 봇은 BOT- 로만 쓴다 — 사람·시스템 번호(AC-)와 섞이지 않게
  assert.ok(errorsOf(fakeDoc({ catalogExtra: '| AC-WRK | 작업봇 | 청소 |' })).some((e) => e.startsWith('액터 목록 줄이')));
});

test('시나리오 링크는 그 시나리오 절을 가리키고, 모든 시나리오가 표에 있고, 시험 근거가 있다', () => {
  const wrongAnchor = fakeDoc({ rows: [ROW.login.replace('[SCN-01](#admin-scenarios)', '[SCN-01](#guest-scenarios)'), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(wrongAnchor).some((e) => e === 'UCD-01: SCN-01 링크가 #guest-scenarios을 가리킨다 — 그 시나리오 절은 #admin-scenarios'));
  const missing = fakeDoc({ rows: [ROW.login.replace('[SCN-01]', '[SCN-09]'), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(missing).includes('UCD-01: SCN-09라는 시나리오 절이 없다'));
  const uncovered = fakeDoc({ extraScenario: '\n<a id="ops-scenarios"></a>\n\n### SCN-03 · 새 시나리오\n' });
  assert.ok(errorsOf(uncovered).includes('SCN-03: 어느 유스케이스에도 연결되지 않았다'));
  const noAnchor = fakeDoc({ extraScenario: '\n### SCN-03 · 앵커 없는 시나리오\n' });
  assert.ok(errorsOf(noAnchor).some((e) => e.startsWith('SCN-03: 제목 바로 위에 <a id')));
  const noTests = fakeDoc({ scenarioTests: '| [SCN-01](#admin-scenarios) | [TC-A-ONE](tests/a.test.js) |\n| [SCN-02](#guest-scenarios) | 아직 없음 |' });
  assert.ok(errorsOf(noTests).some((e) => e.includes('SCN-02의 시험 근거가')));
  const testTableAnchor = fakeDoc({ scenarioTests: '| [SCN-01](#guest-scenarios) | [TC-A-ONE](tests/a.test.js) |\n| [SCN-02](#guest-scenarios) | [TC-B-TWO](tests/b.test.js) |' });
  assert.ok(errorsOf(testTableAnchor).some((e) => e.startsWith('시험 근거 표의 SCN-01 링크가 #guest-scenarios')));
  const junk = fakeDoc({ rows: [ROW.login.replace('[SCN-01](#admin-scenarios) |', '[SCN-01](#admin-scenarios) · SCN-02 |'), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(junk).some((e) => e.includes('시나리오 칸에는 [SCN-NN](#앵커) 링크만')));
});

test('관계는 있는 유스케이스만 가리키고, 주 액터도 관계도 없는 외톨이·ID 겹침·칸 모양 오류를 막는다', () => {
  const self = fakeDoc({ rows: [ROW.login.replace('| — | — | [SCN', '| — | 포함 UCD-01 | [SCN'), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(self).includes('UCD-01: 자기 자신을 포함한다'));
  const dangling = fakeDoc({ rows: [ROW.login, ROW.sync, ROW.guest.replace('포함 UCD-02', '확장 UCD-09')] });
  assert.ok(errorsOf(dangling).includes('UCD-05: 관계 대상 UCD-09가 표에 없다'));
  const badRelation = fakeDoc({ rows: [ROW.login, ROW.sync, ROW.guest.replace('포함 UCD-02', '쓴다 UCD-01')] });
  assert.ok(errorsOf(badRelation).some((e) => e.startsWith('UCD-05: 관계 칸은')));
  const orphan = fakeDoc({ rows: [ROW.login, ROW.sync, ROW.guest.replace('포함 UCD-02', '—'), ROW.handOver.replace('확장 UCD-03', '—')] });
  assert.ok(errorsOf(orphan).some((e) => e.startsWith('UCD-04: 주 액터도 관계도 없다')));
  const dup = fakeDoc({ rows: [ROW.login, ROW.login, ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(dup).includes('UCD-01: ID가 두 번 나온다'));
  const mismatch = fakeDoc({ rows: [ROW.login.replace('<a id="ucd-01">', '<a id="ucd-07">'), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(mismatch).some((e) => e.startsWith('ID 칸은')));
  const sixCells = fakeDoc({ rows: [ROW.login.replace('| 운영 웹 ', ''), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(sixCells).some((e) => e.startsWith('유스케이스 표의 칸 수가 7이 아니다')));
  const noArea = fakeDoc({ rows: [ROW.login.replace('| 운영 웹 |', '| — |'), ROW.sync, ROW.guest.replace('포함 UCD-02', '—')] });
  assert.ok(errorsOf(noArea).some((e) => e.startsWith('UCD-01: "어디서" 칸이 비었거나')));
});

test('모양이 틀린 줄·제목은 조용히 빠지지 않고 오류로 남는다 (리뷰에서 찾음: ID 칸이 틀린 새 줄이 그림에서 그냥 빠졌다)', () => {
  const badId = fakeDoc({ rows: [...Object.values(ROW), '| `UCD-06` | 새 일 | 운영 웹 | ADMIN | — | — | [SCN-01](#admin-scenarios) |'] });
  assert.ok(errorsOf(badId).some((e) => e.startsWith('ID 칸은') && e.includes('`UCD-06`')));
  const badHeading = fakeDoc({ extraScenario: '\n<a id="ops-scenarios"></a>\n\n### SCN-03 – 가운뎃점 없는 제목\n' });
  assert.ok(errorsOf(badHeading).some((e) => e.startsWith('시나리오 제목은 "### SCN-NN · 제목" 모양')));
  const twice = fakeDoc({ extraScenario: '\n<a id="again-scenarios"></a>\n\n### SCN-02 · 같은 번호\n' });
  assert.ok(errorsOf(twice).includes('SCN-02: 시나리오 제목이 두 번 나온다'));
  const ghostTest = fakeDoc({ scenarioTests: '| [SCN-01](#admin-scenarios) | [TC-A-ONE](tests/a.test.js) |\n| [SCN-02](#guest-scenarios) | [TC-B-TWO](tests/b.test.js) |\n| [SCN-09](#x) | [TC-C](tests/c.test.js) |' });
  assert.ok(errorsOf(ghostTest).includes('시험 근거 표의 SCN-09라는 시나리오 절이 없다'));
  const badTestRow = fakeDoc({ scenarioTests: '| [SCN-01](#admin-scenarios) | [TC-A-ONE](tests/a.test.js) |\n| [SCN-02](#guest-scenarios) | [TC-B-TWO](tests/b.test.js) |\n| SCN-03 | 링크 없음 |' });
  assert.ok(errorsOf(badTestRow).some((e) => e.startsWith('시험 근거 표 줄이')));
  const badActorRow = fakeDoc({ catalogExtra: '| AC-6 | 번호가 한 자리 | 정산 |' });
  assert.ok(errorsOf(badActorRow).some((e) => e.startsWith('액터 목록 줄이')));
  const quoted = fakeDoc({ catalogExtra: '| AC-06 | 정산 "담당" | 정산 |' });
  assert.ok(errorsOf(quoted).includes('AC-06: 액터 이름에 " < > 는 쓰지 않는다(그림 글자가 깨진다)'));
});

test('포함·확장이 돌고 돌면 막는다', () => {
  const loop = fakeDoc({ rows: [ROW.login.replace('| — | — | [SCN', '| — | 포함 UCD-02 | [SCN'), ROW.manage, ROW.sync, ROW.handOver, ROW.guest] });
  assert.ok(errorsOf(loop).some((e) => e.includes('UCD-01 → UCD-02 → UCD-01') || e.includes('UCD-02 → UCD-01 → UCD-02')));
  assert.equal(errorsOf(loop).filter((e) => e.endsWith('포함·확장이 돌고 돈다')).length, 1, '같은 고리는 한 번만 알린다');
});

test('Windows 줄바꿈(CRLF)으로 받아도 같은 표로 읽고, 그림과 같으면 stale 이 아니다', () => {
  const { doc, uml } = buildOutputs(fakeDoc());
  const crlf = (t) => t.replaceAll('\n', '\r\n');
  assert.deepEqual(checkOutputs(crlf(doc), crlf(uml)), { errors: [], stale: [] });
});

test('오류가 있으면 그림을 만들지 않고, 그림 자리 표시가 없으면 알려 준다', () => {
  const broken = fakeDoc({ rows: [ROW.login.replace('| ADMIN |', '| 관리자 |'), ROW.sync, ROW.guest] });
  const out = buildOutputs(broken);
  assert.ok(out.errors.length > 0);
  assert.equal(out.doc, undefined);
  assert.equal(out.uml, undefined);
  assert.deepEqual(checkOutputs(broken, '').stale, []);
  const noMarkers = fakeDoc().replace(`${BEGIN}\n${END}\n`, '');
  assert.ok(errorsOf(noMarkers).some((e) => e.startsWith('그림 자리 표시가 없다')));
});
