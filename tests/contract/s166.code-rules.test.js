// s166 — CLAUDE.md 코드 규칙을 저장소 전체에서 지킨다(TCR-05).
//   · 다크 테마 색 재사용 금지(#02080d #030f18 #0a1f2e #00d4ff #00ff88, D-005)
//   · innerHTML 금지 → React 텍스트 렌더링 또는 textContent(escapeHtml 같은 함수는 없다). 같은 일을 하는 outerHTML·insertAdjacentHTML·
//     React 의 dangerouslySetInnerHTML 도 막는다(지금 쓰는 곳 없음)
//   · 브라우저 alert() / confirm() 금지 → Toast.show() 또는 확인 팝업
// 예전에는 화면 파일 7곳이 "이 파일엔 다크 색이 없다"를 각자 검사해, 검사가 없는 새 파일은 규칙을 어겨도 통과했다.
// 이 시험은 앱 코드 전체(src·api·server·worker-app·public·index.html)를 본다. 주석은 보지 않는다(규칙을 설명하는 글은 괜찮다).
// 그 파일 안에서 직접 만든 confirm(확인 팝업 훅 등)과 worker-app 의 Alert.alert(휴대폰 앱 기본 알림창)는 브라우저 것이 아니라 괜찮다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';

const traverse = traverseModule.default ?? traverseModule;
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DIRS = ['src', 'api', 'server', 'worker-app', 'public'];
const SKIP = new Set(['node_modules', 'dist', 'build', '.expo']);
const DARK = ['#02080d', '#030f18', '#0a1f2e', '#00d4ff', '#00ff88'];
const HTML_SINKS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML']);
const DIALOGS = new Set(['alert', 'confirm']);
const BROWSER_GLOBALS = new Set(['window', 'globalThis', 'self']);
const CODE = /\.(js|jsx|mjs|cjs|ts|tsx)$/;

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(name => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(js|jsx|mjs|cjs|ts|tsx|css|html|svg|json)$/.test(name) ? [path] : [];
  });
}
const ALL = [...DIRS.flatMap(d => files(join(ROOT, d))), join(ROOT, 'index.html')].filter(existsSync);
const rel = path => relative(ROOT, path);

// 멤버 이름: el.innerHTML · el['innerHTML'] · el[`innerHTML`] 모두
const memberName = node => !node.computed ? node.property.name
  : node.property.type === 'StringLiteral' ? node.property.value
  : node.property.type === 'TemplateLiteral' && node.property.expressions.length === 0 ? node.property.quasis[0].value.cooked : null;

// 파일 하나에서 규칙 위반을 찾는다 — 코드 파일은 구문 트리로(주석 제외), 그 밖의 파일은 주석을 뺀 글자로
function violations(path, text) {
  const found = [];
  const darkIn = (s, where) => { for (const c of DARK) if (s.toLowerCase().includes(c)) found.push(`${where}: 다크 색 ${c}`); };
  if (!CODE.test(path)) {
    const body = text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '');
    darkIn(body, path);
    if (path.endsWith('.html')) {
      // 페이지 안의 스크립트는 코드와 같이 본다
      for (const m of body.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
        found.push(...violations(`${path}.inline.js`, m[1]).map(v => v.replace(/\.inline\.js:\d+/, '')).filter(v => !v.includes('다크 색')));
      }
    }
    return found;
  }
  const ast = parse(text, { sourceType: 'unambiguous', plugins: ['jsx', ...(/\.tsx?$/.test(path) ? ['typescript'] : [])], errorRecovery: true });
  const at = node => `${path}:${node.loc?.start.line}`;
  traverse(ast, {
    StringLiteral(p) { darkIn(p.node.value, at(p.node)); },
    JSXText(p) { darkIn(p.node.value, at(p.node)); },
    TemplateElement(p) { darkIn(p.node.value.raw, at(p.node)); },
    'MemberExpression|OptionalMemberExpression'(p) {
      const name = memberName(p.node);
      if (HTML_SINKS.has(name)) found.push(`${at(p.node)}: ${name}`);
    },
    JSXAttribute(p) { if (p.node.name.name === 'dangerouslySetInnerHTML') found.push(`${at(p.node)}: dangerouslySetInnerHTML`); },
    ObjectProperty(p) {
      const k = p.node.key;
      if (!p.node.computed && (k.name ?? k.value) === 'dangerouslySetInnerHTML') found.push(`${at(p.node)}: dangerouslySetInnerHTML`);
    },
    'CallExpression|OptionalCallExpression'(p) {
      const c = p.node.callee;
      let name = null;
      // 맨 이름 alert(…) — 그 파일 안에서 같은 이름을 만들었으면(훅·import·매개변수) 브라우저 것이 아니다
      if (c.type === 'Identifier' && DIALOGS.has(c.name) && !p.scope.hasBinding(c.name)) name = c.name;
      if ((c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') && c.object.type === 'Identifier' &&
        BROWSER_GLOBALS.has(c.object.name) && DIALOGS.has(memberName(c))) name = memberName(c);
      if (name) found.push(`${at(p.node)}: ${name}()`);
    },
  });
  return found;
}

test('검사 대상에 화면·서버 코드가 실제로 들어 있다', () => {
  const names = ALL.map(rel);
  // 특정 업무 파일 이름을 적지 않는다 — 매니저 지도의 "닿는 시험" 계산이 이 시험을 그 업무 시험으로 셀 수 있다
  for (const dir of ['src', 'api', 'server', 'worker-app', 'public']) assert.ok(names.filter(n => n.startsWith(`${dir}/`)).length >= 5, `${dir} 폴더의 파일이 검사 대상에 거의 없다`);
  for (const expected of ['src/styles/main.css', 'index.html']) assert.ok(names.includes(expected), `${expected} 가 검사 대상에 없다`);
  const screens = names.filter(n => n.startsWith('src/components/') && n.endsWith('.jsx')).length;
  assert.ok(screens >= 50, `화면 파일(src/components/*.jsx) ${screens}개만 검사 — 빠진 폴더가 있다`);
  assert.ok(names.some(n => n.endsWith('.svg')), '그림 파일(.svg)이 검사 대상에 없다');
});

test('앱 코드 어디에도 다크 색·innerHTML 류·브라우저 alert/confirm 이 없다 (CLAUDE.md 코드 규칙)', () => {
  const found = ALL.flatMap(path => violations(rel(path), readFileSync(path, 'utf8')));
  assert.deepEqual(found, []);
});

test('규칙 검사는 위반을 찾는다', () => {
  assert.deepEqual(violations('a.jsx', `const s = { color: '#00D4FF' }; el.innerHTML = x; alert('hi'); window.confirm('ok?');`),
    ['a.jsx:1: 다크 색 #00d4ff', 'a.jsx:1: innerHTML', 'a.jsx:1: alert()', 'a.jsx:1: confirm()']);
  assert.deepEqual(violations('b.jsx', 'const el = <div style={{ background: `#030f18` }}>#02080d</div>; el["innerHTML"] = 1; el[`outerHTML`] = 2;'),
    ['b.jsx:1: 다크 색 #030f18', 'b.jsx:1: 다크 색 #02080d', 'b.jsx:1: innerHTML', 'b.jsx:1: outerHTML']);
  assert.deepEqual(violations('c.jsx', `<div dangerouslySetInnerHTML={{ __html: m }} />; React.createElement('p', { dangerouslySetInnerHTML: x }); el.insertAdjacentHTML('beforeend', m);`),
    ['c.jsx:1: dangerouslySetInnerHTML', 'c.jsx:1: dangerouslySetInnerHTML', 'c.jsx:1: insertAdjacentHTML']);
  assert.deepEqual(violations('d.js', `window?.confirm('삭제?'); window['alert'](m); globalThis.alert(1); function f() { confirm('x'); }`),
    ['d.js:1: confirm()', 'd.js:1: alert()', 'd.js:1: alert()', 'd.js:1: confirm()']);
  assert.deepEqual(violations('e.css', '.x { background: #0A1F2E; }'), ['e.css: 다크 색 #0a1f2e']);
  assert.deepEqual(violations('f.svg', '<svg><path fill="#00ff88"/></svg>'), ['f.svg: 다크 색 #00ff88']);
  assert.deepEqual(violations('g.html', '<html><script>document.body.innerHTML = q; alert(1)</script></html>'), ['g.html: innerHTML', 'g.html: alert()']);
});

test('주석, 다른 객체의 같은 이름, 그 파일에서 직접 만든 confirm 은 위반으로 보지 않는다', () => {
  assert.deepEqual(violations('h.tsx', 'const n: number = 1; Alert.alert("t", "m"); dialog.confirm(); // alert() 대신 #00ff88 쓰지 말 것\n/* innerHTML */'), []);
  assert.deepEqual(violations('i.jsx', `import { confirm } from './dialog'; const { alert } = useToast(); confirm('정말?'); alert('완료');
function run(confirm) { return confirm('x'); }`), []);
  assert.deepEqual(violations('j.css', '/* 예전 #0a1f2e */ body { color: #1a202c; }'), []);
  assert.deepEqual(violations('k.svg', '<svg><!-- #00d4ff 쓰던 자리 --><path fill="#1a202c"/></svg>'), []);
});
