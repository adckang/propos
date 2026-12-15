/**
 * s183 — 요청 번호가 든 안내는 적을 시간만큼 떠 있다 (DEC-30, 2026-12-15).
 *
 * 사용자 상황: 서버 오류(5xx)면 화면에 "서버에서 처리하지 못했어요 (요청 번호 req_…)"가 뜨고 운영자가 그 번호로 원인을 찾는다.
 * 운영에서 일부러 오류를 내 보니 안내가 3초 만에 사라져 번호를 적을 수 없었다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

async function loadToast(t) {
  const before = { window: globalThis.window, document: globalThis.document };
  const shown = [];
  const root = { children: [], appendChild(el) { this.children.push(el); } };
  globalThis.document = { getElementById: () => root, createElement: () => ({ remove() { root.children.splice(root.children.indexOf(this), 1); } }) };
  globalThis.window = { setTimeout: (done, ms) => { shown.push({ text: root.children.at(-1).textContent, ms, done }); } };
  t.after(() => { for (const key of ['window', 'document']) if (before[key] === undefined) delete globalThis[key]; else globalThis[key] = before[key]; });
  const { default: Toast } = await import(`../../src/utils/toast.js?s183=${Math.random()}`);
  return { Toast, shown, root };
}

test('서버 오류 문장(요청 번호 있음)은 10초, 그 밖의 안내는 지금처럼 3초', async t => {
  const { Toast, shown, root } = await loadToast(t);
  Toast.show('취소 실패: 서버에서 처리하지 못했어요 (요청 번호 req_39589ba1a4ca)', 'e');
  Toast.error('저장 실패: 서버에서 처리하지 못했어요 (요청 번호 req_39589ba1a4ca)');
  Toast.show('일정 취소 완료', 's');
  Toast.show('취소 실패: 청소 시작 시각이 지난 배정 청소는 취소할 수 없어요', 'e');
  assert.deepEqual(shown.map(entry => entry.ms), [10_000, 10_000, 3_000, 3_000]);
  assert.equal(root.children.length, 4);
  shown[0].done();
  assert.equal(root.children.length, 3, '시간이 지나면 사라진다');
});

test('부르는 쪽이 시간을 정하면 그 시간 그대로 / 문장이 글자가 아니어도 안내는 뜬다', async t => {
  const { Toast, shown } = await loadToast(t);
  Toast.show('서버에서 처리하지 못했어요 (요청 번호 req_39589ba1a4ca)', 'e', 5_000);
  Toast.show(undefined);
  assert.deepEqual(shown.map(entry => entry.ms), [5_000, 3_000]);
});
