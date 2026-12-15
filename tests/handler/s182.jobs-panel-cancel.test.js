/**
 * s182 — 청소 관리 › 청소 일정(JobsPanel)의 취소를 실제 화면 코드로 눌러 본다 (DEC-39, 2026-12-15).
 *
 * 사용자 상황: 손님이 예약을 취소해 그날 퇴실이 없어졌는데 청소는 이미 담당자에게 배정돼 있다. 예전엔 배정된 일정에 취소 버튼이 없어
 * 운영자가 담당자에게 따로 연락해야 했고 일정은 배정된 채 남았다. 이제 시작 전이면 "취소" → 화면 안 확인 칸 → "배정 취소"로 정리한다.
 * 확인 칸은 그날 퇴실이 없어졌는지(서버 규칙)를 일정 한 건 조회로 물어, 아니면 "이 날 청소할 사람이 없어요"를 먼저 보인다.
 * React 껍데기·Toast·HTTP만 가짜이고 패널 코드는 그대로 돈다(cleaningApprovalFixture).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleaningApprovalFixture, approvalResponse } from '../helpers/cleaningApprovalFixture.js';

const FUTURE = '2099-03-10T02:00:00.000Z';
const PAST = '2020-03-10T02:00:00.000Z';
const job = (id, status, extra = {}) => ({ id, status, property_id: '파주201', property_name: '파주201', cleaning_start_at: FUTURE,
  cleaner_name: null, google_event_id: null, ...extra });
const ASSIGNED = job('job-assigned', 'ASSIGNED', { cleaner_name: '김청소', google_event_id: 'evt-1' });
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const get = url => ({ url, method: 'GET', body: undefined, headers: JSON_HEADERS });
const cancelPatch = id => ({ url: `/api/cleaning/jobs?id=${id}`, method: 'PATCH', body: { status: 'CANCELLED' }, headers: JSON_HEADERS });
const LIST = '/api/cleaning/jobs?limit=100';

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node !== 'object') return [node];
  return [node, ...nodes(node.props?.children)];
}
const text = node => nodes(node).filter(value => typeof value === 'string' || typeof value === 'number').join(' ').replace(/\s+/g, ' ').trim();
const row = (tree, id) => nodes(tree).find(node => node?.props?.key === id);
const buttons = (node, label) => nodes(node).filter(child => child?.type === 'button' && text(child) === label);
const click = async (node, label) => {
  const [found] = buttons(node, label);
  assert.ok(found, `button not found: ${label}`);
  await found.props.onClick({ stopPropagation() {} });
};

async function panel(t, replies) {
  const f = await cleaningApprovalFixture({ panel: 'JobsPanel', replies });
  t.after(() => {
    try {
      assert.equal(f.pendingReplies, 0, 'all scripted HTTP replies consumed');
      assert.deepEqual(globalThis.__productionFetchTrap?.calls ?? [], [], 'no production requests');
    } finally { f.restore(); }
  });
  f.render(); await f.flush();
  return f;
}

describe('청소 일정 — 배정된 청소 취소 (DEC-39)', () => {
  test('퇴실이 없어진 날의 배정 청소: 취소 → 확인 칸(누구에게 무엇이 가는지) → 배정 취소 → 취소 요청·목록 다시 읽기', async t => {
    const f = await panel(t, [
      approvalResponse(200, [ASSIGNED]),
      approvalResponse(200, { ...ASSIGNED, checkout_gone: true, notifs: [] }),
      approvalResponse(200, { ok: true, newBlockerEventId: 'blk-1' }),
      approvalResponse(200, [{ ...ASSIGNED, status: 'CANCELLED' }]),
    ]);
    await click(row(f.render(), ASSIGNED.id), '취소');
    await f.flush();
    const confirm = text(row(f.render(), ASSIGNED.id));
    assert.match(confirm, /김청소님 배정을 취소할까요\? 김청소님에게 취소 알림이 가고 구글 예약이 지워져요\./);
    assert.doesNotMatch(confirm, /없어지지 않았어요|확인하지 못했어요/, '퇴실이 없어진 날이면 경고 없음');
    assert.deepEqual(f.calls, [get(LIST), get(`/api/cleaning/jobs/${ASSIGNED.id}`)], '확인 칸을 열 때는 아직 보내지 않는다');
    await click(row(f.render(), ASSIGNED.id), '배정 취소');
    await f.flush();
    assert.deepEqual(f.calls.slice(2), [cancelPatch(ASSIGNED.id), get(LIST)]);
    assert.deepEqual(f.toasts, [['일정 취소 완료', 's']]);
    const after = row(f.render(), ASSIGNED.id);
    assert.deepEqual(buttons(after, '취소'), [], '취소된 일정엔 버튼이 없다');
    assert.doesNotMatch(text(after), /배정을 취소할까요/, '확인 칸이 닫힌다');
  });

  test('그날 퇴실이 없어지지 않았으면 "청소할 사람이 없어요"를 먼저 보이고, 그대로 두기를 누르면 아무것도 보내지 않는다', async t => {
    const f = await panel(t, [approvalResponse(200, [ASSIGNED]), approvalResponse(200, { ...ASSIGNED, checkout_gone: false, notifs: [] })]);
    await click(row(f.render(), ASSIGNED.id), '취소');
    await f.flush();
    assert.match(text(row(f.render(), ASSIGNED.id)), /⚠ 이 날 퇴실은 없어지지 않았어요 — 취소하면 이 날 청소할 사람이 없어요\./);
    await click(row(f.render(), ASSIGNED.id), '그대로 두기');
    assert.doesNotMatch(text(row(f.render(), ASSIGNED.id)), /배정을 취소할까요/);
    assert.equal(f.calls.filter(call => call.method === 'PATCH').length, 0);
  });

  test('담당자 앱이 끊겨 있으면(일정 한 건 조회가 알려 준다) 취소 알림이 가지 않으니 직접 연락하라고 확인 칸에서 먼저 알린다', async t => {
    const f = await panel(t, [approvalResponse(200, [ASSIGNED]),
      approvalResponse(200, { ...ASSIGNED, checkout_gone: true, cleaner_reachable: false, notifs: [] })]);
    await click(row(f.render(), ASSIGNED.id), '취소');
    await f.flush();
    const confirm = text(row(f.render(), ASSIGNED.id));
    assert.match(confirm, /김청소님 앱이 연결돼 있지 않아 취소 알림이 가지 않아요\. 직접 연락해 주세요\. 구글 예약은 지워져요\./);
    assert.doesNotMatch(confirm, /취소 알림이 가고/);
  });

  test('퇴실 여부를 묻지 못하면 확인하지 못했다고 알린다(취소 요청은 보내지 않는다)', async t => {
    const f = await panel(t, [approvalResponse(200, [ASSIGNED]), approvalResponse(500, { error: '서버 오류', code: 'INTERNAL_ERROR' })]);
    await click(row(f.render(), ASSIGNED.id), '취소');
    await f.flush();
    assert.match(text(row(f.render(), ASSIGNED.id)), /이 날 퇴실이 남아 있는지 확인하지 못했어요/);
    assert.equal(f.calls.filter(call => call.method === 'PATCH').length, 0);
  });

  test('시작 시각이 지난 배정 청소에는 취소 버튼이 없다 / 배정 전 일정은 지금처럼 바로 취소한다', async t => {
    const started = job('job-started', 'ASSIGNED', { cleaner_name: '김청소', cleaning_start_at: PAST });
    const pending = job('job-pending', 'PENDING');
    const f = await panel(t, [
      approvalResponse(200, [started, pending]),
      approvalResponse(200, { ok: true, newBlockerEventId: null }),
      approvalResponse(200, [started, { ...pending, status: 'CANCELLED' }]),
    ]);
    assert.deepEqual(buttons(row(f.render(), started.id), '취소'), []);
    await click(row(f.render(), pending.id), '취소');
    await f.flush();
    assert.deepEqual(f.calls.slice(1), [cancelPatch(pending.id), get(LIST)], '확인 없이 바로');
  });

  test('먼저 누른 일정의 조회가 늦게 와도 마지막으로 누른 일정의 확인 칸을 덮지 않는다', async t => {
    const other = job('job-other', 'ASSIGNED', { cleaner_name: '이청소', google_event_id: 'evt-2' });
    let releaseFirst;
    const firstReply = new Promise(resolve => { releaseFirst = resolve; });
    const f = await panel(t, [
      approvalResponse(200, [ASSIGNED, other]),
      () => firstReply,
      approvalResponse(200, { ...other, checkout_gone: true, notifs: [] }),
    ]);
    const first = click(row(f.render(), ASSIGNED.id), '취소');
    await click(row(f.render(), other.id), '취소');
    releaseFirst(approvalResponse(200, { ...ASSIGNED, checkout_gone: true, notifs: [] }));
    await first; await f.flush();
    const tree = f.render();
    assert.match(text(row(tree, other.id)), /이청소님 배정을 취소할까요/);
    assert.doesNotMatch(text(row(tree, ASSIGNED.id)), /배정을 취소할까요/);
  });
});
