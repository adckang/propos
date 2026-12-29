/**
 * s198 — 감시가 멈추면 서버가 안다: 브리핑·결산 맨 위 한 줄(DM-Q1) + 워처 응답 점검 DM-23·지금 바로 1회(DM-Q3, 2026-12-29 사용자 결정)
 *
 * 사용자 상황: 2026-12-21쯤 집의 Pi(워처)가 멈췄다 — 운영 DB에 Pi 기록이 12-20 15:00 뒤로 없고, 서버가 집 HA에 닿는 길도
 * Cloudflare 530으로 실패했다. 그사이 손님 체류 넷과 청소 넷이 감지·기기 제어 없이 지나갔는데 8일 동안 아무도 몰랐다.
 * 감시를 감시하는 장치(DM-17·DM-18·외부 하트비트)가 모두 Pi 반영 뒤에만 돌았고, 멈춘 Pi 는 자기가 멈췄다고 말하지 못한다.
 *
 * 이제 서버가 Pi 바깥에서 묻는다(지금 Pi에도 있는 GET /api/monitoring/state — 공유키를 붙인다). 아침·밤 정기 작업과
 * Cloudflare 터널 상태 알림(s199) 때. 끊긴 곳을 가른다 — 530 집 터널, 502·504 워처 프로그램, HA 연결, 공유키 거절.
 * 숙소마다 DM-23 을 남기고(실제 SQL 은 s199 통합 시험), 멈추면 지금 바로 1회(사람이 챙길 다음 일정 + 조치 안내),
 * 돌아오면 "다시 정상" 한 번과 왜 멈췄는지(Pi 가 다시 켜진 시각). 브리핑·결산 맨 위에는 멈춘 동안 숙소마다 한 줄.
 * 데이터 흐름: 서버 → (공유키) → Pi 상태 조회 → DM-23 정비 항목(Postgres) → Slack 지금 바로 1회 · 브리핑·결산 한 줄.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkWatchersNow, cloudflareAlertSummary, hasCloudflareWebhookSecret, recoveryCause, watcherStopLines,
} from '../../server/watcherLiveness.js';
import { VERDICT, WATCHER_RESPONSE, runDeviceCheck } from '../../src/domain/deviceHealthDomain.js';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';

const URL_A = 'https://watcher-a.invalid';
const URL_B = 'https://watcher-b.invalid';
const ENV = { PROPOS_WATCHER_URL: `${URL_A}/`, PROPOS_PI_SECRET: 'fixture-pi-secret' };
const LAST = new Date('2026-12-20T06:00:00.000Z'); // 12-20 15:00 KST
const NOW = new Date('2026-12-29T23:00:00.000Z'); // 12-30 08:00 KST — 아침 정기 작업
const STOPPED = '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요';

const line = (what, when, ask, { name = '파주201', next = '' } = {}) =>
  `⚠ ${name ? `${name} ` : ''}감시가 멈춰 있어요 — ${what}${when}. ${STOPPED}${next}. ${ask}`;
const WHEN = '(마지막 Pi 기록 12-20 15:00)';
const UNREACHABLE = line('Pi가 응답하지 않아요', WHEN, 'Pi 전원·집 인터넷을 확인해 주세요');
const TUNNEL = line('집 터널 연결이 끊겼어요(Pi 꺼짐·집 인터넷·터널 프로그램 중 하나)', WHEN, 'Pi 전원·집 인터넷을 확인해 주세요');
const WATCHER = line('Pi와 집 인터넷은 살아 있는데 워처 프로그램이 응답하지 않아요', WHEN, 'Pi에서 워처를 다시 시작해 주세요');
const HA_OFF = line('Pi가 HA에 붙어 있지 않아요', WHEN, 'HA와 집 인터넷을 확인해 주세요');
const REJECTED = '⚠ 파주201 감시 상태를 확인하지 못했어요 — Pi가 서버 요청을 거절했어요(마지막 Pi 기록 12-20 15:00). '
  + '서버와 Pi의 공유키를 확인해 주세요';

/** Pi가 기록을 보낸 숙소와 마지막 기록 시각, 예약 — 실제 SQL 은 통합 시험(s198·s199 integration)이 본다 */
function fakeDb(rows = [{ property_id: '파주201', last_at: LAST }], { reservations = [] } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (rows instanceof Error) throw rows;
      if (/property_reservations/.test(sql)) return { rows: reservations };
      return { rows };
    },
  };
}

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const brief = results => results.map(({ status, properties }) => ({ status, properties }));

function fakeFetch(answer) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return typeof answer === 'function' ? answer(url, init, calls.length) : answer;
  };
  impl.calls = calls;
  return impl;
}

/** 정비 항목 저장(DM-23) 가짜 — 부른 값을 남기고 정한 결과를 돌려준다 */
function fakeRecord(outcome = {}) {
  const calls = [];
  const impl = async (db, input, options) => {
    calls.push({ input, options });
    return { alerts: [], stoppedSince: null, recovery: null, ...(typeof outcome === 'function' ? outcome(input) : outcome) };
  };
  impl.calls = calls;
  return impl;
}

function fakeNotify(result = { sent: true }) {
  const calls = [];
  const impl = async (text, options) => {
    calls.push({ text, options });
    if (result instanceof Error) throw result;
    return result;
  };
  impl.calls = calls;
  return impl;
}

const run = (fetchImpl, { db = fakeDb(), env = ENV, timeoutMs, record = fakeRecord(), notify = fakeNotify(), release = async () => true, ...rest } = {}) =>
  watcherStopLines(db, { env, fetchImpl, timeoutMs, record, notify, release, now: () => NOW, log: () => {}, ...rest });

describe('감시 멈춤 한 줄 — Pi에 지금 상태를 묻는다', () => {
  test('Pi가 응답하지 않으면(연결 실패) 숙소 이름과 마지막 Pi 기록 시각으로 한 줄 — 공유키를 붙여 상태 조회 한 번', async () => {
    const fetchImpl = fakeFetch(() => { throw new TypeError('fetch failed'); });
    assert.deepEqual(await run(fetchImpl), [UNREACHABLE]);
    assert.equal(fetchImpl.calls.length, 1);
    const [{ url, init }] = fetchImpl.calls;
    assert.equal(url, `${URL_A}/api/monitoring/state`, '끝의 / 를 떼고 상태 조회 주소로');
    assert.equal(init.headers['x-pi-secret'], 'fixture-pi-secret', 'Pi는 공유키가 없는 요청을 401로 거절한다(RF-21)');
    assert.ok(init.signal instanceof AbortSignal, '응답 없는 Pi를 끝없이 기다리지 않는다');
  });

  test('제한 시간 안에 답이 없어도 응답하지 않는 것이다', async () => {
    const fetchImpl = fakeFetch((url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    }));
    assert.deepEqual(await run(fetchImpl, { timeoutMs: 20 }), [UNREACHABLE]);
  });

  test('끊긴 곳을 가른다 — Cloudflare 530 은 집 터널(Pi 꺼짐·집 인터넷·터널 프로그램), 502·504 는 워처 프로그램(Pi·인터넷은 살아 있음)', async () => {
    assert.deepEqual(await run(fakeFetch(json({}, 530))), [TUNNEL]);
    assert.deepEqual(await run(fakeFetch(json({}, 502))), [WATCHER]);
    assert.deepEqual(await run(fakeFetch(json({}, 504))), [WATCHER]);
  });

  test('Pi는 답했지만 HA에 붙어 있지 않으면(wsConnected false) — 감지·제어가 멈춘 것은 같다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ wsConnected: false, roomState: {} }))), [HA_OFF]);
  });

  test('Pi가 답하고 HA에 붙어 있으면 줄이 없다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ wsConnected: true }))), []);
  });

  test('HA 연결 값이 없는 응답은 멈춤으로 단정하지 않는다(모르는 것을 멈췄다고 적지 않는다)', async () => {
    assert.deepEqual(await run(fakeFetch(json({ roomState: {} }))), []);
  });

  test('그 밖의 오류 응답(500·503)·읽을 수 없는 응답은 상태를 받지 못한 것 — 응답하지 않는 것과 같다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ error: 'x' }, 500))), [UNREACHABLE]);
    assert.deepEqual(await run(fakeFetch(json({}, 503))), [UNREACHABLE]);
    const badBody = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
    assert.deepEqual(await run(fakeFetch(badBody)), [UNREACHABLE]);
    assert.deepEqual(await run(fakeFetch(json(null))), [UNREACHABLE], '객체가 아닌 응답');
  });

  test('Pi가 서버 요청을 거절하면(401·403) 공유키를 보라고 한다 — 전원·인터넷 문제가 아니다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ error: 'Unauthorized' }, 401))), [REJECTED]);
    assert.deepEqual(await run(fakeFetch(json({ error: 'Forbidden' }, 403))), [REJECTED]);
  });

  test('Pi 주소가 설정돼 있지 않으면 묻지 않고 줄도 없다(볼 Pi가 없다)', async () => {
    const fetchImpl = fakeFetch(json({ wsConnected: false }));
    const record = fakeRecord();
    assert.deepEqual(await run(fetchImpl, { env: {}, record }), []);
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(record.calls.length, 0);
  });

  test('숙소마다 맡은 Pi가 따로면(PROPOS_WATCHER_URLS) 주소마다 한 번 묻고, 멈춘 Pi의 숙소만 적는다', async () => {
    // 파주202는 숙소별 주소에만 있고 Pi 기록이 아직 없다(새로 붙인 숙소)
    const env = { ...ENV, PROPOS_WATCHER_URLS: JSON.stringify({ '논현 E호': URL_B, 파주202: `${URL_A}/` }) };
    const db = fakeDb([
      { property_id: '논현 E호', last_at: new Date('2026-12-28T01:30:00.000Z') },
      { property_id: '파주201', last_at: LAST },
    ]);
    const fetchImpl = fakeFetch(url => (url.startsWith(URL_B) ? json({ wsConnected: true }) : json({}, 503)));
    const lines = await run(fetchImpl, { db, env });
    assert.deepEqual(fetchImpl.calls.map(c => c.url).sort(), [`${URL_A}/api/monitoring/state`, `${URL_B}/api/monitoring/state`],
      '같은 Pi를 두 번 묻지 않는다');
    assert.deepEqual(lines, [
      UNREACHABLE,
      line('Pi가 응답하지 않아요', '(Pi 기록이 아직 없어요)', 'Pi 전원·집 인터넷을 확인해 주세요', { name: '파주202' }),
    ]);
  });

  test('어느 숙소인지 모르는 Pi(기록이 한 번도 없음)가 멈춰도 줄을 빼지 않는다 — 숙소 이름 없이 알린다', async () => {
    const record = fakeRecord();
    const lines = await run(fakeFetch(json({}, 503)), { db: fakeDb([]), record });
    assert.deepEqual(lines, [line('Pi가 응답하지 않아요', '', 'Pi 전원·집 인터넷을 확인해 주세요', { name: null })]);
    assert.equal(record.calls.length, 0, '숙소를 모르면 정비 항목을 남길 곳이 없다');
  });

  test('DB를 읽지 못해도 Pi는 묻는다 — 멈췄으면 숙소 이름·시각 없이 한 줄(줄이 빠지면 "알림 없음 = 정상"으로 읽힌다)', async () => {
    const lines = await run(fakeFetch(() => { throw new TypeError('fetch failed'); }), { db: fakeDb(new Error('db down')) });
    assert.deepEqual(lines, [line('Pi가 응답하지 않아요', '', 'Pi 전원·집 인터넷을 확인해 주세요', { name: null })]);
    const env = { ...ENV, PROPOS_WATCHER_URLS: JSON.stringify({ '논현 E호': URL_B }) };
    const named = await run(fakeFetch(url => (url.startsWith(URL_B) ? json({}, 500) : json({ wsConnected: true }))),
      { db: fakeDb(new Error('db down')), env });
    assert.deepEqual(named, [line('Pi가 응답하지 않아요', '', 'Pi 전원·집 인터넷을 확인해 주세요', { name: '논현 E호' })],
      '숙소별 주소에 적힌 이름은 DB 없이도 안다');
  });

  test('마지막 Pi 기록은 Pi가 보낸 실제 기록만 센다 — 서버가 쓴 문제 기록·가상 숙소는 빼고', async () => {
    const db = fakeDb();
    await run(fakeFetch(json({ wsConnected: true })), { db });
    assert.equal(db.calls.length, 1, '정상이면 예약을 읽지 않는다');
    const [{ sql, params }] = db.calls;
    assert.match(sql, /FROM events/);
    assert.match(sql, /data_origin\s*=\s*'REAL'/);
    assert.match(sql, /source_system\s*=\s*\$1/);
    assert.deepEqual(params, ['HA_WATCHER']);
  });

  test('던지지 않는다 — 감시 확인이 실패해도 브리핑·결산은 나가야 한다', async () => {
    const db = { query() { throw new Error('sync throw'); } };
    const fetchImpl = () => { throw new Error('sync throw'); };
    await assert.doesNotReject(watcherStopLines(db, { env: ENV, fetchImpl, log: () => {} }));
    await assert.doesNotReject(run(fakeFetch(json({}, 530)), { record: async () => { throw new Error('pool down'); } }));
    assert.deepEqual(await run(fakeFetch(json({}, 530)), { record: async () => { throw new Error('pool down'); } }), [TUNNEL],
      '정비 항목을 못 남겨도 줄은 나온다');
  });
});

describe('정비 항목 DM-23 — 숙소마다 남기고, 서버가 처음 확인한 시각과 사람이 챙길 일정을 줄에 붙인다', () => {
  test('숙소마다 지금 결과를 남긴다 — 멈춤도 정상도(정상이어야 열린 멈춤이 닫힌다), 판정 시각과 함께', async () => {
    const record = fakeRecord();
    await run(fakeFetch(json({}, 530)), { record });
    await run(fakeFetch(json({ wsConnected: true })), { record });
    assert.deepEqual(record.calls.map(c => [c.input.propertyId, c.input.response]), [['파주201', 'tunnelDown'], ['파주201', 'ok']]);
    assert.equal(record.calls[0].options.now, NOW);
    assert.equal(typeof record.calls[0].input.explainRecovery, 'function');
  });

  test('열린 멈춤 항목이 있으면 그 시각을 "처음 확인"으로 — 마지막 Pi 기록은 멈춘 시각이 아니다(조용한 날엔 기록이 없다)', async () => {
    const record = fakeRecord({ stoppedSince: '2026-12-29T13:00:00.000Z' });
    assert.deepEqual(await run(fakeFetch(json({}, 530)), { record }),
      [line('집 터널 연결이 끊겼어요(Pi 꺼짐·집 인터넷·터널 프로그램 중 하나)', '(12-29 22:00에 처음 확인 · 마지막 Pi 기록 12-20 15:00)', 'Pi 전원·집 인터넷을 확인해 주세요')]);
  });

  test('멈춘 동안 지나갈 일정(앞으로 사흘의 실제 퇴실·입실, 이른 순 셋까지)을 줄에 붙인다', async () => {
    const db = fakeDb(undefined, { reservations: [
      { check_in: '2026-12-31T06:00:00.000Z', check_out: '2027-01-01T02:00:00.000Z' }, // 12-31 15:00 입실 · 01-01 11:00 퇴실
      { check_in: '2026-12-28T06:00:00.000Z', check_out: '2026-12-30T02:00:00.000Z' }, // 체류 중 — 12-30 11:00 퇴실만
      { check_in: '2027-01-01T06:00:00.000Z', check_out: '2027-01-02T02:00:00.000Z' }, // 01-01 15:00 입실 — 넷째라 빠진다
      { check_in: '2027-01-05T06:00:00.000Z', check_out: '2027-01-06T02:00:00.000Z' }, // 사흘 밖
    ] });
    const lines = await run(fakeFetch(json({}, 530)), { db });
    assert.deepEqual(lines, [line('집 터널 연결이 끊겼어요(Pi 꺼짐·집 인터넷·터널 프로그램 중 하나)', WHEN, 'Pi 전원·집 인터넷을 확인해 주세요',
      { next: ' — 다음 일정 12-30 11:00 퇴실 · 12-31 15:00 입실 · 01-01 11:00 퇴실' })]);
    const reservationQuery = db.calls.find(c => /property_reservations/.test(c.sql));
    assert.match(reservationQuery.sql, /status='ACTIVE' AND data_origin='REAL'/, '취소된 예약·가상 숙소는 빼고');
    assert.deepEqual(reservationQuery.params, ['파주201', NOW.toISOString(), new Date(NOW.getTime() + 72 * 3_600_000).toISOString()]);
  });
});

describe('지금 바로 1회 — 멈춤 한 번, 다시 정상 한 번', () => {
  const stopAlert = { kind: 'watch_stopped', checkId: 'DM-23', text: '[파주201] 🔧 감시 멈춤 — 워처: 집 터널 연결이 끊겼어요', notificationId: 'n1', release: { itemId: 1 } };
  const recoveredAlert = { kind: 'watch_recovered', checkId: 'DM-23', text: '[파주201] ✅ 감시 다시 정상 — 워처', notificationId: 'n2', release: { itemId: 1 } };

  test('멈춤 알림에는 사람이 챙길 다음 일정과 조치 안내(감시가 멈춤) 링크가 붙는다', async () => {
    const notify = fakeNotify();
    const db = fakeDb(undefined, { reservations: [{ check_in: '2026-12-28T06:00:00.000Z', check_out: '2026-12-30T02:00:00.000Z' }] });
    await run(fakeFetch(json({}, 530)), { db, notify, record: fakeRecord({ alerts: [stopAlert] }) });
    assert.deepEqual(notify.calls, [{ text: `${stopAlert.text} · 사람이 챙길 다음 일정: 12-30 11:00 퇴실`, options: { runbook: 'watcher-stopped' } }]);
  });

  test('다시 정상 알림에는 왜 멈췄는지(Pi 가 다시 켜진 시각)가 붙는다 — 조치 안내는 없다', async () => {
    const notify = fakeNotify();
    await run(fakeFetch(json({ wsConnected: true })), { notify, record: fakeRecord({ alerts: [recoveredAlert], recovery: { cause: 'Pi가 12-30 07:55에 다시 켜졌어요 — 멈춘 동안 전원이 꺼졌던 것으로 보여요' } }) });
    assert.deepEqual(notify.calls, [{ text: `${recoveredAlert.text} · Pi가 12-30 07:55에 다시 켜졌어요 — 멈춘 동안 전원이 꺼졌던 것으로 보여요`, options: { runbook: undefined } }]);
  });

  test('함께 고른 다른 감시 멈춤(DM-17·18)은 그대로 보낸다', async () => {
    const notify = fakeNotify();
    const dm18 = { kind: 'watch_stopped', checkId: 'DM-18', text: '[파주201] 🔧 감시 멈춤 — 워처: 점검이 멈춰 있어요', notificationId: 'n3' };
    await run(fakeFetch(json({}, 530)), { notify, record: fakeRecord({ alerts: [dm18] }) });
    assert.deepEqual(notify.calls, [{ text: dm18.text, options: { runbook: undefined } }]);
  });

  test('못 보냈으면(실패·예외) 알림 표시를 지워 다음 확인이 다시 보낸다 — Slack 이 설정돼 있지 않아 건너뛴 것은 그대로', async () => {
    for (const [result, released] of [[{ sent: false, skipped: false }, 1], [new Error('slack down'), 1], [{ sent: false, skipped: true }, 0], [{ sent: true }, 0]]) {
      const released_ = [];
      await run(fakeFetch(json({}, 530)), {
        notify: fakeNotify(result), record: fakeRecord({ alerts: [stopAlert] }), release: async (db, alert) => { released_.push(alert.notificationId); },
      });
      assert.equal(released_.length, released, JSON.stringify(result?.message ?? result));
    }
  });

  test('항목을 남기며 넘긴 "왜 멈췄나" 함수는 Pi 가 알려 준 켜진 시각을 쓴다', async () => {
    const record = fakeRecord();
    await run(fakeFetch(json({ wsConnected: true, hostBootedAt: '2026-12-29T22:55:00.000Z', watcherStartedAt: '2026-12-29T22:56:00.000Z' })), { record });
    assert.equal(record.calls[0].input.explainRecovery('2026-12-29T13:00:00.000Z'), 'Pi가 12-30 07:55에 다시 켜졌어요 — 멈춘 동안 전원이 꺼졌던 것으로 보여요');
  });
});

describe('다시 묻기 — 터널이 돌아온 직후 워처가 아직 켜지는 중일 수 있다(웹훅)', () => {
  test('응답이 없으면 기다렸다가 다시 묻고, 답하면 멈춤으로 남기지 않는다', async () => {
    const sleeps = [];
    const fetchImpl = fakeFetch((url, init, n) => (n < 3 ? json({}, 502) : json({ wsConnected: true })));
    const record = fakeRecord();
    const { lines, results } = await checkWatchersNow(fakeDb(), {
      env: ENV, fetchImpl, record, notify: fakeNotify(), retries: 2, retryDelayMs: 8_000, sleep: async ms => { sleeps.push(ms); }, now: () => NOW, log: () => {},
    });
    assert.equal(fetchImpl.calls.length, 3);
    assert.deepEqual(sleeps, [8_000, 8_000]);
    assert.deepEqual(lines, []);
    assert.deepEqual(brief(results), [{ status: 'ok', properties: 1 }], '웹훅 응답에는 주소 없이 결과만');
    assert.doesNotMatch(JSON.stringify(results), /invalid|https?:/, '층 결과에도 주소가 없다');
    assert.deepEqual(record.calls.map(c => c.input.response), ['ok']);
  });

  test('끝내 답이 없으면 마지막 결과로 남긴다 / 처음부터 답하면 다시 묻지 않는다 / 정기 작업은 다시 묻지 않는다', async () => {
    const opts = fetchImpl => ({ env: ENV, fetchImpl, record: fakeRecord(), notify: fakeNotify(), sleep: async () => {}, now: () => NOW, log: () => {} });
    const starting = fakeFetch(json({}, 504));
    assert.deepEqual(brief((await checkWatchersNow(fakeDb(), { ...opts(starting), retries: 2 })).results), [{ status: 'watcherDown', properties: 1 }]);
    assert.equal(starting.calls.length, 3);
    const haStarting = fakeFetch((url, init, n) => json({ wsConnected: n >= 2 }));
    assert.deepEqual(brief((await checkWatchersNow(fakeDb(), { ...opts(haStarting), retries: 2 })).results), [{ status: 'ok', properties: 1 }], '막 켜진 워처는 HA 에 붙는 데 몇 초 걸린다');
    const up = fakeFetch(json({ wsConnected: true }));
    await checkWatchersNow(fakeDb(), { ...opts(up), retries: 2 });
    assert.equal(up.calls.length, 1);
    const cron = fakeFetch(json({}, 502));
    await checkWatchersNow(fakeDb(), opts(cron));
    assert.equal(cron.calls.length, 1);
  });

  test('터널이 끊겼거나(530) 요청을 거절했거나 응답이 없으면 다시 묻지 않는다 — 기다려도 그대로라 웹훅 응답만 늦어진다', async () => {
    for (const reply of [json({}, 530), json({}, 401), json({}, 500), () => { throw new TypeError('fetch failed'); }]) {
      const fetchImpl = fakeFetch(reply);
      const sleeps = [];
      await checkWatchersNow(fakeDb(), { env: ENV, fetchImpl, record: fakeRecord(), notify: fakeNotify(), retries: 2, sleep: async ms => { sleeps.push(ms); }, now: () => NOW, log: () => {} });
      assert.equal(fetchImpl.calls.length, 1);
      assert.deepEqual(sleeps, []);
    }
  });
});

describe('왜 멈췄나 — 서버가 멈춤을 처음 확인한 시각과 Pi 가 다시 켜진 시각', () => {
  const STOP = '2026-12-29T13:00:00.000Z'; // 12-29 22:00 KST
  test('Pi 가 멈춤 뒤에 켜졌으면 전원, 워처만 다시 시작됐으면 워처, 둘 다 그 전부터면 인터넷·터널', () => {
    assert.equal(recoveryCause({ hostBootedAt: '2026-12-29T22:55:00.000Z', watcherStartedAt: '2026-12-29T22:56:00.000Z' }, STOP),
      'Pi가 12-30 07:55에 다시 켜졌어요 — 멈춘 동안 전원이 꺼졌던 것으로 보여요');
    assert.equal(recoveryCause({ hostBootedAt: '2026-12-01T00:00:00.000Z', watcherStartedAt: '2026-12-29T22:56:00.000Z' }, STOP),
      'Pi는 켜져 있었고 워처 프로그램이 12-30 07:56에 다시 시작됐어요');
    assert.equal(recoveryCause({ hostBootedAt: '2026-12-01T00:00:00.000Z', watcherStartedAt: '2026-12-01T00:01:00.000Z' }, STOP),
      'Pi와 워처는 계속 켜져 있었어요 — 집 인터넷이나 터널이 끊겼던 것으로 보여요');
  });

  test('서버가 확인하기 15분 안쪽 전에 켜진 것도 멈춘 동안 켜진 것으로 본다(확인은 조금 늦다), 그보다 전이면 아니다', () => {
    assert.match(recoveryCause({ hostBootedAt: '2026-12-29T12:46:00.000Z' }, STOP), /다시 켜졌어요/);
    assert.match(recoveryCause({ hostBootedAt: '2026-12-29T12:44:00.000Z' }, STOP), /계속 켜져 있었어요/);
  });

  test('옛 워처(켜진 시각을 주지 않음)·멈춘 시각 모름이면 가르지 않는다', () => {
    assert.equal(recoveryCause({ hostBootedAt: null, watcherStartedAt: null }, STOP), null);
    assert.equal(recoveryCause(null, STOP), null);
    assert.equal(recoveryCause({ hostBootedAt: '2026-12-29T22:55:00.000Z' }, null), null);
  });
});

describe('DM-23 판정 — 서버가 물은 결과', () => {
  test('응답하면 정상, 끊긴 곳마다 조치 필요와 그 이유, 할 일 문장이 붙는다', () => {
    assert.equal(runDeviceCheck('DM-23', { watcherResponse: WATCHER_RESPONSE.ok }).verdict, VERDICT.OK);
    const reasons = {
      tunnelDown: '집 터널 연결이 끊겼어요 — Pi 꺼짐·집 인터넷·터널 프로그램 중 하나',
      watcherDown: 'Pi와 집 인터넷은 살아 있는데 워처 프로그램이 응답하지 않아요',
      unreachable: '워처가 응답하지 않아요',
      haDisconnected: '워처가 HA에 붙어 있지 않아요',
      rejected: '워처가 서버 요청을 거절했어요 — 서버와 Pi의 공유키가 달라요',
    };
    for (const [response, reason] of Object.entries(reasons)) {
      const r = runDeviceCheck('DM-23', { watcherResponse: response });
      assert.deepEqual([r.verdict, r.reason], [VERDICT.ACTION, reason], response);
      assert.match(r.todo, /돌아올 때까지 퇴실·입실·청소를 직접 챙기세요/);
    }
  });

  test('물을 수 없었으면(주소 없음·모르는 값) 측정 불가 — 멈췄다고 단정하지 않는다', () => {
    assert.equal(runDeviceCheck('DM-23', {}).verdict, VERDICT.UNMEASURABLE);
    assert.equal(runDeviceCheck('DM-23', { watcherResponse: 'maybe' }).verdict, VERDICT.UNMEASURABLE);
  });
});

describe('Cloudflare 터널 알림 — 비밀값과 로그', () => {
  test('비밀값 헤더(cf-webhook-auth)가 서버 값과 같을 때만 — 서버 값이 없으면 누구도 통과하지 못한다', () => {
    const env = { PROPOS_CF_WEBHOOK_SECRET: 'fixture-cf-secret' };
    assert.equal(hasCloudflareWebhookSecret({ 'cf-webhook-auth': 'fixture-cf-secret' }, env), true);
    for (const headers of [{}, { 'cf-webhook-auth': 'wrong' }, { 'cf-webhook-auth': '' }, { 'x-pi-secret': 'fixture-cf-secret' }]) {
      assert.equal(hasCloudflareWebhookSecret(headers, env), false, JSON.stringify(headers));
    }
    assert.equal(hasCloudflareWebhookSecret({ 'cf-webhook-auth': 'anything' }, {}), false);
  });

  test('로그에는 알림 종류·시작/끝만 — 계정·정책 번호·본문 문장은 남기지 않는다', () => {
    assert.equal(cloudflareAlertSummary({ alert_type: 'tunnel_health_event', alert_event: 'ALERT_STATE_EVENT_START', account_id: 'acc-123', text: '터널 X 끊김' }),
      'tunnel_health_event ALERT_STATE_EVENT_START');
    assert.equal(cloudflareAlertSummary({ text: 'Hello World! This is a test message' }), '종류 모름(시험 알림일 수 있음)');
    assert.equal(cloudflareAlertSummary({ alert_type: 'https://evil.invalid/x y' }), '종류 모름(시험 알림일 수 있음)', '정해진 글자 밖은 버린다');
    assert.equal(cloudflareAlertSummary(null), '종류 모름(시험 알림일 수 있음)');
  });
});

describe('실제 정기 작업 — 브리핑·결산 맨 위에 감시 멈춤 줄', () => {
  const REPORT = { morning: /일일 브리핑/, evening: /일일 결산/ };
  const reportOf = (fixture, action) => fixture.calls.find(call => call.name === 'postSlack' && REPORT[action].test(call.args[0])).args;

  async function runCron(t, action, behavior = {}) {
    const { default: handler } = await actualCronModule();
    t.mock.method(Date, 'now', () => Date.parse('2026-12-28T23:30:00.000Z'));
    const fixture = installCronIO({ behavior });
    t.after(() => fixture.restore());
    const res = cronResponse();
    await handler({ method: 'GET', url: `/api/cron/${action}`, query: {}, headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
    return { fixture, res };
  }

  for (const action of ['morning', 'evening']) {
    test(`${action}: 멈춘 Pi의 줄이 제목 바로 아래에 오고 조치 안내가 붙는다`, async t => {
      const { fixture, res } = await runCron(t, action, { watcherStopLines: async () => [UNREACHABLE] });
      assert.equal(res.code, 200);
      assert.equal(fixture.calls.filter(call => call.name === 'watcherStopLines').length, 1, '정기 작업마다 한 번 묻는다');
      const [text, options] = reportOf(fixture, action);
      const lines = text.split('\n');
      assert.match(lines[0], REPORT[action]);
      assert.equal(lines[1], UNREACHABLE, '맨 위 — 다른 숫자보다 먼저 보이게');
      assert.match(lines.at(-1), /^→ /, '대시보드 링크는 그대로 마지막 줄');
      assert.deepEqual([options?.runbook].flat(), ['watcher-stopped']);
    });

    test(`${action}: 예약 가져오기 실패 줄도 있으면 두 안내가 같이 간다`, async t => {
      const { fixture } = await runCron(t, action, {
        watcherStopLines: async () => [UNREACHABLE],
        syncAllPropertiesIcal: async () => ({ failed: [{ propertyId: '파주201', error: new Error('x') }] }),
      });
      const [text, options] = reportOf(fixture, action);
      assert.match(text, /예약을 가져오지 못했어요/);
      assert.deepEqual([options.runbook].flat().sort(), ['reservation-import', 'watcher-stopped']);
    });

    test(`${action}: Pi가 정상이면 줄도 안내도 없다`, async t => {
      const { fixture } = await runCron(t, action, { watcherStopLines: async () => [] });
      const [text, options] = reportOf(fixture, action);
      assert.doesNotMatch(text, /감시가 멈춰/);
      assert.deepEqual([options?.runbook ?? []].flat(), []);
    });

    test(`${action}: 워처에 먼저 묻고 DM-18 을 본다 — 한 멈춤에 알림 하나면 끊긴 곳·다음 일정이 담긴 워처 응답 알림이 가야 한다`, async t => {
      const { fixture } = await runCron(t, action);
      const order = fixture.calls.map(call => call.name).filter(name => name === 'watcherStopLines' || name === 'runDeviceWatchdog');
      assert.deepEqual(order, ['watcherStopLines', 'runDeviceWatchdog']);
    });

    test(`${action}: 감시 확인이 뜻밖에 실패해도 브리핑·결산은 나간다`, async t => {
      const { fixture, res } = await runCron(t, action, { watcherStopLines: new Error('fixture liveness failure') });
      assert.equal(res.code, 200);
      assert.doesNotMatch(reportOf(fixture, action)[0], /fixture liveness failure/);
    });
  }
});
