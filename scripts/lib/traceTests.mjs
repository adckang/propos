// 매니저 지도(documentation_traceability.md)의 "닿는 시험" 칸을 계산한다 — TCR-07.
//
// 닿는다 = 그 하위 기능의 코드 파일을 시험 파일이 직접 불러오거나 경로로 가리킨다(지도 4절의 정의 그대로).
// 시험 도우미를 거친 것은 세지 않는다 — 공용 도우미 하나가 큰 API 모듈을 불러오면 그 도우미를 쓰는 모든 시험이
// 닿는 것으로 잡혀(정기 작업 CLK.1 에 50개 등) 칸이 잡음이 된다.
// 칸에는 시험 목록(tests/tc-registry.yaml)의 id 를 적는다. 예전처럼 sNN 번호로 적으면 같은 번호의 두 파일이 섞였다(TC-R08).

const SECTION_MAP = /^## 4\. /;
const SECTION_OUTSIDE = /^## 7\. /;
const SECTION_INLINE = /^## [4-7]\. /; // 표 밖 "닿는 시험:" 목록을 찾는 범위 — 다른 절의 설명 문장은 건드리지 않는다
const REPO_ROOTS = ['api/', 'server/', 'src/', 'scripts/', 'worker-app/', 'data/'];
const L2_ROW = /^\| <a id="[^"]+"><\/a>`([A-Z]+\.[0-9A-Z]+)`/;
const OUTSIDE_TEST_LABEL = '기반 시험';

// 표 칸 나누기 — 칸 안의 \| 는 나누지 않는다
function splitRow(line) {
  const cells = line.split(/(?<!\\)\|/);
  return cells.slice(1, -1).map(cell => cell.trim());
}

function joinRow(cells) {
  return `| ${cells.join(' | ')} |`;
}

// 칸 안의 링크·백틱에서 저장소 경로를 꺼낸다. `src/components/` 처럼 / 로 끝나면 폴더.
export function codeRefsOf(cell) {
  const refs = new Set();
  for (const m of cell.matchAll(/\]\(([^)\s]+)\)/g)) {
    let target = m[1];
    try { target = decodeURIComponent(target); } catch { /* 잘못된 % 는 그대로 둔다 */ }
    target = target.replace(/#.*$/, '');
    if (target && !/^(https?:|#)/.test(target) && !target.endsWith('.md')) refs.add(target);
  }
  // 백틱은 저장소 경로(api/·server/·src/ …)일 때만 — `on/off` 같은 낱말은 경로가 아니다
  for (const m of cell.matchAll(/`([a-z][\w-]*(?:\/[\w.\-[\]]+)*\/?)`/g)) {
    if (REPO_ROOTS.some(root => m[1].startsWith(root))) refs.add(m[1]);
  }
  return [...refs];
}

// 표 밖 문단의 "닿는 시험: …" 목록 — 같은 줄의 링크·백틱 경로가 대상이다(`api/cleaning/*` 은 그 폴더).
const INLINE_LIST = /^(.*?닿는 시험(?:\([^)]*\))?: )(.*)$/;

function inlineRefs(prefix) {
  const refs = codeRefsOf(prefix);
  for (const m of prefix.matchAll(/`([a-z][\w/.\-[\]]*)\/\*`/g)) refs.push(`${m[1]}/`);
  return [...new Set(refs)];
}

// 지도에서 "닿는 시험"이 있는 곳 — 4절 하위 기능 행, 7절 지도 밖 행, 표 밖 문단의 "닿는 시험: …" 목록.
export function parseMapRows(doc) {
  const lines = doc.split('\n');
  const rows = [];
  let section = null;
  let inlineScope = false;
  lines.forEach((line, index) => {
    if (/^## /.test(line)) {
      section = SECTION_MAP.test(line) ? 'map' : SECTION_OUTSIDE.test(line) ? 'outside' : null;
      inlineScope = SECTION_INLINE.test(line);
    }
    if (!line.startsWith('| ')) {
      const inline = inlineScope ? line.match(INLINE_LIST) : null;
      // 대상 경로가 없는 문장은 목록이 아니다 — 다시 쓰면 문장 뒷부분을 지우게 된다
      if (inline && !line.startsWith('칸 설명') && inlineRefs(inline[1]).length) {
        const key = inline[1].match(/`([^`]+)`/)?.[1] ?? `${index + 1}번째 줄`;
        rows.push({ index, key, inline: inline[1], current: inline[2].trim(), refs: inlineRefs(inline[1]) });
      }
      return;
    }
    if (section === 'map') {
      const key = line.match(L2_ROW)?.[1];
      if (!key) return;
      const cells = splitRow(line);
      if (cells.length !== 6) throw new Error(`4절 ${key} 행의 칸 수가 6이 아니다 (${cells.length})`);
      rows.push({ index, key, cells, testCell: 5, current: cells[5], refs: codeRefsOf(cells[3]) });
    } else if (section === 'outside') {
      const cells = splitRow(line);
      if (cells[0] === '무엇' || /^-+$/.test(cells[0])) return;
      if (cells.length !== 4) throw new Error(`7절 "${cells[0]}" 행의 칸 수가 4가 아니다 (${cells.length})`);
      rows.push({ index, key: cells[0], cells, testCell: 2, current: cells[2], refs: codeRefsOf(cells[1]), foundation: cells[0] === OUTSIDE_TEST_LABEL });
    }
  });
  return rows;
}

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 글 안에서 저장소 경로를 가리키는지 — 앞은 경로의 시작(줄 처음·따옴표·공백 등 또는 ./ ../ 상대 경로),
// 뒤는 이름이 더 이어지지 않아야 한다. 앞이 다른 / 면 웹 주소(`${BASE}/api/cleaning/jobs`)나 다른 폴더 안의 같은 이름이라 세지 않는다.
export function mentions(text, ref) {
  const tail = ref.endsWith('/') ? '' : '(?![\\w-])';
  return new RegExp(`(?:^|[^\\w.\\/-]|(?:^|[^\\w.])(?:\\.\\.?\\/)+)${escapeRe(ref)}${tail}`, 'm').test(text);
}

export function computeTouches(rows, registry, readSource) {
  const texts = new Map(registry.map(entry => [entry.id, [readSource(entry.file)]]));
  const result = new Map();
  for (const row of rows) {
    let ids;
    if (row.foundation) {
      ids = registry.filter(entry => entry.domain === 'TEST').map(entry => entry.id);
    } else {
      ids = registry
        .filter(entry => row.refs.some(ref => texts.get(entry.id).some(text => mentions(text, ref))))
        .map(entry => entry.id);
    }
    result.set(row.index, ids.sort());
  }
  return result;
}

export function formatTests(ids) {
  return ids.length ? ids.join(' · ') : '—';
}

// 계산한 칸으로 다시 쓴 문서와, 바뀐 행 목록
export function rewriteDoc(doc, registry, readSource) {
  const rows = parseMapRows(doc);
  const touches = computeTouches(rows, registry, readSource);
  const lines = doc.split('\n');
  const changed = [];
  for (const row of rows) {
    const next = formatTests(touches.get(row.index));
    if (row.current === next) continue;
    changed.push({ key: row.key, before: row.current, after: next });
    if (row.inline !== undefined) {
      lines[row.index] = row.inline + next;
    } else {
      const cells = [...row.cells];
      cells[row.testCell] = next;
      lines[row.index] = joinRow(cells);
    }
  }
  return { doc: lines.join('\n'), changed, rows };
}
