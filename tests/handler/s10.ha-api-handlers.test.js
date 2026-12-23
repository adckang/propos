import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { internalErrorBody, takeRequestId } from '../helpers/errorEnvelope.js';

const HA_FIXTURE = "http://ha.fixture.invalid";
const HA_TOKEN_FIXTURE = "token-from-handler-fixture";
const fixtureEnv = { PROPOS_HA_BASE_URL: HA_FIXTURE, PROPOS_HA_TOKEN: HA_TOKEN_FIXTURE };
const priorEnv = Object.fromEntries(Object.keys(fixtureEnv).map(key => [key, process.env[key]]));
const localConfig = fileURLToPath(new URL("../../src/config/propos.config.json", import.meta.url));
const existsSync = fs.existsSync;
Object.assign(process.env, fixtureEnv);
fs.existsSync = path => path === localConfig ? false : existsSync(path);
const {
  handleNodeHaRequest,
  handleVercelService,
  handleVercelState,
  handleVercelStates,
} = await import("../../server/haApiHandlers.js").finally(() => {
  fs.existsSync = existsSync;
  for (const [key, value] of Object.entries(priorEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function createJsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
    async text() {
      return JSON.stringify(payload);
    },
  };
}

function createNodeRequest({ method = "GET", url = "/", body } = {}) {
  const chunks = body == null ? [] : [Buffer.from(JSON.stringify(body))];
  const stream = Readable.from(chunks);
  stream.method = method;
  stream.url = url;
  return stream;
}

function createNodeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(key, value) {
      this.headers[key] = value;
    },
    end(payload) {
      this.body = payload;
    },
  };
}

function parseBody(res) {
  return JSON.parse(res.body || "{}");
}

function createVercelResponse() {
  return createNodeResponse();
}

let originalFetch;

beforeEach(() => {
  originalFetch = global.fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe("haApiHandlers", () => {
  test("handleNodeHaRequest: POST /api/ha/service 를 HA 서비스 호출로 프록시한다", async () => {
    const calls = [];
    global.fetch = async (url, options = {}) => {
      calls.push({ url, options });
      return createJsonResponse(200, { ok: true });
    };

    const req = createNodeRequest({
      method: "POST",
      url: "/api/ha/service",
      body: {
        domain: "light",
        service: "turn_on",
        data: { entity_id: "light.room_main" },
      },
    });
    const res = createNodeResponse();

    await handleNodeHaRequest(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(parseBody(res), { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${HA_FIXTURE}/api/services/light/turn_on`);
    assert.equal(calls[0].options.headers.Authorization, `Bearer ${HA_TOKEN_FIXTURE}`);
    assert.equal(calls[0].options.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].options.body), { entity_id: "light.room_main" });
  });

  test("handleNodeHaRequest: GET /api/ha/state 가 단일 엔티티 상태를 반환한다", async () => {
    global.fetch = async () => createJsonResponse(200, { entity_id: "lock.front_door_p_042", state: "locked" });

    const req = createNodeRequest({
      method: "GET",
      url: "/api/ha/state?entityId=lock.front_door_p_042",
    });
    const res = createNodeResponse();

    await handleNodeHaRequest(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(parseBody(res), {
      state: { entity_id: "lock.front_door_p_042", state: "locked" },
    });
  });

  test("handleNodeHaRequest: POST /api/ha/states 가 복수 엔티티 상태를 반환한다", async () => {
    global.fetch = async url => {
      const entityId = String(url).split("/api/states/")[1];
      return createJsonResponse(200, { entity_id: entityId, state: entityId.includes("p_042") ? "locked" : "off" });
    };

    const req = createNodeRequest({
      method: "POST",
      url: "/api/ha/states",
      body: {
        entityIds: ["lock.front_door_p_042", "switch.tv_smart_plug_socket_1"],
      },
    });
    const res = createNodeResponse();

    await handleNodeHaRequest(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(parseBody(res), {
      states: {
        "lock.front_door_p_042": { entity_id: "lock.front_door_p_042", state: "locked" },
        "switch.tv_smart_plug_socket_1": { entity_id: "switch.tv_smart_plug_socket_1", state: "off" },
      },
    });
  });

  test("handleNodeHaRequest: 알 수 없는 경로는 404를 반환한다", async () => {
    let calls = 0;
    global.fetch = async () => {
      calls++;
      throw new Error("should not be called");
    };

    const req = createNodeRequest({ method: "GET", url: "/api/ha/unknown" });
    const res = createNodeResponse();

    await handleNodeHaRequest(req, res);

    assert.equal(res.statusCode, 404);
    assert.deepEqual(parseBody(res), { error: "Not found" });
    assert.equal(calls, 0);
  });

  test("handleVercelService: 예외가 발생하면 500을 반환한다", async () => {
    global.fetch = async () => {
      throw new Error("network down");
    };

    const req = {
      body: {
        domain: "switch",
        service: "turn_off",
        data: { entity_id: "switch.tv_smart_plug_socket_1" },
      },
    };
    const res = createVercelResponse();

    const logged = [];
    const originalError = console.error;
    console.error = line => logged.push(String(line));
    try {
      await handleVercelService(req, res);
    } finally {
      console.error = originalError;
    }

    assert.equal(res.statusCode, 500);
    // 500 응답에는 고정 문장 + 요청 번호만 — 원인(network down)은 서버 로그 한 줄에만 남는다
    assert.deepEqual(takeRequestId(parseBody(res)), internalErrorBody());
    assert.equal(logged.length, 1);
    assert.match(logged[0], /network down/);
    assert.match(logged[0], /"service":"ha"/);
  });

  test("HA가 실패로 답하면 502, HA에 닿지 못하면 503 — 예상 못 한 오류(500)와 가른다(RF-62와 같은 규칙)", async () => {
    // 2026-12-21~23 운영: 집의 HA 터널이 끊겨 Cloudflare가 530을 줬는데 ha.template 500 으로 49건 남았다 — 밤 결산의 500은
    // "예상 못 한 오류 → 개발 쪽에" 로 읽힌다(운영자 조치 안내). 바깥(HA)에 닿지 못한 것은 워처와 같이 502·503으로 알린다
    const logged = [];
    const originalError = console.error;
    console.error = line => logged.push(String(line));
    try {
      global.fetch = async () => ({ ok: false, status: 530, async text() { return "<!doctype html><title>Cloudflare tunnel error</title>"; } });
      const answered = createVercelResponse();
      await handleNodeHaRequest(createNodeRequest({ method: "POST", url: "/api/ha/template", body: { template: "{{ 1 }}" } }), answered);
      assert.equal(answered.statusCode, 502);
      assert.deepEqual(takeRequestId(parseBody(answered)), internalErrorBody("UPSTREAM_BAD_RESPONSE"));
      assert.match(logged.at(-1), /HA template 530/, "원인은 로그에만");
      assert.doesNotMatch(parseBody(answered).error, /530|Cloudflare/, "응답에는 고정 문장만");

      global.fetch = async () => { throw new TypeError("fetch failed"); };
      const unreachable = createVercelResponse();
      await handleVercelService({ body: { domain: "switch", service: "turn_off", data: { entity_id: "switch.tv_smart_plug_socket_1" } } }, unreachable);
      assert.equal(unreachable.statusCode, 503);
      assert.deepEqual(takeRequestId(parseBody(unreachable)), internalErrorBody("DEPENDENCY_UNAVAILABLE"));

      global.fetch = async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };
      const timedOut = createVercelResponse();
      await handleVercelService({ body: { domain: "switch", service: "turn_off", data: { entity_id: "switch.tv_smart_plug_socket_1" } } }, timedOut);
      assert.equal(timedOut.statusCode, 503);
    } finally {
      console.error = originalError;
    }
  });

  test("handleVercelState / handleVercelStates 가 쿼리와 바디를 각각 처리한다", async () => {
    global.fetch = async url => {
      const entityId = String(url).split("/api/states/")[1];
      return createJsonResponse(200, { entity_id: entityId, state: "ok" });
    };

    const stateReq = { query: { entityId: "sensor.temperature_humidity_sensor_temperature" } };
    const stateRes = createVercelResponse();
    await handleVercelState(stateReq, stateRes);

    const statesReq = {
      body: { entityIds: ["sensor.temperature_humidity_sensor_temperature"] },
    };
    const statesRes = createVercelResponse();
    await handleVercelStates(statesReq, statesRes);

    assert.deepEqual(parseBody(stateRes), {
      state: {
        entity_id: "sensor.temperature_humidity_sensor_temperature",
        state: "ok",
      },
    });
    assert.deepEqual(parseBody(statesRes), {
      states: {
        "sensor.temperature_humidity_sensor_temperature": {
          entity_id: "sensor.temperature_humidity_sensor_temperature",
          state: "ok",
        },
      },
    });
  });

  test("handleVercelStates: entityIds 가 없거나 null 이면 빈 결과, 목록이 아니면 400 VALIDATION_FAILED", async () => {
    global.fetch = async () => assert.fail("빈 목록·잘못된 입력은 HA 에 묻지 않는다");
    for (const body of [{}, { entityIds: null }]) {
      const res = createVercelResponse();
      await handleVercelStates({ body }, res);
      assert.equal(res.statusCode, 200, JSON.stringify(body));
      assert.deepEqual(parseBody(res), { states: {} });
    }
    const bad = createVercelResponse();
    await handleVercelStates({ body: { entityIds: "sensor.x" } }, bad);
    assert.equal(bad.statusCode, 400);
    assert.deepEqual(takeRequestId(parseBody(bad)), { error: "entityIds must be an array", code: "VALIDATION_FAILED" });
  });
});
