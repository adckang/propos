/**
 * DEC-36 (error_observability.md 10.2) — 사람이 움직여야 하는 Slack 알림 끝의 `할 일:` 링크.
 * 시나리오: 운영자가 "청소 배정 실패" 알림을 받는다 → 끝의 링크를 누른다 → 조치 안내 문서의 그 절(무슨 뜻·먼저 볼 곳·할 일)로 간다.
 * 끊기는 곳: 앵커가 문서에 없으면 문서 맨 위로 떨어지고, 코드가 없는 이름을 쓰거나 RUNBOOK 을 불러오지 않으면 그 알림을 보내는 순간
 * 오류가 난다(실패 경로라 평소엔 안 보인다). 가리기(경로 있는 URL 지움)보다 먼저 붙이면 링크가 지워진다.
 * 문서는 공개 저장소에 있다 — 비밀값·예약 링크·연락처가 들어가지 않는다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNBOOK, RUNBOOK_URL, runbookLine } from '../../server/cleaning/_runbook.js';
import { useEnv, useFetch } from '../helpers/sandbox.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOC_PATH = 'docs/operator-runbook.md';
const doc = readFileSync(join(ROOT, DOC_PATH), 'utf8');

function sourceFiles(dir) {
  return readdirSync(join(ROOT, dir)).flatMap(name => {
    const path = join(dir, name);
    if (statSync(join(ROOT, path)).isDirectory()) return sourceFiles(path);
    return /\.(m?js)$/.test(name) ? [path] : [];
  });
}
const users = ['api', 'server'].flatMap(sourceFiles)
  .filter(path => !path.endsWith('_runbook.js'))
  .map(path => ({ path: relative(ROOT, join(ROOT, path)), text: readFileSync(join(ROOT, path), 'utf8') }))
  .filter(file => /\bRUNBOOK\./.test(file.text));

test('링크는 공개 저장소 main 의 안내 문서를 가리키고, 이름(앵커)은 겹치지 않는다', () => {
  assert.equal(RUNBOOK_URL, `https://github.com/adckang/propos/blob/main/${DOC_PATH}`);
  assert.ok(existsSync(join(ROOT, DOC_PATH)));
  assert.ok(Object.isFrozen(RUNBOOK));
  const anchors = Object.values(RUNBOOK);
  assert.equal(new Set(anchors).size, anchors.length);
  for (const anchor of anchors) assert.match(anchor, /^[a-z]+(?:-[a-z]+)*$/, `${anchor}: 소문자·하이픈만(링크에 그대로 쓴다)`);
  assert.equal(runbookLine(RUNBOOK.assignFailed), `할 일: ${RUNBOOK_URL}#assign-failed`);
});

test('모든 이름에 문서의 절이 있고, 절마다 무슨 뜻·할 일이 있다', () => {
  const sections = doc.split(/\n(?=<a id=")/);
  for (const anchor of Object.values(RUNBOOK)) {
    const section = sections.find(s => s.startsWith(`<a id="${anchor}"></a>`));
    assert.ok(section, `${DOC_PATH} 에 <a id="${anchor}"></a> 가 없다 — 알림 링크가 문서 맨 위로 떨어진다`);
    assert.match(section, /\n## \S/, `${anchor}: 제목`);
    assert.match(section, /\*\*무슨 뜻\*\*/, `${anchor}: 무슨 뜻`);
    assert.match(section, /\*\*할 일\*\*/, `${anchor}: 할 일`);
  }
});

test('코드가 쓰는 이름은 모두 RUNBOOK 에 있고, 쓰는 파일은 RUNBOOK 을 불러온다', () => {
  assert.ok(users.length >= 7, `RUNBOOK 을 쓰는 파일이 너무 적다(${users.length}) — 검사 범위를 확인`);
  const used = new Set();
  for (const { path, text } of users) {
    assert.match(text, /import\s*\{[^}]*\bRUNBOOK\b[^}]*\}\s*from\s*["'][^"']*_runbook\.js["']/,
      `${path}: RUNBOOK 을 불러오지 않으면 그 알림을 보내는 순간 오류가 난다`);
    for (const [, key] of text.matchAll(/\bRUNBOOK\.(\w+)/g)) {
      assert.ok(Object.hasOwn(RUNBOOK, key), `${path}: RUNBOOK.${key} 가 없다 — 링크가 "#undefined" 가 된다`);
      used.add(key);
    }
  }
  assert.deepEqual([...used].sort(), Object.keys(RUNBOOK).sort(), '쓰이지 않는 안내 절이 없다');
});

test('Slack 보내기는 가린 뒤에 링크를 붙인다 — 본문의 경로·이메일은 가리고 링크는 그대로', async t => {
  useEnv(t, { PROPOS_SLACK_WEBHOOK: 'https://hooks.slack.invalid/fixture' });
  const sent = [];
  useFetch(t, async (url, init) => { sent.push(JSON.parse(init.body).text); return { ok: true, status: 200 }; });
  const { postSlack } = await import(`../../server/cleaning/_slack.js?runbook=${Date.now()}`);

  assert.equal(await postSlack('[PROPOS] ⚠️ 시험 숙소 사유: https://example.invalid/secret/path 담당 someone@example.invalid',
    { runbook: RUNBOOK.googleWatch }), true);
  assert.equal(await postSlack('[PROPOS] 📅 알려 주기만 하는 알림'), true);
  // 한 알림에 조치할 일이 둘이면(밤 결산의 예약 가져오기 실패 + 서버 오류, DEC-40) 링크도 둘, 없으면(빈 목록) 없다
  assert.equal(await postSlack('결산', { runbook: [RUNBOOK.reservationImport, RUNBOOK.serverErrors] }), true);
  assert.equal(await postSlack('결산', { runbook: [] }), true);

  const [withLink, plain, twoLinks, noLinks] = sent;
  const lines = withLink.split('\n');
  assert.equal(lines.at(-1), `할 일: ${RUNBOOK_URL}#google-watch`);
  assert.doesNotMatch(lines[0], /secret\/path|someone@/, '본문은 그대로 가린다');
  assert.equal(plain, '[PROPOS] 📅 알려 주기만 하는 알림', '링크를 주지 않으면 문장이 그대로다');
  assert.equal(twoLinks, `결산\n할 일: ${RUNBOOK_URL}#reservation-import\n할 일: ${RUNBOOK_URL}#server-errors`);
  assert.equal(noLinks, '결산');
});

test('공개 문서에 비밀값·예약 링크·연락처·내부 주소가 없다', () => {
  const forbidden = [
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/, '이메일·캘린더 ID'],
    [/https?:\/\//, '바깥 주소(문서 안 링크는 상대 경로로)'],
    [/\.ics\b|calendar\.google|ical/i, '예약·캘린더 주소'],
    [/\b[0-9a-f]{32,}\b/i, '긴 16진 값(키·토큰)'],
    [/Bearer\s+\S|xox[abp]-|hooks\.slack|AIza[0-9A-Za-z_-]{10,}|ya29\.|1\/\/0[0-9A-Za-z_-]{8,}/, '토큰·웹훅'],
    [/\b01[016789]-?\d{3,4}-?\d{4}\b/, '전화번호'],
    [/\b\d{1,3}(?:\.\d{1,3}){3}\b/, 'IP 주소'],
  ];
  for (const [pattern, what] of forbidden) assert.doesNotMatch(doc, pattern, `${DOC_PATH}: ${what}`);
});
