// parseAllFutureCheckouts의 날짜·UID 처리 계약. 운영 iCal 동기화는 s115에서 별도로 검증한다.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { parseAllFutureCheckouts } from "../../server/cleaning/_calendar.js";

// ============================================================
// parseAllFutureCheckouts — 오늘 이후 전체 추출
// ============================================================

const SAMPLE_ICAL = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Airbnb//Airbnb//EN
BEGIN:VEVENT
DTSTART;VALUE=DATE:20260901
DTEND;VALUE=DATE:20260903
UID:past-reservation@airbnb.com
SUMMARY:Airbnb (Not available)
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261101
DTEND;VALUE=DATE:20261103
UID:near-reservation@airbnb.com
SUMMARY:Airbnb (Not available)
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261205
DTEND;VALUE=DATE:20261207
UID:far-reservation@airbnb.com
SUMMARY:Airbnb (Not available)
END:VEVENT
END:VCALENDAR`;

describe("parseAllFutureCheckouts — 오늘 이후 날짜 필터", () => {
  test("과거 날짜 제외 — 오늘 이후만 반환", () => {
    // nowMs를 2026-10-01 기준으로 설정
    const nowMs = new Date("2026-10-01T00:00:00Z").getTime();
    const result = parseAllFutureCheckouts(SAMPLE_ICAL, nowMs);
    const dates = result.map((r) => r.date);
    assert.ok(!dates.includes("2026-09-03"), "과거 날짜(2026-09-03) 포함되면 안 됨");
    assert.ok(dates.includes("2026-11-03"), "미래 날짜(2026-11-03) 포함되어야 함");
    assert.ok(dates.includes("2026-12-07"), "미래 날짜(2026-12-07) 포함되어야 함");
  });

  test("오늘 날짜 포함 (당일 체크아웃 처리)", () => {
    // nowMs를 2026-11-03T00:00:00Z (당일 체크아웃 날짜)로 설정
    const nowMs = new Date("2026-11-03T00:00:00Z").getTime();
    const result = parseAllFutureCheckouts(SAMPLE_ICAL, nowMs);
    const dates = result.map((r) => r.date);
    assert.ok(dates.includes("2026-11-03"), "오늘 날짜(2026-11-03) 포함되어야 함");
  });

  test("UID 필드 파싱", () => {
    const nowMs = new Date("2026-10-01T00:00:00Z").getTime();
    const result = parseAllFutureCheckouts(SAMPLE_ICAL, nowMs);
    const r = result.find((x) => x.date === "2026-11-03");
    assert.equal(r?.uid, "near-reservation@airbnb.com");
  });

  test("빈 iCal → 빈 배열", () => {
    const nowMs = new Date("2026-10-01T00:00:00Z").getTime();
    const result = parseAllFutureCheckouts("BEGIN:VCALENDAR\nEND:VCALENDAR", nowMs);
    assert.equal(result.length, 0);
  });

  test("전부 과거 → 빈 배열", () => {
    const nowMs = new Date("2027-01-01T00:00:00Z").getTime();
    const result = parseAllFutureCheckouts(SAMPLE_ICAL, nowMs);
    assert.equal(result.length, 0);
  });
});

describe("parseAllFutureCheckouts — 월 제한 없음", () => {
  test("여러 달에 걸친 예약 → 전부 반환", () => {
    const ical = `BEGIN:VCALENDAR
BEGIN:VEVENT
DTEND;VALUE=DATE:20261103
UID:uid-1
END:VEVENT
BEGIN:VEVENT
DTEND;VALUE=DATE:20261215
UID:uid-2
END:VEVENT
BEGIN:VEVENT
DTEND;VALUE=DATE:20270115
UID:uid-3
END:VEVENT
END:VCALENDAR`;
    const nowMs = new Date("2026-10-01T00:00:00Z").getTime();
    const result = parseAllFutureCheckouts(ical, nowMs);
    assert.equal(result.length, 3);
  });
});
