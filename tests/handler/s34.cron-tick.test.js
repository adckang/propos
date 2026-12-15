import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { actualCronModule, cronResponse, installCronIO } from '../helpers/cronHandlerFixture.js';
import { internalErrorBody } from '../helpers/errorEnvelope.js';

let handler;
before(async () => { ({ default: handler } = await actualCronModule()); });
after(() => { delete globalThis.__cronHandlerIO; });

async function runCron(t, path, options = {}) {
  t.mock.method(Date, 'now', () => Date.parse(options.now ?? '2026-11-16T23:00:00.000Z'));
  const fixture = installCronIO(options);
  t.after(() => fixture.restore());
  const res = cronResponse();
  await handler({
    method: options.method ?? 'GET',
    url: path,
    query: options.query ?? {},
    headers: options.headers ?? { authorization: 'Bearer fixture-cron-secret' },
  }, res);
  return { fixture, res };
}

describe('actual cron handler — routing and guards', () => {
  test('rejects non-GET before constructing the database pool', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/morning', { method: 'POST' });
    assert.equal(res.code, 405);
    assert.equal(res.ended, true);
    assert.deepEqual(fixture.calls, []);
  });

  test('rejects the DEMO profile before cron work or database access', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/morning', { profile: 'demo' });
    assert.equal(res.code, 403);
    assert.deepEqual(res.body, { error: 'demo profile is read-only', dataProfile: 'demo', code: 'FORBIDDEN' });
    assert.deepEqual(fixture.calls, []);
  });

  test('requires the configured bearer secret', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/morning', { headers: { authorization: 'Bearer wrong' } });
    assert.equal(res.code, 401);
    assert.equal(res.ended, true);
    assert.deepEqual(fixture.calls, []);
  });

  test('allows GET when CRON_SECRET is absent', async t => {
    const fixture = installCronIO();
    t.after(() => fixture.restore());
    delete process.env.CRON_SECRET;
    const res = cronResponse();
    await handler({ method: 'GET', url: '/api/cron/unknown', query: {}, headers: {} }, res);
    assert.equal(res.code, 404);
    assert.deepEqual(res.body, { error: 'Not found', code: 'NOT_FOUND' });
    assert.deepEqual(fixture.names(), ['db.pool', 'db.end']);
  });

  test('uses a string query slug before the URL action', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/unknown', { query: { slug: 'evening' } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, {
      ok: true, date: '2026-11-17', stats: { checkIns: 0, checkOuts: 0, anomalies: 0, energyWaste: 0 },
    });
    assert.ok(fixture.names().includes('queryEvents'));
  });

  test('uses the first array query slug like a Vercel catch-all route', async t => {
    const { res } = await runCron(t, '/api/cron/unknown', { query: { slug: ['morning', 'ignored'] } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, {
      ok: true,
      ran: ['ical-sync', 'watcher-reservation', 'daily-plan', 'worker-health-check', 'cleaning-followup', 'device-watchdog'],
    });
  });

  test('falls back to the URL action and returns 404 for an unknown action', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/not-real');
    assert.equal(res.code, 404);
    assert.deepEqual(res.body, { error: 'Not found', code: 'NOT_FOUND' });
    assert.deepEqual(fixture.names(), ['db.pool', 'db.end']);
  });
});

describe('actual cron handler — morning branch', () => {
  test('runs the current non-monthly morning pipeline and reports only completed work', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/morning');
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, {
      ok: true,
      ran: ['ical-sync', 'watcher-reservation', 'daily-plan', 'worker-health-check', 'cleaning-followup', 'device-watchdog'],
    });
    assert.equal(fixture.calls.filter(call => call.name === 'runDeviceWatchdog').length, 1);
    // Calendar Watch 지연 점검은 캘린더마다(DEC-37) — 이 시험의 DB 에는 캘린더가 없다(캘린더가 있을 때는 s80)
    assert.deepEqual(fixture.calls.filter(call => call.name === 'checkStaleness').map(call => call.args.slice(1, 3)),
      [['gmail_watch', 'Gmail Watch']]);
    assert.ok(!fixture.names().includes('getNextMonthDates'));
    assert.equal(fixture.names().at(-1), 'db.end');
  });

  test('runs monthly cleaning on the KST 15th before cleaning follow-up', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/morning', { now: '2026-11-14T23:00:00.000Z' });
    assert.deepEqual(res.body.ran, [
      'ical-sync', 'watcher-reservation', 'daily-plan', 'worker-health-check', 'monthly-cleaning', 'cleaning-followup', 'device-watchdog',
    ]);
    const names = fixture.names();
    assert.ok(names.includes('getNextMonthDates'));
    assert.ok(names.indexOf('getNextMonthDates') < names.indexOf('recoverInitialDeliveries'));
  });

  test('does not claim watcher delivery when no watcher was sent', async t => {
    const { res } = await runCron(t, '/api/cron/morning', {
      watcherResults: [{ propertyId: 'fixture', result: 'skipped', sent: false }],
    });
    assert.ok(!res.body.ran.includes('watcher-reservation'));
    assert.ok(res.body.ran.includes('ical-sync'));
  });

  test('isolates reservation sync and watcher failures from later morning work', async t => {
    const behavior = {
      syncAllPropertiesIcal: new Error('fixture sync failure'),
      pushCurrentReservationsToWatchers: new Error('fixture watcher failure'),
    };
    const { fixture, res } = await runCron(t, '/api/cron/morning', { behavior });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.ran, ['daily-plan', 'worker-health-check', 'cleaning-followup', 'device-watchdog']);
    assert.equal(fixture.names().filter(name => name === 'checkStaleness').length, 1); // Gmail Watch — 캘린더는 이 DB 에 없다(캘린더마다 점검은 s80)
  });

  test('isolates daily-plan and cleaning-followup failures and still checks Watch staleness', async t => {
    const behavior = {
      getStatsForPeriod: new Error('fixture stats failure'),
      recoverInitialDeliveries: new Error('fixture followup failure'),
    };
    const { fixture, res } = await runCron(t, '/api/cron/morning', { behavior });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.ran, ['ical-sync', 'watcher-reservation', 'worker-health-check', 'device-watchdog']);
    assert.equal(fixture.names().filter(name => name === 'checkStaleness').length, 1); // Gmail Watch — 캘린더는 이 DB 에 없다(캘린더마다 점검은 s80)
  });

  test('기기 점검 감시(DM-18)가 실패해도 아침 작업은 그대로 끝나고 "했음"으로 적지 않는다', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/morning', { behavior: { runDeviceWatchdog: new Error('fixture watchdog failure') } });
    assert.equal(res.code, 200);
    assert.ok(!res.body.ran.includes('device-watchdog'));
    assert.ok(res.body.ran.includes('cleaning-followup'));
    assert.equal(fixture.names().filter(name => name === 'checkStaleness').length, 1); // Gmail Watch — 캘린더는 이 DB 에 없다(캘린더마다 점검은 s80)
  });

  test('기기 점검 감시가 숙소 하나만 저장하지 못해도 "했음"으로 적지 않는다(나머지 숙소는 감시가 판정함)', async t => {
    const { res } = await runCron(t, '/api/cron/morning', { behavior: { runDeviceWatchdog: async () => [
      { propertyId: 'fixture-a', verdict: 'error', reason: '저장 실패: fixture' },
      { propertyId: 'fixture-b', verdict: 'ok', reason: '마지막 점검 10분 전' },
    ] } });
    assert.equal(res.code, 200);
    assert.ok(!res.body.ran.includes('device-watchdog'));
  });
});

describe('actual cron handler — evening branch', () => {
  test('syncs reservations, pushes watchers, follows up, then returns the actual daily result response', async t => {
    const events = [{ type: 'checkin_confirmed' }];
    const stats = { checkIns: 3, checkOuts: 2, anomalies: 4, energyWaste: 1 };
    const { fixture, res } = await runCron(t, '/api/cron/evening', { behavior: {
      queryEvents: async () => events,
      countPeriodEvents: () => stats,
    } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, date: '2026-11-17', stats });
    const query = fixture.calls.find(call => call.name === 'queryEvents');
    assert.deepEqual(query.args.slice(1), [{
      from: new Date('2026-11-16T15:00:00.000Z'), to: new Date('2026-11-17T14:59:59.999Z'),
    }, null]);
    assert.deepEqual(fixture.calls.find(call => call.name === 'countPeriodEvents').args, [events]);
    const message = fixture.calls.find(call => call.name === 'postSlack').args[0];
    assert.match(message, /2026-11-17 \(화\)/);
    assert.match(message, /체크인 \*3건\* · 체크아웃 \*2건\*/);
    assert.match(message, /이상감지 \*4건\* \(에너지 낭비 1건 포함\)/);
    const names = fixture.names();
    assert.ok(names.indexOf('syncAllPropertiesIcal') < names.indexOf('pushCurrentReservationsToWatchers'));
    assert.ok(names.indexOf('recoverInitialDeliveries') < names.indexOf('queryEvents'));
    assert.equal(names.at(-1), 'db.end');
  });

  test('continues evening follow-up and result after sync and watcher failures', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/evening', { behavior: {
      syncAllPropertiesIcal: new Error('fixture sync failure'),
      pushCurrentReservationsToWatchers: new Error('fixture watcher failure'),
    } });
    assert.equal(res.code, 200);
    assert.equal(res.body.date, '2026-11-17');
    assert.ok(fixture.names().includes('recoverInitialDeliveries'));
    assert.ok(fixture.names().includes('queryEvents'));
    assert.equal(fixture.names().at(-1), 'db.end');
  });

  test('returns 500 when the non-isolated evening follow-up fails and still closes the pool', async t => {
    const { fixture, res } = await runCron(t, '/api/cron/evening', { behavior: {
      recoverInitialDeliveries: new Error('fixture followup failure'),
    } });
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, internalErrorBody());
    assert.equal(fixture.names().at(-1), 'db.end');
    assert.ok(!fixture.names().includes('queryEvents'));
  });
});

describe('vercel.json — deployed cron entry points', () => {
  test('declares only the actual morning and evening handler paths', async () => {
    const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
    assert.deepEqual(config.crons.map(cron => cron.path), ['/api/cron/morning', '/api/cron/evening']);
  });

  test('schedules morning at UTC 23:00 and evening at UTC 13:00', async () => {
    const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
    assert.deepEqual(config.crons, [
      { path: '/api/cron/morning', schedule: '0 23 * * *' },
      { path: '/api/cron/evening', schedule: '0 13 * * *' },
    ]);
  });

  test('contains no obsolete hourly tick endpoint', async () => {
    const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
    assert.ok(config.crons.every(cron => !cron.path.includes('tick')));
  });
});
