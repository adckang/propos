/**
 * s184 — 화면이 부르는 예약 가져오기(POST /api/cleaning/ical-sync)가 실제로 예약을 저장하고, 실패하면 실패라고 답한다 (2026-12-15).
 *
 * 사용자 상황: 대시보드를 열어 두면 15분마다, 설정 화면의 동기화 버튼을 누르면 바로 Airbnb 예약을 가져온다. 2026-11-24 부터 이 길만
 * 매번 실패했다 — 새 일정 수를 세려고 DB 연결(pg Pool)을 { ...db } 로 복사하면서 클래스에 붙은 connect 가 빠졌다. 화면에는 "동기화 완료 —
 * 신규 0건"으로 나와 아무도 몰랐고, 취소·날짜 변경은 아침·밤 정기 작업까지 늦어졌다. 예전 시험의 가짜 DB 는 connect 가 객체에 직접 있어
 * 복사해도 남았다 — 그래서 여기서는 pg Pool 처럼 클래스에 둔다.
 * 실제 API 핸들러와 실제 가져오기 코드를 돌린다. DB·피드만 가짜다.
 */
import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, { _setDbForTest } from '../../api/cleaning/[...slug].js';
import { createSessionToken, COOKIE_NAME } from '../../server/auth/operatorAuth.js';
import { useEnv, useFetch, useGlobal } from '../helpers/sandbox.js';

const SECRET = 's'.repeat(32);
const FEED = 'https://ical.example.invalid/calendar/ical/1.ics?s=feed-secret';
const DAY = 86_400_000;
const icalDay = days => new Date(Date.now() + 9 * 3_600_000 + days * DAY).toISOString().slice(0, 10).replaceAll('-', '');
const CALENDAR = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:stay-1@airbnb.com', `DTSTART;VALUE=DATE:${icalDay(38)}`,
  `DTEND;VALUE=DATE:${icalDay(40)}`, 'SUMMARY:Reserved', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

/** pg Pool 과 같은 모양 — query·connect 가 객체가 아니라 클래스에 붙어 있다 */
class PoolLike {
  statements = [];
  constructor({ failOn } = {}) { this.failOn = failOn; }
  async query(sql, params = []) {
    this.statements.push(sql);
    if (this.failOn && sql.includes(this.failOn)) throw new Error('fixture storage failure');
    const rows = value => ({ rows: value, rowCount: value.length });
    if (sql.includes('FROM property_cleaning_config')) {
      return rows([{ property_id: '파주201', name: '파주201', data_origin: 'REAL', ical_url: FEED, checkout_hour: 11, cleaning_duration_hours: 2.5 }]);
    }
    if (sql.includes('SELECT NOW()')) return rows([{ now: new Date() }]);
    if (sql.includes('INSERT INTO property_stays')) return rows([{ id: 'stay-1' }]);
    if (sql.includes('INSERT INTO property_reservations')) return rows([{ stay_id: 'stay-1' }]);
    if (sql.includes('INSERT INTO cleaning_obligations')) return rows([{ id: 'obligation-1', checkout_at: params[2], created_at: new Date() }]);
    if (sql.includes('INSERT INTO cleaning_jobs')) return { rows: [], rowCount: 1 };
    return rows([]);
  }
  async connect() { return { query: (sql, params) => this.query(sql, params), release() {} }; }
}

async function sync(t, { pool, feed = async () => new Response(CALENDAR) }) {
  useEnv(t, { PROPOS_AUTH_MODE: 'enforce', PROPOS_ADMIN_PASSWORD: 'admin-pass-123', PROPOS_SESSION_SECRET: SECRET, PROPOS_DATA_PROFILE: 'hybrid',
    KV_REST_API_URL: undefined, KV_REST_API_TOKEN: undefined, PROPOS_SLACK_WEBHOOK: undefined });
  const logs = [];
  for (const level of ['error', 'warn', 'log']) useGlobal(t, console, level, line => logs.push(String(line)));
  useFetch(t, async url => { assert.equal(String(url), FEED, '피드 말고는 부르지 않는다'); return feed(); });
  _setDbForTest(pool);
  const req = { method: 'POST', url: '/api/cleaning/ical-sync', query: { slug: 'ical-sync' },
    headers: { cookie: `${COOKIE_NAME}=${createSessionToken({ PROPOS_SESSION_SECRET: SECRET })}` },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ property_id: '파주201' })); } };
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }, end() {} };
  await handler(req, res);
  return { res, logs };
}

describe('화면이 부르는 예약 가져오기', () => {
  afterEach(() => _setDbForTest(null));

  test('예약과 청소 일정을 저장하고 새 일정 수를 돌려준다 — DB 연결이 pg Pool 이어도', async t => {
    const pool = new PoolLike();
    const { res, logs } = await sync(t, { pool });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, property_id: '파주201', created: 1, assignmentRepair: { scanned: 0, repaired: 0 } });
    assert.ok(pool.statements.some(sql => sql.includes('INSERT INTO property_reservations')), '예약 저장');
    assert.ok(pool.statements.includes('COMMIT'), '한 트랜잭션으로');
    assert.doesNotMatch(logs.join('\n'), /예약 가져오기 실패/);
  });

  for (const [label, options] of [
    ['저장이 실패하면', { pool: () => new PoolLike({ failOn: 'INSERT INTO property_reservations' }) }],
    ['피드가 오류를 답하면', { pool: () => new PoolLike(), feed: async () => new Response('down', { status: 503 }) }],
    // 200 이어도 달력이 아니면 예약을 가져온 게 아니다 — 예전엔 로그만 남고 "완료 — 신규 0건"이었다
    ['피드가 200 으로 오류 페이지를 주면', { pool: () => new PoolLike(), feed: async () => new Response('<html>Service unavailable</html>') }],
    ['피드에 닿지 못하면', { pool: () => new PoolLike(), feed: async () => { throw new Error(`connect failed ${FEED}`); } }],
  ]) test(`${label} "완료"가 아니라 고정 문장 + 요청 번호로 알린다(원인·캘린더 주소는 응답에 없다)`, async t => {
    const { res, logs } = await sync(t, { pool: options.pool(), ...(options.feed ? { feed: options.feed } : {}) });
    assert.equal(res.statusCode, 200, '담당자 복구 등 나머지는 그대로 했다');
    assert.match(res.body.importError, /^예약을 가져오지 못했어요 \(요청 번호 req_[0-9a-f]{12}\)$/);
    assert.equal(res.body.requestId, res.headers['X-Request-Id']);
    assert.ok(res.body.importError.includes(res.body.requestId));
    assert.equal(res.body.created, 0);
    assert.doesNotMatch(JSON.stringify(res.body), /fixture|feed-secret|ical\.example|503/);
    assert.match(logs.join('\n'), new RegExp(res.body.requestId), '원인은 같은 요청 번호로 서버 로그에');
    assert.doesNotMatch(logs.join('\n'), /feed-secret/);
  });

  test('중간에 잘린 달력은 온 만큼 저장하되 실패로 알린다 — 빠진 예약이 있을 수 있다', async t => {
    const pool = new PoolLike();
    const { res } = await sync(t, { pool, feed: async () => new Response(CALENDAR.replace(/\r\nEND:VCALENDAR$/, '')) });
    assert.equal(res.body.created, 1);
    assert.ok(pool.statements.includes('COMMIT'), '온 예약은 저장했다');
    assert.match(res.body.importError, /^예약을 가져오지 못했어요 \(요청 번호 req_[0-9a-f]{12}\)$/);
  });
});
