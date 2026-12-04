import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const localConfig = fileURLToPath(new URL("../../src/config/propos.config.json", import.meta.url));
const exampleConfig = JSON.parse(fs.readFileSync(new URL("../../src/config/propos.config.json.example", import.meta.url), "utf8"));
async function loadExampleConfig() {
  const existsSync = fs.existsSync;
  fs.existsSync = path => path === localConfig ? false : existsSync(path);
  try {
    const { loadPrivateConfig } = await import("../../src/config/privateConfig.js");
    return loadPrivateConfig();
  } finally {
    fs.existsSync = existsSync;
  }
}

const ORIGINAL_ENV = {
  PROPOS_HA_BASE_URL: process.env.PROPOS_HA_BASE_URL,
  PROPOS_HA_WS_URL: process.env.PROPOS_HA_WS_URL,
  PROPOS_HA_TOKEN: process.env.PROPOS_HA_TOKEN,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value == null) {
      delete process.env[key];
      continue;
    }
    process.env[key] = value;
  }
}

afterEach(() => {
  restoreEnv();
});

describe("privateConfig", () => {
  test("환경변수가 있으면 HA 설정을 우선 오버라이드한다", async () => {
    process.env.PROPOS_HA_BASE_URL = "https://ha.example.com";
    process.env.PROPOS_HA_WS_URL = "wss://ha.example.com/api/websocket";
    process.env.PROPOS_HA_TOKEN = "token-from-env";

    const config = await loadExampleConfig();

    assert.equal(config.ha.baseUrl, "https://ha.example.com");
    assert.equal(config.ha.wsUrl, "wss://ha.example.com/api/websocket");
    assert.equal(config.ha.token, "token-from-env");
  });

  test("환경변수가 비어 있으면 파일 설정을 유지한다", async () => {
    process.env.PROPOS_HA_BASE_URL = "   ";
    delete process.env.PROPOS_HA_WS_URL;
    delete process.env.PROPOS_HA_TOKEN;

    const config = await loadExampleConfig();

    assert.deepEqual(config.ha, exampleConfig.ha);
  });
});
