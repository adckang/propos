import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parse } from "@babel/parser";
import { attendeeEmailsForCleaner, matchCleanerAttendee, calendarCleaningTimes } from "../../src/domain/calendarAssignmentDomain.js";
import { toKstDateKey } from "../../server/cleaning/_dispatch.js";
import { toMonitoringReservation } from "../../src/domain/monitoringReservationDomain.js";
import { internalErrorMessage } from "../../server/observability/httpBoundary.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// 비공개 함수도 실제 구현을 실행한다. DB·Google·화면 효과만 메모리 가짜로 주입한다.
// 소스 문자열 존재 검사나 별도로 복제한 알고리즘으로 성공을 판정하지 않는다.
function loadFunction(relativePath, name, dependencies) {
  const text = readFileSync(path.join(ROOT, relativePath), "utf8");
  const ast = parse(text, { sourceType: "module", plugins: ["jsx"] });
  let found;
  function visit(node) {
    if (!node || typeof node !== "object" || found) return;
    if (node.type === "FunctionDeclaration" && node.id?.name === name) found = node;
    if (node.type === "VariableDeclarator" && node.id?.name === name && node.init?.callee?.name === "useCallback") {
      found = node.init.arguments[0];
    }
    if (found) return;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  }
  visit(ast);
  assert.ok(found, `${name} 함수를 찾지 못함`);
  return new Function(...Object.keys(dependencies), `return (${text.slice(found.start, found.end)});`)(...Object.values(dependencies));
}

describe("실제 복구 함수 — Google 이벤트와 DB 담당자 연결", () => {
  async function runRepair(cleaners) {
    const writes = [];
    const deps = {
      db: { query: async (sql, params) => {
        if (sql.includes("FROM property_cleaning_config")) return { rows: [{ property_id: "fixture-property", google_calendar_id: "fixture-calendar" }] };
        if (sql.includes("FROM cleaning_jobs")) return { rows: [{ id: "fixture-job", checkout_at: new Date("2026-10-30T02:00:00Z") }] };
        if (sql.includes("FROM cleaners")) return { rows: cleaners };
        if (sql.includes("UPDATE cleaning_jobs")) { writes.push(params); return { rowCount: 1 }; }
        throw new Error("예상하지 못한 DB 호출");
      } },
      getGoogleToken: async () => "fixture-token", kv: {}, CALENDAR_API: "https://example.invalid",
      fetch: async () => ({ ok: true, json: async () => ({ items: [{
        id: "fixture-event", start: { dateTime: "2026-10-30T11:00:00+09:00" },
        end: { dateTime: "2026-10-30T14:00:00+09:00" },
        summary: "검증숙소 청소일정 (검증담당자)",
        organizer: { email: "host@example.invalid" },
        attendees: [{ email: "host@example.invalid" }, { email: "cleaner@example.invalid" }],
      }] }) }),
      attendeeEmailsForCleaner, matchCleanerAttendee, calendarCleaningTimes, toKstDateKey,
    };
    deps.listCalendarEvents = loadFunction("api/cleaning/[...slug].js", "listCalendarEvents", deps);
    const repair = loadFunction("api/cleaning/[...slug].js", "repairCalendarAssignments", deps);
    return { result: await repair("fixture-property"), writes };
  }

  test("주최자 다음에 있는 등록 담당자를 실제 UPDATE 인자로 전달한다", async () => {
    const { result, writes } = await runRepair([{ id: "fixture-cleaner", name: "검증담당자", email: "cleaner@example.invalid" }]);
    assert.deepEqual(result, { scanned: 1, repaired: 1 });
    assert.deepEqual(writes, [["fixture-cleaner", "fixture-event", "fixture-job", "2026-10-30T02:00:00.000Z", "2026-10-30T05:00:00.000Z"]]);
  });

  test("실제 누락 사례: 제목의 이름이 같아도 등록 이메일이 다르면 복구되지 않는다", async () => {
    const { result, writes } = await runRepair([{ id: "fixture-cleaner", name: "검증담당자", email: "other@example.invalid" }]);
    assert.deepEqual(result, { scanned: 1, repaired: 0 });
    assert.deepEqual(writes, []);
  });

  test("담당자 복구 오류를 HTTP 200 응답 안에서도 잃지 않는다 — 화면에는 고정 문장 + 요청 번호, 원인은 서버 로그에(RF-62)", async () => {
    let status, body;
    const calls = [], logged = [];
    const handler = loadFunction("api/cleaning/[...slug].js", "handleIcalSync", {
      readBody: async () => ({ property_id: "fixture-property" }),
      isAdminScope: () => true, canAccessProperty: () => true,
      db: { query: async () => ({ rows: [{ ical_url: "https://example.invalid/calendar.ics" }] }) },
      syncAllPropertiesIcal: async (_db, { filterPropertyId }) => { calls.push(["sync", filterPropertyId]); return { failed: [] }; }, kv: {},
      repairCalendarAssignments: async (propertyId) => {
        calls.push(["repair", propertyId]);
        throw new Error("fixture OAuth failure");
      },
      sendJson: (_res, code, value) => { status = code; body = value; },
      logHandledError: (_res, error, options) => { logged.push([error.message, options]); return "req_0123456789ab"; },
      internalErrorMessage,
    });
    await handler({ method: "POST" }, {}, {});
    assert.deepEqual(calls, [["sync", "fixture-property"], ["repair", "fixture-property"]]);
    assert.equal(status, 200);
    assert.deepEqual(body, {
      ok: true, property_id: "fixture-property", created: 0,
      assignmentRepair: { scanned: 0, repaired: 0, error: "서버에서 처리하지 못했어요 (요청 번호 req_0123456789ab)", requestId: "req_0123456789ab" },
    });
    assert.deepEqual(logged, [["fixture OAuth failure", {
      operation: "cleaning.ical-sync.assignment-repair", fields: { propertyId: "fixture-property" },
    }]]);
  });
});

describe("동기화 화면 — HTTP 성공과 담당자 복구 성공 구분", () => {
  const failedRepair = { ok: true, created: 0, assignmentRepair: { scanned: 0, repaired: 0, error: "fixture OAuth failure" } };
  const successfulRepair = { ok: true, created: 0, assignmentRepair: { scanned: 3, repaired: 2 } };

  async function runSettingsSync(result) {
    const toasts = [], syncing = [];
    let refreshes = 0;
    const sync = loadFunction("src/components/v2/CleaningManager.jsx", "handleServerSync", {
      setSyncing: value => syncing.push(value),
      apiFetch: async () => result, propertyId: "fixture-property",
      onDataChanged: async () => { refreshes++; },
      Toast: { show: (...args) => toasts.push(args) },
    });
    await sync();
    return { toasts, syncing, refreshes };
  }

  async function runDashboardSync(result) {
    const statuses = [], toasts = [], liveUpdates = [], monitoringConfigs = [];
    const successTimestamps = [];
    let refreshes = 0;
    const sync = loadFunction("src/components/v2/RoomStateApp.jsx", "runSync", {
      USE_DEMO_DATA: false,
      setSyncStatus: value => statuses.push(value),
      fetch: async () => ({ ok: true, json: async () => result }),
      canonicalPropertyId: cfg => cfg.id,
      errorMessageOf: async () => "unexpected HTTP failure",
      refreshDbProperties: async () => { refreshes++; return [{ property_id: "fixture-property", data_origin: "REAL" }]; },
      cloudRowToLiveProperty: row => ({ id: row.property_id, reservation: null }),
      setLiveProperty: value => liveUpdates.push(value),
      setLastSynced: value => successTimestamps.push(value),
      postMonitoringConfig: (value, watcherId) => monitoringConfigs.push([value, watcherId]),
      toMonitoringReservation, // 순수 도메인 함수는 실제 구현(RF-27 — 서버 정기 작업과 같은 예약 모양)
      Toast: { show: (...args) => toasts.push(args) },
    });
    await sync({
      id: "fixture-property", name: "검증숙소", district: "검증지역", watcherId: "fixture-watcher", icalConfigured: true,
    });
    return { statuses, toasts, refreshes, liveUpdates, successTimestamps, monitoringConfigs };
  }

  test("설정 화면: 복구 오류는 완료 대신 기존 실패 알림으로 전달한다", async () => {
    const state = await runSettingsSync(failedRepair);
    assert.equal(state.toasts.length, 1);
    assert.equal(state.toasts[0][1], "e");
    assert.match(state.toasts[0][0], /fixture OAuth failure/);
    assert.equal(state.refreshes, 1, "이미 반영된 예약은 갱신해야 한다");
    assert.deepEqual(state.syncing, [true, false]);
  });

  const failedImport = { ok: true, created: 0, assignmentRepair: { scanned: 0, repaired: 0 },
    importError: "예약을 가져오지 못했어요 (요청 번호 req_0123456789ab)", requestId: "req_0123456789ab" };

  test("설정 화면: 예약을 가져오지 못했으면 '완료 — 신규 0건'이 아니라 실패로 알린다", async () => {
    const state = await runSettingsSync(failedImport);
    assert.deepEqual(state.toasts, [["서버 동기화 실패: 예약을 가져오지 못했어요 (요청 번호 req_0123456789ab)", "e"]]);
    assert.deepEqual(state.syncing, [true, false]);
  });

  test("대시보드: 예약을 가져오지 못했으면 DB의 최신 값은 보여 주되 동기화 성공으로 기록하지 않는다", async () => {
    const state = await runDashboardSync(failedImport);
    assert.deepEqual(state.statuses, ["syncing", "error"]);
    assert.deepEqual(state.toasts, [["캘린더 동기화 실패: 예약을 가져오지 못했어요 (요청 번호 req_0123456789ab)", "e"]]);
    assert.equal(state.refreshes, 1);
    assert.deepEqual(state.successTimestamps, []);
  });

  test("설정 화면: 정상 동기화는 기존 완료 동작을 유지한다", async () => {
    const state = await runSettingsSync(successfulRepair);
    assert.equal(state.toasts[0][1], "s");
    assert.equal(state.refreshes, 1);
    assert.deepEqual(state.syncing, [true, false]);
  });

  test("대시보드: 복구 오류 시 최신 예약은 유지하되 동기화 성공으로 기록하지 않는다", async () => {
    const state = await runDashboardSync(failedRepair);
    assert.deepEqual(state.statuses, ["syncing", "error"]);
    assert.equal(state.toasts[0][1], "e");
    assert.match(state.toasts[0][0], /fixture OAuth failure/);
    assert.equal(state.refreshes, 1);
    assert.deepEqual(state.liveUpdates, [{ id: "fixture-property", reservation: null }]);
    assert.deepEqual(state.successTimestamps, []);
    assert.deepEqual(state.monitoringConfigs, [
      [{ areaName: "검증숙소", district: "검증지역", reservation: null }, "fixture-watcher"],
    ]);
  });

  test("대시보드: 정상 동기화는 성공 상태와 마지막 동기화 시각을 갱신한다", async t => {
    const now = new Date("2026-10-31T02:00:00.000Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    const state = await runDashboardSync(successfulRepair);
    assert.deepEqual(state.statuses, ["syncing", "ok"]);
    assert.deepEqual(state.toasts, []);
    assert.deepEqual(state.successTimestamps, [now]);
  });
});
