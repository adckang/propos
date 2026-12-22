// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s158.cleaning-day-slots-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·구글 캘린더·알림은 쓰지 않는다.
//
// s158 — 청소가 있는 날은 칸(블로커)이 열려 있고, 청소가 없는 날만 막힌다 (DEC-26, 2026-11-29).
//
// 사용자 상황: 12월을 앞두고 파주201 예약 캘린더를 보니 12/6·12/11은 열렸는데 12/14·12/20·12/27은 막혀 있었다.
// 그때 규칙(DEC-07)은 "칸은 청소 요청을 보내는 날(청소 2주 전) 연다"여서, 요청 날이 안 된 퇴실 날은 막혀 있었다.
// 배정은 담당자가 예약 캘린더에서 직접 하고 요청은 알림일 뿐이므로, 청소가 필요한 날은 처음부터 열려 있어야 한다.
// 이 시험은 실제 SQL로 판단 규칙·15일 월간 작업(1년 앞까지 막기, DEC-27)·예약 가져오기를 돌려 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import { periodToRemainingRange } from '../../src/domain/periodDomain.js';
import { resolveServerDataProfile } from '../../src/config/dataProfile.js';
import { ADMIN_SCOPE, scopeQueryIds } from '../../server/auth/operatorAccounts.js';
import { createCleaningSqlFixture, actualCleaningModule, installDeliveryIO } from '../helpers/cleaningDeliveryFixture.js';
import { calcCleaningTimes, planJobDispatch, toKstDateKey } from '../../server/cleaning/_dispatch.js';
import { parseVEvents, airbnbEventsToReservations } from '../../src/domain/room-state/icalParser.js';
import { canReachInitially } from '../../server/cleaning/_notify.js';
import { jobCheckoutGoneColumn, reservationUidOf } from '../../server/cleaning/_reservationSync.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const calendar = enabled ? await actualCleaningModule('server/cleaning/_calendar.js') : null;
const sync = enabled ? await actualCleaningModule('server/cleaning/_icalSync.js') : null;
const slotChange = enabled ? await actualCleaningModule('server/cleaning/_slotChange.js') : null;

const PROPERTY = 'fixture-property';
const DAY = 86_400_000;
/** 오늘(한국 날짜)부터 days 일 뒤 'YYYY-MM-DD' */
const kstDate = days => new Date(Date.now() + 9 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
const at11 = day => new Date(`${day}T11:00:00+09:00`).toISOString();

async function fixture() {
  const f = await createCleaningSqlFixture();
  await f.pool.query('DELETE FROM cleaning_jobs WHERE id=$1', [f.jobId]); // 도구가 만든 지난 날짜 작업은 이 시나리오와 무관
  await f.pool.query('UPDATE property_cleaning_config SET checkout_hour=11, cleaning_duration_hours=3');
  return {
    f,
    /** 그날 퇴실 예약(상태)과 청소 일정(상태)을 만든다 — 예약 번호로 이어진다 */
    async cleaning(day, status, { reservation = 'ACTIVE' } = {}) {
      const uid = `uid-${day}`;
      if (reservation) {
        await f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,status,source_system,data_origin)
          VALUES($1,$2,$3,$4,$5,'AIRBNB_ICAL','REAL')`,
        [PROPERTY, uid, new Date(Date.parse(at11(day)) - 2 * DAY).toISOString(), at11(day), reservation]);
      }
      await f.pool.query(`INSERT INTO cleaning_jobs(property_id,reservation_uid,checkout_at,cleaning_start_at,source,data_origin,status)
        VALUES($1,$2,$3,$3,'MONTHLY_BATCH','REAL',$4)`, [PROPERTY, reservation ? uid : null, at11(day), status]);
    },
    async block(day) {
      await f.pool.query('INSERT INTO property_calendar_blockers(property_id,block_date,event_id) VALUES($1,$2,$3)', [PROPERTY, day, `evt-${day}`]);
    },
    async blocked() {
      return (await f.pool.query('SELECT block_date::text AS day FROM property_calendar_blockers WHERE property_id=$1 ORDER BY block_date', [PROPERTY]))
        .rows.map(row => row.day);
    },
  };
}

test('청소가 있는 날 판단 — 취소되지 않은 일정이 있는 날. 단 요청 전인데 퇴실이 없어진 날은 청소가 없는 날', { skip: !enabled }, async () => {
  const h = await fixture();
  try {
    const [pending, cancelled, pendingGone, requestedGone, assigned, empty] = [20, 21, 22, 23, 24, 25].map(kstDate);
    await h.cleaning(pending, 'PENDING');                                       // 요청 전(2주보다 먼 퇴실) — 12/14·20·27 같은 날
    await h.cleaning(cancelled, 'CANCELLED');                                   // 운영자가 취소(칸을 다시 막음)
    await h.cleaning(pendingGone, 'PENDING', { reservation: 'CANCELLED' });    // 손님이 취소해 퇴실이 없어짐(RF-16)
    await h.cleaning(requestedGone, 'NOTIFYING_VIP_1', { reservation: 'CANCELLED' }); // 요청이 이미 나간 날은 운영자가 정리할 때까지 그대로
    await h.cleaning(assigned, 'ASSIGNED');
    const days = await calendar.cleaningDaysToKeepOpen(h.f.pool, PROPERTY, [pending, cancelled, pendingGone, requestedGone, assigned, empty]);
    assert.deepEqual([...days].sort(), [pending, requestedGone, assigned]);
  } finally { await h.f.close(); }
});

test('청소가 있는 날 판단 — 한국 날짜 경계에서 지정한 숙소와 날짜만 반환한다', { skip: !enabled }, async t => {
  const { pool, close } = await createCleaningSqlFixture();
  t.after(close);
  const [selected, otherPropertyDay, unselected] = [10, 11, 12].map(kstDate);
  await pool.query("INSERT INTO property_cleaning_config (property_id,name) VALUES ('other-property','Other')");
  await pool.query(`INSERT INTO cleaning_jobs (property_id,checkout_at,cleaning_start_at,source,status)
    VALUES ($1,$2,$2,'MONTHLY_BATCH','ASSIGNED'),
           ('other-property',$3,$3,'MONTHLY_BATCH','ASSIGNED'),
           ($1,$4,$4,'MONTHLY_BATCH','ASSIGNED')`,
  [PROPERTY, `${selected}T00:30:00+09:00`, at11(otherPropertyDay), at11(unselected)]);

  assert.deepEqual([...await calendar.cleaningDaysToKeepOpen(pool, PROPERTY, [selected, otherPropertyDay])], [selected]);
});

test('청소가 있는데 칸이 막힌 앞으로의 날 — 매일 요청 작업이 열 목록(실제 SQL), 열고 나면 청소 없는 날만 막혀 있다', { skip: !enabled }, async () => {
  const h = await fixture();
  try {
    const [pending, cancelled, pendingGone, empty, assigned] = [16, 21, 27, 28, 30].map(kstDate);
    const past = kstDate(-3);
    await h.cleaning(pending, 'PENDING');
    await h.cleaning(cancelled, 'CANCELLED');
    await h.cleaning(pendingGone, 'PENDING', { reservation: 'CANCELLED' });
    await h.cleaning(assigned, 'ASSIGNED');
    await h.cleaning(past, 'PENDING');
    for (const day of [pending, cancelled, pendingGone, empty, assigned, past]) await h.block(day);
    // 가상(시뮬레이션) 일정은 실제 캘린더 칸을 건드리지 않는다(RF-11)
    const simulated = kstDate(18);
    await h.f.pool.query(`INSERT INTO cleaning_jobs(property_id,checkout_at,cleaning_start_at,source,data_origin,status)
      VALUES($1,$2,$2,'MONTHLY_BATCH','SIMULATED','PENDING')`, [PROPERTY, at11(simulated)]);
    await h.block(simulated);

    const rows = await calendar.listBlockedCleaningDays(h.f.pool);
    assert.deepEqual(rows.map(row => `${row.property_id}/${row.day}`).sort(), [`${PROPERTY}/${pending}`, `${PROPERTY}/${assigned}`]);

    for (const { property_id: propertyId, day } of rows) await calendar.openCleaningSlot(h.f.pool, { propertyId, date: day, kv: {} });
    assert.deepEqual(await h.blocked(), [past, simulated, cancelled, pendingGone, empty].sort(), '취소·퇴실 없어짐·청소 없는 날·지난 날·가상 일정은 그대로 막혀 있다');
  } finally { await h.f.close(); }
});

test('15일 월간 작업 — 다음 달부터 1년 앞까지 청소 없는 날만 막는다(퇴실 날·이미 있는 일정의 날·이미 막힌 날은 건너뛴다, DEC-27)', { skip: !enabled }, async t => {
  const now = new Date();
  t.mock.timers.enable({ apis: ['Date'], now });
  const h = await fixture();
  try {
    const source = readFileSync(new URL('../../api/cron/[...slug].js', import.meta.url), 'utf8');
    const node = parse(source, { sourceType: 'module' }).program.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'handleMonthlyClean');
    const days = calendar.getNextMonthDates();
    const [feedOut, feedIn, existing, cancelled] = [days[12], days[10], days[20], days[25]];
    // 이번 작업이 피드에서 받는 예약(예약 목록에는 이미 저장돼 있다 — 아침 예약 가져오기가 먼저 돈다)
    const text = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:booking-feed', `DTSTART;VALUE=DATE:${feedIn.replaceAll('-', '')}`,
      `DTEND;VALUE=DATE:${feedOut.replaceAll('-', '')}`, 'SUMMARY:Reserved', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    for (const reservation of airbnbEventsToReservations(parseVEvents(text))) {
      await h.f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,source_system,data_origin)
        VALUES($1,$2,$3,$4,'AIRBNB_ICAL','REAL')`,
      [PROPERTY, reservationUidOf(PROPERTY, reservation), reservation.checkIn.toISOString(), reservation.checkOut.toISOString()]);
    }
    await h.cleaning(existing, 'PENDING');     // 피드에는 없지만 이미 만들어진 일정(예: 앞선 예약 가져오기)
    await h.cleaning(cancelled, 'CANCELLED');  // 취소된 일정의 날은 청소가 없다
    const range = calendar.getBlockAheadDates();
    const [farCleaning, farGone, farBlocked] = [range[200], range[250], range[300]];
    await h.cleaning(farCleaning, 'PENDING');  // 몇 달 뒤 예약 — 매일 예약 가져오기가 미리 만든 일정의 날은 열린 채로
    await h.cleaning(farGone, 'PENDING', { reservation: 'CANCELLED' }); // 열려 있던 날인데 손님이 취소 — 15일 작업이 매달 다시 보므로 이번에 막는다
    await h.block(farBlocked);                 // 이미 막힌 날(예: 지난 15일 작업)은 다시 막지 않는다
    await h.f.pool.query("UPDATE property_cleaning_config SET ical_url='https://example.invalid/feed.ics', google_calendar_id='fixture-calendar'");

    const made = [];
    const deps = { ...calendar, calcCleaningTimes, planJobDispatch, toKstDateKey, sameDayJobAtOtherTime: slotChange.sameDayJobAtOtherTime,
      parseVEvents, airbnbEventsToReservations, reservationUidOf,
      kv: {}, getGoogleToken: async () => 'fixture-token',
      createBlockerEvent: async (calendarId, date) => { made.push(date); return `evt-${date}`; },
      deleteBlockerEvent: async () => { throw new Error('월간 작업은 칸을 지우지 않는다'); },
      fetch: async url => { assert.equal(url, 'https://example.invalid/feed.ics'); return { ok: true, text: async () => text }; },
      postSlack: async () => true, console: { error() {} },
    };
    const handler = new Function(...Object.keys(deps), `return (${source.slice(node.start, node.end)});`)(...Object.values(deps));
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler(h.f.pool, res);

    assert.equal(res.code, 200);
    assert.equal(res.body.jobsCreated, 1, '피드의 퇴실로 청소 일정을 만든다');
    const kst = new Date(now.getTime() + 9 * 3_600_000);
    const year = kst.getUTCFullYear(), month = kst.getUTCMonth();
    const firstDay = new Date(Date.UTC(year, month + 1, 1)).toISOString().slice(0, 10);
    const lastDay = new Date(Date.UTC(year, month + 13, 0)).toISOString().slice(0, 10);
    assert.equal(range[0], firstDay);
    assert.equal(range.at(-1), lastDay);
    assert.deepEqual(made, range.filter(day => ![feedOut, existing, farCleaning, farBlocked].includes(day)), '청소 없는 날만 가까운 날부터 막는다(취소된 일정의 날은 막는다)');
    assert.ok(made.includes(cancelled));
    assert.ok(made.includes(farGone), '퇴실이 없어진 요청 전 일정의 먼 날은 다음 15일 작업이 막는다');
    assert.equal(res.body.blockersLeft, 0);
    assert.deepEqual(await h.blocked(), [...made, farBlocked].sort(), '막은 날은 기록도 남긴다');
  } finally { await h.f.close(); }
});

test('15일 월간 작업 — 예약 피드를 못 받아도 칸은 막는다(앞서 만들어진 일정의 날은 빼고)', { skip: !enabled }, async () => {
  const h = await fixture();
  try {
    const source = readFileSync(new URL('../../api/cron/[...slug].js', import.meta.url), 'utf8');
    const node = parse(source, { sourceType: 'module' }).program.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'handleMonthlyClean');
    const days = calendar.getNextMonthDates();
    await h.cleaning(days[5], 'PENDING');
    await h.f.pool.query("UPDATE property_cleaning_config SET ical_url='https://example.invalid/feed.ics', google_calendar_id='fixture-calendar'");
    const made = [];
    const deps = { ...calendar, calcCleaningTimes, planJobDispatch, toKstDateKey, sameDayJobAtOtherTime: slotChange.sameDayJobAtOtherTime,
      parseVEvents, airbnbEventsToReservations, reservationUidOf,
      kv: {}, getGoogleToken: async () => 'fixture-token',
      createBlockerEvent: async (calendarId, date) => { made.push(date); return `evt-${date}`; },
      fetch: async () => ({ ok: false, status: 503, text: async () => '' }),
      postSlack: async () => true, console: { error() {} },
    };
    const handler = new Function(...Object.keys(deps), `return (${source.slice(node.start, node.end)});`)(...Object.values(deps));
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler(h.f.pool, res);
    assert.equal(res.code, 200);
    assert.deepEqual(made, calendar.getBlockAheadDates().filter(day => day !== days[5]));
  } finally { await h.f.close(); }
});

test('예약 가져오기 — 2주보다 먼 새 퇴실도 그날 칸을 바로 연다(요청은 그대로 청소 2주 전)', { skip: !enabled }, async () => {
  const h = await fixture();
  try {
    const out = kstDate(25), checkIn = kstDate(23);
    const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:far@airbnb', `DTSTART;VALUE=DATE:${checkIn.replaceAll('-', '')}`,
      `DTEND;VALUE=DATE:${out.replaceAll('-', '')}`, 'SUMMARY:Reserved', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await h.f.pool.query("UPDATE property_cleaning_config SET ical_url='https://example.invalid/airbnb.ics'");
    await h.block(out);
    await h.block(kstDate(26));
    const io = installDeliveryIO(); // 담당자 알림·Slack·그 밖의 외부 요청은 가로챈다(실제로 나가지 않음)
    const blockedFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => (String(url) === 'https://example.invalid/airbnb.ics'
      ? { ok: true, status: 200, text: async () => text } : blockedFetch(url, options));
    try {
      const kvData = new Map();
      await sync.syncAllPropertiesIcal(h.f.pool, { kv: { get: async key => kvData.get(key) ?? null, set: async (key, value) => { kvData.set(key, value); } } });
      assert.equal(io.calls.sms.length + io.calls.push.length, 0, '지금 요청하지 않는다');
    } finally { io.restore(); }
    const { rows: [job] } = await h.f.pool.query('SELECT status, dispatch_after, cleaning_start_at FROM cleaning_jobs WHERE property_id=$1', [PROPERTY]);
    assert.equal(job.status, 'PENDING', '요청은 아직');
    assert.equal(new Date(job.dispatch_after).getTime(), new Date(job.cleaning_start_at).getTime() - 14 * DAY, '요청은 청소 2주 전');
    assert.deepEqual(await h.blocked(), [kstDate(26)], '퇴실 날은 열리고, 청소 없는 다음 날은 그대로 막혀 있다');
  } finally { await h.f.close(); }
});

test('청소 일정 목록 — 일정마다 퇴실이 없어졌는지 함께 준다(절차 점검 화면이 서버와 같은 규칙으로 칸을 판단하게)', { skip: !enabled }, async () => {
  const h = await fixture();
  try {
    const [live, gone] = [kstDate(20), kstDate(22)];
    await h.cleaning(live, 'PENDING');
    await h.cleaning(gone, 'PENDING', { reservation: 'CANCELLED' });
    const source = readFileSync(new URL('../../api/cleaning/[...slug].js', import.meta.url), 'utf8');
    const ast = parse(source, { sourceType: 'module' });
    const handler = name => {
      const node = ast.program.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
      const deps = { db: h.f.pool, runFollowupChecks: async () => {}, scopeQueryIds: () => null, canAccessProperty: () => true,
        isAdminScope: () => true, sendJson: (res, code, body) => res.status(code).json(body), jobCheckoutGoneColumn,
        canReachInitially: cleaner => canReachInitially(cleaner, {}) }; // 운영처럼 문자 설정 없음
      return new Function(...Object.keys(deps), `return (${source.slice(node.start, node.end)});`)(...Object.values(deps));
    };
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler('listJobs')({ query: { property_id: PROPERTY, from: kstDate(0) } }, res);
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.map(job => [toKstDateKey(job.checkout_at), job.checkout_gone]), [[live, false], [gone, true]]);
    const one = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler('getJob')(one, res.body[1].id, null);
    assert.equal(one.code, 200);
    assert.equal(one.body.checkout_gone, true, '4단계(일정 하나)도 같은 값');
    // 배정 취소 확인 칸(DEC-39)이 "취소 알림이 가요"를 사실대로 쓰게 — 담당자가 없으면 모름, 앱이 연결돼 있으면 닿음, 끊겼으면 안 닿음
    const jobId = one.body.id;
    const detail = async () => {
      const reply = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
      await handler('getJob')(reply, jobId, null);
      return reply.body;
    };
    assert.equal(one.body.cleaner_reachable, null);
    await h.f.pool.query('UPDATE cleaning_jobs SET assigned_cleaner_id=$1 WHERE id=$2', [h.f.cleanerId, jobId]);
    for (const [status, token, reachable] of [['active', 'secret-push-token', true], ['uninstalled', null, false], ['unregistered', 'secret-push-token', false], ['active', null, false]]) {
      await h.f.pool.query('UPDATE cleaners SET fcm_status=$1, fcm_token=$2 WHERE id=$3', [status, token, h.f.cleanerId]);
      const body = await detail();
      assert.equal(body.cleaner_reachable, reachable, `${status} / 토큰 ${token ? '있음' : '없음'}`);
      assert.equal('cleaner_channel' in body, false, '판단에 쓴 값은 내려주지 않는다');
      assert.doesNotMatch(JSON.stringify(body), /secret-push-token|01000000000/);
    }
  } finally { await h.f.close(); }
});

async function monthlyCleaningStats(db, { propertyIds, scope = ADMIN_SCOPE } = {}) {
  const source = readFileSync(new URL('../../api/cleaning/[...slug].js', import.meta.url), 'utf8');
  const node = parse(source, { sourceType: 'module' }).program.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === 'getCleaningStats');
  const deps = { db, periodToRemainingRange, resolveServerDataProfile, scopeQueryIds,
    sendJson: (res, code, body) => res.status(code).json(body) };
  const getCleaningStats = new Function(...Object.keys(deps), `return (${source.slice(node.start, node.end)});`)(...Object.values(deps));
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await getCleaningStats({ method: 'GET', query: { period: 'next_month', property_ids: propertyIds } }, res, scope);
  assert.equal(res.code, 200);
  return res.body;
}

// TCR-05: 예전엔 s49 가 통계 SQL 글자를 봤다. 연습용 DB 로 실제 SQL 을 돌린다.
// MP-Q4(2026-12-22): 응답에 숫자 칸은 없다 — 화면이 목록으로 센다(summarizeFutureCleaning). 목록이 어떻게 나뉘는지를 본다.
test('청소 통계 — 취소된 청소는 "배정 요청 필요" 목록으로만 나온다(실패 목록에 섞이지 않는다), 숫자 칸은 없다', { skip: !enabled }, async () => {
  const h = await fixture();
  try {
    const range = periodToRemainingRange('next_month');
    const day = n => toKstDateKey(new Date(range.from.getTime() + n * DAY + 12 * 3_600_000));
    await h.cleaning(day(1), 'CANCELLED');
    await h.cleaning(day(2), 'PENDING');
    await h.cleaning(day(3), 'ESCALATED');
    await h.cleaning(day(4), 'ASSIGNED');
    await h.cleaning(day(5), 'CANCELLED'); // 취소 2건·실패 1건 — 둘을 바꿔 세면 숫자가 달라지게
    const body = await monthlyCleaningStats(h.f.pool);
    const { items, needsRequestItems, failedItems } = body;
    assert.deepEqual(Object.keys(body).sort(), ['dataProfile', 'failedItems', 'items', 'needsRequestItems']);
    assert.deepEqual(items.map(item => [toKstDateKey(item.checkout_at), item.status]),
      [[day(1), 'CANCELLED'], [day(2), 'PENDING'], [day(3), 'ESCALATED'], [day(4), 'ASSIGNED'], [day(5), 'CANCELLED']],
      '취소된 청소도 전체 목록에 남는다 — 화면이 미배정으로 센다');
    assert.deepEqual(needsRequestItems.map(item => toKstDateKey(item.checkout_at)), [day(1), day(5)], '취소된 건이 "배정 요청 필요" 목록에');
    assert.deepEqual(failedItems.map(item => toKstDateKey(item.checkout_at)), [day(3)]);
  } finally { await h.f.close(); }
});

test('청소 통계 상세 — 등록한 담당자 이름을 돌려주며 이름이나 배정이 없는 일정도 포함한다', { skip: !enabled }, async t => {
  const { pool, jobId, cleanerId, close } = await createCleaningSqlFixture();
  t.after(close);
  const { rows: [unnamed] } = await pool.query(
    "INSERT INTO cleaners(phone,email,tier) VALUES('01000000001','unnamed@example.invalid','VIP_1') RETURNING id");
  const { from } = periodToRemainingRange('next_month');
  const [namedDay, unnamedDay, pendingDay] = [1, 2, 3].map(days => new Date(from.getTime() + days * DAY));
  await pool.query("UPDATE cleaning_jobs SET checkout_at=$1, cleaning_start_at=$1, status='ASSIGNED', assigned_cleaner_id=$2 WHERE id=$3",
    [namedDay, cleanerId, jobId]);
  await pool.query(`INSERT INTO cleaning_jobs (property_id,checkout_at,cleaning_start_at,source,status,assigned_cleaner_id)
    VALUES ($1,$2,$2,'MONTHLY_BATCH','ASSIGNED',$3),($1,$4,$4,'MONTHLY_BATCH','PENDING',NULL)`,
    [PROPERTY, unnamedDay, unnamed.id, pendingDay]);
  await assert.rejects(pool.query('UPDATE cleaning_jobs SET assigned_cleaner_id=$1 WHERE id=$1', [jobId]), { code: '23503' });

  const { items } = await monthlyCleaningStats(pool);
  assert.deepEqual(items.map(item => [toKstDateKey(item.checkout_at), item.status, item.cleaner_name]), [
    [toKstDateKey(namedDay), 'ASSIGNED', 'Fixture Cleaner'],
    [toKstDateKey(unnamedDay), 'ASSIGNED', null],
    [toKstDateKey(pendingDay), 'PENDING', null],
  ]);
});

test('청소 통계 — 상세 목록 3개를 요청한 숙소와 조회 권한의 교집합으로 제한한다', { skip: !enabled }, async t => {
  const { pool, jobId, close } = await createCleaningSqlFixture();
  t.after(close);
  const { from } = periodToRemainingRange('next_month');
  const [firstDay, secondDay] = [1, 2].map(days => new Date(from.getTime() + days * DAY));
  await pool.query('UPDATE cleaning_jobs SET checkout_at=$1, cleaning_start_at=$1 WHERE id=$2', [firstDay, jobId]);
  await pool.query(`INSERT INTO property_cleaning_config (property_id,name)
    VALUES ('allowed-unselected','Allowed but unselected'),('outside-scope','Outside scope')`);
  await pool.query(`INSERT INTO cleaning_jobs (property_id,checkout_at,cleaning_start_at,source,status)
    VALUES ('allowed-unselected',$1,$1,'MONTHLY_BATCH','ASSIGNED'),
           ('outside-scope',$1,$1,'MONTHLY_BATCH','ESCALATED'),
           ('outside-scope',$2,$2,'MONTHLY_BATCH','CANCELLED')`, [firstDay, secondDay]);

  const scope = { all: false, propertyIds: [PROPERTY, 'allowed-unselected'] };
  const result = await monthlyCleaningStats(pool, { scope, propertyIds: ` ${PROPERTY} , outside-scope ` });
  assert.deepEqual(result.items.map(item => [item.property_id, item.status]), [[PROPERTY, 'PENDING']]);
  assert.deepEqual(result.failedItems, []);
  assert.deepEqual(result.needsRequestItems, []);

  const denied = await monthlyCleaningStats(pool, { scope, propertyIds: 'outside-scope' });
  assert.deepEqual([denied.items, denied.failedItems, denied.needsRequestItems], [[], [], []]);

  const admin = await monthlyCleaningStats(pool, { propertyIds: 'outside-scope' });
  assert.deepEqual(admin.items.map(item => item.status), ['ESCALATED', 'CANCELLED']);
  assert.deepEqual(admin.failedItems.map(item => item.property_id), ['outside-scope']);
  assert.deepEqual(admin.needsRequestItems.map(item => item.property_id), ['outside-scope']);
});
