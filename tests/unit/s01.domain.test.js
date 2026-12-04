import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { filterTomorrowCheckIns } from "../../src/domain/bookingDomain.js";
import { generatePIN, calcExpiry } from "../../src/domain/pinDomain.js";
import { buildWelcomeMessage } from "../../src/domain/messageDomain.js";
import {
  makeCheckinBooking,
  makeSecondaryCheckinBooking,
} from "../helpers/checkinFixtures.js";

// ============================================================
// bookingDomain
// ============================================================
describe('bookingDomain.filterTomorrowCheckIns', () => {

  const BOOKINGS = [
    makeCheckinBooking({ propId: "P-001" }),
    makeSecondaryCheckinBooking({ propId: "P-002" }),
    makeCheckinBooking({
      propId: "P-003",
      guestName: "박지호",
      guestId: "guest_003",
      checkIn: "2026-03-28T16:00:00",
      checkOut: "2026-03-31T11:00:00",
      status: "pending",
    }),
    makeCheckinBooking({
      propId: "P-004",
      guestName: "최유나",
      guestId: "guest_004",
      checkIn: "2026-03-29T15:00:00",
      checkOut: "2026-03-31T11:00:00",
    }),
    makeCheckinBooking({
      propId: "P-005",
      guestName: "정민서",
      guestId: "guest_005",
      checkIn: "2026-03-27T15:00:00",
      checkOut: "2026-03-28T11:00:00",
    }),
  ];

  test('내일 체크인 + confirmed 만 반환한다', () => {
    const result = filterTomorrowCheckIns(BOOKINGS, '2026-03-27');
    assert.deepEqual(result.map(b => b.propId), ['P-001', 'P-002']);
    assert.ok(result.every(b => b.checkIn.startsWith('2026-03-28')));
    assert.ok(result.every(b => b.status === 'confirmed'));
  });

  test('pending 상태는 제외한다', () => {
    const result = filterTomorrowCheckIns(BOOKINGS, '2026-03-27');
    assert.deepEqual(result.map(b => b.propId), ['P-001', 'P-002']);
    assert.ok(result.every(b => b.status !== 'pending'));
  });

  test('모레 이후 체크인은 제외한다', () => {
    const result = filterTomorrowCheckIns(BOOKINGS, '2026-03-27');
    assert.deepEqual(result.map(b => b.propId), ['P-001', 'P-002']);
    assert.ok(result.every(b => !b.checkIn.startsWith('2026-03-29')));
  });

  test('오늘 이전 체크인은 제외한다', () => {
    const result = filterTomorrowCheckIns(BOOKINGS, '2026-03-27');
    assert.deepEqual(result.map(b => b.propId), ['P-001', 'P-002']);
    assert.ok(result.every(b => !b.checkIn.startsWith('2026-03-27')));
  });

  test('빈 배열 입력 시 빈 배열 반환', () => {
    const result = filterTomorrowCheckIns([], '2026-03-27');
    assert.deepEqual(result, []);
  });

  test('null 입력 시 빈 배열 반환', () => {
    const result = filterTomorrowCheckIns(null, '2026-03-27');
    assert.deepEqual(result, []);
  });

  test('월말 경계: 3월 31일 → 4월 1일 체크인 반환', () => {
    const booking = { propId: 'P-099', guestName: '테스트', checkIn: '2026-04-01T15:00:00', checkOut: '2026-04-03T11:00:00', status: 'confirmed' };
    const result = filterTomorrowCheckIns([booking], '2026-03-31');
    assert.deepEqual(result, [booking]);
  });
});

// ============================================================
// pinDomain.generatePIN
// ============================================================
describe('pinDomain.generatePIN', () => {

  test('6자리 문자열을 반환한다', () => {
    const pin = generatePIN();
    assert.equal(typeof pin, 'string');
    assert.equal(pin.length, 6);
  });

  test('숫자로만 구성된다', () => {
    const pin = generatePIN();
    assert.match(pin, /^\d{6}$/);
  });

  test('000000 ~ 999999 범위 내에 있다', (t) => {
    const draws = [0, 0.9999999];
    const random = t.mock.method(Math, 'random', () => draws.shift());
    assert.equal(generatePIN(), '000000');
    assert.equal(generatePIN(), '999999');
    assert.equal(random.mock.callCount(), 2);
  });

  test('선행 0 패딩 정상 동작 (랜덤 100회 중 6자리 유지)', (t) => {
    const random = t.mock.method(Math, 'random', () => 0.0000425);
    for (let i = 0; i < 100; i++) {
      assert.equal(generatePIN(), '000042');
    }
    assert.equal(random.mock.callCount(), 100);
  });
});

// ============================================================
// pinDomain.calcExpiry
// ============================================================
describe('pinDomain.calcExpiry', () => {

  test('validFrom = checkIn - 1시간', () => {
    const { validFrom } = calcExpiry('2026-03-28T15:00:00', '2026-03-30T11:00:00');
    assert.equal(validFrom, '2026-03-28T14:00:00.000Z');
  });

  test('validUntil = checkOut 그대로', () => {
    const { validUntil } = calcExpiry('2026-03-28T15:00:00', '2026-03-30T11:00:00');
    assert.equal(validUntil, '2026-03-30T11:00:00.000Z');
  });

  test('자정 경계: 00:00 체크인 → validFrom = 전날 23:00', () => {
    const { validFrom } = calcExpiry('2026-03-28T00:00:00', '2026-03-30T11:00:00');
    assert.equal(validFrom, '2026-03-27T23:00:00.000Z');
  });

  test('checkIn 없으면 에러', () => {
    assert.throws(() => calcExpiry('', '2026-03-30T11:00:00'), { message: 'checkIn and checkOut are required' });
  });

  test('checkOut 없으면 에러', () => {
    assert.throws(() => calcExpiry('2026-03-28T15:00:00', ''), { message: 'checkIn and checkOut are required' });
  });

  test('checkOut이 checkIn보다 앞이면 에러', () => {
    assert.throws(
      () => calcExpiry('2026-03-30T11:00:00', '2026-03-28T15:00:00'),
      /after/
    );
  });

  test('잘못된 날짜 문자열이면 에러', () => {
    assert.throws(() => calcExpiry('not-a-date', '2026-03-30T11:00:00'), { message: 'Invalid checkIn date: not-a-date' });
  });
});

// ============================================================
// messageDomain.buildWelcomeMessage
// ============================================================
describe('messageDomain.buildWelcomeMessage', () => {

  const BOOKING = makeCheckinBooking({
    checkIn: "2026-03-28T15:00:00.000Z",
    checkOut: "2026-03-30T11:00:00.000Z",
  });

  const PIN_RECORD = { pin: '492817', validFrom: '2026-03-28T14:00:00.000Z', validUntil: '2026-03-30T11:00:00.000Z' };

  test('게스트 이름이 포함된다', () => {
    const msg = buildWelcomeMessage(BOOKING, PIN_RECORD);
    assert.ok(msg.includes('김민준'));
  });

  test('PIN이 포함된다', () => {
    const msg = buildWelcomeMessage(BOOKING, PIN_RECORD);
    assert.match(msg, /^도어락 PIN: 492817$/m);
  });

  test('WiFi SSID가 포함된다', () => {
    const msg = buildWelcomeMessage(BOOKING, PIN_RECORD);
    assert.match(msg, /^WiFi: ProposGuest_5G \//m);
  });

  test('WiFi 비밀번호가 포함된다', () => {
    const msg = buildWelcomeMessage(BOOKING, PIN_RECORD);
    assert.match(msg, /^WiFi: .+ \/ 1234567890$/m);
  });

  test('문자열을 반환한다', () => {
    const msg = buildWelcomeMessage(BOOKING, PIN_RECORD);
    assert.equal(typeof msg, 'string');
    assert.match(msg, /내일 체크인 안내드립니다\./);
    assert.match(msg, /^체크인: 2026-03-28 15:00 이후 입실 가능합니다\.$/m);
  });

  test('wifi 없어도 에러 없이 동작한다', () => {
    const noWifi = { ...BOOKING, wifi: null };
    const msg = buildWelcomeMessage(noWifi, PIN_RECORD);
    assert.match(msg, /^도어락 PIN: 492817$/m);
    assert.doesNotMatch(msg, /WiFi/);
  });

  test('booking 없으면 에러', () => {
    assert.throws(() => buildWelcomeMessage(null, PIN_RECORD), { message: 'booking is required' });
  });

  test('pinRecord 없으면 에러', () => {
    assert.throws(() => buildWelcomeMessage(BOOKING, null), { message: 'pinRecord is required' });
  });

  test('guestName 없으면 에러', () => {
    const noName = { ...BOOKING, guestName: '' };
    assert.throws(() => buildWelcomeMessage(noName, PIN_RECORD), { message: 'booking.guestName is required' });
  });

  test('pin 없으면 에러', () => {
    assert.throws(() => buildWelcomeMessage(BOOKING, { pin: '' }), { message: 'pinRecord.pin is required' });
  });
});
