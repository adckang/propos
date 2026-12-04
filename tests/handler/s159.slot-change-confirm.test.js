/**
 * s159 — 체크아웃 시각·청소 시간을 바꿀 때 저장 전 재확인 팝업 (DEC-27, 2026-11-29 사용자 요청)
 *
 * 사용자 상황: 매월 15일 작업이 예약 캘린더의 청소 칸을 1년 앞까지 막는다. 칸은 "체크아웃 시각부터 청소 시간만큼"만 막으므로
 * 이 둘을 바꾸면 이미 막아 둔 1년 치 칸(과 이미 만든 청소 일정)이 옛 시간대로 남는다 — 자동으로 고쳐지지 않는다.
 * 그래서 대시보드 ⚙설정·청소 관리 › 숙소 설정에서 이 둘을 바꿔 저장하려 하면 팝업으로 한 번 더 묻는다.
 * 체크인 시각은 청소 칸에 쓰이지 않아 묻지 않는다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleaningSlotChanges, cleaningSlotLabel } from '../../src/domain/cleaningSlotSettingsDomain.js';
import { renderComponent, visibleText } from '../helpers/renderComponent.js';
import { cleaningApprovalFixture, approvalResponse } from '../helpers/cleaningApprovalFixture.js';
import { roomStateAppFixture, findElement, nodes as appNodes } from '../helpers/roomStateAppFixture.js';
import { describeSlotChange, moveFutureJobsToSlot } from '../../server/cleaning/_slotChange.js';

const saved = { checkoutHour: 11, cleaningDurationHours: 2.5 };

describe('무엇이 바뀌는지 — 팝업을 띄울지', () => {
  test('그대로면 묻지 않는다(숫자 글자와 숫자는 같은 값)', () => {
    assert.deepEqual(cleaningSlotChanges(saved, { checkoutHour: 11, cleaningDurationHours: 2.5 }), []);
    assert.deepEqual(cleaningSlotChanges(saved, { checkoutHour: '11', cleaningDurationHours: '2.5' }), []);
  });

  test('체크아웃 시각·청소 시간이 바뀌면 바뀐 항목만, 전·후 값과 함께', () => {
    assert.deepEqual(cleaningSlotChanges(saved, { checkoutHour: 12, cleaningDurationHours: 2.5 }),
      [{ key: 'checkoutHour', label: '체크아웃 시각', from: '11시', to: '12시' }]);
    assert.deepEqual(cleaningSlotChanges(saved, { checkoutHour: 11, cleaningDurationHours: 3 }),
      [{ key: 'cleaningDurationHours', label: '청소 시간', from: '2.5시간', to: '3시간' }]);
    assert.deepEqual(cleaningSlotChanges(saved, { checkoutHour: 10, cleaningDurationHours: 3 }), [
      { key: 'checkoutHour', label: '체크아웃 시각', from: '11시', to: '10시' },
      { key: 'cleaningDurationHours', label: '청소 시간', from: '2.5시간', to: '3시간' },
    ]);
  });

  test('새 숙소(저장된 값 없음)는 막아 둔 칸이 없어 묻지 않는다', () => {
    assert.deepEqual(cleaningSlotChanges(null, { checkoutHour: 12, cleaningDurationHours: 3 }), []);
    assert.deepEqual(cleaningSlotChanges({}, { checkoutHour: 12, cleaningDurationHours: 3 }), [], '저장된 값을 모르면 묻지 않는다');
  });

  test('칸을 비웠거나 숫자가 아니면 서버가 기존 값을 유지하므로 바뀐 것으로 보지 않는다', () => {
    assert.deepEqual(cleaningSlotChanges(saved, { checkoutHour: Number.NaN, cleaningDurationHours: '' }), []);
    assert.deepEqual(cleaningSlotChanges(saved, { checkoutHour: null }), []);
  });

  test('체크인 시각은 청소 칸 시간대에 쓰이지 않아 묻지 않는다', () => {
    assert.deepEqual(cleaningSlotChanges({ ...saved, checkInHour: 15 }, { ...saved, checkInHour: 16 }), []);
  });

  test('지금 청소 칸 시간대 표기 — 블로커와 같은 계산(체크아웃부터 청소 시간만큼)', () => {
    assert.equal(cleaningSlotLabel(11, 2.5), '11시~13시 30분');
    assert.equal(cleaningSlotLabel(11, 3), '11시~14시');
    assert.equal(cleaningSlotLabel(11, undefined), null, '모르는 값이 있으면 시간대를 지어내지 않는다(11시~NaN시 대신 생략)');
  });
});

describe('재확인 팝업', () => {
  const changes = [{ key: 'checkoutHour', label: '체크아웃 시각', from: '11시', to: '12시' },
    { key: 'cleaningDurationHours', label: '청소 시간', from: '2.5시간', to: '3시간' }];
  const render = (props = {}) => renderComponent('src/components/v2/SlotChangeConfirmDialog.jsx',
    { changes, currentSlot: '11시~13시 30분', onConfirm() {}, onCancel() {}, ...props });

  test('바뀌는 값과 실제로 일어나는 일 — 요청 전 일정은 옮기고, 요청·배정된 일정은 그대로(Slack 목록), 1년 치 칸은 옛 시간대', async () => {
    const text = visibleText((await render()).html);
    assert.match(text, /체크아웃 시각 11시 → 12시/);
    assert.match(text, /청소 시간 2\.5시간 → 3시간/);
    assert.match(text, /요청 전 청소 일정은 새 시간으로 옮겨요/);
    assert.match(text, /이미 요청·배정된 청소 일정은 담당자에게 간 시간 그대로 둬요 — Slack으로 목록을 보내니/);
    assert.match(text, /막아 둔 1년 치 칸은 지금 시간대\(11시~13시 30분\) 그대로/);
    assert.match(text, /예약 캘린더 칸과 구글 예약 일정 시간은 자동으로 바뀌지 않아요/);
    assert.doesNotMatch(text, /하나 더/, '이제 같은 날 일정이 하나 더 생기지 않는다(DEC-28)');
  });

  test('지금 시간대를 모르면 괄호 없이 보여 준다', async () => {
    const text = visibleText((await render({ currentSlot: null })).html);
    assert.match(text, /막아 둔 1년 치 칸은 지금 시간대 그대로/);
    assert.doesNotMatch(text, /NaN|\(\)/);
  });

  test('청소 시간만 바꾸면 "새 청소 시간으로" 옮긴다고 말한다', async () => {
    const text = visibleText((await render({ changes: [changes[1]] })).html);
    assert.match(text, /요청 전 청소 일정은 새 청소 시간으로 옮겨요/);
    assert.match(text, /이미 요청·배정된 청소 일정은 그대로예요/);
    assert.doesNotMatch(text, /Slack/, '체크아웃 시각이 그대로면 목록을 보내지 않으니 약속하지 않는다');
  });

  test('버튼 두 개 — 취소·그래도 변경, 모두 배경색·테두리·레이블(코드 규칙)', async () => {
    const { html } = await render();
    const buttons = [...html.matchAll(/<button[^>]*style="([^"]*)"[^>]*>([^<]*)<\/button>/g)].map(m => ({ style: m[1], label: m[2] }));
    assert.deepEqual(buttons.map(b => b.label), ['취소', '그래도 변경']);
    for (const { style, label } of buttons) {
      assert.match(style, /border:1\.5px solid #[0-9a-f]{6}/, `${label}: 테두리`);
      assert.match(style, /background:#[0-9a-f]{3,6}/, `${label}: 배경색`);
    }
    assert.match(html, /role="alertdialog"/);
  });

  test('누르면 — 취소는 취소, 그래도 변경은 저장, 바깥은 취소(설정 창까지 닫히지 않게 클릭을 멈춘다)', async () => {
    const calls = [];
    const { mod } = await render();
    const tree = mod.default({ changes, currentSlot: '11시~13시 30분', onConfirm: () => calls.push('confirm'), onCancel: () => calls.push('cancel') });
    const find = (node, predicate, out = []) => {
      if (!node || typeof node !== 'object') return out;
      if (predicate(node)) out.push(node);
      const children = node.props?.children;
      for (const child of Array.isArray(children) ? children.flat(Infinity) : [children]) find(child, predicate, out);
      return out;
    };
    const buttons = find(tree, node => node.type === 'button');
    buttons.find(b => b.props.children === '취소').props.onClick();
    buttons.find(b => b.props.children === '그래도 변경').props.onClick();
    let stopped = false;
    tree.props.onClick({ stopPropagation: () => { stopped = true; } });
    assert.deepEqual(calls, ['cancel', 'confirm', 'cancel']);
    assert.equal(stopped, true, '바깥 클릭이 설정 창의 닫기까지 올라가지 않는다');
    let innerStopped = false;
    find(tree, node => node.props?.role === 'alertdialog')[0].props.onClick({ stopPropagation: () => { innerStopped = true; } });
    assert.equal(innerStopped, true, '팝업 안을 누르면 닫히지 않는다');
    assert.deepEqual(calls, ['cancel', 'confirm', 'cancel']);
  });
});

// ── 실제 화면: 청소 관리 › 숙소 설정(PropertyPanel) — React 껍데기·HTTP만 가짜 ────────────────────

const PROPERTY = '파주201';
const LOADED = { property_id: PROPERTY, name: PROPERTY, checkout_hour: 11, cleaning_duration_hours: 2.5,
  google_calendar_id: null, google_calendar_booking_url: null, host_phone: null, ical_configured: true };
function panelNodes(node) {
  if (Array.isArray(node)) return node.flatMap(panelNodes);
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node !== 'object') return [node];
  return [node, ...panelNodes(node.props?.children)];
}
const panelText = node => panelNodes(node).filter(v => typeof v === 'string' || typeof v === 'number').join(' ').replace(/\s+/g, ' ').trim();

async function propertyPanel(t, saveReplies = 0) {
  const route = call => {
    if (call.method === 'GET' && call.url === '/api/cleaning/properties') return approvalResponse(200, [LOADED]);
    if (call.method === 'GET' && call.url === '/api/gmail/watch') return approvalResponse(200, { status: 'unknown' });
    throw new Error(`unexpected panel request ${call.method} ${call.url}`);
  };
  const saves = [];
  const save = call => {
    if (call.method === 'POST' && call.url === '/api/cleaning/properties') { saves.push(call.body); return approvalResponse(200, LOADED); }
    throw new Error(`unexpected panel request ${call.method} ${call.url}`);
  };
  const refreshed = [];
  const f = await cleaningApprovalFixture({ panel: 'PropertyPanel', replies: [route, route, ...Array(saveReplies).fill(save)],
    props: { syncConfig: { id: PROPERTY, name: PROPERTY, checkOutHour: 11, cleaningDurationHours: 2.5 },
      onDataChanged: () => { refreshed.push('db'); } } });
  t.after(() => {
    try {
      assert.equal(f.pendingReplies, 0, '준비한 응답을 모두 썼다(저장 요청 수가 맞다)');
      assert.deepEqual(globalThis.__productionFetchTrap?.calls ?? [], [], 'no production requests');
    } finally { f.restore(); }
  });
  f.render(); await f.flush();
  const input = value => panelNodes(f.render()).find(n => n?.type === 'input' && n.props.type === 'number' && n.props.value === value);
  const button = label => panelNodes(f.render()).find(n => n?.type === 'button' && panelText(n) === label);
  return { f, saves, input, button, refreshed };
}

describe('실제 청소 관리 › 숙소 설정 — 청소 시간대를 바꾸면 저장 전에 묻는다', () => {
  test('체크아웃 시각을 바꿔 저장 → 팝업(저장 안 함) → 취소하면 그대로 → 다시 저장해 "그래도 변경"이면 저장, 그 뒤 같은 값이면 묻지 않는다', async t => {
    const { f, saves, input, button, refreshed } = await propertyPanel(t, 2);
    input(11).props.onChange({ target: { value: '12' } });
    await button('설정 저장').props.onClick(); await f.flush();
    assert.deepEqual(saves, [], '묻기 전엔 저장하지 않는다');
    assert.match(panelText(f.render()), /체크아웃 시각 11시 → 12시/);
    assert.match(panelText(f.render()), /\(11시~13시 30분\)/, '지금 막혀 있는 시간대');

    await button('취소').props.onClick(); await f.flush();
    assert.equal(button('그래도 변경'), undefined, '팝업이 닫힌다');
    assert.deepEqual(saves, [], '취소하면 저장하지 않는다');

    await button('설정 저장').props.onClick(); await f.flush();
    await button('그래도 변경').props.onClick(); await f.flush();
    assert.equal(saves.length, 1);
    assert.equal(saves[0].checkout_hour, 12);
    assert.equal(button('그래도 변경'), undefined, '저장하면 팝업이 닫힌다');
    assert.deepEqual(f.toasts, [['숙소 청소 설정 저장 완료', 's']]);
    assert.deepEqual(refreshed, ['db'], '저장하면 대시보드가 DB 값을 다시 읽게 알린다(⚙설정이 옛 값을 보이지 않게)');

    await button('설정 저장').props.onClick(); await f.flush();
    assert.equal(saves.length, 2, '이미 저장한 시간대면 다시 묻지 않고 저장한다');
    assert.equal(button('그래도 변경'), undefined);
  });

  test('청소 시간대와 상관없는 칸(연락처)만 바꾸면 묻지 않고 바로 저장한다', async t => {
    const { f, saves, button } = await propertyPanel(t, 1);
    panelNodes(f.render()).find(n => n?.type === 'input' && n.props.type === 'tel').props.onChange({ target: { value: '010-0000-0000' } });
    await button('설정 저장').props.onClick(); await f.flush();
    assert.equal(saves.length, 1);
    assert.equal(saves[0].host_phone, '010-0000-0000');
    assert.deepEqual([saves[0].checkout_hour, saves[0].cleaning_duration_hours], [11, 2.5]);
    assert.equal(button('그래도 변경'), undefined);
  });
});

// ── 실제 대시보드 ⚙설정(SettingsModal) ─────────────────────────────────────────────

describe('실제 대시보드 ⚙설정 — 청소 시간대를 바꾸면 저장 전에 묻는다', () => {
  const CONFIG = { id: PROPERTY, name: PROPERTY, district: '파주', watcherId: 'watcher1', airbnbIcalUrl: '',
    checkInHour: 15, checkOutHour: 11, cleaningDurationHours: 2.5, devices: {}, deviceMaintenanceUntil: {} };
  async function modal(t, config) {
    const f = await roomStateAppFixture({ route: call => { throw new Error(`unexpected app request ${call.method} ${call.url}`); } });
    t.after(() => f.restore());
    const saves = [];
    const props = { config, onSave: cfg => saves.push(cfg), onClose: () => saves.push('closed') };
    const render = () => f.renderModal(props);
    const numberInputs = () => appNodes(render()).filter(n => n.type === 'input' && n.props.type === 'number'); // 체크인·체크아웃·청소 시간 순
    const save = () => appNodes(render()).find(n => n.type === 'button' && n.props.children === '저장 및 동기화').props.onClick();
    return { saves, render, numberInputs, save };
  }

  test('청소 시간을 바꿔 저장하면 팝업 — 취소는 저장 안 함(설정 창은 그대로), 그래도 변경은 바뀐 값으로 저장', async t => {
    const { saves, render, numberInputs, save } = await modal(t, CONFIG);
    numberInputs()[2].props.onChange({ target: { value: '3' } });
    save();
    let dialog = findElement(render(), 'SlotChangeConfirmDialog');
    assert.ok(dialog, '팝업');
    assert.deepEqual(saves, []);
    assert.deepEqual(dialog.props.changes, [{ key: 'cleaningDurationHours', label: '청소 시간', from: '2.5시간', to: '3시간' }]);
    assert.equal(dialog.props.currentSlot, '11시~13시 30분');
    dialog.props.onCancel();
    assert.equal(findElement(render(), 'SlotChangeConfirmDialog'), null);
    assert.deepEqual(saves, [], '취소하면 저장도, 설정 창 닫기도 하지 않는다');

    save();
    dialog = findElement(render(), 'SlotChangeConfirmDialog');
    dialog.props.onConfirm();
    assert.equal(saves.length, 1);
    assert.equal(saves[0].cleaningDurationHours, 3);
    assert.equal(findElement(render(), 'SlotChangeConfirmDialog'), null);
  });

  test('체크인 시각만 바꾸면 묻지 않는다(청소 칸 시간대와 무관)', async t => {
    const existing = await modal(t, CONFIG);
    existing.numberInputs()[0].props.onChange({ target: { value: '16' } });
    existing.save();
    assert.equal(existing.saves.length, 1);
    assert.equal(existing.saves[0].checkInHour, 16);
    assert.equal(findElement(existing.render(), 'SlotChangeConfirmDialog'), null);
  });

  test('⚙설정을 연 뒤에 DB 값이 도착하면 손대지 않은 청소 시간대 칸을 그 값으로 바꾼다 — 안 바꿨는데 재확인이 뜨거나 옛 값을 보내지 않게', async t => {
    const f = await roomStateAppFixture({ route: call => { throw new Error(`unexpected app request ${call.method} ${call.url}`); } });
    t.after(() => f.restore());
    const saves = [];
    const props = config => ({ config, onSave: cfg => saves.push(cfg), onClose: () => {} });
    f.renderModal(props(CONFIG));                                     // 브라우저 캐시 값(11시)으로 먼저 열림
    const fromDb = { ...CONFIG, checkOutHour: 12 };                   // DB 값 도착(청소 관리에서 12시로 바꿔 둠)
    f.renderModal(props(fromDb));
    const tree = f.renderModal(props(fromDb));
    assert.equal(appNodes(tree).filter(n => n.type === 'input' && n.props.type === 'number')[1].props.value, 12, '폼이 DB 값으로');
    appNodes(tree).find(n => n.type === 'button' && n.props.children === '저장 및 동기화').props.onClick();
    assert.equal(findElement(f.renderModal(props(fromDb)), 'SlotChangeConfirmDialog'), null, '아무것도 안 바꿨으니 묻지 않는다');
    assert.equal(saves[0].checkOutHour, 12);
  });

  test('사용자가 이미 청소 시간대 칸을 고쳤으면 늦게 온 DB 값으로 덮지 않는다', async t => {
    const f = await roomStateAppFixture({ route: call => { throw new Error(`unexpected app request ${call.method} ${call.url}`); } });
    t.after(() => f.restore());
    const props = config => ({ config, onSave: () => {}, onClose: () => {} });
    let tree = f.renderModal(props(CONFIG));
    appNodes(tree).filter(n => n.type === 'input' && n.props.type === 'number')[2].props.onChange({ target: { value: '4' } });
    f.renderModal(props({ ...CONFIG, cleaningDurationHours: 3 }));
    tree = f.renderModal(props({ ...CONFIG, cleaningDurationHours: 3 }));
    assert.equal(appNodes(tree).filter(n => n.type === 'input' && n.props.type === 'number')[2].props.value, 4);
  });

  test('새 숙소(저장된 설정 없음)는 막아 둔 칸이 없어 묻지 않는다', async t => {
    const fresh = await modal(t, null);
    fresh.numberInputs()[1].props.onChange({ target: { value: '12' } });
    fresh.save();
    assert.equal(fresh.saves.length, 1);
    assert.equal(fresh.saves[0].checkOutHour, 12);
  });
});

// ── 실제 대시보드 전체 — ⚙설정은 DB에 저장된 청소 시간대로 채운다(D-031) ─────────────────────────────

describe('실제 대시보드 — ⚙설정의 청소 시간대는 DB 값(청소 관리에서 바꾼 값을 이 브라우저의 옛 값으로 되돌려 쓰지 않게)', () => {
  test('청소 관리에서 체크아웃 시각을 12시로 저장한 뒤 ⚙설정을 열면 12시로 보이고, 그대로 저장해도 묻지 않고 12시를 보낸다', async t => {
    let checkout = 11;
    const dbRow = () => ({ property_id: PROPERTY, name: PROPERTY, data_origin: 'REAL', ical_url: 'https://fixture.invalid/real.ics',
      checkout_hour: checkout, cleaning_duration_hours: 2.5, reservations: [] });
    const json = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
    const registered = [];
    const route = call => {
      if (call.url === '/api/cleaning/properties' && call.method === 'GET') return json(200, [dbRow()]);
      if (call.url === '/api/cleaning/properties' && call.method === 'POST') { registered.push(call.body); return json(200, {}); }
      if (call.url === '/api/properties') return json(200, call.method === 'GET' ? [] : { ok: true });
      if (call.url === '/api/cleaning/ical-sync' && call.method === 'POST') return json(200, { created: 0 });
      if (call.url.startsWith('/api/monitoring/config') && call.method === 'POST') return json(200, { ok: true });
      if (call.url.startsWith('/api/monitoring/state')) return json(503, {});
      return null;
    };
    const f = await roomStateAppFixture({ route });
    t.after(() => {
      try { assert.deepEqual(globalThis.__productionFetchTrap?.calls ?? [], [], 'no production requests'); }
      finally { f.restore(); }
    });
    let tree = await f.settle();
    const badge = view => findElement(view, 'MonthlyView').props.syncBadge.props; // 대시보드 위 동기화 배지(⚙설정·청소 관리 버튼)
    badge(tree).onCleaning();
    tree = await f.settle();
    checkout = 12;                                                // 청소 관리 › 숙소 설정이 DB에 12시로 저장했다
    await findElement(tree, 'CleaningManager').props.onDataChanged(); // 저장 뒤 대시보드가 DB 값을 다시 읽는다
    findElement(f.render(), 'CleaningManager').props.onBack();
    tree = await f.settle();
    badge(tree).onSettings();
    const modal = findElement(f.render(), 'SettingsModal');
    assert.equal(modal.props.config.checkOutHour, 12, 'DB 값');

    // 그대로 저장(다른 칸만 바꿨다고 치고) → 재확인 없이 DB 값 12시를 보낸다(옛 11시로 되돌리지 않는다)
    const before = registered.length;
    const saves = [];
    const modalTree = f.renderModal({ ...modal.props, onSave: cfg => saves.push(cfg) });
    appNodes(modalTree).find(n => n.type === 'button' && n.props.children === '저장 및 동기화').props.onClick();
    assert.equal(findElement(f.renderModal({ ...modal.props, onSave: cfg => saves.push(cfg) }), 'SlotChangeConfirmDialog'), null);
    assert.equal(saves.length, 1);
    assert.equal(saves[0].checkOutHour, 12);
    const callsBefore = f.calls.length;
    await modal.props.onSave(saves[0]); await f.flush();
    assert.equal(registered.length, before + 1);
    assert.equal(registered.at(-1).checkout_hour, 12);
    const after = f.calls.slice(callsBefore).map(c => `${c.method} ${c.url}`);
    assert.ok(after.indexOf('GET /api/cleaning/properties') > after.indexOf('POST /api/cleaning/properties'),
      '⚙설정으로 저장한 뒤 DB 값을 다시 읽는다(다음에 열 때 옛 값을 보이지 않게)');
  });
});

// ── 서버: 설정 저장 때 일정 옮기기(DEC-28) — 한 건이 실패해도 나머지는 계속, 운영자 Slack 문장 ────────────────

describe('설정 저장 때 청소 일정 옮기기', () => {
  const day = d => new Date(Date.now() + d * 86_400_000);
  const kst = (date, hour) => new Date(`${new Date(date.getTime() + 9 * 3_600_000).toISOString().slice(0, 10)}T${String(hour).padStart(2, '0')}:00:00+09:00`);
  test('한 건을 옮기다 실패해도 나머지는 옮기고 실패 수를 돌려준다 — Slack 에도 남긴다', async t => {
    t.mock.method(Date, 'now', () => Date.parse('2026-12-04T00:00:00Z'));
    const jobs = [10, 20, 30].map((d, i) => ({ id: `j${i}`, status: 'PENDING', checkout_at: kst(day(d), 11), cleaning_end_at: kst(day(d), 14), cleaner_name: null }));
    const updates = [];
    const db = { query: async (sql, params) => {
      if (sql.includes('FROM cleaning_jobs j LEFT JOIN cleaners')) return { rows: jobs };
      updates.push(params);
      if (params[0] === 'j1') throw Object.assign(new Error('connection reset'), { code: '08006' });
      return { rowCount: 1, rows: [] };
    } };
    const result = await moveFutureJobsToSlot(db, { propertyId: 'P', checkoutHour: 12, durationHours: 3 });
    assert.deepEqual(updates, [
      ['j0', '2026-12-14T03:00:00.000Z', '2026-12-14T06:00:00.000Z', '2026-12-14T02:00:00.000Z'],
      ['j1', '2026-12-24T03:00:00.000Z', '2026-12-24T06:00:00.000Z', '2026-12-24T02:00:00.000Z'],
      ['j2', '2027-01-03T03:00:00.000Z', '2027-01-03T06:00:00.000Z', '2027-01-03T02:00:00.000Z'],
    ], '실패 뒤에도 이어서 새 시작·끝 시각과 변경 전 퇴실 시각을 전달한다');
    assert.deepEqual({ moved: result.moved, failed: result.failed, kept: result.kept.length }, { moved: 2, failed: 1, kept: 0 });
    assert.match(describeSlotChange('파주201', result, { checkoutHour: 12, durationHours: 3 }), /1건은 옮기다 실패했어요\(옛 시간 그대로\)/);
  });

  test('새 시간이 이미 지난 요청 전 일정(오늘 퇴실을 더 이르게)은 옮기지 않고 알린다 — 옮기면 요청이 안 나간다', async t => {
    const now = Date.parse('2026-12-14T03:30:00Z'); // 한국 12:30
    t.mock.method(Date, 'now', () => now);
    const today = { id: 'today', status: 'PENDING', checkout_at: '2026-12-14T04:00:00Z', cleaning_end_at: '2026-12-14T07:00:00Z', cleaner_name: null }; // 13시
    const updates = [];
    const db = { query: async (sql, params) => {
      if (sql.includes('FROM cleaning_jobs j LEFT JOIN cleaners')) return { rows: [today] };
      updates.push(params); return { rowCount: 1, rows: [] };
    } };
    const result = await moveFutureJobsToSlot(db, { propertyId: 'P', checkoutHour: 11, durationHours: 3 });
    assert.deepEqual(updates, [], '옮기지 않는다');
    assert.equal(result.moved, 0);
    assert.match(describeSlotChange('파주201', result, { checkoutHour: 11, durationHours: 3 }), /12\/14\(요청 전 — 새 시간이 이미 지나 못 옮김\)/);
  });

  test('Slack 문장 — 새 시간대, 옮긴 수, 옛 시간 그대로 둔 일정(배정·요청 중·수동배정), 칸은 자동으로 안 바뀐다', () => {
    const text = describeSlotChange('파주201', { moved: 1, kept: [
      { checkout_at: '2026-12-14T02:00:00Z', status: 'ASSIGNED', cleaner_name: '김담당' },
      { checkout_at: '2026-12-20T02:00:00Z', status: 'NOTIFYING_VIP_1', cleaner_name: null },
      { checkout_at: '2026-12-27T02:00:00Z', status: 'ESCALATED', cleaner_name: null },
    ] }, { checkoutHour: 12, durationHours: 2.5 });
    assert.match(text, /파주201 청소 시간대가 12시~14시 30분로 바뀌었어요 — 요청 전 청소 일정 1건을 새 시간으로 옮겼어요/);
    assert.match(text, /옛 시간 그대로 둔 청소 일정 3건 — 담당자와 시간을 맞춰 주세요: 12\/14\(김담당 배정\), 12\/20\(요청 중\), 12\/27\(수동배정 필요\)/);
    assert.match(text, /예약 캘린더 칸\(블로커\)과 구글 예약 일정 시간은 자동으로 바뀌지 않아요/);
  });
});
