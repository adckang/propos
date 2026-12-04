/**
 * 청소 자동화 — Calendar Blocker 메커니즘 유닛 테스트
 * - getNextMonthDates(): 다음 달 날짜 목록 생성
 * - parseCheckoutsFromIcal(): Airbnb iCal 체크아웃 추출
 * - createBlockerEvent(): 블로커 이벤트 HTTP body 검증
 * - deleteBlockerEvent(): 404/410 멱등성 검증
 */

import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import {
  BLOCK_AHEAD_MONTHS,
  MONTHLY_BLOCK_BUDGET_MS,
  cleaningDaysToKeepOpen,
  createBlockerEvent,
  deleteBlockerEvent,
  getBlockAheadDates,
  getNextMonthDates,
  openCleaningSlot,
  parseCheckoutsFromIcal,
} from "../../server/cleaning/_calendar.js";
import { calcCleaningTimes, planJobDispatch, toKstDateKey } from "../../server/cleaning/_dispatch.js";
import { sameDayJobAtOtherTime } from "../../server/cleaning/_slotChange.js";
import { reservationUidOf } from "../../server/cleaning/_reservationSync.js";
import { monthShouldBeBlocked } from "../../src/domain/cleaningProcessCheckDomain.js";
import { airbnbEventsToReservations, parseVEvents } from "../../src/domain/room-state/icalParser.js";
import { extractFunction } from "../helpers/sourceCode.js";

// ============================================================
// getNextMonthDates — 다음 달 날짜 목록
// ============================================================

describe("getNextMonthDates — 다음 달 날짜 전체 반환", () => {
  test("2026-08-23 기준 → 2026-09 날짜 30개 반환", () => {
    const dates = getNextMonthDates(new Date("2026-08-23T00:00:00Z"));
    assert.equal(dates.length, 30);
    assert.equal(dates[0], "2026-09-01");
    assert.equal(dates[29], "2026-09-30");
  });

  test("12월 말 기준 → 내년 1월 31개 반환 (연도 경계)", () => {
    const dates = getNextMonthDates(new Date("2026-12-15T00:00:00Z"));
    assert.equal(dates.length, 31);
    assert.equal(dates[0], "2027-01-01");
    assert.equal(dates[30], "2027-01-31");
  });

  test("1월 기준 → 2월 반환 (윤년 아닌 경우 28일)", () => {
    const dates = getNextMonthDates(new Date("2025-01-10T00:00:00Z"));
    assert.equal(dates.length, 28); // 2025년 2월 = 28일
    assert.equal(dates[0], "2025-02-01");
    assert.equal(dates[27], "2025-02-28");
  });

  test("1월 기준 → 2월 반환 (윤년: 29일)", () => {
    const dates = getNextMonthDates(new Date("2024-01-10T00:00:00Z"));
    assert.equal(dates.length, 29); // 2024년 2월 = 29일 (윤년)
    assert.equal(dates[28], "2024-02-29");
  });

  test("반환값 모두 targetYM 접두사로 시작", () => {
    const dates = getNextMonthDates(new Date("2026-07-01T00:00:00Z"));
    assert.deepEqual(dates, Array.from({ length: 31 }, (_, index) => "2026-08-" + String(index + 1).padStart(2, "0")));
  });

  test("날짜 형식 YYYY-MM-DD 준수", () => {
    const dates = getNextMonthDates(new Date("2026-03-15T00:00:00Z"));
    assert.ok(dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
    assert.equal(dates.length, 30);
    assert.equal(new Set(dates).size, 30);
  });
});

// ============================================================
// getBlockAheadDates — 15일 작업이 칸을 막는 범위: 다음 달부터 1년 앞까지 (DEC-27)
// ============================================================

describe("getBlockAheadDates — 다음 달부터 12개월의 날짜", () => {
  test("12/15 → 다음 해 1월 1일 ~ 12월 31일, 빠진 날·겹친 날 없이 365일", () => {
    const dates = getBlockAheadDates(new Date("2026-12-14T23:00:00Z")); // 한국 12/15 08:00 (아침 정기 작업)
    assert.equal(BLOCK_AHEAD_MONTHS, 12);
    assert.equal(dates[0], "2027-01-01");
    assert.equal(dates.at(-1), "2027-12-31");
    assert.equal(dates.length, 365);
    assert.equal(new Set(dates).size, dates.length);
    for (let i = 1; i < dates.length; i++) {
      assert.equal(Date.parse(dates[i] + "T00:00:00Z") - Date.parse(dates[i - 1] + "T00:00:00Z"), 86_400_000, `${dates[i - 1]} 다음이 ${dates[i]}`);
    }
  });

  test("한국 날짜 기준 — UTC로는 11월 30일이어도 한국이 12월 1일이면 다음 해 1월부터", () => {
    assert.equal(getBlockAheadDates(new Date("2026-11-30T15:00:00Z"))[0], "2027-01-01");
    assert.equal(getBlockAheadDates(new Date("2026-11-30T14:59:00Z"))[0], "2026-12-01");
  });

  test("윤년 2월 29일을 포함하고, 1개월이면 다음 달 날짜와 같다", () => {
    assert.ok(getBlockAheadDates(new Date("2027-03-15T00:00:00Z")).includes("2028-02-29"));
    const now = new Date("2026-08-15T00:00:00Z");
    assert.deepEqual(getBlockAheadDates(now, 1), getNextMonthDates(now));
  });

  test("절차 점검 화면의 \"막혔어야 하는 달\"은 15일 작업이 막는 범위와 같다 — 막은 달은 전부 막혔어야, 그다음 달은 아직", () => {
    for (const today of ["2026-12-15", "2026-12-31", "2027-01-20", "2027-06-15"]) {
      const dates = getBlockAheadDates(new Date(`${today}T12:00:00+09:00`));
      const months = [...new Set(dates.map(d => d.slice(0, 7)))];
      assert.equal(months.length, 12);
      for (const month of months) assert.equal(monthShouldBeBlocked(month, today), true, `${today}: ${month} 막혔어야`);
      const [y, m] = months.at(-1).split("-").map(Number);
      const after = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}`;
      assert.equal(monthShouldBeBlocked(after, today), false, `${today}: ${after} 는 아직`);
    }
  });
});

// ============================================================
// parseCheckoutsFromIcal — Airbnb iCal 체크아웃 추출
// ============================================================

const SAMPLE_ICAL = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Airbnb//Airbnb//EN
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261101
DTEND;VALUE=DATE:20261103
UID:airbnb-reservation-abc123@airbnb.com
SUMMARY:Airbnb (Not available)
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261115
DTEND;VALUE=DATE:20261117
UID:airbnb-reservation-def456@airbnb.com
SUMMARY:Airbnb (Not available)
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261205
DTEND;VALUE=DATE:20261207
UID:airbnb-reservation-xyz789@airbnb.com
SUMMARY:Airbnb (Not available)
END:VEVENT
END:VCALENDAR`;

describe("parseCheckoutsFromIcal — 기본 파싱", () => {
  test("targetYM='2026-11' → 2개만 반환 (12월 제외)", () => {
    const result = parseCheckoutsFromIcal(SAMPLE_ICAL, "2026-11");
    assert.deepEqual(result, [
      { date: "2026-11-03", uid: "airbnb-reservation-abc123@airbnb.com" },
      { date: "2026-11-17", uid: "airbnb-reservation-def456@airbnb.com" },
    ]);
  });

  test("DTEND 날짜 → date 필드로 올바르게 파싱", () => {
    const result = parseCheckoutsFromIcal(SAMPLE_ICAL, "2026-11");
    assert.deepEqual(result.map(r => [r.date, r.uid]), [
      ["2026-11-03", "airbnb-reservation-abc123@airbnb.com"],
      ["2026-11-17", "airbnb-reservation-def456@airbnb.com"],
    ]);
  });

  test("UID → uid 필드로 파싱", () => {
    const result = parseCheckoutsFromIcal(SAMPLE_ICAL, "2026-11");
    const uid = result.find((r) => r.date === "2026-11-03")?.uid;
    assert.equal(uid, "airbnb-reservation-abc123@airbnb.com");
  });

  test("targetYM='2026-12' → 1개만 반환", () => {
    const result = parseCheckoutsFromIcal(SAMPLE_ICAL, "2026-12");
    assert.deepEqual(result, [{ date: "2026-12-07", uid: "airbnb-reservation-xyz789@airbnb.com" }]);
  });

  test("해당 월 예약 없으면 빈 배열 반환", () => {
    const result = parseCheckoutsFromIcal(SAMPLE_ICAL, "2026-10");
    assert.equal(result.length, 0);
  });

  test("빈 iCal → 빈 배열 반환", () => {
    const result = parseCheckoutsFromIcal("BEGIN:VCALENDAR\nEND:VCALENDAR", "2026-11");
    assert.equal(result.length, 0);
  });
});

describe("parseCheckoutsFromIcal — DTEND 포맷 변형", () => {
  test("DTEND;VALUE=DATE 포맷 파싱", () => {
    const ical = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTEND;VALUE=DATE:20261105\nUID:uid1\nEND:VEVENT\nEND:VCALENDAR`;
    const result = parseCheckoutsFromIcal(ical, "2026-11");
    assert.deepEqual(result, [{ date: "2026-11-05", uid: "uid1" }]);
  });

  test("DTEND: 포맷 파싱 (세미콜론 없음)", () => {
    const ical = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTEND:20261110\nUID:uid2\nEND:VEVENT\nEND:VCALENDAR`;
    const result = parseCheckoutsFromIcal(ical, "2026-11");
    assert.deepEqual(result, [{ date: "2026-11-10", uid: "uid2" }]);
  });

  test("DTEND 없는 VEVENT → 건너뜀", () => {
    const ical = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20261105\nUID:uid3\nEND:VEVENT\nEND:VCALENDAR`;
    const result = parseCheckoutsFromIcal(ical, "2026-11");
    assert.equal(result.length, 0);
  });

  test("UID 없는 VEVENT → uid=null 반환", () => {
    const ical = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTEND:20261115\nEND:VEVENT\nEND:VCALENDAR`;
    const result = parseCheckoutsFromIcal(ical, "2026-11");
    assert.deepEqual(result, [{ date: "2026-11-15", uid: null }]);
  });
});

describe("parseCheckoutsFromIcal — 중복 UID 처리", () => {
  test("같은 UID가 두 번 나타나도 결과는 1건", () => {
    const ical = `BEGIN:VCALENDAR
BEGIN:VEVENT
DTEND;VALUE=DATE:20261103
UID:duplicate-uid@airbnb.com
END:VEVENT
BEGIN:VEVENT
DTEND;VALUE=DATE:20261103
UID:duplicate-uid@airbnb.com
END:VEVENT
END:VCALENDAR`;
    const result = parseCheckoutsFromIcal(ical, "2026-11");
    assert.deepEqual(result, [{ date: "2026-11-03", uid: "duplicate-uid@airbnb.com" }]);
  });
});

const calendarId = "fixture@calendar.invalid";
const token = "fixture-token";
const calendarUrl = "https://www.googleapis.com/calendar/v3/calendars/fixture%40calendar.invalid/events";
const authorization = { Authorization: "Bearer fixture-token" };

async function captureEvent(t, date, hour, duration, propertyId) {
  const request = t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify({ id: "fixture-event" }), { status: 200 }));
  assert.equal(await createBlockerEvent(calendarId, date, hour, duration, propertyId, token), "fixture-event");
  assert.equal(request.mock.callCount(), 1);
  const [url, { method, headers, body }] = request.mock.calls[0].arguments;
  assert.deepEqual([url, method, headers], [calendarUrl, "POST", { "Content-Type": "application/json", ...authorization }]);
  return JSON.parse(body);
}

describe("createBlockerEvent — HTTP body 구성 검증", () => {
  test("11시 시작 + 2.5시간 → end 13:30", async t => {
    const body = await captureEvent(t, "2026-09-01", 11, 2.5, "prop-1");
    assert.deepEqual([body.start, body.end], [
      { dateTime: "2026-09-01T11:00:00+09:00" }, { dateTime: "2026-09-01T13:30:00+09:00" },
    ]);
  });

  test("10시 시작 + 2시간 → end 12:00", async t => {
    const body = await captureEvent(t, "2026-09-15", 10, 2, "prop-2");
    assert.deepEqual(body.end, { dateTime: "2026-09-15T12:00:00+09:00" });
  });

  test("11시 시작 + 3.25시간 → end 14:15", async t => {
    const body = await captureEvent(t, "2026-09-10", 11, 3.25, "prop-3");
    assert.deepEqual(body.end, { dateTime: "2026-09-10T14:15:00+09:00" });
  });

  test("transparency = 'opaque' (슬롯 차단 필수)", async t => {
    const body = await captureEvent(t, "2026-09-01", 11, 2.5, "prop-1");
    assert.equal(body.transparency, "opaque");
  });

  test("visibility = 'private'", async t => {
    const body = await captureEvent(t, "2026-09-01", 11, 2.5, "prop-1");
    assert.equal(body.visibility, "private");
  });

  test("summary = '청소 예약 차단'", async t => {
    const body = await captureEvent(t, "2026-09-01", 11, 2.5, "prop-1");
    assert.equal(body.summary, "청소 예약 차단");
  });

  test("extendedProperties.private.propos = 'blocker'", async t => {
    const body = await captureEvent(t, "2026-09-01", 11, 2.5, "prop-paju-201");
    assert.deepEqual(body.extendedProperties.private, { propos: "blocker", property_id: "prop-paju-201" });
    assert.equal(body.extendedProperties.shared["goo.createdBySet"], "default_cita");
    assert.match(body.extendedProperties.shared["goo.createdByAvailId"], /^[a-z0-9]+$/);
  });
});

describe("deleteBlockerEvent — 멱등성 검증", () => {
  for (const [label, status, allowed] of [
    ["200 → 오류 없음", 200, true],
    ["404 → 이미 삭제됨, 무시 (정상)", 404, true],
    ["410 Gone → 삭제됨, 무시 (정상)", 410, true],
    ["403 → 오류로 처리", 403, false],
    ["500 → 오류로 처리", 500, false],
  ]) {
    test(label, async t => {
      const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
      const result = deleteBlockerEvent(calendarId, "event/slot", token);
      if (allowed) assert.equal(await result, undefined);
      else await assert.rejects(result, { message: `Blocker 삭제 실패 (event/slot): ${status}` });
      assert.deepEqual(request.mock.calls.map(call => call.arguments), [
        [`${calendarUrl}/event%2Fslot`, { method: "DELETE", headers: authorization }],
      ]);
    });
  }
});

let database;
after(async () => { await database?.close(); });

async function isolatedDb(t) {
  if (!database) {
    database = await PGlite.create({ extensions: { pgcrypto } });
    await database.exec(await readFile(new URL("../../data/schema-cleaning.sql", import.meta.url), "utf8"));
  }
  await database.exec("BEGIN");
  t.after(() => database.exec("ROLLBACK"));
  return database;
}

const batchDate = "2026-08-15T00:00:00Z";
const september = Array.from({ length: 30 }, (_, index) => `2026-09-${String(index + 1).padStart(2, "0")}`);
const feedUrl = "https://fixture.invalid/unit-calendar.ics";
const emptyFeed = "BEGIN:VCALENDAR\nEND:VCALENDAR";
const bookedFeed = `BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART;VALUE=DATE:20260903
DTEND;VALUE=DATE:20260905
UID:booking-1
SUMMARY:Reserved
END:VEVENT
END:VCALENDAR`;

async function seedProperty(db, property, { calendar = null, ical = null } = {}) {
  await db.query("INSERT INTO property_cleaning_config (property_id, name, google_calendar_id, ical_url) VALUES ($1,$1,$2,$3)",
    [property, calendar, ical]);
}

async function seedJob(db, property, date, uid) {
  await db.query(`INSERT INTO property_reservations (property_id, reservation_uid, check_in, check_out, source_system)
    VALUES ($1,$2,'2026-09-01T06:00Z',$3,'AIRBNB_ICAL')`, [property, uid, `${date}T02:00:00Z`]);
  await db.query(`INSERT INTO cleaning_jobs (property_id, reservation_uid, checkout_at, cleaning_start_at, source, source_ref)
    VALUES ($1,$2,$3,$3,'MONTHLY_BATCH','original-job')`, [property, uid, `${date}T02:00:00Z`]);
}

async function seedBlocker(db, property, date, event) {
  await db.query("INSERT INTO property_calendar_blockers (property_id, block_date, event_id) VALUES ($1,$2,$3)", [property, date, event]);
}

async function savedBlockers(db) {
  const { rows } = await db.query(`SELECT property_id, block_date::text AS day, event_id FROM property_calendar_blockers ORDER BY day, property_id`);
  return rows.map(row => [row.property_id, row.day, row.event_id]);
}

async function runMonthly(t, db, { dates, feed = null, beforeCalendarReply } = {}) {
  const published = [], receivedFeeds = [];
  const fixedTime = Date.parse(batchDate);
  const fakeFetch = async (url, options) => {
    if (url === feedUrl && feed !== null) {
      receivedFeeds.push(url);
      return new Response(feed);
    }
    assert.equal(options?.method, "POST");
    assert.match(url, /^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\//);
    const payload = JSON.parse(options.body);
    const property = payload.extendedProperties.private.property_id;
    const day = payload.start.dateTime.slice(0, 10);
    const event = `event-${property}-${day}`;
    published.push([property, day, event]);
    await beforeCalendarReply?.(property, day);
    return new Response(JSON.stringify({ id: event }), { status: 200 });
  };
  t.mock.method(globalThis, "fetch", fakeFetch);
  const slack = [];
  const handleMonthlyClean = extractFunction("api/cron/[...slug].js", "handleMonthlyClean", {
    Date: class extends Date { static now() { return fixedTime; } },
    fetch: fakeFetch, kv: {}, getGoogleToken: async () => token,
    getNextMonthDates: () => getNextMonthDates(new Date(batchDate)),
    getBlockAheadDates: () => dates ?? getBlockAheadDates(new Date(batchDate)),
    MONTHLY_BLOCK_BUDGET_MS, createBlockerEvent, cleaningDaysToKeepOpen,
    airbnbEventsToReservations, parseVEvents, toKstDateKey, calcCleaningTimes, planJobDispatch, sameDayJobAtOtherTime, reservationUidOf,
    postSlack: async message => slack.push(message),
  });
  const res = { status(code) { this.code = code; return this; }, json(body) { return { code: this.code, body }; } };
  const result = await handleMonthlyClean(db, res, { startedAt: fixedTime - MONTHLY_BLOCK_BUDGET_MS - 1 });
  return { result, published, receivedFeeds, slack };
}

const publisherRows = (properties, days) => days.flatMap(day =>
  properties.map(property => [property, day, `event-${property}-${day}`]));

describe("월간 배치 플로우 — 블로커 + iCal 통합", () => {
  test("블로커 생성 수 = 다음 달 일 수 × 숙소 수", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-A", { calendar: "fixture-a@calendar.invalid" });
    await seedProperty(db, "prop-B", { calendar: "fixture-b@calendar.invalid" });
    const { result, published } = await runMonthly(t, db);
    assert.equal(result.code, 200);
    assert.equal(result.body.blockersCreated, 60);
    assert.deepEqual(published.map(([, day]) => day), september.flatMap(day => [day, day]));
    const expected = publisherRows(["prop-A", "prop-B"], september);
    assert.deepEqual([...published].sort(), [...expected].sort());
    assert.deepEqual(await savedBlockers(db), expected);
  });

  test("예약 2건 → 월간 배치에서 청소일 2일은 열어 두고 28일 차단", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-A", { calendar: calendarId });
    await seedJob(db, "prop-A", "2026-09-05", "first-booking");
    await seedJob(db, "prop-A", "2026-09-20", "second-booking");
    const { result, published } = await runMonthly(t, db);
    const expected = publisherRows(["prop-A"], september.filter(day => !["2026-09-05", "2026-09-20"].includes(day)));
    assert.equal(result.body.blockersCreated, 28);
    assert.deepEqual(published, expected);
    assert.deepEqual(await savedBlockers(db), expected);
  });

  test("iCal에서 당월 예약 없으면 블로커 삭제 0건", async t => {
    assert.deepEqual(parseCheckoutsFromIcal(emptyFeed, "2026-09"), []);
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-A", { calendar: calendarId, ical: feedUrl });
    await seedBlocker(db, "prop-A", "2026-09-05", "existing-event");
    const { result, published, receivedFeeds } = await runMonthly(t, db, { dates: ["2026-09-05"], feed: emptyFeed });
    assert.deepEqual(receivedFeeds, [feedUrl]);
    assert.equal(result.body.jobsCreated, 0);
    assert.deepEqual(published, []);
    assert.deepEqual(await savedBlockers(db), [["prop-A", "2026-09-05", "existing-event"]]);
  });

  test("동일 checkout_at 충돌 → ON CONFLICT DO NOTHING (멱등성)", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-A", { ical: feedUrl });
    await seedJob(db, "prop-A", "2026-09-05", "booking-1");
    const { result, receivedFeeds } = await runMonthly(t, db, { dates: ["2026-09-05"], feed: bookedFeed });
    assert.deepEqual(receivedFeeds, [feedUrl]);
    assert.equal(result.body.jobsCreated, 0);
    assert.equal(result.body.jobsFailed, 0);
    assert.deepEqual((await db.query("SELECT property_id, reservation_uid, source_ref FROM cleaning_jobs")).rows,
      [{ property_id: "prop-A", reservation_uid: "booking-1", source_ref: "original-job" }]);
  });
});

describe("property_calendar_blockers — 실제 SQL 저장·삭제", () => {
  test("INSERT → 블로커 저장됨", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-1", { calendar: calendarId });
    const { result } = await runMonthly(t, db, { dates: ["2026-09-05"] });
    assert.equal(result.body.blockersCreated, 1);
    assert.deepEqual(await savedBlockers(db), [["prop-1", "2026-09-05", "event-prop-1-2026-09-05"]]);
  });

  test("중복 INSERT → ON CONFLICT DO NOTHING (size 불변)", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-1", { calendar: calendarId });
    const { result, published } = await runMonthly(t, db, {
      dates: ["2026-09-05"],
      beforeCalendarReply: (property, day) => seedBlocker(db, property, day, "existing-event"),
    });
    assert.equal(result.body.blockersFailed, 0);
    assert.deepEqual(published, [["prop-1", "2026-09-05", "event-prop-1-2026-09-05"]]);
    assert.deepEqual(await savedBlockers(db), [["prop-1", "2026-09-05", "existing-event"]]);
  });

  test("DELETE → 기존 이벤트를 삭제하고 로컬 기록 제거", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-1", { calendar: calendarId });
    await seedBlocker(db, "prop-1", "2026-09-05", "evt-abc");
    const envKeys = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALENDAR_REFRESH_TOKEN"];
    const previous = envKeys.map(key => [key, process.env[key]]);
    for (const key of envKeys) process.env[key] = "fixture-credential";
    t.after(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    const requests = t.mock.method(globalThis, "fetch", async url => {
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: token, expires_in: 60 }));
      }
      return new Response(null, { status: 410 });
    });
    assert.equal(await openCleaningSlot(db, { propertyId: "prop-1", date: "2026-09-05", kv: { get: async () => null } }), true);
    assert.equal(requests.mock.calls[0].arguments[0], "https://oauth2.googleapis.com/token");
    assert.deepEqual(requests.mock.calls.slice(1).map(call => call.arguments), [
      [`${calendarUrl}/evt-abc`, { method: "DELETE", headers: authorization }],
    ]);
    assert.deepEqual(await savedBlockers(db), []);
  });

  test("존재하지 않는 블로커 DELETE → false 반환", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-1");
    const requests = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected calendar request"));
    assert.equal(await openCleaningSlot(db, { propertyId: "prop-1", date: "2026-09-06", kv: {} }), false);
    assert.equal(requests.mock.callCount(), 0);
    assert.deepEqual(await savedBlockers(db), []);
  });

  test("다른 날짜 블로커는 영향 없음", async t => {
    const db = await isolatedDb(t);
    await seedProperty(db, "prop-1");
    await seedProperty(db, "prop-2");
    await seedBlocker(db, "prop-1", "2026-09-01", "evt-1");
    await seedBlocker(db, "prop-1", "2026-09-02", "evt-2");
    await seedBlocker(db, "prop-1", "2026-09-03", "evt-3");
    await seedBlocker(db, "prop-2", "2026-09-02", "other-property-event");
    assert.equal(await openCleaningSlot(db, { propertyId: "prop-1", date: "2026-09-02", kv: {} }), true);
    assert.deepEqual(await savedBlockers(db), [
      ["prop-1", "2026-09-01", "evt-1"], ["prop-2", "2026-09-02", "other-property-event"], ["prop-1", "2026-09-03", "evt-3"],
    ]);
  });
});
