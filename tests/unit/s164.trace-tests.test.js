// s164 — 매니저 지도(documentation_traceability.md)의 "닿는 시험" 칸은 계산한 값이고, 지금 문서가 계산과 같다(TCR-07).
// (이 파일의 예시 경로는 저장소에 없는 이름이다 — 실제 경로를 적으면 이 시험 자신이 그 코드에 "닿는" 것으로 계산된다.)
// 예전 칸은 sNN 번호로만 적혀 같은 번호의 두 파일이 섞였고(s13 의 청소 거절 링크 시험이 예약 가져오기 SCH.1 에 닿는 것으로 나옴),
// 다시 계산하는 도구가 없어 새 시험이 칸에 들어가지 않았다. 이제 칸에는 시험 목록 id 가 들어가고 도구가 다시 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { codeRefsOf, mentions, parseMapRows, rewriteDoc } from '../../scripts/lib/traceTests.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = file => readFileSync(path.join(ROOT, file), 'utf8');

test('지금 매니저 지도의 "닿는 시험"은 모두 계산과 같다 — 시험이 불러오는 코드가 바뀌면 npm run trace:tests', () => {
  const registry = parse(read('tests/tc-registry.yaml'));
  const { changed, rows } = rewriteDoc(read('documentation_traceability.md'), registry, read);
  assert.ok(rows.length >= 40, `지도에서 찾은 칸이 ${rows.length}개뿐 — 표 모양이 바뀌었는지 확인`);
  assert.deepEqual(changed.map(c => c.key), []);
  // 칸에는 시험 목록 id 만 — 예전 sNN 번호가 남아 있지 않다
  for (const row of rows) assert.doesNotMatch(row.current, /\bs\d+[if]?\b/, row.key);
});

const DOC = `# 지도
## 4. 매니저별 지도
| 키 | 하위 기능 | 하는 일 | 코드 | 근거 규칙 | 닿는 시험 |
| --- | --- | --- | --- | --- | --- |
| <a id="sch-1"></a>\`SCH.1\` | 예약 | 가져온다 | [a.js](server/a.js), [b](api/b/%5B...slug%5D.js#L10) | D-1 | s1 · s2 |
| <a id="wrk-1"></a>\`WRK.1\` | 앱 | 등록 | [app](phone-app/App.tsx) | D-2 | — |

\`STA.PI\`는 실행 장소다. [w.js](server/w.js) 한 프로세스. 닿는 시험: s9

## 7. 지도 밖
| 무엇 | 파일 | 닿는 시험 | 이유 |
| --- | --- | --- | --- |
| 화면 | \`src/widgets/\`, [t.js](src/utils/t.js) | s3 | 화면 |
| 기반 시험 | — | s4 | 격리 |

\`api/chores/*\`에 닿는 시험(여러 매니저): s5
## 8. 다음
| <a id="x"></a>\`X.1\` | 여긴 세지 않는다 | | | | s6 |
`;

const REGISTRY = [
  { id: 'TC-SCH-ONE', file: 'tests/unit/one.test.js', domain: 'SCH' },
  { id: 'TC-SCH-TWO', file: 'tests/handler/two.test.js', domain: 'SCH' },
  { id: 'TC-UI-SCREEN', file: 'tests/unit/screen.test.js', domain: 'UI' },
  { id: 'TC-TEST-GUARD', file: 'tests/handler/guard.test.js', domain: 'TEST' },
  { id: 'TC-WRK-VIA-HELPER', file: 'tests/handler/helper.test.js', domain: 'WRK' },
];
const SOURCES = {
  'tests/unit/one.test.js': "import { a } from '../../server/a.js';",
  'tests/handler/two.test.js': "const mod = await actualModule('api/b/[...slug].js'); const w = '../../server/w.js'; const c = 'api/chores/[...slug].js';",
  'tests/unit/screen.test.js': "import X from '../../src/widgets/v2/X.jsx'; import { t } from '../../src/utils/t.js';",
  'tests/handler/guard.test.js': "// 확장자가 다르거나 폴더 이름이 다른 경로만 적힌 시험 — 어느 코드에도 닿지 않는다\nconst p = 'server/a.jsx'; const q = 'my-server/a.js';",
  'tests/handler/helper.test.js': "import { install } from '../helpers/workerFixture.js';",
  'tests/helpers/workerFixture.js': "import App from '../../phone-app/App.tsx';",
};
const readFake = file => { if (!(file in SOURCES)) throw new Error(`no ${file}`); return SOURCES[file]; };

test('지도에서 4절 하위 기능 행, 7절 지도 밖 행, 표 밖 "닿는 시험:" 목록만 찾고, 코드 칸의 링크·백틱 경로를 대상으로 삼는다', () => {
  const rows = parseMapRows(DOC);
  assert.deepEqual(rows.map(r => r.key), ['SCH.1', 'WRK.1', 'STA.PI', '화면', '기반 시험', 'api/chores/*']);
  assert.deepEqual(rows[0].refs, ['server/a.js', 'api/b/[...slug].js']); // 주소 인코딩·줄 번호를 풀어낸다
  assert.deepEqual(rows[3].refs, ['src/utils/t.js', 'src/widgets/']);
  assert.deepEqual(rows.find(r => r.key === 'api/chores/*').refs, ['api/chores/']);
  assert.throws(() => parseMapRows('## 4. 지도\n| <a id="a"></a>`A.1` | 칸이 | 모자라다 |'), /칸 수가 6이 아니다/);
  // 칸 안의 \| 는 칸을 나누지 않는다
  assert.equal(parseMapRows('## 4. 지도\n| <a id="a"></a>`A.1` | 이름 | a \\| b | [x](server/x.js) | D-1 | — |')[0].refs[0], 'server/x.js');
});

test('경로 가리킴은 이름 경계를 지킨다 — 다른 확장자·다른 폴더 이름·웹 주소는 같은 파일이 아니다', () => {
  assert.equal(mentions("from '../../server/a.js'", 'server/a.js'), true);
  assert.equal(mentions("readSource('server/a.js')", 'server/a.js'), true);
  assert.equal(mentions('server/a.js 의 규칙', 'server/a.js'), true);
  // 웹 주소 안의 같은 글자는 코드를 가리킨 것이 아니다
  assert.equal(mentions('fetch(`${BASE}/api/chores/jobs`)', 'api/chores/'), false);
  assert.equal(mentions("fetch('/api/chores/jobs')", 'api/chores/'), false);
  assert.equal(mentions("'phone-app/src/widgets/x.js'", 'src/widgets/'), false);
  assert.equal(mentions("'server/a.jsx'", 'server/a.js'), false);
  assert.equal(mentions("'my-server/a.js'", 'server/a.js'), false);
  assert.equal(mentions("'../../src/widgets/v2/X.jsx'", 'src/widgets/'), true);
  assert.deepEqual(codeRefsOf('[x](https://example.com) · [d](docs/a.md) · `nofolder` · `on/off` · `src/gadgets/`'), ['src/gadgets/']);
  assert.deepEqual(codeRefsOf('[bad](src/a%zz.js)'), ['src/a%zz.js']); // 잘못된 % 도 죽지 않는다
});

test('칸을 계산해 다시 쓴다 — 시험 파일이 직접 가리킨 것만, 기반 시험 행은 TEST 시험, 표 밖 목록도', () => {
  const { doc, changed } = rewriteDoc(DOC, REGISTRY, readFake);
  const byKey = Object.fromEntries(changed.map(c => [c.key, c.after]));
  assert.equal(byKey['SCH.1'], 'TC-SCH-ONE · TC-SCH-TWO');
  assert.equal(byKey['STA.PI'], 'TC-SCH-TWO');
  assert.equal(byKey['화면'], 'TC-UI-SCREEN');
  assert.equal(byKey['기반 시험'], 'TC-TEST-GUARD');
  assert.equal(byKey['api/chores/*'], 'TC-SCH-TWO');
  // 도우미를 거쳐서만 닿는 시험은 세지 않는다 → WRK.1 은 여전히 비어 있어 바뀌지 않는다
  assert.equal('WRK.1' in byKey, false);
  // 다른 절의 설명 문장과 대상 경로가 없는 문장은 목록으로 보지 않는다 — 다시 써도 문장이 지워지지 않는다
  const prose = `## 1. 읽는 법\n- 예: 표 밖 목록은 \`닿는 시험: TC-A\` 처럼 쓴다. 뒷 문장\n- [w.js](server/w.js) 처럼 경로가 있어도 1절 설명의 닿는 시험: 은 목록이 아니다\n## 5. 진입점\n경로 없는 문장의 닿는 시험: 설명이 이어진다\n`;
  assert.deepEqual(parseMapRows(prose), []);
  assert.equal(rewriteDoc(prose, REGISTRY, readFake).doc, prose);
  // 8절 표는 건드리지 않는다
  assert.match(doc, /여긴 세지 않는다 \| \| \| \| s6 \|/);
  assert.match(doc, /\| <a id="sch-1"><\/a>`SCH\.1` \| 예약 \| 가져온다 \| \[a\.js\]\(server\/a\.js\), \[b\]\(api\/b\/%5B\.\.\.slug%5D\.js#L10\) \| D-1 \| TC-SCH-ONE · TC-SCH-TWO \|/);
  assert.match(doc, /닿는 시험: TC-SCH-TWO\n/);
  // 다시 계산하면 바뀌는 것이 없다
  assert.deepEqual(rewriteDoc(doc, REGISTRY, readFake).changed, []);
});
