/**
 * s114 — 새 청소 작업의 첫 요청 시각(RF-12 운영 DB 검수에서 발견)
 *
 * 사용자 시나리오: 12월·내년 9월 퇴실의 청소 작업이 10월 12일에 만들어졌는데, 다음 날 저녁 담당자들에게 바로 청소 요청이
 * 나갔다. 아무도 몇 달 뒤 일을 받지 않아 "배정 실패 — 수동 처리 필요"가 됐고, 화면엔 한 달 넘게 남은 퇴실이 수동 배정으로 보인다.
 * 원인: 그날 쓴 백필 스크립트가 발송 시각(dispatch_after)을 비워 DB 기본값(지금)이 들어갔다. 관리자 일괄 등록 API(jobs/sync)도 같다.
 * 기준: 동기화와 같은 규칙 하나 — 청소 시작이 14일 안이면 바로, 그보다 멀면 시작 14일 전에 요청한다.
 * (월간 크론은 다음 달 작업만 만들고 바로 다음 단계에서 발송 일정을 따로 잡는 설계, 시뮬레이션 시드는 외부 발송 대상이 아니다.)
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import * as dispatchModule from '../../server/cleaning/_dispatch.js';
import { reservationUidOf } from '../../server/cleaning/_reservationSync.js';
import { parseCheckoutsFromIcal } from '../../server/cleaning/_calendar.js';
import { RUNBOOK } from '../../server/cleaning/_runbook.js';
import { parseVEvents, airbnbEventsToReservations } from '../../src/domain/room-state/icalParser.js';
import { ASSIGNED_STATUSES_SQL } from '../../src/domain/cleaningAssignedStatus.js';

const { calcCleaningTimes, toKstDateKey } = dispatchModule;
const planJobDispatch = (...args) => {
  assert.equal(typeof dispatchModule.planJobDispatch, 'function', 'planJobDispatch 가 없다');
  return dispatchModule.planJobDispatch(...args);
};
const DAY = 86_400_000;
const read = rel => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const handlerSource = read('api/cleaning/[...slug].js');
const handlerAst = parse(handlerSource, { sourceType: 'module' });

function load(name, deps) {
  const node = handlerAst.program.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
  assert.ok(node, `${name} 없음`);
  return new Function(...Object.keys(deps), `return (${handlerSource.slice(node.start, node.end)});`)(...Object.values(deps));
}

// 예약 가져오기는 화면 API·정기 작업이 같이 쓰는 공용 모듈(RF-20)
const icalSyncSource = read('server/cleaning/_icalSync.js');
const icalSyncAst = parse(icalSyncSource, { sourceType: 'module' });
function exportedFunctionNode(ast, name) {
  return ast.program.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration'
    && n.declaration.id?.name === name)?.declaration;
}
function loadSync(deps) {
  const node = exportedFunctionNode(icalSyncAst, 'syncAllPropertiesIcal');
  assert.ok(node, 'syncAllPropertiesIcal 없음');
  // 전체(syncAllPropertiesIcal) + 숙소 하나(syncOneProperty) 를 함께 — 모듈 끝까지가 두 함수다
  const body = icalSyncSource.slice(node.start);
  return new Function(...Object.keys(deps), `${body}\nreturn syncAllPropertiesIcal;`)(...Object.values(deps));
}

/** 오늘(KST)부터 days 일 뒤의 날짜 'YYYY-MM-DD' */
function kstDay(days) {
  return new Date(Date.now() + 9 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
}

/** 오늘+fromDays일부터 이어지는 count일 — 모두 한 달 안(월간 작업은 그 달 퇴실만 만든다). 달을 넘기면 다음 달로 민다 */
function consecutiveDaysInOneMonth(fromDays, count) {
  let offset = fromDays;
  while (kstDay(offset).slice(0, 7) !== kstDay(offset + count - 1).slice(0, 7)) offset++;
  return Array.from({ length: count }, (_, i) => kstDay(offset + i));
}

describe('planJobDispatch — 출처와 첫 요청 시각 규칙', () => {
  const now = new Date('2026-10-12T12:18:50.000Z');

  test('실제 사고 사례: 내년 9월 퇴실을 10/12에 만들면 시작 14일 전에 요청한다(바로 보내지 않는다)', () => {
    const start = new Date('2027-09-20T02:00:00.000Z');
    const plan = planJobDispatch(start, now);
    assert.equal(plan.source, 'MONTHLY_BATCH');
    assert.equal(plan.dispatchAfter.toISOString(), '2027-09-06T02:00:00.000Z');
  });

  test('딱 14일 남았으면 바로(SHORT_NOTICE), 1분이라도 더 남았으면 시작 14일 전', () => {
    const exactly = new Date(now.getTime() + 14 * DAY);
    assert.deepEqual(planJobDispatch(exactly, now), { source: 'SHORT_NOTICE', dispatchAfter: now });
    const later = new Date(now.getTime() + 14 * DAY + 60_000);
    const plan = planJobDispatch(later, now);
    assert.equal(plan.source, 'MONTHLY_BATCH');
    assert.equal(plan.dispatchAfter.getTime(), now.getTime() + 60_000);
  });

  test('이미 지난 시작이면 바로(기존과 같음), 숫자·문자열 시각도 받는다', () => {
    assert.deepEqual(planJobDispatch(new Date(now.getTime() - DAY), now), { source: 'SHORT_NOTICE', dispatchAfter: now });
    const plan = planJobDispatch('2026-12-13T02:00:00.000Z', now.getTime());
    assert.equal(plan.source, 'MONTHLY_BATCH');
    assert.equal(plan.dispatchAfter.toISOString(), '2026-11-29T02:00:00.000Z');
  });

  test('MONTHLY_BATCH 의 요청 시각은 언제나 "지금" 이후다(먼 퇴실을 바로 보내는 일이 없다)', () => {
    for (const days of [14.01, 15, 30, 60, 200, 400]) {
      const plan = planJobDispatch(new Date(now.getTime() + days * DAY), now);
      assert.equal(plan.source, 'MONTHLY_BATCH');
      assert.equal(plan.dispatchAfter.getTime(), now.getTime() + days * DAY - 14 * DAY, `${days}일 뒤`);
    }
  });
});

describe('관리자 일괄 등록(jobs/sync) — 실제 핸들러 실행', () => {
  async function runSyncJobs(checkouts, { origin = 'REAL', sameDay = () => null } = {}) {
    const inserts = [], opened = [];
    const deps = {
      db: { query: async (sql, params) => {
        if (sql.includes('INSERT INTO cleaning_jobs')) { inserts.push({ sql, params }); return { rowCount: 1, rows: [] }; }
        if (sql.includes('DELETE FROM property_calendar_blockers')) return { rows: [] };
        throw new Error(`예상하지 못한 쿼리: ${sql.slice(0, 60)}`);
      } },
      readBody: async () => ({ property_id: '파주201', checkouts }),
      sendJson: (res, code, body) => res.status(code).json(body),
      getPropertyConfig: async () => ({ property_id: '파주201', checkout_hour: 11, cleaning_duration_hours: 2.5, data_origin: origin, google_calendar_id: null }),
      calcCleaningTimes, planJobDispatch, sameDayJobAtOtherTime: async (_db, target) => sameDay(target),
      kv: {}, openCleaningSlot: async (_db, { date }) => { opened.push(date); return true; },
      console: { error() {} },
    };
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await load('syncJobs', deps)({ method: 'POST' }, res);
    return { res, inserts, opened };
  }

  const dispatchParam = insert => {
    const columns = /\(([^)]*)\)\s*VALUES/.exec(insert.sql)[1].split(',').map(s => s.trim());
    const index = columns.indexOf('dispatch_after');
    assert.ok(index >= 0, 'INSERT 에 dispatch_after 가 없다 — DB 기본값(지금)이 들어가 다음 크론이 바로 보낸다');
    return new Date(insert.params[index]);
  };

  test('200일 뒤 퇴실: 시작 14일 전에 요청하도록 저장하고, 그날 칸은 바로 연다', async () => {
    const date = kstDay(200);
    const { res, inserts, opened } = await runSyncJobs([{ date, uid: 'uid-far' }]);
    assert.equal(res.code, 200);
    assert.equal(inserts.length, 1);
    const start = calcCleaningTimes(date, 11, 2.5).cleaning_start_at;
    assert.equal(dispatchParam(inserts[0]).toISOString(), new Date(start.getTime() - 14 * DAY).toISOString());
    assert.ok(inserts[0].params.includes('MONTHLY_BATCH'));
    assert.deepEqual(opened, [date], '청소가 있는 날은 열려 있다(DEC-26) — 요청 날을 기다리지 않는다');
  });

  test('가상(SIMULATED) 숙소는 일정만 만들고 실제 캘린더 칸은 건드리지 않는다(RF-11)', async () => {
    const { res, opened, inserts } = await runSyncJobs([{ date: kstDay(3), uid: 'uid-near' }, { date: kstDay(60), uid: 'uid-far' }], { origin: 'SIMULATED' });
    assert.deepEqual(res.body, { ok: true, created: 2, skipped: 0 });
    assert.deepEqual(inserts.map(({ params }) => [params[1], params[5], params[6]]), [
      ['uid-near', 'SHORT_NOTICE', 'SIMULATED'], ['uid-far', 'MONTHLY_BATCH', 'SIMULATED'],
    ]);
    assert.deepEqual(opened, []);
  });

  test('지난 퇴실: 작업을 만들지 않고(블로커도 그대로) 건너뛴 건수로 센다', async () => {
    const { res, inserts, opened } = await runSyncJobs([{ date: kstDay(-2), uid: 'uid-past' }, { date: kstDay(30), uid: 'uid-next' }]);
    assert.equal(res.code, 200);
    assert.deepEqual({ created: res.body.created, skipped: res.body.skipped }, { created: 1, skipped: 1 });
    assert.equal(inserts.length, 1);
    assert.ok(inserts[0].params.includes('uid-next'));
    assert.deepEqual(opened, [kstDay(30)]);
  });

  test('3일 뒤 퇴실: 바로 요청(SHORT_NOTICE)', async t => {
    const now = Date.parse('2026-12-04T00:00:00Z');
    t.mock.timers.enable({ apis: ['Date'], now });
    const { inserts, opened } = await runSyncJobs([{ date: kstDay(3), uid: 'uid-near' }]);
    const at = dispatchParam(inserts[0]).getTime();
    assert.equal(at, now);
    assert.ok(inserts[0].params.includes('SHORT_NOTICE'));
    assert.deepEqual(opened, [kstDay(3)], '바로 요청할 일정은 칸도 바로 연다');
  });

  test('그날 다른 시각의 일정이 이미 있으면(체크아웃 시각을 바꾼 경우) 만들지 않는다 — 퇴실 하나에 일정 하나(DEC-28)', async () => {
    const [taken, free] = [kstDay(40), kstDay(41)];
    const asked = [];
    const { res, inserts, opened } = await runSyncJobs([{ date: taken, uid: 'uid-a' }, { date: free, uid: 'uid-b' }], {
      sameDay: target => { asked.push(target); return toKstDateKey(target.checkoutAt) === taken ? { id: 'old-11', status: 'ASSIGNED' } : null; },
    });
    assert.deepEqual({ created: res.body.created, skipped: res.body.skipped }, { created: 1, skipped: 1 });
    assert.equal(inserts.length, 1);
    assert.ok(inserts[0].params.includes('uid-b'));
    assert.deepEqual(opened, [free]);
    assert.equal(asked[0].propertyId, '파주201', '그 숙소의 그날만 본다');
  });
});

describe('iCal 동기화 — 실제 핸들러 실행(같은 규칙을 쓰는지)', () => {
  async function runSync(checkOutDates, { sameDay = () => null } = {}) {
    const inserts = [], rebounds = [], opened = [];
    const reservations = checkOutDates.map((date, i) => ({
      uid: `uid-${i}`, guestName: null, platform: 'Airbnb',
      checkIn: new Date(new Date(`${date}T15:00:00+09:00`).getTime() - 2 * DAY),
      checkOut: new Date(`${date}T11:00:00+09:00`),
    }));
    const deps = {
      db: { query: async (sql, params) => {
        if (sql.includes('FROM property_cleaning_config')) {
          return { rows: [{ property_id: '파주201', name: '파주201', ical_url: 'https://example.invalid/ical', checkout_hour: 11, cleaning_duration_hours: 2.5 }] };
        }
        if (sql.includes('SELECT NOW()')) return { rows: [{ now: new Date() }] };
        if (sql.includes('INSERT INTO property_reservations')) return { rowCount: 1, rows: [] };
        if (sql.includes('INSERT INTO cleaning_jobs')) { inserts.push({ sql, params }); return { rowCount: 0, rows: [] }; }
        if (sql.includes('UPDATE cleaning_jobs j SET cleaning_obligation_id')) { rebounds.push({ sql, params }); return { rowCount: 1, rows: [] }; }
        if (sql.includes('DELETE FROM property_calendar_blockers')) return { rows: [] };
        throw new Error(`예상하지 못한 쿼리: ${sql.slice(0, 60)}`);
      } },
      openCleaningSlot: async (_db, { date }) => { opened.push(date); return true; },
      fetch: async () => ({ ok: true, text: async () => 'BEGIN:VCALENDAR\nEND:VCALENDAR' }),
      parseVEvents: () => [], airbnbEventsToReservations: () => reservations,
      reservationUidOf, retireAfterSync: async () => ({}), isCompleteCalendar: () => true,
      saveReservationIdentity: async () => ({ stayId: 'stay-fixture', cleaningObligationId: 'obligation-fixture' }),
      alertGoneCheckouts: async () => {},
      toKstDateKey, ASSIGNED_STATUSES_SQL, calcCleaningTimes, planJobDispatch, sameDayJobAtOtherTime: async (_db, target) => sameDay(target),
      advanceJob: async () => {}, postSlack: async () => true,
      console: { error() {} },
    };
    await loadSync(deps)(deps.db, { kv: {} });
    return Object.assign(inserts, { rebounds, opened });
  }

  test('숙소 하나에서 오류가 나도 다른 숙소의 예약 가져오기는 계속된다(정기 작업이 혼자 돈다)', async () => {
    const jobs = [], errors = [];
    const date = kstDay(40);
    const reservations = [{ uid: 'uid-0', guestName: null, platform: 'Airbnb',
      checkIn: new Date(new Date(`${date}T15:00:00+09:00`).getTime() - 2 * DAY), checkOut: new Date(`${date}T11:00:00+09:00`) }];
    const db = { query: async (sql, params) => {
      if (sql.includes('FROM property_cleaning_config')) {
        return { rows: ['A숙소', 'B숙소'].map(id => ({ property_id: id, name: id, ical_url: `https://example.invalid/${id}`, checkout_hour: 11, cleaning_duration_hours: 2.5 })) };
      }
      if (sql.includes('SELECT NOW()')) return { rows: [{ now: new Date() }] };
      if (sql.includes('INSERT INTO property_reservations')) {
        if (params[0] === 'A숙소') throw Object.assign(new Error('저장 거절'), { code: '23514' });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('INSERT INTO cleaning_jobs')) { jobs.push(params[0]); return { rowCount: 0, rows: [] }; }
      if (sql.includes('UPDATE cleaning_jobs j SET cleaning_obligation_id')) return { rowCount: 1, rows: [] };
      throw new Error(`예상하지 못한 쿼리: ${sql.slice(0, 60)}`);
    } };
    const deps = {
      openCleaningSlot: async () => true, fetch: async () => ({ ok: true, text: async () => 'BEGIN:VCALENDAR\nEND:VCALENDAR' }),
      parseVEvents: () => [], airbnbEventsToReservations: () => reservations,
      saveReservationIdentity: async (_db, input) => {
        if (input.propertyId === 'A숙소') throw Object.assign(new Error('저장 거절'), { code: '23514' });
        return { stayId: 'stay-fixture', cleaningObligationId: 'obligation-fixture' };
      },
      reservationUidOf, retireAfterSync: async () => ({}), isCompleteCalendar: () => true, alertGoneCheckouts: async () => {},
      toKstDateKey, ASSIGNED_STATUSES_SQL, calcCleaningTimes, planJobDispatch, sameDayJobAtOtherTime: async () => null, advanceJob: async () => {}, postSlack: async () => true,
      console: { error: (...a) => errors.push(a.join(' ')) },
    };
    await loadSync(deps)(db, { kv: {} });
    assert.deepEqual(jobs, ['B숙소'], 'A숙소가 실패해도 B숙소는 청소 일정까지 간다');
    assert.ok(errors.some(e => e.includes('A숙소')), 'A숙소 실패는 기록');
  });

  test('예약 행의 출처는 이름표(ical:<숙소>)만 — 비밀 토큰이 든 캘린더 주소는 숙소 설정 밖에 복사하지 않는다', async () => {
    const saved = [];
    const date = kstDay(40);
    const icalUrl = 'https://www.airbnb.example/calendar/ical/123.ics?s=fixture-secret-token';
    const db = { query: async (sql) => {
      if (sql.includes('FROM property_cleaning_config')) {
        return { rows: [{ property_id: '파주201', name: '파주201', ical_url: icalUrl, checkout_hour: 11, cleaning_duration_hours: 2.5 }] };
      }
      if (sql.includes('SELECT NOW()')) return { rows: [{ now: new Date() }] };
      return { rowCount: 1, rows: [] };
    } };
    const deps = {
      openCleaningSlot: async () => true, fetch: async () => ({ ok: true, text: async () => 'BEGIN:VCALENDAR\nEND:VCALENDAR' }),
      parseVEvents: () => [], airbnbEventsToReservations: () => [{ uid: 'uid-0', guestName: null, platform: 'Airbnb',
        checkIn: new Date(new Date(`${date}T15:00:00+09:00`).getTime() - 2 * DAY), checkOut: new Date(`${date}T11:00:00+09:00`) }],
      saveReservationIdentity: async (_db, input) => { saved.push(input); return { stayId: 'stay-fixture', cleaningObligationId: 'obligation-fixture' }; },
      reservationUidOf, retireAfterSync: async () => ({}), isCompleteCalendar: () => true, alertGoneCheckouts: async () => {},
      toKstDateKey, ASSIGNED_STATUSES_SQL, calcCleaningTimes, planJobDispatch, sameDayJobAtOtherTime: async () => null, advanceJob: async () => {}, postSlack: async () => true,
      console: { error() {} },
    };
    await loadSync(deps)(db, { kv: {} });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].sourceRef, 'ical:파주201');
    assert.ok(!JSON.stringify(saved).includes('fixture-secret-token'), '저장하는 값 어디에도 캘린더 주소가 없다');
  });

  test('먼 퇴실은 시작 14일 전, 가까운 퇴실은 바로 — planJobDispatch 와 같은 값', async () => {
    const far = kstDay(90);
    const near = kstDay(2);
    const inserts = await runSync([far, near]);
    assert.equal(inserts.length, 2);
    const columns = /\(([^)]*)\)\s*VALUES/.exec(inserts[0].sql)[1].split(',').map(s => s.trim());
    const at = insert => new Date(insert.params[columns.indexOf('dispatch_after') - (columns.length - insert.params.length)]);
    const farStart = calcCleaningTimes(far, 11, 2.5).cleaning_start_at;
    assert.equal(at(inserts[0]).toISOString(), new Date(farStart.getTime() - 14 * DAY).toISOString());
    assert.ok(inserts[0].params.includes('MONTHLY_BATCH'));
    assert.ok(inserts[1].params.includes('SHORT_NOTICE'));
    assert.ok(Math.abs(at(inserts[1]).getTime() - Date.now()) < 5000);
  });

  test('그날 다른 시각의 일정이 있으면(체크아웃 시각을 바꾼 경우) 새로 만들지 않고 그 일정을 지금 퇴실 의무에 잇는다 — 칸 열기·요청도 하지 않는다(DEC-28)', async () => {
    const near = kstDay(3); // 2주 안 — 새로 만들었다면 바로 요청이 나갔을 날
    const result = await runSync([near], { sameDay: () => ({ id: 'job-at-11', status: 'NOTIFYING_VIP_1' }) });
    assert.equal(result.length, 0, '같은 날 일정을 하나 더 만들지 않는다');
    assert.equal(result.rebounds.length, 1);
    assert.match(result.rebounds[0].sql, /WHERE j\.property_id=\$1 AND j\.id=\$4/, '시각이 아니라 그 일정으로 찾는다');
    assert.deepEqual(result.rebounds[0].params, ['파주201', 'uid-0', 'obligation-fixture', 'job-at-11']);
    assert.deepEqual(result.opened, [], '새 일정이 아니므로 칸을 따로 열지 않는다');
  });

  test('같은 시각의 일정이면 예전처럼 그 시각으로 잇는다(A→B→A)', async () => {
    const far = kstDay(90);
    const result = await runSync([far]);
    assert.equal(result.rebounds.length, 1);
    assert.match(result.rebounds[0].sql, /WHERE j\.property_id=\$1 AND j\.checkout_at=\$4/);
    assert.deepEqual(result.rebounds[0].params, ['파주201', 'uid-0', 'obligation-fixture', far + 'T02:00:00.000Z']);
  });
});

describe('월간 배치(매월 15일) — 실제 핸들러 실행 (RF-19, 시나리오 S01: 요청은 청소 2주 전)', () => {
  const cronSource = read('api/cron/[...slug].js');
  const cronAst = parse(cronSource, { sourceType: 'module' });
  function loadCron(name, deps) {
    const node = cronAst.program.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === name);
    assert.ok(node, `${name} 없음`);
    return new Function(...Object.keys(deps), `return (${cronSource.slice(node.start, node.end)});`)(...Object.values(deps));
  }
  const start = date => calcCleaningTimes(date, 11, 3).cleaning_start_at;

  async function runMonthly({ checkouts, pendingJobs, failInsertOn = [], google = false, monthDates = null, blockDates = null, blockedDays = [], requestedDays = [], keepOpenFails = false, budgetMs = 40_000, properties = null, onBlock = null, startedAt = undefined, failBlockOn = [], sameDay = () => null }) {
    const inserts = [], updates = [], blockerDeletes = [], errors = [], slack = [], slackRunbooks = [], ranges = [], blockersMade = [], blockLookups = [], blockerCalls = [];
    const db = { query: async (sql, params) => {
      if (sql.includes('FROM property_cleaning_config')) {
        return { rows: properties ?? [{ property_id: '파주201', name: '파주201', ical_url: 'https://example.invalid/ical', checkout_hour: 11,
          cleaning_duration_hours: 3, google_calendar_id: google ? 'calendar-1' : null, data_origin: 'REAL' }] };
      }
      if (sql.includes('SELECT block_date::text AS day FROM property_calendar_blockers')) {
        blockLookups.push(params);
        return { rows: blockedDays.filter(day => params[1].includes(day)).map(day => ({ day })) };
      }
      if (sql.includes('INSERT INTO property_calendar_blockers')) { blockersMade.push(params[1]); return { rowCount: 1, rows: [] }; }
      if (sql.includes('INSERT INTO cleaning_jobs')) {
        inserts.push({ sql, params });
        if (failInsertOn.some(date => params[2] === start(date).toISOString())) {
          throw Object.assign(new Error('violates foreign key constraint'), { code: '23503' });
        }
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('DELETE FROM property_calendar_blockers')) { blockerDeletes.push(params[1]); return { rows: [] }; }
      if (sql.includes('SELECT * FROM cleaning_jobs')) { ranges.push(params); return { rows: pendingJobs }; }
      if (sql.includes('UPDATE cleaning_jobs SET dispatch_after')) {
        updates.push({ sql, params });
        return { rowCount: pendingJobs.find(j => j.id === params[1])?.movedOn ? 0 : 1, rows: [] };
      }
      throw new Error(`예상하지 못한 쿼리: ${sql.slice(0, 60)}`);
    } };
    const deps = {
      getGoogleToken: async () => { if (!google) throw new Error('no google in test'); return 'token'; }, kv: {},
      getNextMonthDates: () => monthDates ?? [checkouts[0]], deleteBlockerEvent: async () => {},
      createBlockerEvent: async (calendarId, date, hour, hours, propertyId) => {
        blockerCalls.push(`${propertyId}/${date}`); onBlock?.();
        if (failBlockOn.includes(date)) throw new Error('fixture: Google 403 rateLimitExceeded');
        return 'evt';
      },
      // 칸 막기 범위(1년 앞까지)는 일정 만들기 범위(다음 달)와 따로 받는다 — 주지 않으면 다음 달과 같게
      getBlockAheadDates: () => blockDates ?? monthDates ?? [checkouts[0]], MONTHLY_BLOCK_BUDGET_MS: budgetMs,
      fetch: async () => ({ ok: true, text: async () => ['BEGIN:VCALENDAR', ...checkouts.flatMap((date, i) => [
        'BEGIN:VEVENT', `UID:uid-${i}`, 'SUMMARY:Reserved',
        `DTSTART;VALUE=DATE:${toKstDateKey(new Date(Date.parse(`${date}T00:00:00+09:00`) - 2 * DAY)).replaceAll('-', '')}`,
        `DTEND;VALUE=DATE:${date.replaceAll('-', '')}`, 'END:VEVENT',
      ]), 'END:VCALENDAR'].join('\r\n') }),
      parseCheckoutsFromIcal, parseVEvents, airbnbEventsToReservations, reservationUidOf,
      calcCleaningTimes, planJobDispatch, toKstDateKey, sameDayJobAtOtherTime: async (_db, target) => sameDay(target),
      // 청소가 있는 날 = 이미 있던 일정(requestedDays) + 이번 작업이 방금 만든 일정 — 실제 규칙(SQL)은 s158 이 확인한다.
      // 방금 만든 일정이 들어가야 하므로 칸 막기는 일정 생성 뒤여야 한다(이 가짜가 그 순서를 드러낸다)
      cleaningDaysToKeepOpen: async () => { if (keepOpenFails) throw new Error('fixture: 연결 끊김'); return new Set([...requestedDays, ...inserts
        .filter(insert => !failInsertOn.some(date => insert.params[2] === start(date).toISOString()))
        .map(insert => toKstDateKey(insert.params[2]))]); },
      RUNBOOK, postSlack: async (text, options) => { slack.push(text); slackRunbooks.push(options?.runbook ?? null); return true; },
      console: { error: (...a) => errors.push(a.join(' ')) },
    };
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await loadCron('handleMonthlyClean', deps)(db, res, startedAt === undefined ? undefined : { startedAt });
    return { res, inserts, updates, blockerDeletes, errors, slack, slackRunbooks, ranges, blockersMade, blockLookups, blockerCalls };
  }

  test('청소가 있는 날은 열려 있다(DEC-26): 15일 작업은 청소 일정을 먼저 만들고, 다음 달 날짜 중 청소 없는 날만 막는다(칸을 지우지는 않는다)', async () => {
    // 나흘이 한 달 안이어야 한다 — 예전엔 오늘+40~43일이라 그 나흘이 달을 넘기는 날(매달 며칠)마다 실패했다
    const days = consecutiveDaysInOneMonth(40, 4);
    const { blockersMade, blockerDeletes, inserts, res } = await runMonthly({
      google: true, monthDates: days, checkouts: [days[1], days[3]], requestedDays: [days[3]], pendingJobs: [],
    });
    assert.equal(res.code, 200);
    assert.deepEqual(blockersMade, [days[0], days[2]], '이번에 만든 퇴실 날(days[1])·이미 일정이 있는 날(days[3])은 막지 않는다');
    assert.deepEqual(blockerDeletes, [], '15일 작업은 칸 기록을 지우지 않는다');
    assert.equal(inserts.length, 2, '청소 일정은 그대로 만든다');
  });

  test('칸은 1년 앞까지 막는다(DEC-27) — 청소 일정은 다음 달만 만들고, 먼 달도 청소가 있는 날·이미 막힌 날은 건너뛴다', async () => {
    const days = consecutiveDaysInOneMonth(40, 2);
    const [farCleaning, farBlocked, farEmpty] = [kstDay(200), kstDay(250), kstDay(300)];
    const { blockersMade, blockLookups, inserts, slack, res } = await runMonthly({
      google: true, monthDates: days, blockDates: [...days, farCleaning, farBlocked, farEmpty],
      checkouts: [days[1]], requestedDays: [farCleaning], blockedDays: [farBlocked], pendingJobs: [],
    });
    assert.equal(res.code, 200);
    assert.deepEqual(blockersMade, [days[0], farEmpty], '다음 달의 청소 없는 날과 먼 달의 청소 없는 날을 막는다');
    assert.equal(inserts.length, 1, '청소 일정은 다음 달 퇴실만 만든다(먼 예약은 매일 예약 가져오기가 만든다)');
    assert.equal(blockLookups.length, 1, '이미 막힌 날은 숙소마다 한 번에 확인한다(날마다 묻지 않는다)');
    assert.equal(res.body.blockersLeft, 0);
    assert.ok(slack[0].includes(`블로커 2건 생성(${farEmpty.slice(0, 7)}까지 청소 없는 날)`), '요약에 어디까지 막았는지');
  });

  test('그 뒤 달은 시간 한도 안에서 가까운 날부터(숙소를 가리지 않고) 막고 남은 먼 날은 다음 달 15일 작업에 넘긴다 — 요청 시각 잡기는 그대로, 남은 수는 Slack 요약에', async t => {
    let clock = Date.now();
    t.mock.method(Date, 'now', () => clock);
    const next = [kstDay(40)];                       // 다음 달(일정 만들기 범위)
    const far = consecutiveDaysInOneMonth(100, 4);   // 그 뒤 달
    assert.notEqual(far[0].slice(0, 7), next[0].slice(0, 7));
    const property = (id, calendar) => ({ property_id: id, name: id, ical_url: null, checkout_hour: 11, cleaning_duration_hours: 3,
      google_calendar_id: calendar, data_origin: 'REAL' });
    const job = { id: 'j1', cleaning_start_at: start(next[0]) };
    const { blockerCalls, updates, slack, slackRunbooks, res } = await runMonthly({
      google: true, budgetMs: 30_000, monthDates: next, blockDates: far, checkouts: [next[0]], pendingJobs: [job],
      properties: [property('A', 'cal-a'), property('B', 'cal-b')],
      onBlock: () => { clock += 20_000; }, // 칸 하나에 20초 걸린다고 치면 30초 한도 안에선 두 개
    });
    assert.equal(res.code, 200);
    assert.deepEqual(blockerCalls, [`A/${far[0]}`, `B/${far[0]}`], '가까운 날을 모든 숙소에서 먼저 막는다(한 숙소의 1년 치가 다른 숙소의 가까운 날을 밀어내지 않게)');
    assert.equal(res.body.blockersLeft, far.length * 2 - 2);
    assert.equal(updates.length, 1, '[4] 요청 시각 잡기는 그대로 돈다');
    assert.ok(slack[0].includes(`먼 날 ${far.length * 2 - 2}칸은 아직 못 막았어요`), '운영자에게 남은 수를 알린다');
    assert.deepEqual(slackRunbooks, [null], '남은 칸은 다음 달 작업이 이어서 막는다 — 할 일 링크를 붙이지 않는다(DEC-36)');
  });

  test('시간 한도는 아침 작업 시작부터 잰다 — 앞 단계가 한도를 다 써도 다음 달은 다 막고(다음 15일엔 범위 밖이라), 그 뒤 달만 남긴다', async t => {
    const now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const next = consecutiveDaysInOneMonth(40, 3);
    const far = consecutiveDaysInOneMonth(100, 2);
    const { blockerCalls, slack, res } = await runMonthly({
      google: true, monthDates: next, blockDates: [...next, ...far], checkouts: [next[0]], pendingJobs: [], startedAt: now - 41_000,
    });
    assert.deepEqual(blockerCalls, [`파주201/${next[1]}`, `파주201/${next[2]}`], '다음 달의 청소 없는 날은 한도와 상관없이 막는다');
    assert.equal(res.body.blockersLeft, 2);
    assert.ok(slack[0].includes('먼 날 2칸은 아직 못 막았어요'));
  });

  test('그날 다른 시각의 일정이 있으면(체크아웃 시각을 바꾼 경우) 15일 작업도 일정을 만들지 않는다 — 퇴실 하나에 일정 하나(DEC-28)', async () => {
    const days = consecutiveDaysInOneMonth(40, 2);
    const { inserts, res } = await runMonthly({
      checkouts: days, pendingJobs: [], sameDay: target => (toKstDateKey(target.checkoutAt) === days[0] ? { id: 'old', status: 'ASSIGNED' } : null),
    });
    assert.equal(res.code, 200);
    assert.equal(inserts.length, 1, '다른 날만 만든다');
    assert.equal(inserts[0].params[2], start(days[1]).toISOString());
    assert.equal(res.body.jobsCreated, 1);
  });

  test('구글이 칸 만들기를 거절하면 기록하지 않고 Slack 요약에 실패 수를 남긴다(절차 점검에서 열린 날 확인)', async () => {
    const days = consecutiveDaysInOneMonth(40, 3);
    const { blockersMade, slack, slackRunbooks, res } = await runMonthly({
      google: true, monthDates: days, checkouts: [days[0]], pendingJobs: [], failBlockOn: [days[1]],
    });
    assert.deepEqual(blockersMade, [days[2]], '거절된 날은 기록하지 않는다');
    assert.equal(res.body.blockersFailed, 1);
    assert.ok(slack[0].includes('칸 막기 실패 1칸(로그 확인 — 절차 점검 화면에서 열린 날을 확인해 주세요)'), '운영자에게 알린다');
    assert.deepEqual(slackRunbooks, ['monthly-batch'], '사람이 열린 날을 봐야 해서 할 일 링크를 붙인다(DEC-36)');
  });

  test('청소 있는 날을 못 읽으면 그 숙소는 칸을 막지 않고(청소 날을 막지 않게), 요청 시각 잡기는 계속하며 운영자에게 알린다', async () => {
    const days = consecutiveDaysInOneMonth(40, 3);
    const job = { id: 'j1', cleaning_start_at: start(days[1]) };
    const { blockersMade, updates, slack, res } = await runMonthly({
      google: true, keepOpenFails: true, monthDates: days, checkouts: [days[1]], pendingJobs: [job],
    });
    assert.equal(res.code, 200);
    assert.deepEqual(blockersMade, [], '하나도 막지 않는다');
    assert.equal(updates.length, 1, '[4] 요청 시각 잡기는 그대로');
    assert.ok(slack.some(text => text.includes('칸 막기 못 함: 파주201')), '운영자 Slack 요약에 남긴다');
  });

  test('새로 만드는 일정은 처음부터 "청소 2주 전" 요청 시각을 저장한다', async () => {
    const date = kstDay(40);
    const { inserts } = await runMonthly({ checkouts: [date], pendingJobs: [] });
    const columns = /\(([^)]*)\)\s*VALUES/.exec(inserts[0].sql)[1].split(',').map(s => s.trim());
    assert.ok(columns.includes('dispatch_after'), '요청 시각을 비워 두지 않는다');
    const values = /VALUES\s*\(([^)]*)\)/.exec(inserts[0].sql)[1].split(',').map(s => s.trim());
    const dispatchBinding = Number(values[columns.indexOf('dispatch_after')].slice(1)) - 1;
    assert.equal(inserts[0].params[dispatchBinding], new Date(start(date).getTime() - 14 * DAY).toISOString());
  });

  test('다음 달 "요청 전" 일정의 요청 시각을 "지금"이 아니라 청소 2주 전으로 잡고, 같은 날 두 번째는 10분 뒤', async () => {
    const d1 = kstDay(40), d2 = kstDay(45);
    const jobs = [{ id: 'j1', cleaning_start_at: start(d1) }, { id: 'j2', cleaning_start_at: start(d1) }, { id: 'j3', cleaning_start_at: start(d2) }];
    const before = Date.now();
    const { updates, res } = await runMonthly({ checkouts: [d1], pendingJobs: jobs });
    assert.equal(res.code, 200);
    const at = Object.fromEntries(updates.map(u => [u.params[1], new Date(u.params[0]).getTime()]));
    assert.equal(at.j1, start(d1).getTime() - 14 * DAY);
    assert.equal(at.j2, start(d1).getTime() - 14 * DAY + 10 * 60_000);
    assert.equal(at.j3, start(d2).getTime() - 14 * DAY);
    for (const value of Object.values(at)) assert.ok(value > before + 7 * DAY, '15일에 바로 요청하지 않는다');
    assert.ok(updates.every(u => /AND status='PENDING'/.test(u.sql)), '그 사이 진행된 일정은 건드리지 않는다');
  });

  test('한 날짜의 일정 생성이 거절돼도(예약 목록에 아직 없는 새 예약) 나머지 날짜의 일정 생성·요청 시각 잡기는 계속한다', async () => {
    const [d1, d2, d3] = consecutiveDaysInOneMonth(40, 3);
    const { inserts, blockerDeletes, updates, res, errors, slack } = await runMonthly({
      checkouts: [d1, d2, d3], failInsertOn: [d2], pendingJobs: [{ id: 'j1', cleaning_start_at: start(d1) }],
    });
    assert.equal(res.code, 200);
    assert.equal(inserts.length, 3, '실패한 날 다음 날짜도 일정 생성을 시도');
    assert.deepEqual(blockerDeletes, [], '15일 작업은 칸 기록을 지우지 않는다');
    assert.equal(updates.length, 1, '요청 시각 잡기 단계까지 간다');
    assert.ok(errors.some(e => e.includes(d2)), '실패는 기록한다');
    assert.equal(res.body.jobsFailed, 1);
    assert.match(slack[0], /일정 생성 실패 1건/, '운영자 요약에 실패가 보인다');
  });

  test('요약의 "발송 스케줄링" 건수는 실제로 요청 시각을 잡은 일정만 센다(그 사이 진행된 일정 제외)', async () => {
    const d1 = kstDay(40);
    const { res, slack, slackRunbooks } = await runMonthly({ checkouts: [d1], pendingJobs: [
      { id: 'j1', cleaning_start_at: start(d1) }, { id: 'j2', cleaning_start_at: start(kstDay(41)), movedOn: true },
    ] });
    assert.equal(res.body.scheduled, 1);
    assert.match(slack[0], /발송 스케줄링 1건/);
    assert.doesNotMatch(slack[0], /실패/);
    assert.deepEqual(slackRunbooks, [null], '실패가 없으면 알려 주기만 한다(DEC-36)');
  });

  test('다음 달 범위는 한국 시간 자정부터 다음다음 달 자정 전까지', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T15:30:00Z') });
    const { ranges } = await runMonthly({ checkouts: [kstDay(40)], pendingJobs: [] });
    assert.deepEqual(ranges, [['2026-12-31T15:00:00.000Z', '2027-01-31T15:00:00.000Z']]);
  });
});

describe('소스 계약 — 작업을 만드는 모든 곳', () => {
  test('동기화·관리자 일괄 등록은 planJobDispatch 를 쓰고 14일 규칙을 따로 두지 않는다', () => {
    const syncAll = exportedFunctionNode(icalSyncAst, 'syncAllPropertiesIcal');
    const syncJobs = handlerAst.program.body.find(node => node.type === 'FunctionDeclaration' && node.id?.name === 'syncJobs');
    const sources = {
      syncAllPropertiesIcal: icalSyncSource.slice(syncAll.start),
      syncJobs: handlerSource.slice(syncJobs.start, syncJobs.end),
    };
    for (const [name, body] of Object.entries(sources)) {
      assert.match(body, /\bplanJobDispatch\s*\(/, `${name}: 공통 규칙 사용`);
      assert.doesNotMatch(body, /<=\s*14\s*\?/, `${name}: 14일 규칙을 따로 두지 않는다`);
    }
  });

  test('백필 스크립트도 같은 규칙으로 발송 시각을 저장한다', () => {
    const script = read('scripts/backfill-real-reservations.mjs');
    assert.ok(/import \{[^}]*planJobDispatch[^}]*\} from '\.\.\/server\/cleaning\/_dispatch\.js'/.test(script), '공통 규칙 import');
    assert.ok(/planJobDispatch\(/.test(script), '공통 규칙 사용');
    const insert = /INSERT INTO cleaning_jobs\s*\(([^)]*)\)/.exec(script)[1];
    assert.ok(/dispatch_after/.test(insert), '발송 시각 저장');
    assert.ok(!/<=\s*14\b/.test(script), '14일 규칙을 따로 두지 않는다');
  });

  test('백필: 지난 퇴실은 새 작업을 만들지 않고 이미 있는 작업의 추적 필드만 보강, 앞으로의 퇴실은 KST 날짜로 만든다', () => {
    const script = read('scripts/backfill-real-reservations.mjs');
    const jobInsertAt = script.indexOf('INSERT INTO cleaning_jobs');
    const past = /if \(reservation\.checkOut\.getTime\(\) < Date\.now\(\)\) \{([\s\S]*?)\n {6}\}/.exec(script);
    assert.ok(past && past.index < jobInsertAt, '작업을 만들기 전에 지난 퇴실을 따로 처리한다');
    assert.ok(past.index > script.indexOf('INSERT INTO property_reservations'), '예약 기록은 지난 것도 그대로 저장한다');
    const branch = past[1];
    assert.ok(!/INSERT/.test(branch), '지난 퇴실에 새 작업을 만들지 않는다');
    assert.ok(/UPDATE cleaning_jobs/.test(branch) && /reservation_uid=COALESCE\(reservation_uid, \$3\)/.test(branch)
      && /source_ref=COALESCE\(source_ref, \$4\)/.test(branch), '이미 있는 작업은 upsert 와 같은 값으로 보강(레거시로 잘못 찍히지 않게)');
    assert.ok(/WHERE property_id=\$1 AND checkout_at=\$2/.test(branch) && /continue;/.test(branch));
    assert.ok(/const date = toKstDateKey\(reservation\.checkOut\);/.test(script), 'KST 날짜');
    assert.ok(!/toISOString\(\)\.slice\(0, 10\)/.test(script), 'UTC 날짜를 쓰지 않는다');
  });

  // 매일 요청 작업이 청소 시작이 지난 요청 전 작업을 보내지 않는 것은 통합 s71이 실제 크론과 SQL로 확인한다(TCR-05)

  test('cleaning_jobs 를 만드는 곳은 발송 시각을 정하거나, 따로 정하는 이유가 있는 곳뿐이다', () => {
    const sites = {
      'api/cleaning/[...slug].js': read('api/cleaning/[...slug].js'),
      'server/cleaning/_icalSync.js': read('server/cleaning/_icalSync.js'),
      'api/cron/[...slug].js': read('api/cron/[...slug].js'),
      'scripts/backfill-real-reservations.mjs': read('scripts/backfill-real-reservations.mjs'),
      'scripts/seed-simulated-data.mjs': read('scripts/seed-simulated-data.mjs'),
    };
    // 이유가 있는 예외: 시뮬레이션 시드는 SIMULATED(외부 발송 없음). 월간 배치도 이제 요청 시각을 저장한다(RF-19)
    const exempt = { 'scripts/seed-simulated-data.mjs': /SIMULATED/ };
    let count = 0;
    for (const [file, text] of Object.entries(sites)) {
      for (const match of text.matchAll(/INSERT INTO cleaning_jobs\s*\(([^)]*)\)/g)) {
        count++;
        if (/dispatch_after/.test(match[1])) continue;
        assert.ok(exempt[file], `${file}: 발송 시각 없이 작업을 만든다`);
        assert.ok(exempt[file].test(text), `${file}: 예외 이유가 코드에 남아 있어야 한다`);
      }
    }
    assert.equal(count, 5, '작업을 만드는 곳이 늘거나 줄면 이 목록을 다시 확인한다');
  });
});
