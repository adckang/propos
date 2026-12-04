/**
 * s40 — DashboardView E2E 테스트
 *
 * E2E-001: 페이지 로드 → 대시보드 렌더 확인
 * E2E-002: 상태 카드 클릭 → 리스트 뷰 전환 확인
 * E2E-003: (실제 HA) 시험용 도어 토글 → 운영 워처의 동일 센서 변경 처리 확인
 *
 * 실행: npm run test:e2e
 * 서버: playwright.e2e.config.mjs 가 데모 프로필 전용 개발 서버(5174)를 자동 기동한다.
 *       E2E-003을 고른 실행만 운영 연결 서버를 쓴다.
 */

import { test, expect } from '@playwright/test';
import { isProductionHost } from '../../helpers/productionHosts.js';

const RUN_LIVE_HA  = process.env.RUN_LIVE_HA === '1';
const HA_BASE_URL  = process.env.PROPOS_HA_BASE_URL || '';
const HA_TOKEN     = process.env.PROPOS_HA_TOKEN || '';
const ADMIN_PASSWORD = process.env.PROPOS_E2E_ADMIN_PASSWORD;
// playwright.e2e.config.mjs 와 같은 규칙 — 이 조합일 때만 개발 서버가 운영 API에 연결된다.
const LIVE_HA_RUN = RUN_LIVE_HA && process.env.LIVE_WRITE_CONFIRM === 'yes' &&
  process.env.PROPOS_DATA_PROFILE === 'real';
const DEMO_OCCUPIED_PROPERTIES = [
  '서래마을 A호', '반포 B호', '청담 C호', '방배 D호', '논현 E호', '신사 F호', '역삼 G호',
];

// 화면 시험은 데모 서버에서만 돈다. 서버가 혹시 운영에 연결돼 있어도 쓰기·외부 전송이
// 나가지 않도록 브라우저 쪽에서도 막는다 — 운영 쪽 주소는 전부, 그 밖의 곳은 조회(GET)만 통과
// (개발 모드의 디버그 도구 eruda 를 CDN 에서 받는다). 실제 HA 시험(E2E-003)은 제외.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.title.startsWith('E2E-003')) return;
  test.skip(LIVE_HA_RUN, '실제 HA 시험 실행(운영 연결 서버)에서는 데모 화면 시험을 건너뜀');
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    const isLocal = LOCAL_HOSTS.includes(url.hostname);
    if (isProductionHost(url.hostname) || (!isLocal && request.method() !== 'GET')) {
      return route.fulfill({ status: 204, body: '' });
    }
    if (isLocal && url.pathname.startsWith('/api/') && request.method() !== 'GET') {
      return route.fulfill({ status: 403, json: { error: 'UI test is read-only' } });
    }
    return route.continue();
  });
});

// ────────────────────────────────────────────────────────────────────────────
// E2E-001  페이지 로드 → DashboardView 렌더
// ────────────────────────────────────────────────────────────────────────────
test('E2E-001 [TC-UI-DASHBOARD-001] 대시보드 페이지 로드', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));

  await page.goto('/');

  // 헤더 타이틀
  await expect(page.getByText('현황 대시보드')).toBeVisible();

  // 요약 배너 — data-testid
  await expect(page.locator('[data-testid="dashboard-summary"]')).toBeVisible();

  // 상태 카드는 기본 접힘 → 자세히 버튼으로 펼침
  await expect(page.locator('[data-testid="status-cards"]')).not.toBeVisible();
  const statusDetailsToggle = page.locator('[data-testid="status-details-toggle"]');
  await expect(statusDetailsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(statusDetailsToggle).toHaveAttribute('aria-label', '상태 상세 펼치기');
  await statusDetailsToggle.click();
  await expect(statusDetailsToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(statusDetailsToggle).toHaveAttribute('aria-label', '상태 상세 접기');
  await expect(page.locator('[data-testid="status-cards"]')).toBeVisible();
  for (const status of ['OCCUPIED', 'PRE_STAY_READY', 'CLEANING', 'VACANT']) {
    await expect(page.locator(`[data-testid="status-card-${status}"]`)).toBeVisible();
  }

  await expect(page.getByTestId('count-occupied')).toHaveText(`체류중 ${DEMO_OCCUPIED_PROPERTIES.length}`);

  expect(pageErrors).toEqual([]);
});

// ────────────────────────────────────────────────────────────────────────────
// E2E-002  상태 카드 클릭 → 리스트 뷰 전환
// ────────────────────────────────────────────────────────────────────────────
test('E2E-002 [TC-UI-DASHBOARD-002] OCCUPIED 카드 클릭 → 리스트 뷰 전환', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-testid="status-details-toggle"]').click();
  await expect(page.locator('[data-testid="status-card-OCCUPIED"]')).toBeVisible();

  await page.locator('[data-testid="status-card-OCCUPIED"]').click();

  // 리스트 뷰에는 "← 대시보드" 또는 "뒤로" 버튼이 생긴다
  await expect(
    page.getByRole('button', { name: /← (대시보드|뒤로)/ }).first()
  ).toBeVisible({ timeout: 3000 });
  for (const name of DEMO_OCCUPIED_PROPERTIES) {
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  }
  for (const name of ['압구정 H호', '개포 L호']) {
    await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  }
});

test('E2E-004 [TC-UI-DASHBOARD-004] 월간 필터·숙소 복수선택·날짜 상세가 함께 동작한다', async ({ page }) => {
  await page.goto('/');

  const report = page.locator('[data-testid="selected-property-report"]');
  const monthFilter = page.locator('[data-testid="monthly-view-filter"]');
  const propertySelect = page.locator('[data-testid="property-multi-select-toggle"]');
  const calendar = page.locator('[data-testid="monthly-calendar"]');
  await expect(report).toBeVisible();
  await expect(monthFilter).toBeVisible();
  await expect(propertySelect).toContainText('ALL');
  await expect(calendar).toBeVisible();

  // D-026: 요약 문장이 캘린더의 "문제 N건" 배지 합계가 아니라 7개 운영 지표(달성률) 기준으로
  // 바뀌어서, 더 이상 이 둘이 같은 숫자를 말할 이유가 없다 — 그 cross-check는 제거.
  await report.getByText('자세히').click();
  await expect(report.getByText('이번 달 레포트')).toBeVisible();

  const tops = await Promise.all([monthFilter, report, propertySelect, calendar].map(locator =>
    locator.evaluate(element => element.getBoundingClientRect().top + window.scrollY)
  ));
  expect(tops[0] < tops[1] && tops[1] < tops[2] && tops[2] < tops[3]).toBeTruthy();

  await propertySelect.click();
  const menu = page.locator('[data-testid="property-multi-select-menu"]');
  await menu.getByRole('button', { name: 'ALL' }).click();
  await expect(propertySelect).toContainText('선택 없음');
  const singleCalendar = page.waitForResponse(response => new URL(response.url()).pathname === '/api/stats/calendar');
  await menu.getByText('서래마을 A호', { exact: true }).click();
  await expect(propertySelect).toContainText('1개 선택');
  const selected = await singleCalendar;
  expect(selected.status()).toBe(200);
  expect(Object.fromEntries(new URL(selected.url()).searchParams)).toEqual({ period: 'this_month', property_ids: 'P001' });
  await expect(calendar.locator('[data-testid="calendar-state-bar"]').first()).toBeVisible();

  await menu.getByText('청담 C호', { exact: true }).click();
  await expect(propertySelect).toContainText('2개 선택');
  await propertySelect.click();
  const pastCalendar = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/stats/calendar' && url.searchParams.get('period') === 'last_month';
  });
  await page.getByRole('button', { name: '지난달' }).click();
  // 화면의 달은 한국 날짜 기준이다 — 시험을 돌리는 컴퓨터의 시간대(CI 는 UTC)로 계산하면 한국 0~9시에 한 달이 어긋난다.
  const kstNow = new Date(Date.now() + 9 * 60 * 60_000); // UTC 칸으로 읽으면 한국 벽시계
  const lastMonth = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth() - 1, 1));
  const month = lastMonth.getUTCMonth() + 1;
  const monthKey = `${lastMonth.getUTCFullYear()}-${String(month).padStart(2, '0')}`;
  await expect(calendar.getByRole('heading')).toHaveText(`${lastMonth.getUTCFullYear()}년 ${month}월`);
  const past = await pastCalendar;
  expect(past.status()).toBe(200);
  expect(Object.fromEntries(new URL(past.url()).searchParams)).toEqual({ period: 'last_month', property_ids: 'P001,P003' });
  await expect(calendar.getByRole('button', { name: /문제 \d+건/ })).toHaveCount(3);
  for (const day of ['03', '07', '14']) {
    await expect(calendar.getByRole('button', { name: `${monthKey}-${day} 문제 1건` })).toHaveText('1');
  }

  await calendar.getByRole('button', { name: `${monthKey}-07 문제 1건` }).click();
  await expect(page.getByText(`${month}월 7일 문제 1건`, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /청소 시간 3시간 초과.*청담 C호/ })).toBeVisible();
  await page.getByRole('button', { name: '✕' }).click();

  for (const [id, count] of [['P001', 0], ['P003', 2]]) {
    const response = await page.request.get(`/api/stats/drilldown?period=last_month&metric=cleaning_time&property_ids=${id}`);
    expect(response.status()).toBe(200);
    const result = await response.json();
    expect(result.failCount).toBe(count);
    expect(result.items.map(item => item.property_id)).toEqual(Array(count).fill(id));
  }
  await propertySelect.click();
  await menu.getByRole('button', { name: 'ALL' }).click();
  await expect(propertySelect).toContainText('ALL');
  await propertySelect.click();

  await page.getByRole('button', { name: '다음달' }).click();
  await expect(calendar.locator('[data-testid="future-occupancy-count"]').first()).toBeVisible();
  await expect(calendar.getByRole('button', { name: /문제 \d+건/ })).toHaveCount(0);
  await report.getByText('자세히').click();
  const nextReportToggle = report.getByRole('button', { name: /다음 달 레포트/ });
  if (!await report.getByText('점유 예측').isVisible()) await nextReportToggle.click();
  await expect(report.getByText('점유 예측')).toBeVisible();

  const nextReportText = (await report.innerText()).replace(/\s+/g, ' ');
  const reservationMatch = nextReportText.match(/다음 달 .+?\(체크인 (\d+)건 · 체크아웃 (\d+)건\)/);
  const movementTotals = await calendar.locator('[data-testid="future-movement-count"]').evaluateAll(nodes =>
    nodes.reduce((totals, node) => ({
      checkIns: totals.checkIns + Number(node.dataset.checkins),
      checkOuts: totals.checkOuts + Number(node.dataset.checkouts),
    }), { checkIns: 0, checkOuts: 0 })
  );
  expect(movementTotals).toEqual({
    checkIns: Number(reservationMatch?.[1]),
    checkOuts: Number(reservationMatch?.[2]),
  });

  const occupancyTotals = await calendar.locator('[data-testid="future-occupancy-count"]').evaluateAll(nodes =>
    nodes.reduce((totals, node) => ({
      occupied: totals.occupied + Number(node.dataset.occupied),
      vacant: totals.vacant + Number(node.dataset.vacant),
    }), { occupied: 0, vacant: 0 })
  );
  const vacancyMatch = nextReportText.match(/공실률\s*(\d+)%/);
  expect(vacancyMatch).not.toBeNull();
  expect(Math.round(occupancyTotals.vacant / (occupancyTotals.occupied + occupancyTotals.vacant) * 100))
    .toBe(Number(vacancyMatch[1]));

  const cleaningTotal = await calendar.locator('[data-testid="future-cleaning-assigned"]').evaluateAll(nodes =>
    nodes.reduce((sum, node) => sum + Number(node.dataset.value), 0)
  ) + await calendar.locator('[data-testid="future-cleaning-unassigned"]').evaluateAll(nodes =>
    nodes.reduce((sum, node) => sum + Number(node.textContent.match(/(\d+)$/)?.[1] ?? 0), 0)
  );
  const reportCleaningCounts = await Promise.all(
    ['배정완료', '미배정'].map(async label => {
      const row = report.getByText(label, { exact: true }).locator('..');
      await expect(row).toContainText(/\d+건/);
      const valueText = await row.locator('span').nth(1).innerText();
      return Number(valueText.match(/(\d+)건/)?.[1]);
    })
  );
  const reportCleaningTotal = reportCleaningCounts.reduce((sum, count) => sum + count, 0);
  expect(cleaningTotal).toBe(reportCleaningTotal);

  const cleaningButton = calendar.getByRole('button', { name: /청소 (배정 완료|미배정) \d+/ }).first();
  await cleaningButton.click();
  await expect(page.getByRole('button', { name: '✕' })).toBeVisible();
});

const REPORT_NOW = new Date('2026-11-04T10:00:00+09:00');
const CLEANING_FAILURE = {
  property_id: 'P012',
  occurred_at: '2026-10-29T13:15:00+09:00',
  detail: { duration_hours: 3.75 },
};
const REPEATED_CLEANING_OVERRUN = {
  type: 'REPEAT', metricKey: 'cleaning_time', metricLabel: '청소시간 준수', propertyId: 'P012',
  sentence: '청소시간 초과가 반복됐어요', reportPeriod: '2026-10', periodKey: 'last_month',
};

async function stubCleaningReport(page, { period, insights = [], item = CLEANING_FAILURE }) {
  await page.clock.setFixedTime(REPORT_NOW);
  await page.route(url => url.pathname === '/api/stats' && url.searchParams.get('period') === period, route =>
    route.fulfill({ json: { summary: '청소시간을 확인해 주세요', stats: { cleaningFinished: 3, cleaningOnTime: 2 }, insights } })
  );
  await page.route('**/api/stats/drilldown?*', route =>
    route.fulfill({ json: { failCount: 1, items: [item] } })
  );
}

async function openPastReport(page, insights = []) {
  await stubCleaningReport(page, { period: 'last_month', insights });
  await page.goto('/');
  await page.getByRole('button', { name: '지난달' }).click();
  const report = page.getByTestId('selected-property-report');
  await expect(report.getByText('청소시간을 확인해 주세요')).toBeVisible();
  return report;
}

async function expectDetailForCleaningFailure(page, period) {
  const detailRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/stats' && url.searchParams.get('property_ids') === 'P012';
  });
  await page.getByRole('button', { name: /^개포 L호, / }).click();
  await expect(page.getByRole('button', { name: '← 목록' })).toBeVisible();
  await expect(page.getByText('개포 L호', { exact: true })).toBeVisible();
  await expect(page.getByText('해야 할 일', { exact: true })).toHaveCount(0);
  expect(new URL((await detailRequest).url()).searchParams.get('period')).toBe(period);
}

test('E2E-005 [TC-UI-DASHBOARD-005] 지난달 지표의 상세 행에 리스트와 같은 숙소 이름이 보인다', async ({ page }) => {
  const report = await openPastReport(page);
  const picker = page.getByTestId('property-multi-select-toggle');
  await picker.click();
  const menu = page.getByTestId('property-multi-select-menu');
  await menu.getByText('ALL', { exact: true }).click();
  await menu.getByText('서래마을 A호', { exact: true }).click();
  await menu.getByText('개포 L호', { exact: true }).click();
  await expect(picker).toContainText('2개 선택');
  await picker.click();
  await report.getByText('자세히').click();
  await report.getByRole('button', { name: /지난달 레포트/ }).click();
  const detailRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/stats/drilldown');
  await report.getByRole('button', { name: /청소시간 준수.*실패 1건/ }).click();
  expect(Object.fromEntries(new URL((await detailRequest).url()).searchParams)).toEqual({
    period: 'last_month', metric: 'cleaning_time', property_ids: 'P001,P012',
  });

  const row = page.getByRole('button', { name: /^개포 L호, / });
  await expect(row.getByText('개포 L호', { exact: true })).toBeVisible();
  await expect(row).not.toContainText('P012');
  await page.getByRole('button', { name: '✕' }).click();
  await expect(row).toHaveCount(0);
});

test('E2E-006 [TC-UI-DASHBOARD-006] 발견된 패턴 팝업 세 가지와 문제 발생일의 숙소 상세 이동', async ({ page }) => {
  const report = await openPastReport(page, [
    REPEATED_CLEANING_OVERRUN,
    { type: 'REPEAT', metricKey: 'cleaning_assign', metricLabel: '청소 배정', propertyId: 'P012', propertyName: '개포 L호', sentence: '청소 배정 누락이 반복됐어요' },
    { type: 'MONTH_OVER_MONTH', metricKey: 'cleaning_time', metricLabel: '청소시간 준수', propertyId: null, sentence: '청소시간 초과가 지난달보다 늘었어요', evidence: { previousNumerator: 17, previousDenominator: 18, currentNumerator: 12, currentDenominator: 20 } },
  ]);
  const footer = page.getByText('해야 할 일', { exact: true });
  const close = page.getByRole('button', { name: '✕' });
  await report.getByText('발견된 패턴 3건').click();

  await report.getByRole('button', { name: /청소 배정 누락이 반복됐어요/ }).click();
  await expect(page.getByText('건별 상세 기록은 없어요')).toBeVisible();
  await expect(footer).toBeVisible();
  await close.click();

  await report.getByRole('button', { name: /청소시간 초과가 지난달보다 늘었어요/ }).click();
  await expect(page.getByText('18건 중 1건 실패 (6%)')).toBeVisible();
  await expect(page.getByText('20건 중 8건 실패 (40%)')).toBeVisible();
  await expect(footer).toBeVisible();
  await close.click();

  const drilldownRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/stats/drilldown');
  await report.getByRole('button', { name: /청소시간 초과가 반복됐어요/ }).click();
  const { searchParams } = new URL((await drilldownRequest).url());
  expect(Object.fromEntries(searchParams)).toEqual({ period: 'last_month', metric: 'cleaning_time', property_ids: 'P012' });
  await expect(footer).toBeVisible();
  await expect(page.getByText('실패 1건', { exact: true })).toBeVisible();
  await expectDetailForCleaningFailure(page, 'days_ago_6');
});

test('E2E-007 [TC-UI-DASHBOARD-007] 리스트의 발견된 패턴에서도 문제 발생일의 숙소 상세로 이동한다', async ({ page }) => {
  await stubCleaningReport(page, {
    period: 'this_week',
    insights: [{ ...REPEATED_CLEANING_OVERRUN, periodKey: 'this_week', reportPeriod: '2026-W45' }],
    item: { ...CLEANING_FAILURE, occurred_at: '2026-11-02T13:15:00+09:00' },
  });
  await page.goto('/');
  await page.getByTestId('dashboard-summary').getByRole('button', { name: /^전체 / }).click();
  await expect(page.getByRole('button', { name: '← 대시보드' })).toBeVisible();
  await page.getByText('발견된 패턴 1건').click();
  const drilldownRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/stats/drilldown');
  await page.getByRole('button', { name: /청소시간 초과가 반복됐어요/ }).click();
  expect(Object.fromEntries(new URL((await drilldownRequest).url()).searchParams)).toEqual({
    period: 'this_week', metric: 'cleaning_time', property_ids: 'P012',
  });
  await expect(page.getByText('해야 할 일', { exact: true })).toBeVisible();
  await expectDetailForCleaningFailure(page, 'days_ago_2');
});

async function openNextMonth(page, propertyNames = ['개포 L호'], cleanerName = '데모 청소 담당자') {
  await page.clock.setFixedTime(REPORT_NOW);
  const jobs = [
    { status: 'NOTIFYING_VIP_1', checkout_at: '2026-12-03T11:00:00+09:00' },
    { status: 'ASSIGNED', checkout_at: '2026-12-11T11:00:00+09:00', cleaner_name: cleanerName },
    { status: 'ESCALATED', checkout_at: '2026-12-16T11:00:00+09:00' },
  ].map(job => ({ ...job, property_id: 'P012', property_name: '서버에 저장된 개포 숙소 이름' }));
  await page.route(url => url.pathname === '/api/cleaning/stats' && url.searchParams.get('period') === 'next_month', route =>
    route.fulfill({ json: { items: jobs } })
  );
  await page.goto('/');
  const propertySelect = page.getByTestId('property-multi-select-toggle');
  await propertySelect.click();
  const menu = page.getByTestId('property-multi-select-menu');
  await menu.getByText('ALL', { exact: true }).click();
  for (const name of propertyNames) {
    await menu.getByText(name, { exact: true }).click();
  }
  await expect(propertySelect).toContainText(`${propertyNames.length}개 선택`);
  await page.getByRole('button', { name: '다음달' }).click();
}

test('E2E-008 [TC-UI-DASHBOARD-008] 다음 달 청소 레포트는 배정 목록에서 리스트의 숙소 이름을 우선한다', async ({ page }) => {
  await openNextMonth(page);
  const report = page.getByTestId('selected-property-report');
  await report.getByText('자세히').click();
  await report.getByRole('button', { name: /다음 달 레포트/ }).click();
  const unassigned = report.getByRole('button', { name: /^미배정 3건/ });
  const close = page.getByRole('button', { name: '✕' });
  for (const label of ['배정 요청중 1건', '수동배정 필요 1건']) {
    await unassigned.click();
    await page.getByRole('button', { name: label }).click();
    const row = page.getByRole('button', { name: /^개포 L호, / });
    await expect(row.getByText('개포 L호', { exact: true })).toBeVisible();
    await expect(row).not.toContainText('서버에 저장된 개포 숙소 이름');
    await close.click();
  }
});

test('E2E-009 [TC-UI-DASHBOARD-009] 다음 달 달력에서 입퇴실, 청소 담당자, 미배정 내역을 날짜별로 연다', async ({ page }) => {
  await openNextMonth(page);
  const calendar = page.getByTestId('monthly-calendar');
  await expect(calendar.getByRole('heading')).toHaveText('2026년 12월');
  const cell = day => calendar.getByText(String(day), { exact: true }).locator('..').filter({
    has: page.getByTestId('future-movement-count'),
  });
  const close = page.getByRole('button', { name: '✕' });
  await expect(cell(3).getByTestId('future-checkin-btn')).toBeDisabled();
  await cell(3).getByTestId('future-checkout-btn').click();
  await expect(page.getByText('12월 3일 퇴실 예정 1건')).toBeVisible();
  await expect(page.getByRole('button', { name: '개포 L호', exact: true })).toBeVisible();
  await close.click();

  await cell(4).getByTestId('future-checkin-btn').click();
  await expect(page.getByText('12월 4일 입실 예정 1건')).toBeVisible();
  await expect(page.getByRole('button', { name: '개포 L호', exact: true })).toBeVisible();
  await close.click();

  const assigned = cell(11).getByTestId('future-cleaning-assigned');
  await expect(assigned).toHaveText('청소 배정 완료 1');
  await expect(assigned).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await assigned.click();
  await expect(page.getByRole('button', { name: '개포 L호 데모 청소 담당자' })).toBeVisible();
  await close.click();

  for (const [day, label] of [[3, '배정 요청중'], [16, '수동배정 필요']]) {
    const badge = cell(day).getByTestId('future-cleaning-unassigned');
    await expect(badge).toHaveText('청소 미배정 1');
    await expect(badge).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await badge.click();
    await expect(page.getByRole('button', { name: /배정완료/ })).toHaveCount(0);
    await page.getByRole('button', { name: `${label} 1건` }).click();
    await expect(page.getByRole('button', { name: /^개포 L호, / })).toBeVisible();
    await close.click();
  }

  const noJobBadge = cell(18).getByTestId('future-cleaning-unassigned');
  await expect(noJobBadge).toHaveText('청소 미배정 1');
  await noJobBadge.click();
  for (const label of ['배정 요청중', '수동배정 필요']) {
    await page.getByRole('button', { name: `${label} 0건` }).click();
    await expect(page.getByText('12월 18일 청소 미배정')).toBeVisible();
    await expect(page.getByRole('button', { name: '✕' })).toHaveCount(1);
  }
  await page.getByRole('button', { name: '청소 계획 없음 1건' }).click();
  await expect(page.getByText('12월 18일 청소 계획 없음 1건')).toBeVisible();
  const detailRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/stats' && url.searchParams.get('period') === 'days_ahead_44';
  });
  await page.getByRole('button', { name: '개포 L호 청소 잡 미생성' }).click();
  await expect(page.getByRole('button', { name: '← 목록' })).toBeVisible();
  expect(new URL((await detailRequest).url()).searchParams.get('property_ids')).toBe('P012');
});

test('E2E-010 [TC-UI-DASHBOARD-010] 다음 달 체류·공실을 누르면 그날 상태의 숙소만 리스트에 표시된다', async ({ page }) => {
  const dashboard = page.getByRole('button', { name: '← 대시보드' });
  for (const [testId, expected, filteredOut] of [
    ['future-occupied-btn', '개포 L호', '서래마을 A호'],
    ['future-vacant-btn', '서래마을 A호', '개포 L호'],
  ]) {
    await openNextMonth(page, ['서래마을 A호', '개포 L호']);
    const calendar = page.getByTestId('monthly-calendar');
    const day = calendar.getByText('4', { exact: true }).locator('..').filter({ has: page.getByTestId(testId) });
    await expect(day.getByTestId(testId)).toHaveAttribute('data-value', '1');
    const reportRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/stats');
    await day.getByTestId(testId).click();
    await expect(dashboard).toBeVisible();
    expect(new URL((await reportRequest).url()).searchParams.get('period')).toBe('days_ahead_30');
    await expect(page.getByRole('button', { name: '체류중 1', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '공실 1', exact: true })).toBeVisible();
    await expect(page.getByText(expected, { exact: true })).toBeVisible();
    await expect(page.getByText(filteredOut, { exact: true })).toHaveCount(0);

    const nextDayRequest = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === '/api/stats' && url.searchParams.get('period') === 'days_ahead_31';
    });
    await page.getByRole('button', { name: '내일', exact: true }).click();
    await nextDayRequest;
    await expect(page.getByText(expected, { exact: true })).toBeVisible();
    await expect(page.getByText(filteredOut, { exact: true })).toHaveCount(0);
  }
  await dashboard.click();
  const normalListRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/stats');
  await page.getByTestId('dashboard-summary').getByTestId('count-occupied').click();
  await expect(dashboard).toBeVisible();
  expect(new URL((await normalListRequest).url()).searchParams.get('period')).toBe('this_week');
  await expect(page.getByText('서래마을 A호', { exact: true })).toBeVisible();
  await expect(page.getByText('개포 L호', { exact: true })).toHaveCount(0);
});

test('E2E-011 [TC-UI-DASHBOARD-011] 달력에 이름 없는 배정은 담당자 미정으로 표시되고 숙소 상세를 연다', async ({ page }) => {
  await openNextMonth(page, ['개포 L호'], null);
  await page.getByTestId('future-cleaning-assigned').click();
  await expect(page.getByText('12월 11일 배정완료 1건', { exact: true })).toBeVisible();
  const detailRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/stats' && url.searchParams.get('property_ids') === 'P012';
  });
  await page.getByRole('button', { name: '개포 L호 담당자 미정' }).click();
  await expect(page.getByRole('button', { name: '← 목록' })).toBeVisible();
  await expect(page.getByText('개포 L호', { exact: true })).toBeVisible();
  expect(new URL((await detailRequest).url()).searchParams.get('period')).toBe('days_ahead_37');
});

// ────────────────────────────────────────────────────────────────────────────
// E2E-003  (HA 필요) 도어 토글 → 워처의 센서 변경 처리 확인
// ────────────────────────────────────────────────────────────────────────────
test('E2E-003 [TC-UI-DASHBOARD-003] HA 도어 토글 → /api/monitoring/state에서 동일 도어 처리 확인', async ({ page, baseURL }, testInfo) => {
  test.skip(!LIVE_HA_RUN, 'RUN_LIVE_HA=1, LIVE_WRITE_CONFIRM=yes, real 프로필 필요');
  testInfo.annotations.push({ type: 'verdict', description: 'door-observation' });
  test.setTimeout(60_000);
  assert.ok(HA_BASE_URL && HA_TOKEN, 'PROPOS_HA_BASE_URL과 PROPOS_HA_TOKEN 필요');
  assert.ok(ADMIN_PASSWORD, 'PROPOS_E2E_ADMIN_PASSWORD 필요');

  // 브라우저의 자동 예약 동기화 등 운영 쓰기는 차단한다. 시험이 명시적으로 보내는
  // 관리자 로그인과 워처 설정 요청은 page.request를 사용한다.
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!LOCAL_HOSTS.includes(url.hostname) || (url.pathname.startsWith('/api/') && request.method() !== 'GET')) {
      return route.abort();
    }
    return route.continue();
  });

  const apiOptions = { timeout: 6000, maxRedirects: 0 };
  const login = await page.request.post('/api/auth/login', {
    ...apiOptions,
    headers: { Origin: new URL(baseURL).origin },
    data: { password: ADMIN_PASSWORD },
  });
  expect(login.status(), '운영 관리자 로그인 HTTP 상태').toBe(200);
  expect((await login.json()).role, '운영 관리자 역할').toBe('admin');

  await page.goto('/');
  await expect(page.locator('[data-testid="dashboard-summary"]')).toBeVisible();

  const switchEntityId = 'input_boolean.propos_test_door';
  const doorEntityId = 'binary_sensor.propos_test_door';
  const getWatcherState = async (includeDoor = false) => {
    const query = includeDoor ? `?${new URLSearchParams({ doorEntityId })}` : '';
    const response = await page.request.get(`/api/monitoring/state${query}`, apiOptions);
    expect(response.status(), '운영 워처 상태 조회 HTTP 상태').toBe(200);
    return response.json();
  };
  const setWatcherArea = async (areaName) => {
    const response = await page.request.post('/api/monitoring/config', { ...apiOptions, data: { areaName } });
    expect(response.ok(), `운영 워처 감시 영역 설정 HTTP ${response.status()}`).toBe(true);
    await expect.poll(async () => (await getWatcherState()).config?.areaName,
      { timeout: 6000, message: '운영 워처 감시 영역 확인' }).toBe(areaName);
  };
  const origState = await getWatcherState(true);
  assert.ok(Object.hasOwn(origState, 'doorObservation'), '운영 워처의 도어 처리 관측 API가 필요합니다');
  const originalArea = origState.config?.areaName;
  assert.ok(typeof originalArea === 'string' && originalArea.trim(), '복원할 운영 워처 감시 영역 필요');
  assert.ok(origState.wsConnected, '시험 전 운영 워처 HA WebSocket 연결 확인');

  // HA REST 헬퍼
  const toggle = async (value) => {
    const service = value ? 'turn_on' : 'turn_off';
    const res = await fetch(`${HA_BASE_URL}/api/services/input_boolean/${service}`, {
      method:  'POST',
      headers: { Authorization: `Bearer ${HA_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity_id: switchEntityId }),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    return res.ok;
  };
  const getEntityState = async (entityId) => {
    const res = await fetch(`${HA_BASE_URL}/api/states/${entityId}`, {
      headers: { Authorization: `Bearer ${HA_TOKEN}` },
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    assert.ok(res.ok, `${entityId} 상태 조회 (HTTP ${res.status})`);
    return res.json();
  };

  const originalDoorState = (await getEntityState(switchEntityId)).state;
  assert.ok(['on', 'off'].includes(originalDoorState), `시험 전 도어 상태 확인 (${originalDoorState})`);
  const originalSensor = await getEntityState(doorEntityId);
  expect(originalSensor.state, '시험 전 스위치와 도어 센서 상태 일치').toBe(originalDoorState);
  expect(originalSensor.attributes?.device_class).toBe('door');

  // 워처 설정과 시험 도어는 각각 복원 결과를 다시 읽어 확인한다.
  const restoreFailures = [];
  let doorChanged = false;
  try {
    await setWatcherArea('test room');
    await expect.poll(async () => (await getWatcherState(true)).doorObservation?.ready,
      { timeout: 6000, message: '시험 도어가 워처의 감시 영역에 로드됐는지 확인' }).toBe(true);

    const doorOpen = originalDoorState === 'off';
    const state = doorOpen ? 'on' : 'off';
    doorChanged = true;
    assert.ok(await toggle(doorOpen), 'HA REST 도어 토글 성공');
    let changedSensor;
    await expect.poll(async () => {
      changedSensor = await getEntityState(doorEntityId);
      return changedSensor.state;
    }, { timeout: 6000, message: 'HA 시험 도어 센서 상태 전환' }).toBe(state);
    const lastChanged = changedSensor.last_changed;
    assert.ok(Number.isFinite(Date.parse(lastChanged)) && lastChanged !== originalSensor.last_changed, 'HA의 새 센서 변경 시각 확인');
    await expect.poll(async () => {
      const observed = await getWatcherState(true);
      return { connected: observed.wsConnected, processed: observed.doorObservation?.lastProcessed };
    }, { timeout: 7000, message: '워처가 동일한 HA 도어 상태 변경을 판정에 사용' }).toEqual({
      connected: true,
      processed: { entityId: doorEntityId, state, lastChanged, doorOpen },
    });
  } finally {
    try {
      await setWatcherArea(originalArea);
    } catch {
      restoreFailures.push('운영 워처 감시 영역');
    }
    if (doorChanged) {
      try {
        assert.ok(await toggle(originalDoorState === 'on'), '시험 도어 상태 복원 요청 성공');
        await expect.poll(async () => [
          (await getEntityState(switchEntityId)).state, (await getEntityState(doorEntityId)).state,
        ], { timeout: 6000 }).toEqual([originalDoorState, originalDoorState]);
      } catch {
        restoreFailures.push('HA 시험 도어 상태');
      }
    }
    if (restoreFailures.length) console.error(`[E2E-003] 시험 뒤 복원 실패 — 직접 확인 필요: ${restoreFailures.join(', ')}`);
  }
  // 시험 본문이 통과했을 때만 여기 온다 — 복원 실패도 실패로 보고한다.
  assert.ok(restoreFailures.length === 0, `시험 뒤 원래 상태 복원 실패: ${restoreFailures.join(', ')}`);
});

// node:test 에서 assert를 import해야 한다면 Playwright test에서는 직접 사용 불가.
// 여기서는 간단히 JS assertion으로 대체.
const assert = {
  ok: (val, msg) => { if (!val) throw new Error(msg ?? 'Assertion failed'); },
};
