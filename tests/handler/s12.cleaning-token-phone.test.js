/**
 * 청소 자동화 — 토큰 & 전화번호 정규화 유닛 테스트
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createNotif } from "../../server/cleaning/_initialDelivery.js";
import { toE164 } from "../../server/cleaning/_sms.js";
import { calcCleaningTimes, toKstDateKey } from "../../server/cleaning/_dispatch.js";
import { airbnbEventsToReservations, parseVEvents } from "../../src/domain/room-state/icalParser.js";
import { extractFunction } from "../helpers/sourceCode.js";

const normalizePhone = extractFunction("api/cleaning/[...slug].js", "normalizePhone");

async function notificationTokens(count) {
  const tokens = [];
  const stored = new Set();
  const db = { async query(sql, params) {
    if (sql.startsWith("SELECT id, token FROM cleaning_notifs")) return { rows: [] };
    assert.match(sql, /^INSERT INTO cleaning_notifs/);
    const [jobId, cleanerId, tier, token] = params;
    assert.deepEqual([jobId, cleanerId, tier], [`fixture-job-${tokens.length}`, "fixture-cleaner", "VIP_1"]);
    if (stored.has(token)) {
      throw Object.assign(new Error("Fixture token collision"), { code: "23505", constraint: "cleaning_notifs_token_key" });
    }
    stored.add(token);
    return { rows: [{ id: jobId, token }] };
  } };
  for (let index = 0; index < count; index++) {
    const notification = await createNotif(db, { jobId: `fixture-job-${index}`, cleanerId: "fixture-cleaner", tier: "VIP_1" });
    tokens.push(notification.token);
  }
  return tokens;
}

// ============================================================
// 토큰 형식
// ============================================================
describe("randomToken — 형식 검증", () => {
  test("길이가 항상 6자", async () => {
    for (const token of await notificationTokens(100)) assert.equal(token?.length, 6);
  });

  test("대문자 + 숫자만 포함 [A-Z0-9]", async () => {
    for (const token of await notificationTokens(200)) assert.match(token, /^[A-Z0-9]{6}$/);
  });

  test("토큰 36^6 공간 내 충분한 다양성 (1000개 중 중복 없음)", async () => {
    assert.equal(new Set(await notificationTokens(1000)).size, 1000);
  });
});

// ============================================================
// normalizePhone (DB 저장 형식 010-XXXX-XXXX)
// ============================================================
describe("normalizePhone — 전화번호 정규화", () => {
  test("하이픈 포함 정상 입력 → 그대로 반환", () => {
    assert.equal(normalizePhone("010-1234-5678"), "010-1234-5678");
  });

  test("하이픈 없는 숫자열 → 하이픈 추가", () => {
    assert.equal(normalizePhone("01012345678"), "010-1234-5678");
  });

  test("+82 국제 형식 → 010 로컬 형식", () => {
    assert.equal(normalizePhone("+821012345678"), "010-1234-5678");
  });

  test("82로 시작하는 숫자열 → 010 변환", () => {
    assert.equal(normalizePhone("821012345678"), "010-1234-5678");
  });

  test("공백 포함 입력 → 정상 파싱", () => {
    assert.equal(normalizePhone("010 1234 5678"), "010-1234-5678");
  });

  test("11자리 아닌 경우 → 원본 반환 (유효성 검사 실패)", () => {
    // 10자리 숫자는 패턴 불일치 → 원본 반환
    assert.equal(normalizePhone("0101234567"), "0101234567");
    assert.equal(normalizePhone("010-123-4567"), "010-123-4567");
  });
});

// ============================================================
// toE164 (SMS 게이트웨이 발송용)
// ============================================================
describe("toE164 — E.164 변환", () => {
  test("010-1234-5678 → +821012345678", () => {
    assert.equal(toE164("010-1234-5678"), "+821012345678");
  });

  test("01012345678 → +821012345678", () => {
    assert.equal(toE164("01012345678"), "+821012345678");
  });

  test("821012345678 (82 prefix) → +821012345678", () => {
    assert.equal(toE164("821012345678"), "+821012345678");
  });

  test("+821012345678 (이미 E164) → +821012345678", () => {
    // + 제거 후 82로 시작 → +82...
    assert.equal(toE164("+821012345678"), "+821012345678");
  });
});

// ============================================================
// calcCleaningTimes 경계값
// ============================================================
describe("calcCleaningTimes — 경계값", () => {
  test("반환값이 Date 객체", () => {
    const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes("2026-09-10", 11, 2.5);
    assert.deepEqual([cleaning_start_at, cleaning_end_at],
      [new Date("2026-09-10T02:00:00.000Z"), new Date("2026-09-10T04:30:00.000Z")]);
  });

  test("cleaning_end_at > cleaning_start_at", () => {
    const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes("2026-09-10", 11, 2.5);
    assert.equal(cleaning_end_at.getTime() - cleaning_start_at.getTime(), 150 * 60_000);
  });

  test("duration 0 → start == end", () => {
    const { cleaning_start_at, cleaning_end_at } = calcCleaningTimes("2026-09-10", 11, 0);
    assert.equal(cleaning_start_at.getTime(), cleaning_end_at.getTime());
  });

  test("다른 날짜끼리 독립적으로 계산됨", () => {
    const a = calcCleaningTimes("2026-09-10", 11, 2.5);
    const b = calcCleaningTimes("2026-09-11", 11, 2.5);
    const diffDays = (b.cleaning_start_at.getTime() - a.cleaning_start_at.getTime()) / 86_400_000;
    assert.equal(diffDays, 1);
  });
});

// ============================================================
// iCal → 청소 일정 날짜 회귀 테스트
// ============================================================
describe("iCal 체크아웃 → 청소 일정 날짜", () => {
  test("예약 객체의 checkOut으로 KST 날짜를 계산한다 (date 필드 의존 금지)", () => {
    const events = parseVEvents([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:real-reservation-1",
      "DTSTART;VALUE=DATE:20261010",
      "DTEND;VALUE=DATE:20261012",
      "SUMMARY:Reserved",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"));
    const [reservation] = airbnbEventsToReservations(events, 15, 0);

    assert.equal(Object.hasOwn(reservation, "date"), false);
    assert.equal(new Date(reservation.checkOut).toISOString(), "2026-10-11T15:00:00.000Z");
    const date = toKstDateKey(reservation.checkOut);
    assert.equal(date, "2026-10-12");

    const times = calcCleaningTimes(date, 0, 2.5);
    assert.equal(times.cleaning_start_at.toISOString(), "2026-10-11T15:00:00.000Z");
    assert.equal(times.cleaning_end_at.toISOString(), "2026-10-11T17:30:00.000Z");
  });

  test("잘못된 체크아웃 값은 빈 날짜로 차단된다", () => {
    assert.equal(toKstDateKey(undefined), "");
    assert.equal(toKstDateKey(null), "");
    assert.equal(toKstDateKey(new Date("invalid")), "");
  });
});
