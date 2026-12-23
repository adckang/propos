/**
 * 청소 자동화 — dispatch 로직 유닛 테스트
 * node:test 내장 러너 사용 (npm test)
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { actualCleaningModule, installDeliveryIO } from '../helpers/cleaningDeliveryFixture.js';
import { cleaningDeclineFixture } from '../helpers/cleaningDeclineFixture.js';
import { createSessionToken } from '../../server/auth/operatorAuth.js';

// ── 테스트 대상 함수 직접 import ────────────────────────────
// BASE_URL은 환경변수 없으면 'https://www.proposonline.com'
import {
  buildSmsVip,
  buildSmsBulk,
  buildSmsRemind,
  buildSmsComplete,
  calcCleaningTimes,
  createNotif,
} from "../../server/cleaning/_dispatch.js";

// ============================================================
// calcCleaningTimes
// ============================================================
describe("calcCleaningTimes — KST 기준 계산", () => {
  test("checkOutHour=11, duration=2.5 → UTC 변환 정확", () => {
    const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes(
      "2026-09-10",
      11,
      2.5
    );
    // KST 11:00 = UTC 02:00
    assert.equal(cleaning_start_at.toISOString(), "2026-09-10T02:00:00.000Z");
    // UTC 02:00 + 2.5h = UTC 04:30
    assert.equal(cleaning_end_at.toISOString(), "2026-09-10T04:30:00.000Z");
  });

  test("checkOutHour=10, duration=3 → UTC 01:00 ~ 04:00", () => {
    const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes(
      "2026-12-01",
      10,
      3
    );
    assert.equal(cleaning_start_at.toISOString(), "2026-12-01T01:00:00.000Z");
    assert.equal(cleaning_end_at.toISOString(), "2026-12-01T04:00:00.000Z");
  });

  test("자정 경계: checkOutHour=0 → 전날 UTC 15:00", () => {
    const { cleaning_start_at } = calcCleaningTimes("2026-09-10", 0, 1);
    assert.equal(cleaning_start_at.toISOString(), "2026-09-09T15:00:00.000Z");
  });

  test("duration이 분수여도 ms 정확히 계산됨", () => {
    const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes(
      "2026-09-10",
      11,
      1.5
    );
    const diffMs = cleaning_end_at.getTime() - cleaning_start_at.getTime();
    assert.equal(diffMs, 1.5 * 3_600_000);
    assert.equal(cleaning_start_at.toISOString(), "2026-09-10T02:00:00.000Z");
    assert.equal(cleaning_end_at.toISOString(), "2026-09-10T03:30:00.000Z");
  });
});

// ============================================================
// SMS 메시지 빌더
// ============================================================
describe("buildSmsVip", () => {
  const job = {
    property_id: "P-001",
    cleaning_start_at: new Date("2026-09-10T02:00:00Z"), // KST 11:00
  };

  test("[PROPOS] 헤더 포함", () => {
    const msg = buildSmsVip(job, "강남 숙소", "ABC123");
    assert.equal(msg.split("\n")[0], "[PROPOS] 청소 요청 드립니다");
  });

  test("숙소명 포함", () => {
    const msg = buildSmsVip(job, "강남 숙소", "ABC123");
    assert.equal(msg.split("\n")[1], "📍 강남 숙소");
  });

  test("KST 시각 포함 (11:00)", () => {
    const msg = buildSmsVip(job, "강남 숙소", "ABC123");
    assert.equal(msg.split("\n")[2], "🕐 2026-09-10 11:00");
  });

  test("수락 링크에 property_id 포함", () => {
    const msg = buildSmsVip(job, "강남 숙소", "ABC123");
    const match = msg.split("\n")[3].match(/^수락\(예약\): (.+)$/);
    assert.ok(match);
    assert.equal(new URL(match[1]).pathname, "/c/P-001");
  });

  test("거절 링크에 토큰 포함", () => {
    const msg = buildSmsVip(job, "강남 숙소", "ABC123");
    const match = msg.split("\n")[4].match(/^거절: (.+)$/);
    assert.ok(match);
    assert.equal(new URL(match[1]).pathname, "/d/ABC123");
  });

  test("1시간 응답 안내 문구 포함", () => {
    const msg = buildSmsVip(job, "강남 숙소", "ABC123");
    assert.equal(msg.split("\n").at(-1), "1시간 내 응답 부탁드립니다");
  });
});

describe("buildSmsBulk", () => {
  const job = {
    property_id: "P-002",
    cleaning_start_at: new Date("2026-09-10T02:00:00Z"),
  };

  test("선착순 예약 문구 포함", () => {
    const msg = buildSmsBulk(job, "서초 숙소", "XYZ789");
    const match = msg.split("\n")[3].match(/^선착순 예약: (.+)$/);
    assert.ok(match);
    assert.equal(new URL(match[1]).pathname, "/c/P-002");
  });

  test("수락 링크 + 거절 링크 모두 포함", () => {
    const msg = buildSmsBulk(job, "서초 숙소", "XYZ789");
    const links = msg.split("\n").slice(3).map(line => new URL(line.split(": ")[1]).pathname);
    assert.deepEqual(links, ["/c/P-002", "/d/XYZ789"]);
  });

  test("VIP 메시지와 달리 '1시간 내 응답' 없음", () => {
    const msg = buildSmsBulk(job, "서초 숙소", "XYZ789");
    assert.equal(msg.split("\n")[0], "[PROPOS] 청소 아르바이트 안내");
    assert.ok(!msg.includes("1시간 내 응답"));
  });
});

describe("buildSmsRemind", () => {
  const job = {
    property_id: "P-003",
    cleaning_start_at: new Date("2026-09-10T02:00:00Z"),
  };

  test("재안내 문구 포함", () => {
    const msg = buildSmsRemind(job, "마포 숙소", "RMD001");
    assert.equal(msg.split("\n")[0], "[PROPOS] 재안내 드립니다");
  });

  test("날짜 포함", () => {
    const msg = buildSmsRemind(job, "마포 숙소", "RMD001");
    assert.equal(msg.split("\n")[1], "마포 숙소 2026-09-10 청소 아직 미확정입니다");
  });

  test("날짜는 한국 날짜 — 한국 시각 9/10 오전 8시 30분 청소는 9/10 (RF-49)", () => {
    const msg = buildSmsRemind({ ...job, cleaning_start_at: new Date("2026-09-09T23:30:00Z") }, "마포 숙소", "RMD001");
    assert.equal(msg.split("\n")[1], "마포 숙소 2026-09-10 청소 아직 미확정입니다");
  });
});

describe("buildSmsComplete", () => {
  test("배정 완료 문구 포함", () => {
    const msg = buildSmsComplete("강남 숙소", "2026-09-10");
    assert.equal(msg, "[PROPOS] 강남 숙소 2026-09-10 청소가 배정 완료됐습니다. 감사합니다.");
  });

  test("숙소명 + 날짜 포함", () => {
    const msg = buildSmsComplete("서초 숙소", "2026-12-31");
    assert.equal(msg, "[PROPOS] 서초 숙소 2026-12-31 청소가 배정 완료됐습니다. 감사합니다.");
  });
});

// ============================================================
// createNotif — DB 모킹
// ============================================================
describe("createNotif — DB mock", () => {
  function makeDb(responses) {
    let callIdx = 0;
    const calls = [];
    return {
      calls,
      async query(sql, params) {
        calls.push({ sql, params });
        const next = responses[callIdx++];
        if (next instanceof Error) throw next;
        assert.ok(next, "예상하지 못한 notification SQL");
        return next;
      },
    };
  }

  test("신규 (job_id, cleaner_id) → INSERT 성공 반환", async () => {
    const db = makeDb([
      { rows: [] },                                         // 기존 조회: 없음
      { rows: [{ id: "notif-1", token: "ABCDEF" }] },      // INSERT 성공
    ]);
    const result = await createNotif(db, {
      jobId: "job-1",
      cleanerId: "cleaner-1",
      tier: "VIP_1",
    });
    assert.equal(result.token, "ABCDEF");
    assert.equal(result.id, "notif-1");
    assert.deepEqual(db.calls[0], {
      sql: "SELECT id, token FROM cleaning_notifs WHERE job_id=$1 AND cleaner_id=$2", params: ["job-1", "cleaner-1"],
    });
    assert.equal(db.calls.length, 2);
    assert.match(db.calls[1].sql, /ON CONFLICT DO NOTHING RETURNING id, token/);
    const [jobId, cleanerId, tier, token, origin] = db.calls[1].params;
    assert.match(token, /^[A-Z0-9]{6}$/);
    assert.deepEqual([jobId, cleanerId, tier, origin], ["job-1", "cleaner-1", "VIP_1", "REAL"]);
  });

  test("이미 존재하는 (job_id, cleaner_id) → 기존 레코드 반환 (멱등성)", async () => {
    const db = makeDb([
      { rows: [{ id: "notif-existing", token: "EXIST1" }] }, // 기존 조회: 있음
    ]);
    const result = await createNotif(db, {
      jobId: "job-1",
      cleanerId: "cleaner-1",
      tier: "VIP_1",
    });
    assert.equal(result.token, "EXIST1");
    assert.equal(result.id, "notif-existing");
    assert.deepEqual(db.calls, [{
      sql: "SELECT id, token FROM cleaning_notifs WHERE job_id=$1 AND cleaner_id=$2", params: ["job-1", "cleaner-1"],
    }]);
  });

  test("token 충돌(23505) → 재시도 후 성공", async t => {
    let draws = 0;
    t.mock.method(Math, "random", () => draws++ < 6 ? 0 : 0.5);
    const collision = Object.assign(new Error("unique"), { code: "23505", constraint: "cleaning_notifs_token_key" });
    const db = makeDb([{ rows: [] }, collision, { rows: [{ id: "notif-retry", token: "SSSSSS" }] }]);
    const result = await createNotif(db, {
      jobId: "job-2",
      cleanerId: "cleaner-2",
      tier: "BULK",
    });
    assert.deepEqual(result, { id: "notif-retry", token: "SSSSSS" });
    assert.deepEqual(db.calls.map(call => call.params), [
      ["job-2", "cleaner-2"], ["job-2", "cleaner-2", "BULK", "AAAAAA", "REAL"], ["job-2", "cleaner-2", "BULK", "SSSSSS", "REAL"],
    ]);
  });

  test("token 23505 5회 연속 → 오류 throw", async () => {
    const collision = Object.assign(new Error("unique"), { code: "23505", constraint: "cleaning_notifs_token_key" });
    const db = makeDb([{ rows: [] }, ...Array(5).fill(collision)]);
    await assert.rejects(
      () => createNotif(db, { jobId: "job-3", cleanerId: "cleaner-3", tier: "VIP_2" }),
      { message: "토큰 생성 실패 (job=job-3, cleaner=cleaner-3)" },
    );
    assert.equal(db.calls.filter(call => call.sql.startsWith("INSERT")).length, 5);
  });

  test("DB 오류(23505 아님) → 즉시 throw", async () => {
    const error = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    const db = makeDb([{ rows: [] }, error]);
    await assert.rejects(
      () => createNotif(db, { jobId: "job-4", cleanerId: "cleaner-4", tier: "VIP_3" }),
      caught => caught === error,
    );
    assert.equal(db.calls.length, 2);
  });
});

// ============================================================
// advanceJob — DB + sendSms 모킹
// ============================================================
describe("advanceJob — DB mock", () => {
  function makeMockDb({ propName = "테스트 숙소", cleaner = null, bulk = [] } = {}) {
    const calls = [];
    let status = 'PENDING', notif;
    const recipient = cleaner ? { active: true, tier: 'VIP_1', fcm_status: 'uninstalled', ...cleaner } : null;
    const db = {
      _calls: calls,
      query: async (sql, params) => {
        calls.push({ sql: sql.trim(), params });

        // Return the rows required by the actual delivery repository. These
        // fixtures do not decide whether sending/retrying is allowed; s109
        // additionally executes the repository's SQL in isolated PostgreSQL.
        if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
        if (sql.includes('FOR UPDATE OF j,p')) return { rows: [{ id: params[0], property_id: 'P-001', status,
          data_origin: 'REAL', property_data_origin: 'REAL', property_name: propName,
          checkout_at: '2026-09-10T02:00:00Z', cleaning_start_at: '2026-09-10T02:00:00Z' }] };
        if (sql.includes('FROM cleaners WHERE id=')) return { rows: recipient ? [recipient] : [] };
        if (sql.includes("initial_delivery_state IS NOT NULL")) return { rows: notif ? [notif] : [] };
        if (sql.startsWith('SELECT n.id FROM cleaning_notifs')) return { rows: notif ? [{ id: notif.id }] : [] };
        if (sql.startsWith("UPDATE cleaning_notifs SET initial_delivery_state='SENDING'")) {
          notif = { ...notif, initial_delivery_state: 'SENDING', initial_delivery_data: JSON.parse(params[1]) };
          return { rows: [notif] };
        }
        if (sql.startsWith('UPDATE cleaning_notifs SET initial_delivery_state=$3')) {
          notif = { ...notif, initial_delivery_state: params[2], initial_accepted_at: params[4], channel: params[5],
            initial_delivery_data: { ...notif.initial_delivery_data, ...JSON.parse(params[3]) } };
          return { rows: [notif] };
        }

        // property config
        if (sql.includes("property_cleaning_config")) {
          return { rows: [{ name: propName, data_origin: 'REAL' }] };
        }
        // VIP cleaner 조회
        if (sql.includes("FROM cleaners WHERE tier=")) {
          return { rows: recipient ? [recipient] : [] };
        }
        // 중복 발송 방지 체크
        if (sql.startsWith("SELECT 1 WHERE EXISTS") && sql.includes("cleaning_notifs")) {
          return { rows: [] }; // 겹치는 job 없음
        }
        // createNotif 기존 조회
        if (sql.includes("FROM cleaning_notifs WHERE job_id=")) {
          return { rows: notif ? [notif] : [] };
        }
        // createNotif INSERT
        if (sql.includes("INSERT INTO cleaning_notifs")) {
          notif = { id: 'notif-1', token: params[3], initial_delivery_state: 'READY', initial_delivery_data: JSON.parse(params[5]) };
          return { rows: [notif] };
        }
        // status UPDATE
        if (sql.includes("UPDATE cleaning_jobs SET status=")) {
          status = sql.includes("SET status=$1") ? params[0] : sql.includes("SET status=$2") ? params[1] : params[5];
          return { rows: [{ id: 'job', status }] };
        }
        // BULK cleaners
        if (sql.includes("FROM cleaners c") && sql.includes("tier = 'BULK'")) {
          return { rows: bulk };
        }
        return { rows: [] };
      },
    };
    db.connect = async () => ({ query: db.query, release() {} });
    return db;
  }

  async function setup(t) {
    const io = installDeliveryIO();
    t.after(() => {
      try { assert.deepEqual(io.blocked, []); } finally { io.restore(); }
    });
    const { advanceJob } = await actualCleaningModule('server/cleaning/_dispatch.js');
    return { io, advanceJob };
  }

  test("PENDING 상태 + VIP_1 없음 → VIP_1 status 업뎃 후 재귀로 VIP_2 시도", async (t) => {
    const db = makeMockDb({ cleaner: null });
    const { io, advanceJob } = await setup(t);

    const job = {
      id: "job-1",
      property_id: "P-001",
      status: "PENDING",
      checkout_at: "2026-09-10T02:00:00Z",
      cleaning_start_at: "2026-09-10T02:00:00Z",
    };
    assert.deepEqual(await advanceJob(db, job), { ok: true });
    assert.deepEqual(db._calls.filter(c => c.sql.includes("FROM cleaners WHERE tier=")).map(c => c.params), [
      ["VIP_1", "job-1"], ["VIP_2", "job-1"], ["VIP_3", "job-1"],
    ]);
    const statusUpdates = db._calls.filter(c => c.sql.startsWith("UPDATE cleaning_jobs SET status="));
    assert.deepEqual(statusUpdates.map(c => c.params), [
      ["NOTIFYING_VIP_1", job.id, "PENDING", job.checkout_at, job.cleaning_start_at, job.property_id],
      ["NOTIFYING_VIP_2", job.id, "NOTIFYING_VIP_1", job.checkout_at, job.cleaning_start_at, job.property_id],
      ["NOTIFYING_VIP_3", job.id, "NOTIFYING_VIP_2", job.checkout_at, job.cleaning_start_at, job.property_id],
      [job.id, "NOTIFYING_VIP_3", job.checkout_at, job.cleaning_start_at, job.property_id, "ESCALATED"],
    ]);
    assert.deepEqual(io.calls.sms, []);
    assert.deepEqual(io.calls.push, []);
    assert.deepEqual(io.calls.slack, [["[PROPOS] 🚨 테스트 숙소 2026-09-10 청소 배정 실패. 수동 처리 필요.", { runbook: "assign-failed" }]]);
  });

  test("단체 담당자가 있지만 아무도 앱 연결이 없으면 배정 실패로 넘기고, 운영자 알림은 사람을 구하는 할 일로 잇는다(DEC-36)", async (t) => {
    const db = makeMockDb({ cleaner: null, bulk: [{ id: "bulk-1", name: "단체 담당자", tier: "BULK", active: true,
      fcm_status: "uninstalled", fcm_token: null, phone: null }] });
    const { io, advanceJob } = await setup(t);
    const job = { id: "job-1", property_id: "P-001", status: "PENDING",
      checkout_at: "2026-09-10T02:00:00Z", cleaning_start_at: "2026-09-10T02:00:00Z" };
    assert.deepEqual(await advanceJob(db, job), { ok: true });
    assert.deepEqual(io.calls.push, []);
    assert.equal(io.calls.slack.length, 1, "배정 실패와 앱 연결 없음을 한 줄로");
    const [text, options] = io.calls.slack[0];
    assert.match(text, /아무에게도 보내지 못했어요\(앱 연결 없음: 단체 담당자\)\. 직접 연락해 주세요\.$/);
    assert.deepEqual(options, { runbook: "assign-failed" });
  });

  // 알림 채널(FCM/SMS) 검증은 s25/s26에서 담당.
  // 여기서는 상태 머신 전환(PENDING → NOTIFYING_VIP_1)만 검증.
  test("PENDING 상태 + VIP_1 있음 → status=NOTIFYING_VIP_1 전환", async t => {
    const { io, advanceJob } = await setup(t);
    const cleaner = { id: "c-1", phone: "010-1111-1111", name: "김청소", tier: "VIP_1", fcm_token: null, fcm_status: "uninstalled" };
    const db = makeMockDb({ cleaner });

    const job = {
      id: "job-2",
      property_id: "P-001",
      status: "PENDING",
      checkout_at: "2026-09-10T02:00:00Z",
      cleaning_start_at: "2026-09-10T02:00:00Z",
    };
    assert.deepEqual(await advanceJob(db, job), { ok: true, state: "ACCEPTED", jobAdvanced: true });
    const statusUpdates = db._calls.filter((c) =>
      c.sql.includes("UPDATE cleaning_jobs SET status=")
    );
    assert.deepEqual(statusUpdates.map(c => c.params), [
      ["notif-1", "NOTIFYING_VIP_1", "PENDING", "P-001", job.checkout_at, job.cleaning_start_at],
    ]);
    assert.equal(io.calls.sms.length, 1);
    assert.deepEqual(io.calls.sms[0].body.phoneNumbers, ["+821011111111"]);
    assert.equal(io.calls.sms[0].body.message.split("\n")[1], "📍 테스트 숙소");
  });

  test("NOTIFYING_BULK 상태 → advanceJob 즉시 반환 (followup 크론 영역)", async (t) => {
    const db = makeMockDb();
    const { io, advanceJob } = await setup(t);

    const job = {
      id: "job-3",
      property_id: "P-001",
      status: "NOTIFYING_BULK",
      checkout_at: "2026-09-10T02:00:00Z",
      cleaning_start_at: "2026-09-10T02:00:00Z",
    };
    assert.equal(await advanceJob(db, job), undefined);
    assert.deepEqual(db._calls, []);
    assert.deepEqual(io.calls, { sms: [], push: [], slack: [] });
  });

  // SQL 이중 검증: getAvailableVip는 이제 fcm_token 없어도 phone 있으면 선발
  test("PENDING + SMS 전용 VIP_1(fcm_token=null, phone 있음) → status=NOTIFYING_VIP_1 전환", async t => {
    const { io, advanceJob } = await setup(t);
    const cleaner = {
      id: "c-3",
      phone: "010-3333-3333",
      name: "박청소",
      tier: "VIP_1",
      fcm_token: null,
      fcm_status: "uninstalled",
    };
    const db = makeMockDb({ cleaner });

    const job = {
      id: "job-5",
      property_id: "P-001",
      status: "PENDING",
      checkout_at: "2026-09-10T02:00:00Z",
      cleaning_start_at: "2026-09-10T02:00:00Z",
    };
    await advanceJob(db, job);

    // SMS 전용이어도 상태 머신은 NOTIFYING_VIP_1으로 정상 전환
    const statusUpdates = db._calls.filter((c) =>
      c.sql.includes("UPDATE cleaning_jobs SET status=")
    );
    assert.deepEqual(statusUpdates.map(c => c.params), [
      ["notif-1", "NOTIFYING_VIP_1", "PENDING", "P-001", job.checkout_at, job.cleaning_start_at],
    ]);
    assert.equal(io.calls.sms.length, 1);
    assert.deepEqual(io.calls.sms[0].body.phoneNumbers, ["+821033333333"]);
    assert.equal(io.calls.sms[0].body.message.split("\n")[1], "📍 테스트 숙소");
    assert.deepEqual(io.calls.push, []);
  });

  // SQL에서 (fcm_token IS NOT NULL OR phone IS NOT NULL) 패턴 확인
  test("getAvailableVip 조회 SQL에 phone 조건 포함 (듀얼 모드 필터)", async t => {
    const { advanceJob } = await setup(t);
    const cleaner = { id: "c-4", phone: "010-4444-4444", tier: "VIP_1", fcm_token: null };
    const db = makeMockDb({ cleaner });
    const job = {
      id: "job-6",
      property_id: "P-001",
      status: "PENDING",
      checkout_at: "2026-09-10T02:00:00Z",
      cleaning_start_at: "2026-09-10T02:00:00Z",
    };
    await advanceJob(db, job);

    const cleanerQuery = db._calls.find((c) =>
      c.sql.includes("FROM cleaners WHERE tier=")
    );
    assert.ok(cleanerQuery, "cleaners 조회 쿼리 없음");
    assert.match(cleanerQuery.sql, /WHERE tier=\$1 AND active=true AND \(fcm_token IS NOT NULL OR phone IS NOT NULL\)/);
    assert.deepEqual(cleanerQuery.params, ["VIP_1", "job-6"]);
  });
});

// ============================================================
// sendCompletionSmsToRest → FCM 전환 검증
// ============================================================
describe("sendCompletionSmsToRest — FCM 전환 후 메시지 내용", () => {
  // 실제 Firebase 호출 없이 buildSmsComplete 메시지 내용만 검증
  // (발송 채널은 s25에서 커버)

  test("buildSmsComplete 메시지에 숙소명·날짜 포함 (FCM body로 재활용)", () => {
    const msg = buildSmsComplete("파주201", "2026-09-10");
    assert.equal(msg, "[PROPOS] 파주201 2026-09-10 청소가 배정 완료됐습니다. 감사합니다.");
  });

  test("buildSmsComplete 날짜 형식 ISO slice(0,10)와 일치", () => {
    const date = new Date("2026-09-10T02:00:00Z").toISOString().slice(0, 10);
    const msg = buildSmsComplete("강남201", date);
    assert.equal(msg, "[PROPOS] 강남201 2026-09-10 청소가 배정 완료됐습니다. 감사합니다.");
  });
});

// ============================================================
// 라우터 ID 파싱 — UUID slug 폴백 (UI 경로 파라미터 호환)
// ============================================================
describe("라우터 ID 파싱 — slug[1] UUID 폴백", () => {
  const UUID = "550e8400-e29b-41d4-a716-446655440000";

  async function callRouter(t, { method, url, query, responses }) {
    const fixture = await cleaningDeclineFixture({ responses });
    t.after(() => fixture.restore());
    const headers = { cookie: "propos_session=" + createSessionToken() };
    const result = await fixture.invoke({ method, url: "/api/cleaning/" + url, query, headers });
    assert.equal(fixture.pendingResponses, 0);
    assert.deepEqual(fixture.unexpectedQueries, []);
    assert.deepEqual(fixture.blocked, []);
    assert.deepEqual(fixture.errors, []);
    return { result, queries: fixture.queries };
  }

  const otherId = "aaaaaaaa-0000-0000-0000-000000000000";
  const uppercaseId = UUID.toUpperCase();
  for (const [title, url, id] of [
    ["쿼리 ?id=UUID → UUID 반환", "cleaners?id=" + UUID, UUID],
    ["경로 /cleaners/{UUID} → UUID 반환 (쿼리 없음)", "cleaners/" + uppercaseId, uppercaseId],
    ["쿼리 우선 — 경로 UUID 있어도 쿼리 값 사용", "cleaners/" + UUID + "?id=" + otherId, otherId],
  ]) test(title, async t => {
    const { result, queries } = await callRouter(t, { method: "DELETE", url, responses: [[]] });
    assert.equal(result.code, 404);
    assert.deepEqual(result.body, { error: "청소자 없음", code: 'NOT_FOUND' });
    assert.deepEqual(queries, [{ sql: "UPDATE cleaners SET active=false WHERE id=$1 RETURNING id", params: [id] }]);
  });

  test("/jobs/sync → id=null (sync은 UUID 아님)", async t => {
    const rows = [{ id: "job-1", status: "PENDING" }];
    const { result, queries } = await callRouter(t, {
      method: "GET", url: "jobs/sync?status=PENDING", responses: [[], rows, [], []],
    });
    assert.equal(result.code, 200);
    assert.deepEqual(result.body, rows);
    assert.deepEqual(queries.filter(c => /WHERE j\.status=\$1 ORDER BY j\.cleaning_start_at DESC/.test(c.sql)).map(c => c.params),
      [["PENDING"]]);
  });

  test("/jobs/{UUID} → UUID 반환", async t => {
    const { result, queries } = await callRouter(t, {
      method: "GET", url: "jobs", query: { slug: ["jobs", UUID] }, responses: [[]],
    });
    assert.equal(result.code, 404);
    assert.deepEqual(result.body, { error: "일정 없음", code: 'NOT_FOUND' });
    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /FROM cleaning_jobs j[\s\S]*WHERE j\.id=\$1/);
    assert.deepEqual(queries[0].params, [UUID]);
  });

  test("/dispatch/{UUID} → UUID 반환", async t => {
    const { result, queries } = await callRouter(t, {
      method: "POST", url: "dispatch", query: { slug: ["dispatch", UUID] }, responses: [[]],
    });
    assert.equal(result.code, 404);
    assert.deepEqual(result.body, { error: "일정 없음", code: 'NOT_FOUND' });
    assert.deepEqual(queries, [{ sql: "SELECT * FROM cleaning_jobs WHERE id=$1", params: [UUID] }]);
  });

  for (const [title, url] of [
    ["slug 1개 → id=null", "cleaners"],
    ["slug[1]이 임의 문자열 → id=null", "cleaners/abc"],
  ]) test(title, async t => {
    const { result, queries } = await callRouter(t, { method: "DELETE", url });
    assert.equal(result.code, 404);
    assert.deepEqual(result.body, { error: "Not found", code: 'NOT_FOUND' });
    assert.deepEqual(queries, []);
  });
});
