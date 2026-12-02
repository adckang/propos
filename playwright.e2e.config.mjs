/**
 * playwright.e2e.config.mjs — E2E 테스트 설정
 *
 * 전용 개발 서버(port 5174)를 띄워 시험한다. 실행:  npm run test:e2e
 *
 * 화면 시험은 데모 데이터(PROPOS_DATA_PROFILE=demo)로만 돈다.
 * 개발 서버의 기본 프로필(hybrid)은 /api 를 운영(www.proposonline.com)으로 넘기므로, 그대로 쓰면
 * 대시보드가 열릴 때마다 운영 iCal 동기화(POST /api/cleaning/ical-sync) 같은 요청이 나간다.
 *
 * E2E-003은 RUN_LIVE_HA=1, LIVE_WRITE_CONFIRM=yes, PROPOS_DATA_PROFILE=real로 선택한다.
 * HA 연결값과 관리자 인증도 필요하다. 이때만 서버가 운영에 연결되고 데모 화면 시험은 건너뛴다.
 */

import { defineConfig } from '@playwright/test';

const LIVE_HA_RUN = process.env.RUN_LIVE_HA === '1' && process.env.LIVE_WRITE_CONFIRM === 'yes' &&
  process.env.PROPOS_DATA_PROFILE === 'real';
// 평소 띄워 두는 개발 서버(5173, 운영 연결)를 재사용하지 않도록 전용 포트를 쓰고 재사용하지 않는다 —
// 포트가 이미 쓰이고 있으면 시험이 시작되지 않는다(엉뚱한 서버로 시험하는 것보다 안전).
const PORT = 5174;
const HOST = LIVE_HA_RUN ? 'localhost' : '127.0.0.1';
const baseURL = `http://${HOST}:${PORT}`;

export default defineConfig({
  testDir:        './tests/browser/e2e',
  // node:test 파일(운영 연결 시험 등)이 이 폴더에 들어와도 Playwright가 불러오지 않도록 spec 파일만 받는다.
  // 운영 연결 시험은 tests/live 에 있다(TCR-01·03).
  testMatch:      '**/*.spec.js',
  timeout:        20000,
  retries:        0,
  workers:        1,           // E2E-003이 실제 워처 설정을 바꾸므로 병렬 실행 금지
  use: {
    baseURL,
    headless:     true,
    screenshot:   'only-on-failure',
    video:        'off',
  },
  webServer: {
    command:              `npm run dev -- --host ${HOST} --port ${PORT}`,
    url:                  baseURL,
    env:                  { PROPOS_DATA_PROFILE: LIVE_HA_RUN ? 'real' : 'demo' },
    reuseExistingServer:  false,
    timeout:              30000,
  },
});
