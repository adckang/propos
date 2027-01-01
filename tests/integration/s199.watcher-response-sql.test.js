// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s199.watcher-response-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·Pi·Slack 은 쓰지 않는다(Pi 응답·Slack 은 가짜).
/**
 * s199 — 서버가 직접 물은 워처 응답(DM-23)을 실제 SQL 로 (기기 DM-Q3, 2026-12-29 사용자 결정 — docs/device_maintenance.md 13절 11번).
 *
 * 실제 사고(2026-12-21~29): Pi 반영 전(점검 기록이 한 번도 없음)에 Pi 가 통째로 멈췄다. DM-18 은 "시작 전"이라 조용했고 8일 동안
 * 아무도 몰랐다. 이제 서버가 물은 결과(DM-23)는 반영 전에도 지금 바로 1회로 알리고, 같은 멈춤은 다시 알리지 않으며, 돌아오면
 * "다시 정상" 한 번과 왜 멈췄는지를 닫힌 항목 이력에 남긴다. 함께 열려 있는 DM-18 은 여전히 알리지 않는다. 가상 숙소는 알리지 않는다.
 * 실제 checkWatchersNow → recordWatcherResponse → 연습용 DB.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { recordWatcherResponse, runDeviceWatchdog } from '../../server/deviceHealthStore.js';
import { checkWatchersNow } from '../../server/watcherLiveness.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const PROPERTY = 'fixture-property';
const H = 3_600_000;
const ENV = { PROPOS_WATCHER_URLS: JSON.stringify({ [PROPERTY]: 'https://watcher.invalid' }), PROPOS_PI_SECRET: 'fixture-pi-secret' };
const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const FIRST_SEEN = /\((\d\d-\d\d \d\d:\d\d)에 처음 확인/;

async function setup(t, options) {
  const f = await createCleaningSqlFixture(options);
  t.after(() => f.close());
  const base = new Date((await f.pool.query('SELECT NOW() AS now')).rows[0].now).getTime();
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,power_type,connection_path)
    VALUES($1,'binary_sensor.fixture_door','현관 문 센서','A','battery','tuya_cloud')`, [PROPERTY]);
  const items = async checkId => (await f.pool.query(
    'SELECT * FROM device_maintenance_items WHERE property_id=$1 AND check_id=$2 ORDER BY opened_at', [PROPERTY, checkId])).rows;
  const sent = [];
  const check = (reply, at, home = null) => checkWatchersNow(f.pool, {
    env: ENV, fetchImpl: async () => reply, now: () => new Date(at), log: () => {},
    notify: async (text, opts) => { sent.push({ text, runbook: opts?.runbook }); return { sent: true }; },
    ...(home ? { homeSignals: { get: async () => home } } : {}),
  });
  return { f, base, items, sent, check };
}

test('Pi 반영 전에 Pi 가 멈춤 → DM-23 지금 바로 한 번(DM-18 은 조용), 계속 멈춰도 다시 보내지 않고, 돌아오면 다시 정상 한 번 + 왜 멈췄나', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, items, sent, check } = await setup(t);
  // 반영 전: 정기 작업의 DM-18 이 "점검 기록이 한 번도 오지 않았어요"로 열렸지만 알리지 않았다
  const [never] = await runDeviceWatchdog(f.pool, { now: new Date(base - 12 * H) });
  assert.deepEqual([never.verdict, never.alerts], ['action', []]);
  // 손님 체류 중 — 10시간 뒤 퇴실(사람이 챙길 일정)
  await f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,source_system) VALUES($1,'stay-1',$2,$3,'ICAL')`,
    [PROPERTY, new Date(base - 20 * H).toISOString(), new Date(base + 10 * H).toISOString()]);

  // ① Cloudflare 알림 → 서버가 묻는다: 집 터널 끊김(530)
  const first = await check(answer({}, 530), base);
  assert.equal(first.lines.length, 1);
  assert.match(first.lines[0], /^⚠ fixture-property 감시가 멈춰 있어요 — 집 터널 연결이 끊겼어요\(Pi 꺼짐·집 인터넷·터널 프로그램 중 하나\)\(\d\d-\d\d \d\d:\d\d에 처음 확인\)\. /);
  assert.match(first.lines[0], / — 다음 일정 \d\d-\d\d \d\d:\d\d 퇴실\. Pi 전원·집 인터넷을 확인해 주세요$/);
  assert.equal(sent.length, 1, 'DM-23 한 번만 — DM-18 은 여전히 반영 전이라 조용하다');
  assert.match(sent[0].text, /^\[fixture-property\] 🔧 감시 멈춤 — Pi 점검: 집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나 · 할 일: .+ · 사람이 챙길 다음 일정: \d\d-\d\d \d\d:\d\d 퇴실$/);
  assert.equal(sent[0].runbook, 'watcher-stopped');
  const [opened] = await items('DM-23');
  assert.deepEqual([opened.status, opened.verdict, opened.target_ref], ['open', 'action', 'hub:watcher']);
  assert.deepEqual(opened.history.map(h => h.event), ['opened', 'notified']);
  assert.deepEqual((await items('DM-18'))[0].history.map(h => h.event), ['opened'], 'DM-18 은 함께 골라도 알리지 않는다');

  // ② 아침 정기 작업 — 아직 멈춤(이번엔 워처 프로그램만): 줄은 남고 알림은 다시 가지 않는다. 처음 확인 시각은 그대로
  const second = await check(answer({}, 502), base + 3 * H);
  assert.match(second.lines[0], /Pi와 집 인터넷은 살아 있는데 워처 프로그램이 응답하지 않아요/);
  assert.equal(second.lines[0].match(FIRST_SEEN)[1], first.lines[0].match(FIRST_SEEN)[1]);
  assert.equal(sent.length, 1, '시간 간격으로 반복하지 않는다');
  assert.equal((await items('DM-23'))[0].reason, 'Pi와 집 인터넷은 살아 있는데 워처 프로그램이 응답하지 않아요', '끊긴 곳이 바뀌면 이유를 고친다');

  // ③ 돌아옴 — Pi 가 멈춤을 확인한 뒤에 다시 켜졌다(전원)
  const bootedAt = new Date(base + 5 * H).toISOString();
  const third = await check(answer({ wsConnected: true, hostBootedAt: bootedAt, watcherStartedAt: bootedAt }), base + 6 * H);
  assert.deepEqual(third.lines, [], '돌아오면 줄이 사라진다');
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /^\[fixture-property\] ✅ 감시 다시 정상 — Pi 점검 \(\d+\/\d+ \d\d:\d\d부터 멈춰 있었어요\) · Pi가 \d\d-\d\d \d\d:\d\d에 다시 켜졌어요 — 멈춘 동안 전원이 꺼졌던 것으로 보여요$/);
  assert.equal(sent[1].runbook, undefined, '다시 정상엔 조치 안내가 없다');
  const [closed] = await items('DM-23');
  assert.equal(closed.status, 'auto_recovered');
  assert.deepEqual(closed.history.map(h => h.event), ['opened', 'notified', 'auto_recovered', 'recovery_cause', 'recovery_actor', 'recovery_notified']);
  assert.deepEqual(closed.history.find(h => h.event === 'recovery_actor'),
    { at: closed.history.find(h => h.event === 'recovery_actor').at, event: 'recovery_actor', actor: 'unknown', attempts: [], check: 'DM-23 워처 응답(바깥 길·워처·HA 연결)' },
    '집 안 신호가 없으면 조치자 미상 — "저절로"라고 단정하지 않는다');
  assert.match(closed.history.find(h => h.event === 'recovery_cause').reason, /^Pi가 \d\d-\d\d \d\d:\d\d에 다시 켜졌어요/, '멈춘 구간을 돌아볼 때 쓴다(DM-Q2)');

  // ④ 또 정상 — 아무것도 보내지 않는다. 물을 때마다 서버 실행 기록 하나
  await check(answer({ wsConnected: true }), base + 9 * H);
  assert.equal(sent.length, 2);
  const { rows: [runs] } = await f.pool.query(
    `SELECT COUNT(*)::int AS n FROM device_check_runs WHERE property_id=$1 AND kind='server' AND source_ref LIKE 'server:DM-23:%'`, [PROPERTY]);
  assert.equal(runs.n, 4);
});

test('Pi 점검 기록을 받은 적이 있고 DM-18 을 이미 알렸으면 DM-23 하나만 보낸다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, sent, check } = await setup(t);
  await f.pool.query(`INSERT INTO device_check_runs(property_id,kind,started_at,checks_total,ok_count,warn_count,action_count,unmeasurable_count,excluded_count,device_count,applied,source_ref,received_at)
    VALUES($1,'hourly',$2,0,0,0,0,0,0,0,true,'pi:fixture:hourly:1',$2)`, [PROPERTY, new Date(base - 30 * H).toISOString()]);
  const [watchdog] = await runDeviceWatchdog(f.pool, { now: new Date(base - 12 * H) });
  assert.deepEqual(watchdog.alerts.map(a => a.kind), ['watch_stopped'], '반영 뒤 멈춤은 정기 작업이 이미 알렸다');
  await check(answer({}, 530), base);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /— Pi 점검: 집 터널 연결이 끊겼어요 —/);
});

test('Pi 반영 뒤 한 멈춤에 알림 하나 — 웹훅이 DM-23 을 먼저 알렸으면 다음 정기 작업의 DM-18 은 조용하고, 돌아오면 다시 정상도 하나', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, items, sent, check } = await setup(t);
  await f.pool.query(`INSERT INTO device_check_runs(property_id,kind,started_at,checks_total,ok_count,warn_count,action_count,unmeasurable_count,excluded_count,device_count,applied,source_ref,received_at)
    VALUES($1,'hourly',$2,0,0,0,0,0,0,0,true,'pi:fixture:hourly:1',$2)`, [PROPERTY, new Date(base - H).toISOString()]);
  await check(answer({}, 530), base); // 03:00 Pi 멈춤 → 몇 분 안에 Cloudflare 알림
  assert.equal(sent.length, 1);
  const [watchdog] = await runDeviceWatchdog(f.pool, { now: new Date(base + 5 * H) }); // 아침 정기 작업
  assert.equal(watchdog.verdict, 'action', 'DM-18 항목은 그대로 열린다(목록·브리핑)');
  assert.deepEqual(watchdog.alerts, [], '같은 멈춤을 또 알리지 않는다');
  assert.deepEqual((await items('DM-18'))[0].history.map(h => h.event), ['opened']);
  await check(answer({ wsConnected: true }), base + 6 * H);
  assert.equal(sent.length, 2, '"다시 정상" 바로 뒤에 DM-18 "멈춤"이 따라가지 않는다 — Pi 가 점검 기록을 다시 보낼 때까지 기다린다');
  assert.match(sent[1].text, /✅ 감시 다시 정상 — Pi 점검/);
  const [soon] = await runDeviceWatchdog(f.pool, { now: new Date(base + 7 * H) });
  assert.deepEqual(soon.alerts, [], '돌아온 지 2시간 안');
  // 워처는 답하는데 2시간이 지나도 점검 기록이 오지 않으면 그건 다른 문제다 — 그때 DM-18 이 알린다
  const [later] = await runDeviceWatchdog(f.pool, { now: new Date(base + 8 * H + 60_000) });
  assert.deepEqual(later.alerts.map(a => a.kind), ['watch_stopped']);
  assert.match(later.alerts[0].message, /^🔧 감시 멈춤 — Pi 점검: 마지막 점검 기록 /);
});

test('워처 응답 경로는 감시 멈춤만 알린다 — 열린 안전 기기 이상은 HA 앱으로도 전하는 Pi 실행 경로가 맡는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, items, sent, check } = await setup(t);
  await f.pool.query(`INSERT INTO device_registry(property_id,entity_id,name,grade,safety,power_type,connection_path)
    VALUES($1,'binary_sensor.fixture_smoke','거실 연기감지기','A',true,'battery','tuya_cloud')`, [PROPERTY]);
  await f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,source_system) VALUES($1,'stay-1',$2,$3,'ICAL')`,
    [PROPERTY, new Date(base - 20 * H).toISOString(), new Date(base + 10 * H).toISOString()]);
  const seen = new Date(base - H).toISOString();
  await f.pool.query(`INSERT INTO device_maintenance_items(property_id,target_ref,check_id,status,verdict,reason,todo,opened_at,last_seen_at,history)
    VALUES($1,'binary_sensor.fixture_smoke','DM-09','open','action','떼어짐 신호 켜짐','현장에서 부착 상태를 확인하세요',$2,$2,'[{"event":"opened"}]'::jsonb)`, [PROPERTY, seen]);
  await check(answer({}, 530), base);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /감시 멈춤 — Pi 점검: 집 터널 연결이 끊겼어요/);
  assert.deepEqual((await items('DM-09'))[0].history.map(h => h.event), ['opened'], '"알림"을 남기면 HA 앱 알림이 빠진다');
});

test('가상 숙소는 멈춰도 지금 바로 알리지 않는다(항목은 남는다)', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, items, sent, check } = await setup(t, { propertyOrigin: 'SIMULATED' });
  const result = await check(answer({}, 530), base);
  assert.equal(result.lines.length, 1);
  assert.equal(sent.length, 0);
  assert.equal((await items('DM-23'))[0].status, 'open');
});

test('숙소 목록에 없는 숙소(숙소별 주소에만 있음)는 항목을 남기지 못해도 줄은 나온다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base } = await setup(t);
  const logs = [];
  const result = await checkWatchersNow(f.pool, {
    env: { PROPOS_WATCHER_URLS: JSON.stringify({ '없는 숙소': 'https://watcher.invalid' }) },
    fetchImpl: async () => answer({}, 530), now: () => new Date(base), log: line => logs.push(line), notify: async () => ({ sent: true }),
  });
  assert.equal(result.lines.length, 1);
  assert.match(result.lines[0], /^⚠ 없는 숙소 감시가 멈춰 있어요/);
  assert.ok(logs.some(line => /워처 응답을 남기지 못함 \(없는 숙소\)/.test(line)));
});

test('웹훅과 정기 작업이 겹쳐 같은 숙소를 동시에 물어도 항목 하나·알림 하나', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, items } = await setup(t);
  const outcomes = await Promise.all([0, 1].map(i =>
    recordWatcherResponse(f.pool, { propertyId: PROPERTY, response: 'tunnelDown' }, { now: new Date(base + i) })));
  assert.equal((await items('DM-23')).length, 1);
  assert.equal(outcomes.flatMap(o => o.alerts).length, 1);
  assert.equal(outcomes[0].stoppedSince, outcomes[1].stoppedSince, '두 번째도 처음 확인한 시각을 돌려준다');
});

test('Slack 이 실패하면 알림 표시를 지워 다음 확인이 다시 보낸다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, items } = await setup(t);
  const tries = [];
  const run = (ok, at) => checkWatchersNow(f.pool, {
    env: ENV, fetchImpl: async () => answer({}, 530), now: () => new Date(at), log: () => {},
    notify: async text => { tries.push(text); return { sent: ok }; },
  });
  await run(false, base);
  assert.deepEqual((await items('DM-23'))[0].history.map(h => h.event), ['opened']);
  await run(true, base + H);
  assert.equal(tries.length, 2);
  assert.deepEqual((await items('DM-23'))[0].history.map(h => h.event), ['opened', 'notified']);
});

test('누가 고쳤나(13절 14번 ⑥) — 멈춘 뒤 HA 가 SSH 애드온을 다시 시작했으면 "HA가 재시작", 그 뒤 사람이 "PROPOS 점검 중"을 켰으면 최종은 사람(시도는 둘 다)', { skip: !enabled, timeout: 120_000 }, async t => {
  const { base, items, sent, check } = await setup(t);
  const iso = ms => new Date(ms).toISOString();
  // 2027-01-01 장면: 바깥에서 502, 집 안 신호로는 SSH 애드온이 켜진 채 준비되지 않음(SSH 포트 닫힘)·같은 Pi 안에서도 연결 거절
  const inside = (at, over = {}) => ({ at: iso(at), tunnel: 'on', ssh: 'on', watcher: 'fail', probe: 'refused', sshPort: 'closed', stopFlag: 'none',
    maintenance: 'off', autoRestart: 'on', selfTest: 'ok', maintenanceAt: null, restartAt: null, ...over });
  const stop = await check(answer({}, 502), base, inside(base - 60_000));
  assert.match(stop.lines[0], /SSH 애드온이 켜진 채 준비되지 않아\(SSH 포트 닫힘\) 워처가 뜨지 못했어요/);
  assert.match(stop.lines[0], /HA가 10분 안에 SSH 애드온을 한 번 다시 시작해요 — 직접 보려면 먼저 HA 화면에서 "PROPOS 점검 중"을 켜고/);
  assert.equal(sent.length, 1, '멈춤 알림은 지금처럼 바로(13절 14번 ⑤)');

  // HA 가 10분 뒤 한 번 다시 시작 → 워처가 돌아옴
  const restartAt = base + 11 * 60_000;
  await check(answer({ wsConnected: true }), base + 15 * 60_000, inside(base + 14 * 60_000, { restartAt: iso(restartAt), sshPort: 'open', probe: 'ok' }));
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /✅ 감시 다시 정상 .* · HA가 재시작$/);
  const [first] = await items('DM-23');
  assert.equal(first.status, 'auto_recovered');
  const actor = first.history.find(h => h.event === 'recovery_actor');
  assert.deepEqual([actor.actor, actor.attempts], ['ha', [{ by: 'ha', at: iso(restartAt) }]]);

  // 다음 멈춤 — HA 가 다시 시작했지만 안 돌아왔고, 뒤에 사람이 "PROPOS 점검 중"을 켜고 고쳤다
  const again = base + 5 * H;
  await check(answer({}, 502), again, inside(again - 60_000, { restartAt: iso(restartAt) }));
  const haTry = again + 11 * 60_000;
  const personAt = again + 40 * 60_000;
  await check(answer({}, 502), again + 20 * 60_000, inside(again + 19 * 60_000, { restartAt: iso(haTry) }));
  await check(answer({ wsConnected: true }), again + 60 * 60_000,
    inside(again + 59 * 60_000, { restartAt: iso(haTry), maintenance: 'off', maintenanceAt: iso(personAt), sshPort: 'open', probe: 'ok' }));
  const second = (await items('DM-23'))[1];
  const secondActor = second.history.find(h => h.event === 'recovery_actor');
  assert.equal(secondActor.actor, 'person', 'HA 가 시도했다 실패하고 사람이 나중에 고쳤으면 최종 조치자는 사람');
  assert.deepEqual(secondActor.attempts, [{ by: 'ha', at: iso(haTry) }, { by: 'person', at: iso(personAt) }], '시도 이력은 둘 다');
  assert.match(sent.at(-1).text, / · 사람이 조치$/);
});

test('워처가 돌아오면 그 숙소의 지금 예약을 곧바로 보낸다(기기 DM-Q8) — 멈춤·계속 멈춤·계속 정상에는 보내지 않는다', { skip: !enabled, timeout: 120_000 }, async t => {
  const { f, base, items } = await setup(t);
  const pushed = [];
  const sent = [];
  const check = (reply, at, pushReservation) => checkWatchersNow(f.pool, {
    env: ENV, fetchImpl: async () => reply, now: () => new Date(at), log: () => {},
    notify: async text => { sent.push(text); return { sent: true }; },
    pushReservation: pushReservation ?? (async (db, propertyId, opts) => {
      pushed.push({ propertyId, at: opts.now.toISOString(), env: opts.env, fetchImpl: typeof opts.fetchImpl });
    }),
  });
  await check(answer({ wsConnected: true }), base - H);
  await check(answer({}, 502), base);
  await check(answer({}, 502), base + H);
  assert.deepEqual(pushed, [], '정상·멈춤·계속 멈춤에는 보내지 않는다');
  await check(answer({ wsConnected: true }), base + 2 * H);
  assert.deepEqual(pushed, [{ propertyId: PROPERTY, at: new Date(base + 2 * H).toISOString(), env: ENV, fetchImpl: 'function' }],
    '돌아온 순간 그 숙소 하나에 — 같은 워처 주소·같은 묻는 방법으로');
  await check(answer({ wsConnected: true }), base + 3 * H);
  assert.equal(pushed.length, 1, '계속 정상이면 다시 보내지 않는다(정기 작업이 따로 보낸다)');

  // 다음 멈춤 — 돌아올 때 보내기가 실패해도 복구 기록과 다시 정상 알림은 그대로 남는다
  await check(answer({}, 502), base + 4 * H);
  await check(answer({ wsConnected: true }), base + 5 * H, async () => { throw new Error('fixture push failed'); });
  const [, second] = await items('DM-23');
  assert.equal(second.status, 'auto_recovered');
  assert.match(sent.at(-1), /✅ 감시 다시 정상/);
});
