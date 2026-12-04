import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { processEvent } from "../../src/application/eventService.js";

// 공통 mock 빌더
function makeDb({ returnId = "aaaa-1111" } = {}) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql: sql.trim().slice(0, 30), params });
      if (sql.includes("INSERT")) return { rows: [{ id: returnId }] };
      return { rows: [] };
    },
  };
}

describe("processEvent — KV 실패 격리", () => {
  test("KV set 실패해도 이벤트는 complete로 종결", async () => {
    const db = makeDb();
    const cacheCalls = [], notices = [];
    const kv = {
      set: async (...args) => { cacheCalls.push(args); throw new Error("KV unavailable"); },
    };
    const event = {
      id: "44444444-4444-4444-4444-444444444444",
      property_id: "paju201",
      type: "check_in_detected",
      device_time: "2026-08-04T10:00:00Z",
    };

    const result = await processEvent(event, {
      db,
      kv,
      notify: async (...args) => { notices.push(args); return { sent: false }; },
    });

    assert.deepEqual(result, { status: "inserted", id: "aaaa-1111" });
    assert.equal(cacheCalls.length, 1);
    const [[key, state, ttl]] = cacheCalls;
    assert.equal(key, "state:paju201");
    assert.deepEqual(JSON.parse(state), { mainStatus: "OCCUPIED", subStatus: "GOOD_CONDITION" });
    assert.deepEqual(ttl, { ex: 300 });
    assert.deepEqual(notices, [["aaaa-1111", "paju201", "check_in_detected"]]);
    assert.deepEqual(db.calls.filter(call => call.sql.startsWith("UPDATE events")).map(call => call.params), [
      ["complete", null, "aaaa-1111"],
    ]);
  });
});

describe("processEvent — UNIMPLEMENTED 이벤트", () => {
  test("저장 후 status='complete' 업데이트, skipped 반환", async () => {
    const db = makeDb();
    const cacheCalls = [], notices = [];
    const event = {
      id: "11111111-1111-1111-1111-111111111111",
      property_id: "paju201",
      type: "maintenance_required",
      device_time: "2026-08-04T10:00:00Z",
    };

    const result = await processEvent(event, {
      db,
      kv: { set: async (...args) => cacheCalls.push(args), del: async (...args) => cacheCalls.push(args) },
      notify: async (...args) => { notices.push(args); return { sent: false }; },
    });

    assert.equal(result.status, "skipped");
    assert.equal(result.id, "aaaa-1111");

    assert.deepEqual(db.calls.filter(call => call.sql.startsWith("UPDATE events")).map(call => call.params), [
      ["complete", null, "aaaa-1111"],
    ]);
    assert.deepEqual(cacheCalls, []);
    assert.deepEqual(notices, []);
  });

  test("SOFT 이벤트는 KV 업데이트 없이 inserted 반환", async () => {
    const db = makeDb();
    const cacheCalls = [], notices = [];
    const kv = { set: async (...args) => cacheCalls.push(args), del: async (...args) => cacheCalls.push(args) };

    const event = {
      id: "22222222-2222-2222-2222-222222222222",
      property_id: "paju201",
      type: "checkout_confirmation_needed",
      device_time: "2026-08-04T10:00:00Z",
    };

    const result = await processEvent(event, {
      db,
      kv,
      notify: async (...args) => { notices.push(args); return { sent: false }; },
    });

    assert.deepEqual(result, { status: "inserted", id: "aaaa-1111" });
    const inserts = db.calls.filter(call => call.sql.startsWith("INSERT INTO events"));
    assert.equal(inserts.length, 1);
    assert.deepEqual(inserts[0].params.slice(1, 4), ["paju201", "checkout_confirmation_needed", true]);
    assert.deepEqual(cacheCalls, []);
    assert.deepEqual(notices, [["aaaa-1111", "paju201", "checkout_confirmation_needed"]]);
    assert.deepEqual(db.calls.filter(call => call.sql.startsWith("UPDATE events")).map(call => call.params), [
      ["complete", null, "aaaa-1111"],
    ]);
  });

  test("duplicate 이벤트 → status/kv/notify 미호출", async () => {
    const db = {
      calls: [],
      query: async (sql) => {
        db.calls.push(sql.trim().slice(0, 30));
        if (sql.includes("INSERT")) return { rows: [] }; // ON CONFLICT → 빈 결과
        return { rows: [] };
      },
    };
    const cacheCalls = [], notices = [];
    const event = {
      id: "33333333-3333-3333-3333-333333333333",
      property_id: "paju201",
      type: "check_in_detected",
      device_time: "2026-08-04T10:00:00Z",
    };

    const result = await processEvent(event, {
      db,
      kv: { set: async (...args) => cacheCalls.push(args), del: async (...args) => cacheCalls.push(args) },
      notify: async (...args) => { notices.push(args); return { sent: false }; },
    });

    assert.deepEqual(result, { status: "duplicate", id: null });
    assert.deepEqual(cacheCalls, []);
    assert.deepEqual(notices, []);
    assert.equal(db.calls.length, 1);
    assert.match(db.calls[0], /^INSERT INTO events/);
  });
});
