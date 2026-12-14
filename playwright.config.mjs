import { defineConfig } from "@playwright/test";

// 평소 띄워 두는 미리보기 서버(4173, 기본은 운영 연결)를 재사용하지 않도록 전용 포트·데모 서버를 쓴다 —
// 포트가 이미 쓰이고 있으면 시험이 시작되지 않는다(옛 빌드나 엉뚱한 서버로 시험하는 것보다 안전). E2E 설정과 같은 규칙.
const baseURL = "http://127.0.0.1:4174";

export default defineConfig({
  testDir: "./tests/browser/smoke",
  timeout: 30000,
  fullyParallel: false,
  reporter: "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4174",
    url: baseURL,
    env: { PROPOS_DATA_PROFILE: "demo" },
    reuseExistingServer: false,
    timeout: 120000,
  },
});
