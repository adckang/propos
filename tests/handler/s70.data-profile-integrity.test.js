/**
 * s70 — demo/real 데이터 프로필 경계와 공통 데모 데이터 무결성.
 */

import '../helpers/isolateDataDir.js';
import { after, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import icalHandler from '../../api/ical.js';
import { createSessionToken } from '../../server/auth/operatorAuth.js';
import {
  DATA_PROFILE,
  normalizeDataProfile,
  resolveBuildDataProfile,
  resolveServerDataProfile,
} from '../../src/config/dataProfile.js';
import { getMonthlyInsights, getWeeklyInsights } from '../../src/application/reportingService.js';
import { cleaningDeclineFixture } from '../helpers/cleaningDeclineFixture.js';
import { useEnv } from '../helpers/sandbox.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = relativePath => readFileSync(path.join(ROOT, relativePath), 'utf8');
const NOW = new Date('2026-09-24T03:00:00Z');

// 합계 0건끼리 비교해 통과하지 않도록 예약 생성 시계와 조회 시계를 고정한다.
mock.timers.enable({ apis: ['Date'], now: NOW });
after(() => mock.timers.reset());
const {
  DEMO_PROPERTY_IDS, getDemoCleaningStats, getDemoDrilldown,
  getDemoMonthlyCalendar, getDemoPropertyConfigs, getDemoStats,
} = await import('../../src/application/demoReportingService.js');
const { default: statsHandler } = await import('../../api/stats.js');
const { callHandler } = await import('../helpers/apiHandler.js');

function jsonResponse() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name] = value; },
    end(body = '') { this.body = body ? JSON.parse(body) : null; },
  };
}

describe('데이터 프로필 결정 — 로컬과 운영은 같은 hybrid, 명시값 오타는 실패', () => {
  test('서버와 빌드가 같은 기본 규칙을 쓴다', () => {
    assert.equal(resolveServerDataProfile({ VERCEL_ENV: 'production' }), DATA_PROFILE.HYBRID);
    assert.equal(resolveBuildDataProfile('production', { VERCEL_ENV: 'production' }), DATA_PROFILE.HYBRID);
    assert.equal(resolveServerDataProfile({ VERCEL_ENV: 'preview' }), DATA_PROFILE.HYBRID);
    assert.equal(resolveBuildDataProfile('production', { VERCEL_ENV: 'preview' }), DATA_PROFILE.HYBRID);
    assert.equal(resolveServerDataProfile({}), DATA_PROFILE.HYBRID);
    assert.equal(resolveBuildDataProfile('development', {}), DATA_PROFILE.HYBRID);
  });

  test('명시적 프로필은 환경 기본값보다 우선한다', () => {
    assert.equal(resolveServerDataProfile({ VERCEL_ENV: 'production', PROPOS_DATA_PROFILE: 'demo' }), DATA_PROFILE.DEMO);
    assert.equal(resolveBuildDataProfile('development', { PROPOS_DATA_PROFILE: 'real' }), DATA_PROFILE.REAL);
    assert.equal(normalizeDataProfile(undefined), DATA_PROFILE.HYBRID);
  });

  test('명시값 오타를 real로 조용히 바꾸지 않고 배포를 실패시킨다', () => {
    assert.throws(() => resolveServerDataProfile({ PROPOS_DATA_PROFILE: 'dmeo' }), /invalid PROPOS_DATA_PROFILE/);
    assert.throws(() => resolveBuildDataProfile('production', { PROPOS_DATA_PROFILE: 'raell' }), /invalid PROPOS_DATA_PROFILE/);
  });
});

describe('공통 demo 데이터 — 항목, 합계, 필터, 출처가 일치한다', () => {
  test('숙소 ID는 유일하고 설정 행도 같은 20개 DEMO 숙소다', () => {
    assert.deepEqual([...DEMO_PROPERTY_IDS], Array.from({ length: 20 }, (_, index) => `P${String(index + 1).padStart(3, '0')}`));
    const configs = getDemoPropertyConfigs();
    assert.deepEqual(configs.map(row => row.property_id), [...DEMO_PROPERTY_IDS]);
    assert.ok(configs.every(row => row.data_origin === 'DEMO' && row.ical_url === null
      && row.google_calendar_id === null && row.google_calendar_booking_url === null && row.host_phone === null));
  });

  test('청소 통계 합계는 항목에서 재계산한 값과 정확히 같다', () => {
    const result = getDemoCleaningStats('next_month', { withItems: true, now: NOW });
    assert.ok(result.items.length > 0, '예약 fixture와 조회 기간이 어긋나 빈 결과를 검수하면 안 됨');
    const count = status => result.items.filter(item => item.status === status).length;
    assert.equal(result.assigned, count('ASSIGNED'));
    assert.equal(result.requesting, count('PENDING'));
    assert.equal(result.failed, count('ESCALATED'));
    assert.equal(result.needsRequest, count('CANCELLED'));
    assert.equal(result.total, result.assigned + result.requesting + result.failed);
    assert.equal(result.items.length, result.total + result.needsRequest);
    assert.deepEqual(result.failedItems, result.items.filter(item => item.status === 'ESCALATED'));
    assert.deepEqual(result.needsRequestItems, result.items.filter(item => item.status === 'CANCELLED'));
    assert.ok(result.items.every(item => item.data_origin === 'DEMO'));
    const jobKeys = result.items.map(item => `${item.property_id}|${item.checkout_at}`);
    assert.equal(new Set(jobKeys).size, jobKeys.length, '같은 숙소·체크아웃의 청소 잡이 중복됨');
  });

  test('숙소 필터 밖의 항목·인사이트는 응답에 섞이지 않는다', () => {
    const selected = ['P003'];
    const cleaning = getDemoCleaningStats('next_month', { propertyIds: selected, withItems: true, now: NOW });
    assert.ok(cleaning.items.length > 0, '선택한 숙소에 실제로 검수할 항목이 있어야 함');
    const stats = getDemoStats('this_month', { propertyIds: selected, now: NOW });
    assert.ok(cleaning.items.every(item => selected.includes(item.property_id)));
    assert.ok((stats.insights ?? []).every(insight => !insight.propertyId || selected.includes(insight.propertyId)));
  });

  test('이번 달 캘린더는 미래 사건을 완료 이력처럼 만들지 않고 일별 합계가 항목 수와 같다', () => {
    const calendar = getDemoMonthlyCalendar('this_month', { now: NOW });
    const dayTotal = Object.values(calendar.days).reduce((sum, day) => sum + day.total, 0);
    assert.equal(dayTotal, calendar.items.length);
    assert.equal(calendar.days['2026-09-20']?.categories.CLEANING, 2);
    assert.equal(calendar.days['2026-09-24'], undefined, '24일 오후 사건은 아직 발생 전이다');
    assert.ok(calendar.items.every(item => new Date(item.occurred_at) <= NOW));
    assert.ok(calendar.items.every(item => item.data_origin === 'DEMO'));
  });

  test('주·월 요약의 실패 수와 상세 항목 수가 같은 원본에서 계산된다', () => {
    for (const period of ['this_week', 'last_week', 'this_month', 'last_month']) {
      const { stats } = getDemoStats(period, { now: NOW });
      const cleaning = getDemoDrilldown('cleaning_time', period, { now: NOW });
      const checkoutEnergy = getDemoDrilldown('post_checkout_energy', period, { now: NOW });
      const checkoutSecurity = getDemoDrilldown('post_checkout_security', period, { now: NOW });
      const vacantEnergy = getDemoDrilldown('vacant_energy', period, { now: NOW });
      const postCleaningSecurity = getDemoDrilldown('post_cleaning_security', period, { now: NOW });
      const preStay = getDemoDrilldown('pre_stay_optimization', period, { now: NOW });
      assert.equal(stats.cleaningFinished - stats.cleaningOnTime, cleaning.failCount, `${period}: cleaning_time`);
      assert.equal(stats.postCheckoutEnergyWaste, checkoutEnergy.failCount, `${period}: post_checkout_energy`);
      assert.equal(stats.postCheckoutSecurityBreach, checkoutSecurity.failCount, `${period}: post_checkout_security`);
      assert.equal(stats.vacantEnergyWaste, vacantEnergy.failCount, `${period}: vacant_energy`);
      assert.equal(stats.postCleaningSecurityBreach, postCleaningSecurity.failCount, `${period}: post_cleaning_security`);
      assert.equal(stats.preStayAttempts - stats.preStayOptimized, preStay.failCount, `${period}: pre_stay_optimization`);
    }
  });
});

describe('API 경계 — demo는 공통 서비스만 읽고 실제 캘린더는 차단한다', () => {
  test('/api/stats demo 응답은 필터된 공통 데이터와 동일하다', async () => {
    const res = await callHandler(statsHandler, '/api/stats?period=now&property_ids=P001', { env: { PROPOS_DATA_PROFILE: 'demo' } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, getDemoStats('now', { propertyIds: ['P001'] }));
    assert.equal(res.json.dataProfile, 'demo');
    assert.deepEqual(['occupied', 'preStayReady', 'cleaning', 'vacant'].map(key => res.json.stats[key]), [1, 0, 0, 0]);
  });

  test('/api/ical은 demo에서 실제 Airbnb·Google 원본을 읽지 않는다', async t => {
    const fetchProbe = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected calendar request'); });
    const res = await callHandler(icalHandler, '/api/ical', { query: {}, env: { PROPOS_DATA_PROFILE: 'demo' } });
    assert.equal(res.status, 403);
    assert.deepEqual(res.json, { error: 'demo profile cannot access real calendars', dataProfile: 'demo', code: 'FORBIDDEN' });
    assert.equal(fetchProbe.mock.callCount(), 0);
  });

  test('화면과 Vite는 hybrid에서 DB 혼합 데이터를 사용한다', () => {
    const app = read('src/components/v2/RoomStateApp.jsx');
    const vite = read('vite.config.mjs');
    assert.match(app, /dbPropertyRows/);
    assert.match(app, /cloudRowToLiveProperty/);
    assert.match(vite, /target: 'https:\/\/www\.proposonline\.com'/);
    assert.doesNotMatch(vite, /startWatcher|occupancyWatcher/);
    assert.match(vite, /req\.url\?\.startsWith\("\/api\/ical"\)/);
  });
});

describe('청소 일정 테스트 초기화 — 관리자 세션과 명시적 허용', () => {
  const jobId = '11111111-1111-4111-8111-111111111111';

  async function resetJob(t, setting, responses = []) {
    useEnv(t, { VERCEL_ENV: 'production', PROPOS_ENABLE_TEST_MUTATIONS: setting });
    const f = await cleaningDeclineFixture({ responses });
    t.after(f.restore);
    const cookie = 'propos_session=' + createSessionToken(process.env, Date.now(), { role: 'admin' });
    const res = await f.invoke({ method: 'PATCH', url: `/api/cleaning/jobs/${jobId}`,
      headers: { cookie }, body: { status: 'PENDING', _test_reset: true } });
    assert.deepEqual(f.blocked, []);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.unexpectedQueries, []);
    return { res, queries: f.queries };
  }

  for (const setting of [undefined, 'false', 'TRUE']) {
    test(`초기화 허용값이 ${setting ?? '미설정'}이면 403이고 DB를 건드리지 않는다`, async t => {
      const { res, queries } = await resetJob(t, setting);
      assert.equal(res.code, 403);
      assert.deepEqual(res.body, { error: 'test mutation is disabled', code: 'FORBIDDEN' });
      assert.deepEqual(queries, []);
    });
  }

  test('초기화를 명시적으로 허용하면 해당 일정의 발송 기록을 지우고 대기 상태로 바꾼다', async t => {
    const job = { id: jobId, status: 'PENDING' };
    const { res, queries } = await resetJob(t, 'true', [[], [job]]);
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { ok: true, job });
    assert.equal(queries.length, 2);
    assert.match(queries[0].sql, /DELETE FROM cleaning_notifs WHERE job_id=\$1/);
    assert.match(queries[1].sql, /UPDATE cleaning_jobs\s+SET status='PENDING'/);
    assert.deepEqual(queries.map(query => query.params), [[jobId], [jobId]]);
  });
});

describe('현재 주·월 인사이트 — 미래 checkout을 실패 이력에 포함하지 않는다', () => {
  function makeDb(calls) {
    return {
      query: async (sql, params) => {
        calls.push({ sql, params });
        if (/FROM events/.test(sql)) return { rows: [] };
        return { rows: [{ created: '0', assigned: '0' }] };
      },
    };
  }

  async function assertCurrentRangeCapped(from, run) {
    const calls = [];
    await run(makeDb(calls));
    const fromMs = Date.parse(from);
    const currentCalls = calls.filter(call => new Date(call.params?.[0]).getTime() === fromMs);
    assert.deepEqual(currentCalls.map(({ sql, params }) => [sql.match(/FROM (\w+)/)?.[1], params]), [
      ['events', [new Date(from), NOW]],
      ['cleaning_jobs', [new Date(from), NOW]],
    ]);
  }

  test('this_month의 조회 끝은 월말이 아니라 now', async () => {
    await assertCurrentRangeCapped('2026-08-31T15:00:00.000Z', db => getMonthlyInsights('this_month', { db, now: NOW }));
  });

  test('this_week의 조회 끝은 주말이 아니라 now', async () => {
    await assertCurrentRangeCapped('2026-09-20T15:00:00.000Z', db => getWeeklyInsights('this_week', { db, now: NOW }));
  });
});
