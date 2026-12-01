/**
 * s115 — 매일 Airbnb 예약 가져오기(RF-20) + 청소가 있는 날은 칸이 열려 있다(DEC-26, 예전 DEC-07 "요청 날 연다"를 대체) 연결 계약
 *
 * 사용자 상황: 예약 가져오기가 정해진 시간 없이(대시보드가 열려 있을 때·"예약 확정" 메일·수동) 돌아, 화면을 안 열면 취소·날짜 변경이
 * 반영되지 않았다. 이제 아침 8시·밤 10시 정기 작업이 요청 작업보다 먼저 예약을 가져온다. 추가·변경·취소가 청소 일정·칸·요청까지
 * 이어지는지는 tests/integration/s115.reservation-changes-sql.test.js 가, 칸 규칙(청소가 있는 날)은 tests/integration/s158 이
 * 실제 SQL 로 돌려 확인한다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as calendar from '../../server/cleaning/_calendar.js';

const read = rel => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const cron = read('api/cron/[...slug].js');

// 정기 작업 순서(아침: 예약 가져오기 → 브리핑·요청 작업, 15일엔 월간 작업 → 요청 작업 / 밤: 예약 가져오기 → 요청 작업)와 가져오기 실패
// 격리는 s34·s80 이 실제 크론 핸들러로, 예약 확정 메일의 다시 가져오기는 s36 이, 수동 가져오기는 아래 실행 시험이 본다(TCR-05)

describe('청소가 있는 날은 칸이 열려 있다 (DEC-26)', () => {
  // 15일 월간 작업이 칸을 지우지 않는 것은 tests/integration/s158 이, 첫 요청과 함께 그날 칸을 여는 것은 매일 요청 작업(s36)·
  // 수동 발송(아래 실행 시험)이 본다(TCR-05)
  test('청소가 있는데 칸이 아직 막힌 날은 매일 요청 작업이 실제로 연다 — 실행해서 확인(12월 퇴실 날처럼 예전 규칙으로 막힌 날 포함)', async () => {
    const { parse } = await import('@babel/parser');
    const ast = parse(cron, { sourceType: 'module' });
    const node = ast.program.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'handleCleaningFollowup');
    const opened = [];
    const db = { query: async () => ({ rows: [] }) };
    const deps = {
      recoverInitialDeliveries: async () => 0, advanceJob: async () => ({ ok: true }), makeCronBlockerDeleter: () => async () => {},
      getVipFollowupJobs: async () => ({ rows: [] }), isCheckoutCancelled: async () => false, notify: async () => ({}),
      buildSmsRemind: () => '', postSlack: async () => true, getPropertyConfig: async () => null, kv: {},
      openCleaningSlot: async (_db, { propertyId, date }) => { opened.push(`${propertyId}/${date}`); return true; },
      listBlockedCleaningDays: async target => {
        assert.equal(target, db, '같은 DB 연결로 찾는다');
        return [{ property_id: '파주201', day: '2026-12-14' }, { property_id: '파주201', day: '2026-12-20' }];
      },
      console: { error() {} },
    };
    const handler = new Function(...Object.keys(deps), `return (${cron.slice(node.start, node.end)});`)(...Object.values(deps));
    const res = { status() { return this; }, json(body) { this.body = body; return this; } };
    await handler(db, res);
    assert.deepEqual(opened, ['파주201/2026-12-14', '파주201/2026-12-20']);
  });
});

describe('칸을 일괄로 막는 곳은 청소가 있는 날을 막지 않는다', () => {
  // 15일 월간 작업(tests/integration/s158)과 수동 일괄 생성(s30 실제 핸들러)이 청소 있는 날을 막기 전에 건너뛰는 것은 실행 시험이 본다(TCR-05)
  test('판단은 한국 날짜로, 고른 날짜 안에서만 — 규칙 자체(취소·퇴실 없어진 요청 전 일정 제외)는 s158 이 실제 SQL 로 확인', async () => {
    let captured;
    const days = await calendar.cleaningDaysToKeepOpen({ query: async (sql, params) => {
      captured = { sql, params };
      return { rows: [{ day: '2026-12-14' }] };
    } }, '파주201', ['2026-12-14', '2026-12-15']);
    assert.deepEqual([...days], ['2026-12-14']);
    assert.match(captured.sql, /AT TIME ZONE 'Asia\/Seoul'/);
    assert.deepEqual(captured.params, ['파주201', ['2026-12-14', '2026-12-15']]);
  });
});

describe('칸 열기 — 구글에서 지워졌을 때만 기록을 지운다(실패하면 다시 열 수 있게)', () => {
  function fakeDb({ blocker = { event_id: 'evt-1' }, calendarId = 'calendar-1' } = {}) {
    const deleted = [];
    return { deleted, query: async (sql, params) => {
      if (sql.includes('SELECT event_id FROM property_calendar_blockers')) return { rows: blocker ? [blocker] : [] };
      if (sql.includes('SELECT google_calendar_id')) return { rows: [{ google_calendar_id: calendarId }] };
      if (sql.includes('DELETE FROM property_calendar_blockers')) { deleted.push(params); return { rowCount: 1, rows: [] }; }
      throw new Error(`예상하지 못한 쿼리: ${sql.slice(0, 50)}`);
    } };
  }
  const kv = { get: async () => null, set: async () => {} };
  /** 가짜 구글: 토큰 발급 성공 여부와 칸(이벤트) 삭제 응답 코드를 정한다. 다른 주소는 막는다 */
  async function withGoogle({ tokenOk, eventStatus = 204 }, run) {
    const previous = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      const target = String(url);
      calls.push({ target, method: options?.method });
      if (target.includes('oauth2')) return { ok: tokenOk, json: async () => (tokenOk ? { access_token: 'fake-token', expires_in: 3600 } : { error: 'invalid_grant' }) };
      if (target.includes('/events/')) return { ok: eventStatus < 300, status: eventStatus };
      throw new Error(`막힌 외부 요청: ${target}`);
    };
    try { return await run(calls); } finally { globalThis.fetch = previous; }
  }

  // 토큰은 모듈 안에 잠시 보관되므로 "토큰 실패"를 먼저 본다
  test('구글 연결(토큰)이 실패하면 칸 기록을 남긴다 — 다음 요청 작업이 다시 연다', async () => {
    const db = fakeDb();
    await withGoogle({ tokenOk: false }, async () => {
      await assert.rejects(calendar.openCleaningSlot(db, { propertyId: '파주201', date: '2026-11-29', kv }));
    });
    assert.deepEqual(db.deleted, [], '기록을 지우지 않는다');
  });

  test('구글이 칸 삭제를 거절하면(500) 칸 기록을 남긴다', async () => {
    const db = fakeDb();
    await withGoogle({ tokenOk: true, eventStatus: 500 }, async calls => {
      await assert.rejects(calendar.openCleaningSlot(db, { propertyId: '파주201', date: '2026-11-29', kv }));
      assert.ok(calls.some(c => c.target.includes('/events/evt-1') && c.method === 'DELETE'));
    });
    assert.deepEqual(db.deleted, []);
  });

  test('구글에서 지워지면(또는 이미 없으면) 그때 기록도 지운다', async () => {
    for (const status of [204, 404]) {
      const db = fakeDb();
      await withGoogle({ tokenOk: true, eventStatus: status }, async () => {
        assert.equal(await calendar.openCleaningSlot(db, { propertyId: '파주201', date: '2026-11-29', kv }), true);
      });
      assert.deepEqual(db.deleted, [['파주201', '2026-11-29', 'evt-1']], `구글 응답 ${status}`);
    }
  });

  test('구글 캘린더가 없는 숙소는 열 칸이 없으므로 기록만 지우고, 막힌 기록이 없으면 아무것도 안 한다', async () => {
    const noCalendar = fakeDb({ calendarId: null });
    assert.equal(await calendar.openCleaningSlot(noCalendar, { propertyId: 'p', date: '2026-11-29', kv }), true);
    assert.deepEqual(noCalendar.deleted, [['p', '2026-11-29', 'evt-1']]);
    const nothing = fakeDb({ blocker: null });
    assert.equal(await calendar.openCleaningSlot(nothing, { propertyId: 'p', date: '2026-11-29', kv }), false);
    assert.deepEqual(nothing.deleted, []);
  });
});

// TCR-05: 예전엔 api 파일에 `advanceJob(db, job, { deleteBlocker: makeBlockerDeleter() })`·`filterPropertyId: property_id` 같은 글자가
// 있는지만 봤다. 이제 함수를 꺼내 실행한다(매일 요청 작업 쪽은 s36 이 실제 핸들러로 본다).
describe('수동 발송·수동 예약 가져오기 (실제 함수)', async () => {
  const { extractFunction } = await import('../helpers/sourceCode.js');
  const { toKstDateKey } = await import('../../server/cleaning/_dispatch.js');
  const API = 'api/cleaning/[...slug].js';

  test('운영자가 직접 첫 요청을 보내면 그날 칸을 연다 — 날짜는 한국 날짜(한국 오전 9시 전 퇴실도 그날)', async () => {
    const opened = [];
    const db = { query: async () => ({ rows: [{ id: 'j1', property_id: '파주201', status: 'PENDING', data_origin: 'REAL', checkout_at: '2026-12-14T23:30:00Z' }] }) };
    const makeBlockerDeleter = extractFunction(API, 'makeBlockerDeleter', {
      db, kv: {}, toKstDateKey, openCleaningSlot: async (_db, { propertyId, date }) => { opened.push(`${propertyId}/${date}`); },
    });
    const dispatchJob = extractFunction(API, 'dispatchJob', {
      db, makeBlockerDeleter, canAccessProperty: () => true,
      advanceJob: async (_db, job, options) => { await options?.deleteBlocker?.(job); return { ok: true }; },
      sendJson: (_res, code, body) => ({ code, body }),
    });
    await dispatchJob({}, 'j1', { all: true });
    assert.deepEqual(opened, ['파주201/2026-12-15'], '퇴실 2026-12-15 08:30(한국) — UTC 날짜(12-14)로 열면 다른 날 칸이 열린다');
  });

  test('숙소를 지정한 수동 예약 가져오기는 그 숙소만, 지정이 없으면 전체를 가져온다', async () => {
    const filters = [];
    const handleIcalSync = extractFunction(API, 'handleIcalSync', {
      readBody: async (req) => req.body, isAdminScope: () => true, canAccessProperty: () => true,
      db: { query: async () => ({ rows: [{ property_id: '파주201', ical_url: 'https://example.invalid/feed.ics' }] }) },
      syncAllPropertiesIcal: async (_db, options) => { filters.push(options.filterPropertyId); },
      repairCalendarAssignments: async () => ({ scanned: 0, repaired: 0 }), kv: {}, console,
      sendJson: (_res, code, body) => ({ code, body }),
    });
    assert.equal((await handleIcalSync({ method: 'POST', body: { property_id: '파주201' } }, {}, { all: true })).code, 200);
    assert.equal((await handleIcalSync({ method: 'POST', body: {} }, {}, { all: true })).code, 200);
    assert.deepEqual(filters, ['파주201', null]);
  });
});
