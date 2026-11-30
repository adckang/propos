/**
 * s37 (쓰기) — 운영에 흔적을 남기는 외부 연결 확인
 *
 * 읽기 확인(s37.live-read.test.js)과 달리 이 파일의 확인은 운영에 실제 흔적을 남긴다.
 * 그래서 RUN_LIVE_CONNECTIVITY=1 에 더해 LIVE_WRITE_CONFIRM=yes 까지 있어야만 돈다(tests/live/liveGate.js).
 *
 *   IT-S37-05 운영 캐시(Upstash KV)에 시험용 키 하나를 쓰고 읽은 뒤 지운다 — 지우기 실패에 대비해 2분 뒤 저절로 사라지게 쓴다.
 *   IT-S37-08 운영 Slack 채널에 시험 메시지 1건을 보낸다 — 웹훅으로는 지울 수 없어 채널에 남는다.
 *   IT-S37-10 운영 웹훅 2곳(캘린더·Gmail)에 비밀값 없는 가짜 알림을 보낸다 — 처리되지 않고, 운영 로그에 경고가 1줄씩 남는다.
 *
 * 끝나면 무엇을 썼고 무엇을 지웠는지(또는 지울 수 없는지) 한 번에 출력한다.
 *
 * 실행 방법:
 *   RUN_LIVE_CONNECTIVITY=1 LIVE_WRITE_CONFIRM=yes node --env-file=.env.local --test tests/live/s37.live-write.test.js
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { liveSkipReason, liveSuite } from "./liveGate.js";

const BASE = "https://www.proposonline.com";

// 묶음별 허락 조건 — 시작 안내도 이 조건으로 "실제로 돌 대상"만 적는다.
const SUITES = {
  kv:      { write: true, env: ["KV_REST_API_URL", "KV_REST_API_TOKEN"], label: "운영 캐시 시험 키" },
  slack:   { write: true, env: ["PROPOS_SLACK_WEBHOOK"], label: "Slack 시험 메시지" },
  webhook: { write: true, env: [], label: "운영 웹훅 2곳" },
};

// 이번 실행이 운영에 남긴 흔적 — 시험이 중간에 실패해도 남은 것을 그대로 알린다.
const writeLog = [];
function recordWrite(target, cleanup) {
  const entry = { target, action: "아직 안 보냄", cleanup };
  writeLog.push(entry);
  return entry;
}

// 보내기 전에 먼저 기록해 둔다 — 보낸 뒤 연결이 끊겨 답을 못 받아도 "남겼을 수 있음"이 결과에 남는다.
async function sendWrite(entry, what, request) {
  entry.action = `${what} 보내는 중`;
  try {
    const r = await request();
    entry.action = `${what} 보냄 (HTTP ${r.status})`;
    return r;
  } catch (err) {
    entry.action = `${what} 보냈는지 알 수 없음 (${err.message})`;
    throw err;
  }
}

const planned = Object.values(SUITES).filter(options => liveSkipReason(options) === null).map(({ label }) => label);
if (planned.length) {
  console.log(`[live-write] 운영에 흔적을 남기는 확인을 시작합니다 — 대상: ${planned.join(" / ")}`);
}

after(() => {
  if (!writeLog.length) return;
  console.log("[live-write] 이번 실행이 운영에 남긴 것:");
  for (const { target, action, cleanup } of writeLog) {
    console.log(`  - ${target}: ${action} → 정리: ${cleanup}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// IT-S37-05  Upstash KV 연결 (쓰기 → 읽기 → 지우기)
// ─────────────────────────────────────────────────────────────────────────────

liveSuite("IT-S37-05 Upstash KV 쓰기/읽기/지우기", SUITES.kv, () => {
  const TEST_KEY = `propos:smoke-test:${Date.now()}`;
  const TEST_VAL = `smoke-${Date.now()}`;
  const kv = (path) => fetch(`${process.env.KV_REST_API_URL}/${path}`, {
    headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}` },
  });
  let entry = null;

  test("KV SET 성공 (2분 뒤 저절로 사라지는 시험 키)", async () => {
    entry = recordWrite(`운영 캐시 키 ${TEST_KEY}`, "아직 안 지움");
    const r = await sendWrite(entry, "시험 키 쓰기", () => kv(`set/${TEST_KEY}/${encodeURIComponent(TEST_VAL)}/EX/120`));
    assert.ok(r.ok, `KV SET 실패: HTTP ${r.status}`);
    const data = await r.json();
    assert.equal(data.result, "OK");
  });

  test("KV GET — SET한 값 반환", async () => {
    const r = await kv(`get/${TEST_KEY}`);
    assert.ok(r.ok, `KV GET 실패: HTTP ${r.status}`);
    const data = await r.json();
    assert.equal(data.result, TEST_VAL);
  });

  // 앞 시험이 실패해도 이 시험은 돈다(같은 묶음의 시험은 차례로 모두 실행된다) — 쓰기를 시도했다면 반드시 지우고,
  // 정말 지워졌는지 다시 읽어 확인한다. 확인하지 못하면 이 시험이 실패해 실행 전체가 실패로 보인다.
  test("KV DEL — 시험 키를 지우고 다시 읽어 없음 확인", async (t) => {
    if (!entry) return t.skip("쓰기를 시도하지 않아 지울 것이 없음");
    let deleted = "요청 실패";
    let remaining;
    try {
      const del = await kv(`del/${TEST_KEY}`);
      deleted = `HTTP ${del.status}`;
      const check = await kv(`get/${TEST_KEY}`);
      remaining = check.ok ? (await check.json()).result : `확인 조회 실패 HTTP ${check.status}`;
      if (del.ok && remaining === null) {
        entry.cleanup = "지움 (다시 읽어 없음 확인)";
        return;
      }
    } catch (err) {
      remaining ??= `확인 못함 (${err.message})`;
    }
    entry.cleanup = `지우기 확인 실패 (DEL ${deleted}, 남은 값 ${JSON.stringify(remaining)}) — 2분 뒤 저절로 사라짐`;
    assert.fail(`운영 캐시 시험 키를 지웠는지 확인하지 못함: ${entry.cleanup}`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// IT-S37-08  Slack Webhook 연결 확인
// ─────────────────────────────────────────────────────────────────────────────

liveSuite("IT-S37-08 Slack Webhook 연결", SUITES.slack, () => {
  test("Slack webhook POST 성공 (스모크 메시지)", async () => {
    const entry = recordWrite("운영 Slack 채널", "지울 수 없음 — 채널에 남음");
    const r = await sendWrite(entry, "시험 메시지 1건", () => fetch(process.env.PROPOS_SLACK_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[PROPOS] 🔧 Connectivity smoke test — ${new Date().toISOString()}`,
      }),
    }));
    assert.ok(r.ok, `Slack webhook 실패: HTTP ${r.status}`);
    const text = await r.text();
    assert.equal(text, "ok", `Slack 응답 예상값 불일치: ${text}`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// IT-S37-10  운영 웹훅 비밀값 검사 (RF-38) — 예전 IT-S37-09 의 POST 두 건
// ─────────────────────────────────────────────────────────────────────────────

liveSuite("IT-S37-10 운영 웹훅 비밀값 검사", SUITES.webhook, () => {
  before(() => {
    console.log("[IT-S37-10] 운영 로그에 '비밀값이 맞지 않는 알림 — 무시' 경고가 웹훅마다 1줄 남습니다 — 이 시험이 보낸 것입니다.");
  });

  // RF-38: 운영 웹훅은 비밀값(GOOGLE_WEBHOOK_SECRET)이 맞지 않는 알림을 처리하지 않고 200으로 끝낸다.
  // 아래 두 요청은 비밀값 검사가 꺼져 있으면 본문 검사에서 400이 나는 모양이라, 200이면 검사가 켜져 있다는 뜻이다.
  // (어느 쪽이든 Google·DB를 읽거나 쓰지 않는다.)
  test("POST /api/calendar/webhook — 비밀값 없는 알림은 처리하지 않고 200", async () => {
    const entry = recordWrite("운영 캘린더 웹훅", "지울 수 없음 — 운영 로그 경고 1줄");
    const r = await sendWrite(entry, "가짜 알림 1건", () => fetch(`${BASE}/api/calendar/webhook`, {
      method: "POST",
      headers: {
        "x-goog-resource-state": "exists", // sync 가 아니라 처리 대상 — 비밀값 검사가 없으면 calendarId 없음 400
        "x-goog-channel-id": "smoke-test",
        "x-goog-resource-id": "smoke",
      },
    }));
    assert.equal(r.status, 200, `비밀값 검사가 꺼져 있을 수 있음: HTTP ${r.status}`);
  });

  test("POST /api/gmail/webhook — 비밀값 없는 알림은 본문을 읽지 않고 200", async () => {
    const entry = recordWrite("운영 Gmail 웹훅", "지울 수 없음 — 운영 로그 경고 1줄");
    const r = await sendWrite(entry, "가짜 알림 1건", () => fetch(`${BASE}/api/gmail/webhook`, {
      method: "POST",
      // JSON 으로 보내지 않는다 — 플랫폼이 본문을 먼저 해석해 400을 내는 경우와 섞이지 않게.
      headers: { "Content-Type": "text/plain" },
      body: "not-json", // 비밀값 검사가 없으면 핸들러의 JSON 해석 실패 400
    }));
    assert.equal(r.status, 200, `비밀값 검사가 꺼져 있을 수 있음: HTTP ${r.status}`);
  });
});
