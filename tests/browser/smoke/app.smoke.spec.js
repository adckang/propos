import { expect, test } from "@playwright/test";
import { getDemoStats, getDemoDrilldown, getDemoMonthlyCalendar } from '../../../src/application/demoReportingService.js';
import { productionCsp } from '../../helpers/cspPolicy.js';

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

test('청소 숙소 설정에서 Gmail·Calendar Watch 상태를 조회하고 해당 구독만 재등록한다', async ({ page, baseURL }) => {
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

test('청소 절차 점검에서 일정과 칸을 조회하고 확인한 요청 전 일정만 발송한다', async ({ page, baseURL }) => {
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

test.describe("PROPOS smoke", () => {
  test("landing and key pages render without runtime errors", async ({ page }) => {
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

  test("CSP: 위 흐름 밖의 화면(로그인·개인정보·약관·목록/상세)도 운영 정책을 지킨다", async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", error => { pageErrors.push(String(error)); });

    await page.goto("/privacy-policy");
    await expect(page.getByRole("heading", { name: "개인정보처리방침" })).toBeVisible();
    await page.goto("/terms-of-service");
    await expect(page.locator("h1").first()).toBeVisible();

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

  test("CSP: 정책은 필요한 곳(같은 사이트·Clarity·구글 폰트)만 열고 그 밖은 막는다 — 비어 있는 정책이 아님", async ({ page }) => {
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
