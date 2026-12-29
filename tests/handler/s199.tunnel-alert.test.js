/**
 * s199 — Cloudflare 터널 알림 받기 POST /api/events/tunnel-alert (기기 DM-Q3, 2026-12-29 사용자 결정 "PROPOS 서버로 받기"
 * — docs/device_maintenance.md 13절 11번).
 *
 * 사용자 상황: 집 Pi 가 꺼지면 Cloudflare 가 몇 분 안에 "터널 끊김"을 이 주소로 보낸다. 서버는 알림 내용을 믿지 않고(형식이 문서에
 * 없다) 워처에 직접 물어 DM-23 을 남기고, 멈췄으면 Slack 지금 바로 1회(조치 안내 링크와 함께)를 보낸다.
 * 실제 api/events 를 가짜 DB·가짜 fetch 로 돌린다(운영 DB·Pi·Slack 에 닿지 않는다):
 *   - 비밀값이 서버에 없으면 503, 머리글 비밀값이 틀리거나 없으면 401 — 둘 다 DB·Pi·Slack 을 건드리지 않는다.
 *   - 맞으면 Pi 공유키를 붙여 워처 상태를 묻고, 저장(COMMIT)이 끝난 뒤 Slack 을 보낸다. 응답에는 주소 없이 결과만.
 *   - 로그에는 알림 종류·시작/끝만 — 계정·정책 번호·본문 문장은 남기지 않는다. Cloudflare "시험 보내기"(Hello World)도 받는다.
 *   - 막 켜진 워처(502)면 8초 뒤 다시 묻는다(시간은 가짜 시계로 넘긴다).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Pool } from 'pg';
import eventsHandler from '../../api/events/[...slug].js';
import { useEnv, useFetch } from '../helpers/sandbox.js';

const CF_SECRET = 'fixture-cf-webhook-secret';
const PI_SECRET = 'fixture-pi-key';
const WATCHER = 'https://watcher.invalid';
const SLACK = 'https://hooks.slack.invalid/fixture';
const START = {
  name: 'Tunnel Health', text: '터널 fixture-tunnel 상태가 Down 으로 바뀌었어요', ts: 1767052800,
  account_id: 'fixture-account-123', policy_id: 'fixture-policy-456', policy_name: 'fixture-policy-name',
  alert_type: 'tunnel_health_event', alert_correlation_id: 'fixture-corr', alert_event: 'ALERT_STATE_EVENT_START', data: {},
};

function env(t, overrides = {}) {
  useEnv(t, {
    PROPOS_DATA_PROFILE: 'hybrid', POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none',
    PROPOS_CF_WEBHOOK_SECRET: CF_SECRET, PROPOS_PI_SECRET: PI_SECRET, PROPOS_SLACK_WEBHOOK: SLACK,
    PROPOS_WATCHER_URL: WATCHER, PROPOS_WATCHER_URLS: undefined, PROPOS_BASE_URL: 'https://propos.invalid', ...overrides,
  });
}

async function post(body, headers = { 'cf-webhook-auth': CF_SECRET }) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: 'POST', url: '/api/events/tunnel-alert', query: { slug: ['tunnel-alert'] }, headers,
  });
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; }, setHeader() {} };
  await eventsHandler(req, res);
  return res;
}

/**
 * 가짜 DB — 실제 숙소 하나(Pi 기록 있음, 반영 전이라 점검 실행 기록은 없음). DM-23 항목을 열고 닫는 것만 흉내 낸다(실제 SQL 은 s199 통합 시험).
 */
function fakeDb(t) {
  const sql = [];
  let item = null; // 열린 DM-23 항목
  const run = async text => {
    const flat = text.replace(/\s+/g, ' ').trim();
    sql.push(flat);
    if (flat.includes('FROM events') && flat.includes('MAX(server_time)')) return { rows: [{ property_id: 'fixture-property', last_at: '2026-12-20T06:00:04Z' }] };
    if (flat.includes('FROM property_reservations')) return { rows: [] };
    if (flat.startsWith("SELECT id, opened_at FROM device_maintenance_items") && flat.includes("check_id='DM-23'")) return { rows: item ? [{ id: item.id, opened_at: item.openedAt }] : [] };
    if (flat.startsWith('SELECT id, target_ref, check_id, status, verdict')) {
      return { rows: item ? [{ id: item.id, target_ref: 'hub:watcher', check_id: 'DM-23', status: 'open', verdict: 'action', deferred_until: null, closed_at: null }] : [] };
    }
    if (flat.includes('INSERT INTO device_check_runs')) return { rows: [{ id: `run-${sql.length}`, received_at: new Date().toISOString() }] };
    if (flat.startsWith('INSERT INTO device_maintenance_items')) { item = { id: 'item-23', openedAt: new Date().toISOString(), history: [{ event: 'opened' }] }; return { rows: [] }; }
    if (flat.includes('SELECT data_origin FROM property_cleaning_config')) return { rows: [{ data_origin: 'REAL' }] };
    if (flat.includes('FOR UPDATE OF i')) {
      return { rows: item && !item.history.some(h => h.event === 'notified') ? [{ id: item.id, check_id: 'DM-23', target_ref: 'hub:watcher', verdict: 'action', status: 'open',
        reason: '집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나', todo: 'Pi 전원·집 인터넷·워처를 확인하고, 돌아올 때까지 퇴실·입실·청소를 직접 챙기세요',
        opened_at: item.openedAt, history: item.history, target_name: null, safety: false }] : [] };
    }
    if (flat.startsWith('UPDATE device_maintenance_items SET history=history ||')) { item?.history.push({ event: 'notified' }); return { rows: [], rowCount: 1 }; }
    return { rows: [] };
  };
  const client = { query: run, release() {} };
  t.mock.method(Pool.prototype, 'connect', async () => client);
  t.mock.method(Pool.prototype, 'query', async text => run(text));
  t.mock.method(Pool.prototype, 'end', async () => {});
  return sql;
}

function logs(t) {
  const lines = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(globalThis.console, level, line => { lines.push(String(line)); });
  return lines;
}

describe('출입 — 우리가 정한 비밀값이 있어야 한다', () => {
  test('서버에 비밀값이 없으면 503 — DB·Pi·Slack 을 건드리지 않는다(설정 전에는 꺼져 있다)', async t => {
    env(t, { PROPOS_CF_WEBHOOK_SECRET: undefined });
    const sql = fakeDb(t);
    const fetches = [];
    useFetch(t, async url => { fetches.push(String(url)); return { ok: true, status: 200 }; });
    const res = await post(START);
    assert.equal(res.code, 503);
    assert.deepEqual([sql, fetches], [[], []]);
  });

  test('비밀값이 틀리거나 없거나 다른 머리글에 있으면 401 — DB·Pi·Slack 을 건드리지 않는다', async t => {
    env(t);
    const sql = fakeDb(t);
    const fetches = [];
    useFetch(t, async url => { fetches.push(String(url)); return { ok: true, status: 200 }; });
    for (const headers of [{}, { 'cf-webhook-auth': 'wrong' }, { 'cf-webhook-auth': `${CF_SECRET} ` }, { 'x-pi-secret': CF_SECRET }, { authorization: `Bearer ${CF_SECRET}` }]) {
      const res = await post(START, headers);
      assert.equal(res.code, 401, JSON.stringify(headers));
    }
    assert.deepEqual([sql, fetches], [[], []]);
  });
});

describe('받으면 — 워처에 직접 묻고, 멈췄으면 지금 바로 1회', () => {
  test('터널 끊김(530) → DM-23 을 남기고 저장이 끝난 뒤 Slack(조치 안내 링크), 응답엔 주소 없이 결과만', async t => {
    env(t);
    const sql = fakeDb(t);
    const lines = logs(t);
    const watcher = [];
    const slack = [];
    useFetch(t, async (url, init) => {
      const href = String(url);
      if (href.startsWith(WATCHER)) { watcher.push({ href, secret: init?.headers?.['x-pi-secret'] }); return { ok: false, status: 530, json: async () => ({}) }; }
      assert.equal(href, SLACK, '시험은 바깥 주소에 닿지 않는다');
      slack.push({ text: JSON.parse(init.body).text, committed: sql.includes('COMMIT') });
      return { ok: true, status: 200 };
    });
    const res = await post(START);
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, watchers: [{ status: 'tunnelDown', properties: 1 }] });
    assert.doesNotMatch(JSON.stringify(res.body), /invalid|https?:/, '응답에 워처 주소를 싣지 않는다');
    assert.deepEqual(watcher, [{ href: `${WATCHER}/api/monitoring/state`, secret: PI_SECRET }], '530 은 다시 묻지 않는다');
    assert.ok(sql.some(q => q.includes('INSERT INTO device_check_runs')) && sql.some(q => q.startsWith('INSERT INTO device_maintenance_items')), 'DM-23 을 남긴다');
    assert.equal(slack.length, 1);
    assert.equal(slack[0].committed, true, '저장이 끝난 뒤에 보낸다');
    const [head, ...rest] = slack[0].text.split('\n');
    assert.equal(head, '[fixture-property] 🔧 감시 멈춤 — Pi 점검: 집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나 · 할 일: Pi 전원·집 인터넷·워처를 확인하고, 돌아올 때까지 퇴실·입실·청소를 직접 챙기세요');
    assert.match(rest.join('\n'), /operator-runbook\.md#watcher-stopped/, '조치 안내 링크');
    const logged = lines.join('\n');
    assert.match(logged, /tunnel_health_event ALERT_STATE_EVENT_START/);
    assert.doesNotMatch(logged, /fixture-account-123|fixture-policy-456|fixture-policy-name|fixture-corr|fixture-tunnel|Down 으로 바뀌었어요/, '계정·정책 번호·본문 문장은 로그에 남기지 않는다');
    assert.doesNotMatch(logged, /watcher\.invalid/, '워처 주소는 로그에 남기지 않는다');

    // 같은 멈춤을 Cloudflare 가 다시 알려도(끝·시작이 짧게 반복) Slack 은 다시 가지 않는다
    const again = await post(START);
    assert.equal(again.code, 200);
    assert.equal(slack.length, 1);
  });

  test('Cloudflare "시험 보내기"(Hello World, 형식이 다름)도 200 — 워처가 정상이면 아무것도 보내지 않는다', async t => {
    env(t);
    fakeDb(t);
    const lines = logs(t);
    const slack = [];
    useFetch(t, async (url, init) => {
      if (String(url).startsWith(WATCHER)) return { ok: true, status: 200, json: async () => ({ wsConnected: true }) };
      slack.push(init?.body);
      return { ok: true, status: 200 };
    });
    const res = await post({ text: 'Hello World! This is a test message sent from https://cloudflare.com.' });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, watchers: [{ status: 'ok', properties: 1 }] });
    assert.deepEqual(slack, []);
    assert.match(lines.join('\n'), /종류 모름\(시험 알림일 수 있음\)/);
  });

  test('본문이 JSON 이 아니어도 200 — 알림 내용은 깨우는 신호일 뿐이다', async t => {
    env(t);
    fakeDb(t);
    logs(t);
    useFetch(t, async url => (String(url).startsWith(WATCHER) ? { ok: true, status: 200, json: async () => ({ wsConnected: true }) } : { ok: true, status: 200 }));
    const req = Object.assign(Readable.from([Buffer.from('not json')]), {
      method: 'POST', url: '/api/events/tunnel-alert', query: { slug: ['tunnel-alert'] }, headers: { 'cf-webhook-auth': CF_SECRET },
    });
    const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; }, setHeader() {} };
    await eventsHandler(req, res);
    assert.equal(res.code, 200);
  });

  test('터널이 막 돌아와 워처가 아직 켜지는 중(502) → 8초 뒤 다시 묻고, 답하면 정상으로 남긴다', async t => {
    env(t);
    fakeDb(t);
    logs(t);
    let asked = 0;
    useFetch(t, async url => {
      if (String(url).startsWith(WATCHER)) { asked += 1; return asked < 2 ? { ok: false, status: 502, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ wsConnected: true }) }; }
      return { ok: true, status: 200 };
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let done = false;
    const pending = post({ ...START, alert_event: 'ALERT_STATE_EVENT_END' }).finally(() => { done = true; });
    for (let i = 0; i < 50 && !done; i += 1) {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(8_000);
    }
    const res = await pending;
    assert.equal(asked, 2);
    assert.deepEqual(res.body, { ok: true, watchers: [{ status: 'ok', properties: 1 }] });
  });

  test('워처 주소가 하나도 없으면 묻지 않고 200(빈 결과)', async t => {
    env(t, { PROPOS_WATCHER_URL: undefined });
    fakeDb(t);
    logs(t);
    const fetches = [];
    useFetch(t, async url => { fetches.push(String(url)); return { ok: true, status: 200 }; });
    const res = await post(START);
    assert.deepEqual([res.code, res.body, fetches], [200, { ok: true, watchers: [] }, []]);
  });

  test('GET 은 이 경로가 아니다 — 비밀값이 맞아도 워처에 묻지 않는다', async t => {
    env(t);
    fakeDb(t);
    logs(t);
    const fetches = [];
    useFetch(t, async url => { fetches.push(String(url)); return { ok: true, status: 200 }; });
    const req = { method: 'GET', url: '/api/events/tunnel-alert', query: { slug: ['tunnel-alert'] }, headers: { 'cf-webhook-auth': CF_SECRET } };
    const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; }, setHeader() {}, end() {} };
    await eventsHandler(req, res);
    assert.notEqual(res.code, 200);
    assert.deepEqual(fetches, []);
  });
});
