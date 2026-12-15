import { expect, test } from "@playwright/test";
import { getDemoStats, getDemoDrilldown, getDemoMonthlyCalendar } from '../../../src/application/demoReportingService.js';
import { productionCsp } from '../../helpers/cspPolicy.js';
import { propertyMaintenanceView } from '../../../src/domain/deviceMaintenanceScreenDomain.js';
import { kstMonthOf, monthlyDeviceReport, monthlyReportLines, previousKstMonth } from '../../../src/domain/deviceMonthlyReportDomain.js';

// 운영 응답의 CSP(vercel.json)를 미리보기 서버의 화면 응답에도 **차단** 모드로 건다.
// 막히는 것이 있으면 화면이 깨지고 위반이 기록되어 바로 실패한다.
const CSP = productionCsp().value;
let cspViolations = [];

// Local preview shares production APIs. UI tests must never send writes or
// telemetry to the occupied property; all service requests use fixture data.
test.beforeEach(async ({ page }) => {
  cspViolations = [];
  await page.exposeFunction('__proposCspViolation', violation => { cspViolations.push(violation); });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      window.__proposCspViolation(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return route.fulfill({ status: 204, body: '' });
    if (route.request().resourceType() === 'document') {
      const response = await route.fetch();
      return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': CSP } });
    }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    let body = {};
    if (route.request().method() !== 'GET') return route.fulfill({ status: 403, json: { error: 'UI test is read-only' } });
    if (url.pathname === '/api/auth/me') body = { required: false };
    else if (url.pathname === '/api/properties' || url.pathname === '/api/cleaning/properties') body = [];
    else if (url.pathname === '/api/stats/calendar') body = getDemoMonthlyCalendar(url.searchParams.get('period') ?? 'this_month');
    else if (url.pathname === '/api/stats/drilldown') body = getDemoDrilldown(url.searchParams.get('metric'), url.searchParams.get('period'));
    else if (url.pathname === '/api/stats') body = getDemoStats(url.searchParams.get('period') ?? 'now');
    return route.fulfill({ status: 200, json: body });
  });
});

test.afterEach(() => {
  expect(cspViolations, '운영 CSP 위반').toEqual([]);
});

const CLEANING_PROPERTY = {
  property_id: '청소 검증 숙소',
  name: '청소 검증 숙소',
  data_origin: 'REAL',
  checkout_hour: 11,
  cleaning_duration_hours: 2.5,
};
const CALENDAR_ID = 'cleaning+fixture@example.test';

async function mockCleaningApi(page, baseURL, respond) {
  const origin = new URL(baseURL).origin;
  await page.route(url => url.origin === origin && (url.pathname.startsWith('/api/cleaning/') ||
    url.pathname === '/api/gmail/watch'), async route => {
    const request = route.request();
    const url = new URL(request.url());
    const response = respond(request, url);
    if (response === undefined) return route.fallback();
    return route.fulfill({ json: response });
  });
}

async function openCleaning(page) {
  await page.goto('/');
  await page.getByRole('button', { name: '청소', exact: true }).click();
}

test('[TC-UI-APP-SMOKE-001] 청소 숙소 설정에서 Gmail·Calendar Watch 상태를 조회하고 해당 구독만 재등록한다', async ({ page, baseURL }) => {
  const registrations = [];
  const calendarChecks = [];
  const expires = Date.parse('2026-12-09T09:00:00+09:00');
  await mockCleaningApi(page, baseURL, (request, url) => {
    if (request.method() === 'GET') {
      if (url.pathname === '/api/cleaning/properties') return [CLEANING_PROPERTY];
      if (url.pathname === '/api/cleaning/cleaners') return [];
      if (url.pathname === '/api/gmail/watch') return { status: 'active', expiration: expires };
      if (url.pathname === '/api/cleaning/calendar-watch') {
        calendarChecks.push(url.searchParams.get('calendar_id'));
        return { status: 'expired', expiration: expires };
      }
    }
    if (request.method() === 'POST' && ['/api/gmail/watch', '/api/cleaning/calendar-watch'].includes(url.pathname)) {
      registrations.push([url.pathname, request.postDataJSON()]);
      return { expiration: expires };
    }
  });

  await openCleaning(page);
  await page.getByRole('button', { name: '숙소 설정' }).click();
  const gmail = page.getByRole('button', { name: 'Gmail Watch 재등록' });
  const calendar = page.getByRole('button', { name: 'Calendar Watch 재등록' });
  await expect(page.getByRole('button', { name: /Watch 재등록/ })).toHaveText([
    'Gmail Watch 재등록', 'Calendar Watch 재등록',
  ]);
  await expect(calendar).toBeDisabled();
  await expect(page.getByText('위 Google Calendar ID를 입력 후 설정 저장 필요')).toBeVisible();
  await expect(page.getByText(/✅ 정상/)).toHaveCount(1);
  expect(calendarChecks).toEqual([]);

  await gmail.click();
  await expect(page.getByText(/Gmail Watch 등록 완료/)).toBeVisible();
  await page.getByPlaceholder('abc@group.calendar.google.com').fill(CALENDAR_ID);
  await expect(page.getByText('❌ 만료됨 — 재등록이 필요해요')).toBeVisible();
  expect(calendarChecks).toEqual([CALENDAR_ID]);
  await calendar.click();
  await expect(page.getByText(/Calendar Watch 등록 완료/)).toBeVisible();
  await expect(page.getByText(/✅ 정상/)).toHaveCount(2);
  expect(registrations).toEqual([
    ['/api/gmail/watch', null],
    ['/api/cleaning/calendar-watch', { calendar_id: CALENDAR_ID }],
  ]);
});

test('[TC-UI-APP-SMOKE-002] 청소 절차 점검에서 일정과 칸을 조회하고 확인한 요청 전 일정만 발송한다', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+09:00'));
  const day = '2026-12-03';
  const job = {
    id: 'pending-job',
    property_id: CLEANING_PROPERTY.property_id,
    checkout_at: `${day}T11:00:00+09:00`,
    cleaning_start_at: `${day}T11:00:00+09:00`,
    dispatch_after: '2026-12-02T18:00:00+09:00',
    status: 'PENDING',
  };
  const jobQueries = [];
  const blockers = [];
  const watchChecks = [];
  const scans = [];
  const writes = [];
  let dispatched = false;
  const currentJob = () => ({ ...job, status: dispatched ? 'NOTIFYING_VIP_1' : job.status });
  await mockCleaningApi(page, baseURL, (request, url) => {
    const query = Object.fromEntries(url.searchParams);
    if (request.method() === 'GET') {
      if (url.pathname === '/api/cleaning/properties') return [{ ...CLEANING_PROPERTY, google_calendar_id: CALENDAR_ID }];
      if (url.pathname === '/api/cleaning/cleaners') return [];
      if (url.pathname === '/api/cleaning/jobs') { jobQueries.push(query); return [currentJob()]; }
      if (url.pathname === `/api/cleaning/jobs/${job.id}`) return { ...currentJob(), notifs: [] };
      if (url.pathname === '/api/cleaning/blockers') { blockers.push(query); return { days: [] }; }
      if (url.pathname === '/api/cleaning/calendar-watch') { watchChecks.push(query); return { status: 'unknown' }; }
      if (url.pathname === '/api/cleaning/calendar-scan') { scans.push(query); return { blockers: 0, bookings: [] }; }
      return;
    }
    writes.push([request.method(), url.pathname, request.postDataJSON()]);
    if (request.method() === 'POST' && url.pathname === '/api/cleaning/dispatch') {
      dispatched = true;
      return { ok: true };
    }
    if (request.method() === 'POST' && url.pathname === '/api/cleaning/calendar-scan') return { ok: true };
  });

  await openCleaning(page);
  await page.getByRole('button', { name: '청소 일정', exact: true }).click();
  await page.getByText(CLEANING_PROPERTY.name, { exact: true }).click();
  await expect(page.getByRole('button', { name: '발송 시작' })).toBeVisible();
  await expect(page.getByRole('button', { name: /초기화/ })).toHaveCount(0);
  await page.getByRole('button', { name: /절차 점검/ }).click();
  await expect(page.getByRole('button', { name: /연결 확인/ })).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: /날짜별 칸 상태/ }).click();
  const dayRow = page.getByText('12/3(목)', { exact: true }).locator('../..');
  await dayRow.getByRole('button', { name: '구글에서 확인' }).click();
  await expect(dayRow).toContainText('구글 캘린더: 칸 막힘 0개 · 담당자 예약 0건');
  expect(scans).toEqual([{ calendar_id: CALENDAR_ID, date: day, property_id: job.property_id }]);
  expect(watchChecks).toContainEqual({ calendar_id: CALENDAR_ID });
  expect(jobQueries).toContainEqual({ property_id: job.property_id, from: '2026-12-02', limit: '200' });
  expect(blockers).toContainEqual({ property_id: job.property_id, from: '2026-12-02', to: '2027-01-12' });
  await page.getByRole('button', { name: /청소 일정과 요청 예정일/ }).click();
  await expect(page.getByText('12/3(목) 퇴실', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);

  await page.getByRole('button', { name: /실제 일정으로 진행/ }).click();
  await page.getByRole('combobox').filter({ has: page.getByRole('option', { name: '고르세요' }) }).selectOption(job.id);
  await expect(page.getByText('① 그날 칸')).toBeVisible();
  const send = page.getByRole('button', { name: '지금 요청 보내기' });
  await expect(send).toBeDisabled();
  await page.getByRole('checkbox', { name: '실제 담당자에게 요청이 가는 것을 확인했어요' }).check();
  await send.click();
  await expect(page.getByText(/요청을 보냈어요/)).toBeVisible();
  await expect(send).toHaveCount(0);
  expect(blockers).toContainEqual({ property_id: job.property_id, from: day, to: day });
  await page.getByRole('button', { name: /캘린더 다시 확인\(예약했는데/ }).click();
  await expect(page.getByText(/캘린더를 다시 확인했어요/)).toBeVisible();
  expect(writes).toEqual([
    ['POST', '/api/cleaning/dispatch', { job_id: job.id }],
    ['POST', '/api/cleaning/calendar-scan', { calendar_id: CALENDAR_ID, date: day }],
  ]);
});

// 운영에서 일부러 일으킨 실제 5xx(2026-12-15, GET /api/workers/profile?fcm_token=%00)의 응답 본문 그대로 — error_observability.md 10.3
const PRODUCTION_500 = {
  error: '서버에서 처리하지 못했어요 (요청 번호 req_39589ba1a4ca)', code: 'INTERNAL_ERROR', requestId: 'req_39589ba1a4ca',
};

test('[TC-UI-APP-SMOKE-009] 배정된 청소 취소 — 확인 칸이 먼저 묻고, 서버 오류(5xx)면 고정 문장과 요청 번호가 화면에 보인다', async ({ page, baseURL }) => {
  const job = {
    id: 'assigned-job', property_id: CLEANING_PROPERTY.property_id, property_name: CLEANING_PROPERTY.name, status: 'ASSIGNED',
    cleaner_name: '김청소', google_event_id: 'evt-1', checkout_at: '2099-03-10T11:00:00+09:00', cleaning_start_at: '2099-03-10T12:00:00+09:00',
  };
  const writes = [];
  let broken = true;
  let cancelled = false;
  const current = () => ({ ...job, status: cancelled ? 'CANCELLED' : job.status });
  await mockCleaningApi(page, baseURL, (request, url) => {
    if (request.method() !== 'GET') return undefined;
    if (url.pathname === '/api/cleaning/properties') return [CLEANING_PROPERTY];
    if (url.pathname === '/api/cleaning/cleaners') return [];
    if (url.pathname === '/api/cleaning/jobs') return [current()];
    if (url.pathname === `/api/cleaning/jobs/${job.id}`) return { ...current(), checkout_gone: true, cleaner_reachable: false, notifs: [] };
  });
  await page.route(url => url.pathname === '/api/cleaning/jobs' && url.searchParams.get('id') === job.id, async route => {
    writes.push([route.request().method(), route.request().postDataJSON()]);
    if (broken) return route.fulfill({ status: 500, json: PRODUCTION_500 });
    cancelled = true;
    return route.fulfill({ json: { ok: true, newBlockerEventId: null } });
  });

  await openCleaning(page);
  await page.getByRole('button', { name: '청소 일정', exact: true }).click();
  const cancel = page.getByRole('button', { name: '취소', exact: true });
  await cancel.click();
  await expect(page.getByText('김청소님 배정을 취소할까요?')).toBeVisible();
  await expect(page.getByText('김청소님 앱이 연결돼 있지 않아 취소 알림이 가지 않아요. 직접 연락해 주세요. 구글 예약은 지워져요.')).toBeVisible();
  expect(writes, '확인 전에는 보내지 않는다').toEqual([]);
  await page.getByRole('button', { name: '그대로 두기' }).click();
  await expect(page.getByText('김청소님 배정을 취소할까요?')).toHaveCount(0);
  expect(writes).toEqual([]);

  // 서버가 5xx 로 답한다 — 운영자가 요청 번호를 보고 로그를 찾을 수 있고, 일정은 배정된 채 남는다
  await cancel.click();
  await page.getByRole('button', { name: '배정 취소' }).click();
  await expect(page.getByText(`취소 실패: ${PRODUCTION_500.error}`)).toBeVisible();
  await expect(cancel).toBeVisible();

  broken = false;
  await cancel.click();
  await page.getByRole('button', { name: '배정 취소' }).click();
  await expect(page.getByText('일정 취소 완료')).toBeVisible();
  await expect(cancel).toHaveCount(0);
  expect(writes).toEqual([['PATCH', { status: 'CANCELLED' }], ['PATCH', { status: 'CANCELLED' }]]);
});

test('[TC-UI-APP-SMOKE-003] 운영자 로그인과 세션 만료 뒤에는 관리자 창이 닫히고 배정 숙소만 보인다', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const operatorEmail = 'operator@example.test';
  const outside = { ...CLEANING_PROPERTY, property_id: '다른 숙소', name: '다른 숙소', data_origin: 'SIMULATED' };
  const logins = [];
  const namesQueries = [];
  const syncs = [];
  const operatorWatcherPolls = [];
  const controlWrites = [];
  let logoutRequests = 0;
  let activeRole;
  await page.route(url => url.origin === origin && url.pathname.startsWith('/api/auth/'), async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/auth/me' && request.method() === 'GET') {
      const cookie = await request.headerValue('cookie');
      const authenticated = !!activeRole && cookie?.includes('fixture_session=' + activeRole);
      return route.fulfill({ json: { required: true, authenticated: !!authenticated, role: authenticated ? activeRole : undefined } });
    }
    if (pathname === '/api/auth/login' && request.method() === 'POST') {
      const body = request.postDataJSON();
      logins.push(body);
      activeRole = body.email ? 'operator' : 'admin';
      return route.fulfill({ json: { ok: true }, headers: { 'set-cookie': 'fixture_session=' + activeRole + '; HttpOnly; Path=/' } });
    }
    if (pathname === '/api/auth/logout' && request.method() === 'POST') {
      logoutRequests++;
      activeRole = null;
      return route.fulfill({ json: { ok: true }, headers: { 'set-cookie': 'fixture_session=; HttpOnly; Path=/; Max-Age=0' } });
    }
    return route.fallback();
  });
  await page.route(url => url.origin === origin && url.pathname.startsWith('/api/cleaning/operators'), async route => {
    if (route.request().method() === 'PATCH') {
      activeRole = null;
      return route.fulfill({ status: 401, json: { error: '세션 만료' } });
    }
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({ json: [{ id: 'fixture-operator', email: operatorEmail, active: true, property_ids: [CLEANING_PROPERTY.property_id] }] });
  });
  await page.route(url => url.origin === origin && (
    url.pathname === '/api/properties' ||
    url.pathname.startsWith('/api/monitoring/') ||
    url.pathname === '/api/ha/service'
  ), async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (activeRole !== 'operator') return route.fallback();
    if (url.pathname === '/api/properties' && request.method() === 'GET') {
      return route.fulfill({ json: [{ id: CLEANING_PROPERTY.property_id, watcherId: 'fixture-watcher' }] });
    }
    if (url.pathname === '/api/monitoring/state' && request.method() === 'GET') {
      const watcherId = url.searchParams.get('watcherId');
      if (!watcherId) return route.fulfill({ status: 403, json: { error: '권한 없음' } });
      operatorWatcherPolls.push(watcherId);
      return route.fulfill({ status: 503, json: { error: '워처 응답 없음' } });
    }
    if (url.pathname === '/api/ha/service' || url.pathname === '/api/monitoring/event' ||
      (url.pathname === '/api/monitoring/state' && request.method() !== 'GET')) {
      controlWrites.push(url.pathname);
    }
    return route.fallback();
  });
  await mockCleaningApi(page, baseURL, (request, url) => {
    if (url.pathname === '/api/cleaning/properties' && request.method() === 'GET') {
      if (url.searchParams.has('view')) {
        namesQueries.push(url.searchParams.get('view'));
        return [CLEANING_PROPERTY, outside].map(({ property_id, name }) => ({ property_id, name }));
      }
      return activeRole === 'operator' ? [{ ...CLEANING_PROPERTY, ical_configured: true }] : [CLEANING_PROPERTY, outside];
    }
    if (url.pathname === '/api/cleaning/cleaners' && request.method() === 'GET') return [];
    if (url.pathname === '/api/cleaning/ical-sync' && request.method() === 'POST') {
      syncs.push(request.postDataJSON());
      return { created: 0 };
    }
  });

  await page.goto('/');
  const heading = page.getByRole('heading', { name: 'PROPOS 운영자 로그인' });
  const password = page.getByLabel('비밀번호', { exact: true });
  const signIn = page.getByRole('button', { name: '로그인', exact: true });
  const manage = page.getByRole('button', { name: '운영자 관리' });
  await expect(heading).toBeVisible();
  await expect(page.getByText('현황 대시보드')).toHaveCount(0);
  await password.fill('fixture-admin-password');
  await signIn.click();
  const switcher = page.getByTestId('property-multi-select-toggle');
  const menu = page.getByTestId('property-multi-select-menu');
  await switcher.click();
  await expect(menu.getByText(outside.name, { exact: true })).toBeVisible();
  await switcher.click();
  await manage.click();

  const dialog = page.getByRole('dialog', { name: '운영자 관리' });
  await expect(dialog.getByText(operatorEmail)).toBeVisible();
  expect(namesQueries).toEqual(['names']);
  await dialog.getByRole('button', { name: '정지', exact: true }).click();
  await expect(heading).toBeVisible();
  await expect(dialog).toHaveCount(0);

  await password.fill('fixture-admin-password');
  await signIn.click();
  await expect(manage).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(heading).toBeVisible();
  expect(logoutRequests).toBe(1);

  await page.getByRole('textbox', { name: '이메일' }).fill(operatorEmail);
  await password.fill('fixture-operator-password');
  await signIn.click();
  await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible();
  await expect(manage).toHaveCount(0);
  expect(logins).toEqual([
    { email: '', password: 'fixture-admin-password' },
    { email: '', password: 'fixture-admin-password' },
    { email: operatorEmail, password: 'fixture-operator-password' },
  ]);
  await switcher.click();
  await expect(menu.getByText(CLEANING_PROPERTY.name, { exact: true })).toBeVisible();
  await expect(menu.getByText(outside.name, { exact: true })).toHaveCount(0);
  await switcher.click();

  await page.getByRole('button', { name: '청소', exact: true }).click();
  await expect(page.getByRole('button', { name: /절차 점검/ })).toHaveCount(0);
  await page.getByRole('button', { name: '숙소 설정' }).click();
  await expect.poll(() => syncs).toEqual([{ property_id: CLEANING_PROPERTY.property_id }]);
  const manualSync = page.getByRole('button', { name: '서버 직접 동기화' });
  await expect(manualSync).toBeEnabled();
  await manualSync.click();
  await expect(page.getByText(/서버 iCal 동기화 완료/)).toBeVisible();
  expect(syncs).toEqual([
    { property_id: CLEANING_PROPERTY.property_id },
    { property_id: CLEANING_PROPERTY.property_id },
  ]);
  await expect.poll(() => operatorWatcherPolls.length).toBeGreaterThanOrEqual(2);
  expect([...new Set(operatorWatcherPolls)]).toEqual(['fixture-watcher']);
  expect(controlWrites).toEqual([]);
});

test('[TC-UI-APP-SMOKE-004] 숙소 이름 변경은 서버 이전이 성공해야 화면 설정과 워처 이름을 바꾼다', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const newName = '이름 변경 검증 숙소';
  let property = CLEANING_PROPERTY;
  let acceptRename = false;
  const saves = [];
  const watcherWrites = [];
  const piWrites = [];
  await page.route(url => url.origin === origin && [
    '/api/cleaning/properties', '/api/properties', '/api/monitoring/config',
  ].includes(url.pathname), async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/cleaning/properties') {
      if (request.method() === 'GET') return route.fulfill({ json: [property] });
      if (request.method() === 'POST') {
        saves.push(request.postDataJSON());
        if (!acceptRename) return route.fulfill({ status: 409, json: { error: '다른 숙소 이름이 이미 사용 중이에요' } });
        property = { ...property, property_id: newName, name: newName };
        return route.fulfill({ json: { ok: true } });
      }
    }
    if (pathname === '/api/properties' && request.method() === 'PUT') {
      piWrites.push(request.postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    if (pathname === '/api/monitoring/config' && request.method() === 'POST') {
      watcherWrites.push(request.postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    return route.fallback();
  });
  const savedConfig = () => page.evaluate(() => JSON.parse(localStorage.getItem('propos_calendar_sync')));
  await page.goto('/');
  await expect.poll(savedConfig).toMatchObject({ id: property.property_id, name: property.name });
  await page.getByTitle('캘린더 설정', { exact: true }).click();
  const name = page.getByPlaceholder('파주 게스트하우스');
  const save = page.getByRole('button', { name: '저장 및 동기화' });
  await expect(name).toHaveValue(CLEANING_PROPERTY.name);
  await name.fill('쉼표,숙소');
  await save.click();
  await expect(page.getByText(/쉼표.*사용/)).toBeVisible();
  expect(saves).toEqual([]);

  await name.fill(newName);
  await save.click();
  await expect(page.getByText(/청소 DB 동기화 실패.*이미 사용 중/)).toBeVisible();
  await expect(name).toHaveValue(newName);
  expect(await savedConfig()).toMatchObject({ id: CLEANING_PROPERTY.property_id, name: CLEANING_PROPERTY.name });
  expect(watcherWrites).toEqual([]);
  expect(piWrites).toEqual([]);

  acceptRename = true;
  await save.click();
  await expect(name).toHaveCount(0);
  expect(await savedConfig()).toMatchObject({ id: newName, name: newName });
  expect(saves).toHaveLength(2);
  for (const body of saves) {
    expect(body).toMatchObject({ previous_property_id: CLEANING_PROPERTY.property_id, property_id: newName, name: newName });
  }
  await expect.poll(() => watcherWrites).toMatchObject([{ areaName: newName }]);
  await expect.poll(() => piWrites).toMatchObject([[{ id: newName, name: newName }]]);
});

// 기기 관리 화면(device_maintenance 10.5 ②) — 서버와 같은 계산(propertyMaintenanceView)으로 만든 가짜 응답만 쓴다.
// 화면은 정비 기록만 바꾼다: 기기 제어(HA 서비스 호출)는 한 번도 나가지 않아야 한다.
const DEVICE_ENTRIES = [
  { entityId: 'binary_sensor.fixture_door', name: '현관 문 센서', grade: 'A', safety: false, powerType: 'battery', connectionPath: 'tuya_cloud', lifecycle: 'active', relatedEntityIds: [] },
  { entityId: 'binary_sensor.fixture_smoke', name: '거실 연기감지기', grade: 'A', safety: true, powerType: 'battery', batterySpec: 'CR123A', connectionPath: 'tuya_cloud', lifecycle: 'active', relatedEntityIds: [] },
  { entityId: 'light.fixture_bulb', name: '거실 전구', grade: 'B', powerType: 'mains', connectionPath: 'tuya_cloud', lifecycle: 'active', relatedEntityIds: [] },
];
const DOOR_ITEM = '11111111-1111-4111-8111-111111111111';
const SMOKE_ITEM = '22222222-2222-4222-8222-222222222222';

function deviceView(items, now) {
  const iso = ms => new Date(ms).toISOString();
  return propertyMaintenanceView({
    propertyId: '기기 검증 숙소',
    lastRun: { receivedAt: iso(now - 10 * 60_000), deviceCount: 3, checksTotal: 12, okCount: 10, unmeasurableCount: 0 },
    entries: DEVICE_ENTRIES,
    items,
    daily: {
      'binary_sensor.fixture_door': { observedAt: iso(now - 10 * 3_600_000), state: 'off', batteryLevel: 4 },
      'binary_sensor.fixture_smoke': { observedAt: iso(now - 10 * 3_600_000), state: 'off', batteryLevel: 35 },
    },
    changes: { 'binary_sensor.fixture_door': { observedAt: iso(now - 3 * 3_600_000), event: 'disconnected' } },
  }, now);
}

test('[TC-UI-APP-SMOKE-008] 기기 관리 — 안심 줄 → 정비 목록 → 예정·조치함 저장, 기기 목록(배터리 막대), 기기 제어 요청 없음', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const now = Date.now();
  const items = new Map([
    [DOOR_ITEM, { id: DOOR_ITEM, checkId: 'DM-01', targetRef: 'binary_sensor.fixture_door', verdict: 'action', status: 'open', reason: '3시간째 끊김', todo: '기기 전원·배터리·연결을 확인하세요', openedAt: new Date(now - 3 * 3_600_000).toISOString() }],
    [SMOKE_ITEM, { id: SMOKE_ITEM, checkId: 'DM-04', targetRef: 'binary_sensor.fixture_smoke', verdict: 'warn', status: 'open', reason: '배터리 35%', todo: '다음 방문 때 배터리를 교체하세요', openedAt: new Date(now - 30 * 3_600_000).toISOString() }],
  ]);
  const posts = [];
  const otherWrites = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() !== 'GET' && url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/events/device-maintenance/')) {
      otherWrites.push(`${request.method()} ${url.pathname}`);
    }
  });
  const monthlyAsked = [];
  let lastMonthlyLines = [];
  await page.route(url => url.origin === origin && url.pathname.startsWith('/api/events/device-maintenance'), async route => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    if (request.method() === 'GET' && query.get('view') === 'monthly') {
      const month = query.get('month');
      monthlyAsked.push(month);
      const report = monthlyDeviceReport({ month, entries: DEVICE_ENTRIES, items: [...items.values()], runs: [], firstRunAt: null, needTimes: [] }, Date.now());
      lastMonthlyLines = monthlyReportLines(report);
      return route.fulfill({ json: { month, properties: [{ propertyId: '기기 검증 숙소', report, lines: lastMonthlyLines }] } });
    }
    if (request.method() === 'GET') return route.fulfill({ json: { properties: [deviceView([...items.values()], Date.now())], generatedAt: new Date().toISOString() } });
    const id = new URL(request.url()).pathname.split('/').pop();
    const body = request.postDataJSON();
    posts.push([id, body]);
    const item = items.get(id);
    if (body.action === 'schedule') Object.assign(item, { status: 'scheduled', scheduledFor: `${body.input.date}T00:00:00+09:00` });
    if (body.action === 'act') Object.assign(item, { status: 'acted', actedAt: new Date().toISOString(), closeCause: body.input.cause });
    return route.fulfill({ json: { item } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '기기', exact: true }).click();
  await expect(page.getByText('기기 관리', { exact: true })).toBeVisible();
  await expect(page.getByTestId('device-reassurance')).toContainText('관리 기기 3개 · 점검 12건 중 10 정상');

  await page.getByRole('button', { name: /정비 목록 보기 · 조치 1 · 정비 1/ }).click();
  const rows = page.getByTestId('device-item');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('현관 문 센서 3시간째 끊김 — 원인: 배터리 방전 (끊기기 전 배터리 4%) · 할 일: 배터리를 교체하세요');

  await rows.first().getByRole('button', { name: '예정', exact: true }).click();
  const date = rows.first().getByLabel('날짜');
  const today = await date.inputValue();
  expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await rows.first().getByRole('button', { name: '예정 저장' }).click();
  await expect(rows.first()).toContainText('하기로 함');
  await expect(rows.first().getByTestId('device-item-status')).toHaveText('예정');

  const smoke = rows.filter({ hasText: '거실 연기감지기' });
  await smoke.getByRole('button', { name: '조치함', exact: true }).click();
  await smoke.getByLabel('원인').selectOption('battery_replaced');
  await smoke.getByLabel('메모').fill('CR123A 교체');
  await smoke.getByRole('button', { name: '조치함 저장' }).click();
  await expect(smoke).toContainText('조치함(배터리 교체) — 다음 점검이 확인해요');
  await expect(smoke.getByRole('button', { name: '조치함', exact: true })).toHaveCount(0);

  expect(posts).toEqual([
    [DOOR_ITEM, { action: 'schedule', input: { date: today } }],
    [SMOKE_ITEM, { action: 'act', input: { cause: 'battery_replaced', note: 'CR123A 교체' } }],
  ]);

  await page.getByRole('button', { name: /기기 3개 보기/ }).click();
  const devices = page.getByTestId('device-row');
  await expect(devices).toHaveCount(3);
  await expect(devices.nth(0)).toContainText('거실 연기감지기');
  await expect(devices.nth(1)).toContainText('끊김');
  await expect(page.getByRole('meter', { name: '현관 문 센서 배터리' })).toHaveAttribute('aria-valuenow', '4');

  // 월간 기기 점검 — 처음 펼치면 지난달, "이번 달"을 누르면 이번 달
  await page.getByRole('button', { name: '월간 기기 점검 보기' }).click();
  const monthlyLines = page.getByTestId('device-monthly-line');
  await expect(monthlyLines).toHaveCount(7);
  await expect(monthlyLines.first()).toContainText('미리 잡은 비율');
  await expect(monthlyLines.last()).toContainText('점검 시작 전(Pi 반영 전)');
  await page.getByRole('button', { name: '이번 달', exact: true }).click();
  await expect(page.getByRole('button', { name: '이번 달', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(monthlyLines).toHaveCount(7);
  await expect(monthlyLines).toHaveText(lastMonthlyLines.map(l => `${l.label}${l.text}`), { useInnerText: false });
  expect(monthlyAsked).toEqual([previousKstMonth(Date.now()), kstMonthOf(Date.now())]);
  expect(otherWrites, '기기 제어·다른 쓰기 요청 없음').toEqual([]);
});

test.describe("PROPOS smoke", () => {
  test("[TC-UI-APP-SMOKE-005] landing and key pages render without runtime errors", async ({ page }) => {
    const pageErrors = [];
    const consoleErrors = [];
    const failedResponses = [];
    const returnButton = () => page.getByRole("button", { name: /← (홈|뒤로|커맨드 센터)/ }).first();
    const haStage = text => page.locator(".ha-step").filter({ hasText: text }).first();
    const landingPortalCard = label => page.locator(".land-status-card").filter({ hasText: label }).first();

    page.on("pageerror", error => { pageErrors.push(String(error)); });
    page.on("console", message => {
      if (message.type() === "error") {
        const text = message.text();
        // favicon 404 and API resource 404 are expected in vite preview (no serverless runtime)
        if (!text.includes("favicon") && !text.includes("Failed to load resource")) {
          consoleErrors.push(text);
        }
      }
    });
    page.on("response", response => {
      if (response.status() >= 500) failedResponses.push(`${response.status()} ${response.url()}`);
    });

    // ── RSM 대시보드 기본 화면 (앱 기본값) → 홈으로 이동 ──────
    await page.goto("/");
    await expect(page.getByText("현황 대시보드")).toBeVisible();
    await expect(page.getByRole('button', { name: '운영자 관리' })).toHaveCount(0);
    await returnButton().click(); // ← 홈 → landing

    // ── 랜딩 ──────────────────────────────────────────────
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();
    await expect(page.getByRole("button", { name: "대표 숙소 상세 보기" })).toBeVisible();
    await expect(page.getByRole("button", { name: "커맨드 센터 열기" })).toBeVisible();
    await expect(page.getByText("지금 뜬 알림")).toBeVisible();
    await expect(page.getByText("S01 · 내일 체크인 준비")).toBeVisible();
    await expect(page.getByText("S03 · 체류 중 대응")).toBeVisible();

    // ── HomeAssistant 화면 ─────────────────────────────────
    await page.getByRole("button", { name: "대표 숙소 상세 보기" }).click();
    await expect(page.getByText("해운대 오션뷰 펜트하우스").first()).toBeVisible();
    await expect(page.getByText("빠른 제어").first()).toBeVisible();
    await expect(page.getByText("지금 처리해야 할 것").or(page.getByText("지금 안정")).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "← 커맨드 센터" }).first()).toBeVisible();
    await expect(page.getByText("처리 필요")).toBeVisible();
    await haStage(/D-1 자동화\s*내일 체크인/).click();
    await expect(page.getByText("도어락 PIN 발급")).toBeVisible();
    await haStage(/체크인\s*입실 완료/).click();
    await expect(page.getByText("체크인 씬 실행 결과")).toBeVisible();
    await haStage(/퇴실·청소\s*체크아웃 예정/).click();
    await expect(page.getByText("청소 체크리스트", { exact: true })).toBeVisible();
    await returnButton().click();
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();

    // ── CommandCenter 기본 렌더 ────────────────────────────
    await page.getByRole("button", { name: "커맨드 센터 열기" }).click();
    await expect(page.getByText("자동운영 안정화 관제 센터")).toBeVisible();
    await expect(page.getByText("자동화 알림")).toBeVisible();
    await expect(page.getByText("개입 필요").first()).toBeVisible();
    await expect(page.getByText("자동 운영 정상").first()).toBeVisible();

    // 건강도 필터 버튼 확인
    await expect(page.getByRole("button", { name: /전체/ }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /시스템 장애/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /성능 저하/ })).toBeVisible();

    // 시점 필터 pills 확인
    await expect(page.getByText("시점 필터")).toBeVisible();

    // AttentionCard 있으면 카드 클릭 → 상세 패널 → HA handoff 검증
    const attentionSection = page.locator(".cc-scroll-sections");
    const firstCardName = attentionSection.locator("div").filter({ hasText: /자동 모니터링|오프라인|복구 실패|임계치/ }).first();
    const hasAttention = await firstCardName.isVisible().catch(() => false);
    if (hasAttention) {
      await firstCardName.click();
      await expect(page.getByText("자동화 상태").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "대표 숙소 보드 열기" }).first()).toBeVisible();
      // CC → HA handoff: 실제 건강도가 status 카드에 반영되는지 검증
      await page.getByRole("button", { name: "대표 숙소 보드 열기" }).first().click();
      await expect(page.getByText("지금 처리해야 할 것").or(page.getByText("지금 안정")).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "← 뒤로" }).first()).toBeVisible();
      await returnButton().click(); // HA → CC (source: "command-center" 이므로 CC 복귀)
    }

    await returnButton().click();
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();

    // ── 랜딩 포털 카드 → CommandCenter 시점 필터 pill 활성 검증 ─
    const stagePill = code => page.locator(`button[data-active="true"]`).filter({ hasText: code }).first();

    await landingPortalCard("내일 체크인 준비").click();
    await expect(page.getByText("자동운영 안정화 관제 센터")).toBeVisible();
    await expect(stagePill("S01")).toBeVisible();
    await returnButton().click();
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();

    await landingPortalCard("당일 입실 확인").click();
    await expect(page.getByText("자동운영 안정화 관제 센터")).toBeVisible();
    await expect(stagePill("S02")).toBeVisible();
    await returnButton().click();
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();

    await landingPortalCard("체류 중 대응").click();
    await expect(page.getByText("자동운영 안정화 관제 센터")).toBeVisible();
    await expect(stagePill("S03")).toBeVisible();
    await returnButton().click();
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();

    await landingPortalCard("다음 예약 준비").click();
    await expect(page.getByText("자동운영 안정화 관제 센터")).toBeVisible();
    await expect(stagePill("S04")).toBeVisible();
    await returnButton().click();
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();

    await landingPortalCard("정산 검토").click();
    await expect(page.getByText("자동운영 안정화 관제 센터")).toBeVisible();
    await returnButton().click();
    await expect(page.getByText("에어비앤비 완전 관리 시스템")).toBeVisible();

    // ── 런타임 오류 없음 ──────────────────────────────────
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });

  test("[TC-UI-APP-SMOKE-006] CSP: 위 흐름 밖의 화면(로그인·개인정보·약관·목록/상세)도 운영 정책을 지킨다", async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", error => { pageErrors.push(String(error)); });

    await page.goto("/privacy-policy");
    await expect(page.getByRole("heading", { name: "개인정보처리방침" })).toBeVisible();
    await page.goto("/terms-of-service");
    await expect(page.getByRole("heading", { name: "서비스 이용약관", exact: true })).toBeVisible();

    await page.goto("/");
    await expect(page.getByText("현황 대시보드")).toBeVisible();
    await page.locator('[data-testid="status-details-toggle"]').click();
    await page.locator('[data-testid="status-card-OCCUPIED"]').click();
    await expect(page.getByRole("button", { name: /← (대시보드|뒤로)/ }).first()).toBeVisible();

    // 로그인을 요구하는 서버(enforce)라면 보이는 로그인 화면
    await page.route("**/api/auth/me", route => route.fulfill({ json: { required: true, mode: "enforce", authenticated: false } }));
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "PROPOS 운영자 로그인" })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("[TC-UI-APP-SMOKE-007] CSP: 정책은 필요한 곳(같은 사이트·Clarity·구글 폰트)만 열고 그 밖은 막는다 — 비어 있는 정책이 아님", async ({ page }) => {
    await page.goto("/privacy-policy");
    await expect(page.getByRole("heading", { name: "개인정보처리방침" })).toBeVisible();
    await page.evaluate(async () => {
      const add = (tag, attrs) => { const el = document.createElement(tag); Object.assign(el, attrs); document.head.appendChild(el); };
      // 열려 있어야 하는 것 — 운영의 Clarity 분석(태그·본체·수집), 구글 폰트, 같은 사이트 API·이미지
      add("script", { src: "https://www.clarity.ms/tag/csp-probe" });
      add("script", { src: "https://scripts.clarity.ms/0.8.0/clarity.js" });
      add("img", { src: "https://c.bing.com/c.gif" });
      add("img", { src: "https://c.clarity.ms/c.gif" });
      add("link", { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Probe" });
      add("img", { src: "/api/camera/snapshot?path=/local/snapshots/csp-probe.jpg" }); // CCTV 사진은 같은 사이트 이미지
      await fetch("https://k.clarity.ms/collect", { method: "POST", mode: "no-cors" }).catch(() => {});
      await fetch("/api/stats?period=now").catch(() => {});
      // 막혀야 하는 것 — 다른 곳의 스크립트, 페이지 안에 직접 쓴 스크립트, 다른 곳으로 보내는 요청, 허용 목록 밖 이미지
      add("script", { src: "https://cdn.csp-probe.invalid/x.js" });
      add("script", { textContent: "window.__cspInlineRan = true;" });
      await fetch("https://collect.csp-probe.invalid/x", { method: "POST", mode: "no-cors" }).catch(() => {});
      add("img", { src: "https://images.unsplash.com/photo-csp-probe" }); // 앱에서 갈 수 없는 옛 소개 화면만 쓴다
      add("img", { src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }); // 앱 코드가 쓰지 않는다
    });
    const expected = [
      "connect-src https://collect.csp-probe.invalid/x",
      "img-src data",
      "img-src https://images.unsplash.com/photo-csp-probe",
      "script-src-elem https://cdn.csp-probe.invalid/x.js",
      "script-src-elem inline",
    ];
    await expect.poll(() => [...cspViolations].sort()).toEqual(expected);
    expect(await page.evaluate(() => window.__cspInlineRan)).toBeUndefined();
    cspViolations = []; // 의도한 위반 — 공통 검사(afterEach)에서 빼기
  });
});
