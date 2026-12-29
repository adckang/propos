/**
 * s198 — 감시가 멈추면 아침 브리핑·밤 결산 맨 위에 한 줄 (기기 DM-Q1, 2026-12-29 사용자 결정)
 *
 * 사용자 상황: 2026-12-21쯤 집의 Pi(워처)가 멈췄다 — 운영 DB에 Pi 기록이 12-20 15:00 뒤로 없고, 서버가 집 HA에 닿는 길도
 * Cloudflare 530으로 실패했다. 그사이 손님 체류 넷과 청소 넷이 감지·기기 제어 없이 지나갔는데 8일 동안 아무도 몰랐다.
 * 정기 작업은 워처가 응답하지 않으면 숙소 목록을 빈 목록으로 받아 "보낼 곳 없음"으로 조용히 넘어갔고, 감시 멈춤 알림
 * (DM-17·DM-18·외부 하트비트)은 Pi 반영 뒤에만 돈다.
 *
 * 이제 아침·밤 정기 작업이 워처에 지금 상태를 묻는다(지금 Pi에도 있는 GET /api/monitoring/state — 공유키를 붙인다).
 * 응답이 없거나 HA에 붙어 있지 않으면 그 브리핑·결산 맨 위에 숙소마다 한 줄과 조치 안내 링크. 계속 멈춰 있으면
 * 하루 두 번 남고, 돌아오면 사라진다 — 예약 가져오기 실패 한 줄(DEC-40)과 같은 방식.
 * 데이터 흐름: 서버 정기 작업 → (공유키) → Pi 상태 조회 → 실패면 events 표의 마지막 Pi 기록 시각을 붙여 한 줄 → Slack 브리핑·결산.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { watcherStopLines } from '../../server/watcherLiveness.js';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';

const URL_A = 'https://watcher-a.invalid';
const URL_B = 'https://watcher-b.invalid';
const ENV = { PROPOS_WATCHER_URL: `${URL_A}/`, PROPOS_PI_SECRET: 'fixture-pi-secret' };
const LAST = new Date('2026-12-20T06:00:00.000Z'); // 12-20 15:00 KST

const UNREACHABLE = '⚠ 파주201 감시가 멈춰 있어요 — Pi가 응답하지 않아요(마지막 Pi 기록 12-20 15:00). '
  + '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요. Pi 전원·집 인터넷을 확인해 주세요';
const HA_OFF = '⚠ 파주201 감시가 멈춰 있어요 — Pi가 HA에 붙어 있지 않아요(마지막 Pi 기록 12-20 15:00). '
  + '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요. HA와 집 인터넷을 확인해 주세요';
const REJECTED = '⚠ 파주201 감시 상태를 확인하지 못했어요 — Pi가 서버 요청을 거절했어요(마지막 Pi 기록 12-20 15:00). '
  + '서버와 Pi의 공유키를 확인해 주세요';

/** Pi가 기록을 보낸 숙소와 마지막 기록 시각 — 실제 SQL 은 통합 시험(s198 integration)이 본다 */
function fakeDb(rows = [{ property_id: '파주201', last_at: LAST }]) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (rows instanceof Error) throw rows;
      return { rows };
    },
  };
}

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function fakeFetch(answer) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return typeof answer === 'function' ? answer(url, init) : answer;
  };
  impl.calls = calls;
  return impl;
}

const run = (fetchImpl, { db = fakeDb(), env = ENV, timeoutMs } = {}) =>
  watcherStopLines(db, { env, fetchImpl, timeoutMs, log: () => {} });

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

  test('Pi는 답했지만 HA에 붙어 있지 않으면(wsConnected false) — 감지·제어가 멈춘 것은 같다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ wsConnected: false, roomState: {} }))), [HA_OFF]);
  });

  test('Pi가 답하고 HA에 붙어 있으면 줄이 없다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ wsConnected: true }))), []);
  });

  test('HA 연결 값이 없는 응답은 멈춤으로 단정하지 않는다(모르는 것을 멈췄다고 적지 않는다)', async () => {
    assert.deepEqual(await run(fakeFetch(json({ roomState: {} }))), []);
  });

  test('오류 응답(500)·읽을 수 없는 응답은 상태를 받지 못한 것 — 응답하지 않는 것과 같다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ error: 'x' }, 500))), [UNREACHABLE]);
    const badBody = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
    assert.deepEqual(await run(fakeFetch(badBody)), [UNREACHABLE]);
  });

  test('Pi가 서버 요청을 거절하면(401·403) 공유키를 보라고 한다 — 전원·인터넷 문제가 아니다', async () => {
    assert.deepEqual(await run(fakeFetch(json({ error: 'Unauthorized' }, 401))), [REJECTED]);
    assert.deepEqual(await run(fakeFetch(json({ error: 'Forbidden' }, 403))), [REJECTED]);
  });

  test('Pi 주소가 설정돼 있지 않으면 묻지 않고 줄도 없다(볼 Pi가 없다)', async () => {
    const fetchImpl = fakeFetch(json({ wsConnected: false }));
    assert.deepEqual(await run(fetchImpl, { env: {} }), []);
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('숙소마다 맡은 Pi가 따로면(PROPOS_WATCHER_URLS) 주소마다 한 번 묻고, 멈춘 Pi의 숙소만 적는다', async () => {
    // 파주202는 숙소별 주소에만 있고 Pi 기록이 아직 없다(새로 붙인 숙소)
    const env = { ...ENV, PROPOS_WATCHER_URLS: JSON.stringify({ '논현 E호': URL_B, 파주202: `${URL_A}/` }) };
    const db = fakeDb([
      { property_id: '논현 E호', last_at: new Date('2026-12-28T01:30:00.000Z') },
      { property_id: '파주201', last_at: LAST },
    ]);
    const fetchImpl = fakeFetch(url => (url.startsWith(URL_B) ? json({ wsConnected: true }) : json({}, 502)));
    const lines = await run(fetchImpl, { db, env });
    assert.deepEqual(fetchImpl.calls.map(c => c.url).sort(), [`${URL_A}/api/monitoring/state`, `${URL_B}/api/monitoring/state`],
      '같은 Pi를 두 번 묻지 않는다');
    assert.deepEqual(lines, [
      UNREACHABLE,
      '⚠ 파주202 감시가 멈춰 있어요 — Pi가 응답하지 않아요(Pi 기록이 아직 없어요). '
        + '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요. Pi 전원·집 인터넷을 확인해 주세요',
    ]);
  });

  test('어느 숙소인지 모르는 Pi(기록이 한 번도 없음)가 멈춰도 줄을 빼지 않는다 — 숙소 이름 없이 알린다', async () => {
    const lines = await run(fakeFetch(json({}, 503)), { db: fakeDb([]) });
    assert.deepEqual(lines, ['⚠ 감시가 멈춰 있어요 — Pi가 응답하지 않아요. '
      + '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요. Pi 전원·집 인터넷을 확인해 주세요']);
  });

  test('DB를 읽지 못해도 Pi는 묻는다 — 멈췄으면 숙소 이름·시각 없이 한 줄(줄이 빠지면 "알림 없음 = 정상"으로 읽힌다)', async () => {
    const lines = await run(fakeFetch(() => { throw new TypeError('fetch failed'); }), { db: fakeDb(new Error('db down')) });
    assert.deepEqual(lines, ['⚠ 감시가 멈춰 있어요 — Pi가 응답하지 않아요. '
      + '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요. Pi 전원·집 인터넷을 확인해 주세요']);
    const env = { ...ENV, PROPOS_WATCHER_URLS: JSON.stringify({ '논현 E호': URL_B }) };
    const named = await run(fakeFetch(url => (url.startsWith(URL_B) ? json({}, 500) : json({ wsConnected: true }))),
      { db: fakeDb(new Error('db down')), env });
    assert.deepEqual(named, ['⚠ 논현 E호 감시가 멈춰 있어요 — Pi가 응답하지 않아요. '
      + '퇴실·입실·청소를 자동으로 확인하지 못하고 기기도 제어하지 못해요. Pi 전원·집 인터넷을 확인해 주세요'],
      '숙소별 주소에 적힌 이름은 DB 없이도 안다');
  });

  test('마지막 Pi 기록은 Pi가 보낸 실제 기록만 센다 — 서버가 쓴 문제 기록·가상 숙소는 빼고', async () => {
    const db = fakeDb();
    await run(fakeFetch(json({ wsConnected: true })), { db });
    assert.equal(db.calls.length, 1);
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

    test(`${action}: 감시 확인이 뜻밖에 실패해도 브리핑·결산은 나간다`, async t => {
      const { fixture, res } = await runCron(t, action, { watcherStopLines: new Error('fixture liveness failure') });
      assert.equal(res.code, 200);
      assert.doesNotMatch(reportOf(fixture, action)[0], /fixture liveness failure/);
    });
  }
});
