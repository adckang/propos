// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s160.checkout-time-change-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·구글 캘린더·담당자 알림·Slack 은 쓰지 않는다(가로챈다).
//
// s160 — 체크아웃 시각을 바꿔도 퇴실 하나에 청소 일정 하나 (DEC-28, 2026-11-30).
//
// 사용자 상황: Airbnb 달력에는 날짜만 있어 퇴실 시각은 설정의 체크아웃 시각으로 붙인다. 청소 일정은 "숙소 + 퇴실 시각"으로 찾으므로,
// 설정을 11시 → 12시로 바꾸면 다음 예약 가져오기가 같은 퇴실을 "12시 퇴실"로 보고 일정을 하나 더 만들었다(옛 11시 일정은 그대로 —
// 같은 날 2개, 둘 다 요청이 나감). 이제는 설정을 저장할 때 요청 전 일정을 새 시간으로 옮기고, 요청·배정된 일정은 담당자에게 간
// 시간 그대로 두고 운영자에게 알리며, 예약 가져오기는 그날 다른 시각의 일정이 있으면 새로 만들지 않고 그 일정을 쓴다.
// 실제 설정 저장 API·실제 예약 가져오기를 실제 SQL(격리 DB)로 끝까지 돌려 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture, actualCleaningModule, installDeliveryIO } from '../helpers/cleaningDeliveryFixture.js';
import { cleaningDeclineFixture } from '../helpers/cleaningDeclineFixture.js';
import { createSessionToken } from '../../server/auth/operatorAuth.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const sync = enabled ? await actualCleaningModule('server/cleaning/_icalSync.js') : null;

const PROPERTY = 'fixture-property';
const ICAL_URL = 'https://example.invalid/airbnb.ics';
const DAY = 86_400_000;
const kstDate = days => new Date(Date.now() + 9 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
const icalDate = days => kstDate(days).replaceAll('-', '');
const at = (days, hour) => new Date(`${kstDate(days)}T${String(hour).padStart(2, '0')}:00:00+09:00`).toISOString();

function feed(reservations) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0',
    ...reservations.flatMap(r => ['BEGIN:VEVENT', `UID:${r.uid}`, `DTSTART;VALUE=DATE:${icalDate(r.in)}`,
      `DTEND;VALUE=DATE:${icalDate(r.out)}`, 'SUMMARY:Reserved', 'END:VEVENT']),
    'END:VCALENDAR'].join('\r\n');
}
// 요청 전(40일 뒤), 배정됨(50일 뒤), 운영자가 취소함(60일 뒤) — 세 퇴실
const BOOKINGS = [{ uid: 'pending@airbnb', in: 38, out: 40 }, { uid: 'assigned@airbnb', in: 48, out: 50 }, { uid: 'cancelled@airbnb', in: 58, out: 60 }];

async function harness() {
  const f = await createCleaningSqlFixture();
  const io = installDeliveryIO();
  globalThis.__cleaningDeliveryIO.slack = async (...args) => { io.calls.slack.push(args); return true; };
  const fixtureFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => (String(url) === ICAL_URL
    ? { ok: true, status: 200, text: async () => feed(BOOKINGS) }
    : fixtureFetch(url, options));
  await f.pool.query(`UPDATE property_cleaning_config SET ical_url=$1, checkout_hour=11, cleaning_duration_hours=3 WHERE property_id=$2`,
    [ICAL_URL, PROPERTY]);
  await f.pool.query('DELETE FROM cleaning_jobs WHERE id=$1', [f.jobId]); // 도구가 만든 지난 날짜 작업은 이 시나리오와 무관
  const kvData = new Map();
  const kv = { get: async key => kvData.get(key) ?? null, set: async (key, value) => { kvData.set(key, value); } };
  return {
    f, io,
    async importReservations() { await sync.syncAllPropertiesIcal(f.pool, { kv }); },
    async jobsOn(days, propertyId = PROPERTY) {
      return (await f.pool.query(`SELECT * FROM cleaning_jobs WHERE property_id=$1 AND (checkout_at AT TIME ZONE 'Asia/Seoul')::date = $2::date ORDER BY checkout_at`,
        [propertyId, kstDate(days)])).rows;
    },
    async currentObligation(uid) {
      return (await f.pool.query(`SELECT o.id FROM property_reservations r JOIN cleaning_obligations o ON o.stay_id=r.stay_id AND o.status='ACTIVE'
        WHERE r.property_id=$1 AND r.reservation_uid=$2`, [PROPERTY, uid])).rows[0]?.id;
    },
    /** 실제 설정 저장 API(대시보드 ⚙설정·청소 관리 › 숙소 설정이 부르는 곳) — SQL 은 격리 DB 로 보낸다 */
    async saveSettings(body, { propertyId = PROPERTY, fixture = {} } = {}) {
      const forward = (text, params) => f.pool.query(text, params);
      const api = await cleaningDeclineFixture({ responses: Array(60).fill(forward), transactions: true, ...fixture });
      try {
        const cookie = 'propos_session=' + createSessionToken(process.env, Date.now(), { role: 'admin' });
        const res = await api.invoke({ method: 'POST', url: '/api/cleaning/properties', body: { property_id: propertyId, name: 'Fixture Property', ...body }, headers: { cookie } });
        assert.deepEqual(api.blocked, [], '외부로 나간 요청 없음');
        assert.deepEqual(api.errors, []);
        return { res, slack: api.slackCalls.map(args => String(args[0])) };
      } finally { api.restore(); }
    },
    requests: () => io.calls.sms.length + io.calls.push.length,
    async close() { globalThis.fetch = fixtureFetch; io.restore(); await f.close(); }, // 늦게 깐 것부터 되돌린다(TCR-04)
  };
}

test('체크아웃 시각 11시 → 12시: 요청 전 일정은 옮기고, 배정된 일정은 그대로 알리며, 다시 가져와도 같은 날 일정이 늘지 않는다', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations();
    for (const days of [40, 50, 60]) assert.equal((await h.jobsOn(days)).length, 1, `${days}일 뒤 일정 하나`);
    // 50일 뒤는 담당자가 배정됨, 60일 뒤는 운영자가 취소함
    await h.f.pool.query(`UPDATE cleaning_jobs SET status='ASSIGNED', assigned_cleaner_id=$1 WHERE id=$2`, [h.f.cleanerId, (await h.jobsOn(50))[0].id]);
    await h.f.pool.query(`UPDATE cleaning_jobs SET status='CANCELLED' WHERE id=$1`, [(await h.jobsOn(60))[0].id]);

    const { res, slack } = await h.saveSettings({ checkout_hour: 12, cleaning_duration_hours: 3 });
    assert.equal(res.code, 200);
    assert.equal(res.body.checkout_hour, 12);
    assert.deepEqual(res.body.slot_change, { moved: 1, kept: 1 });

    const [pending] = await h.jobsOn(40);
    assert.equal(new Date(pending.checkout_at).toISOString(), at(40, 12), '요청 전 일정은 새 체크아웃 시각으로');
    assert.equal(new Date(pending.cleaning_start_at).toISOString(), at(40, 12));
    assert.equal(new Date(pending.cleaning_end_at).toISOString(), at(40, 15), '청소 시간(3시간)도 새로');
    const [assigned] = await h.jobsOn(50);
    assert.equal(new Date(assigned.checkout_at).toISOString(), at(50, 11), '배정된 일정은 담당자가 예약한 시간 그대로');
    assert.equal(assigned.status, 'ASSIGNED');
    assert.equal(slack.length, 1, '운영자에게 한 번 알림');
    assert.match(slack[0], /청소 시간대가 12시~15시로 바뀌었어요 — 요청 전 청소 일정 1건을 새 시간으로 옮겼어요/);
    const [, m, d] = kstDate(50).split('-');
    assert.match(slack[0], new RegExp(`옛 시간 그대로 둔 청소 일정 1건 — 담당자와 시간을 맞춰 주세요: ${Number(m)}/${Number(d)}\\(Fixture Cleaner 배정\\)`));

    // 다음 예약 가져오기(퇴실이 12시로 보인다) — 같은 날 일정이 늘지 않고, 그날 일정이 지금 퇴실 의무를 가리킨다
    await h.importReservations();
    await h.importReservations(); // 하루 두 번 + 화면 15분마다 — 여러 번 가져와도 그대로
    for (const days of [40, 50, 60]) assert.equal((await h.jobsOn(days)).length, 1, `${days}일 뒤 일정은 여전히 하나`);
    assert.equal((await h.jobsOn(40))[0].cleaning_obligation_id, await h.currentObligation('pending@airbnb'));
    assert.equal((await h.jobsOn(50))[0].cleaning_obligation_id, await h.currentObligation('assigned@airbnb'), '배정된 일정도 지금 퇴실에 잇는다(미배정 오경보 없음)');
    assert.equal((await h.jobsOn(50))[0].status, 'ASSIGNED');
    assert.equal((await h.jobsOn(60))[0].status, 'CANCELLED', '운영자가 취소한 날을 시각만 바뀌었다고 되살리지 않는다');
    assert.equal(h.requests(), 0, '담당자에게 새 요청이 나가지 않는다');
  } finally { await h.close(); }
});

test('새 퇴실 의무로 이을 때 이력에 그때 배정 상태를 남긴다 — 배정 완료·청소 완료는 담당자와 함께 배정, 요청 전은 미배정', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations();
    // 50일 뒤는 청소를 마친 것으로(작업 번호가 붙은 배정 기록이 시작 시 담당자 없음 판단의 근거가 된다, MP-Q1 ②)
    const [finished] = await h.jobsOn(50);
    await h.f.pool.query(`UPDATE cleaning_jobs SET status='COMPLETED', assigned_cleaner_id=$1 WHERE id=$2`, [h.f.cleanerId, finished.id]);
    // 설정 저장을 거치지 않고 체크아웃 시각만 12시로 — 다음 가져오기가 옛 의무를 닫고 새 의무로 그날 일정을 잇는다
    await h.f.pool.query(`UPDATE property_cleaning_config SET checkout_hour=12 WHERE property_id=$1`, [PROPERTY]);
    await h.importReservations();
    const rebound = async job => (await h.f.pool.query(
      `SELECT assignment_state, assigned_cleaner_id FROM cleaning_assignment_history
        WHERE cleaning_job_id=$1 AND change_reason='JOB_REBOUND'`, [job.id])).rows;
    assert.deepEqual(await rebound(finished), [{ assignment_state: 'ASSIGNED', assigned_cleaner_id: h.f.cleanerId }], '청소 완료는 배정');
    assert.equal((await h.jobsOn(50))[0].cleaning_obligation_id, await h.currentObligation('assigned@airbnb'));
    const [pending] = await h.jobsOn(40);
    assert.equal(pending.cleaning_obligation_id, await h.currentObligation('pending@airbnb'));
    assert.deepEqual(await rebound(pending), [], '요청 전은 새 의무의 "생김(미배정)"과 같아 따로 남기지 않는다');
  } finally { await h.close(); }
});

test('청소 시간만 바꾸면(3 → 4시간) 요청 전 일정의 끝 시각만 바뀌고, 체크아웃 시각이 같은 배정된 일정은 알리지 않는다', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations();
    await h.f.pool.query(`UPDATE cleaning_jobs SET status='ASSIGNED', assigned_cleaner_id=$1 WHERE id=$2`, [h.f.cleanerId, (await h.jobsOn(50))[0].id]);
    const { res, slack } = await h.saveSettings({ checkout_hour: 11, cleaning_duration_hours: 4 });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.slot_change, { moved: 2, kept: 0 }, '요청 전 일정 둘(40·60일 뒤)의 끝 시각');
    for (const [days, status, endHour] of [[40, 'PENDING', 15], [50, 'ASSIGNED', 14], [60, 'PENDING', 15]]) {
      const [job] = await h.jobsOn(days);
      assert.equal(job.status, status, `${days}일 뒤 일정 상태`);
      assert.equal(new Date(job.checkout_at).toISOString(), at(days, 11));
      assert.equal(new Date(job.cleaning_start_at).toISOString(), at(days, 11));
      assert.equal(new Date(job.cleaning_end_at).toISOString(), at(days, endHour));
    }
    assert.doesNotMatch(slack[0], /옛 시간 그대로 둔/);
    await h.importReservations();
    for (const days of [40, 50, 60]) assert.equal((await h.jobsOn(days)).length, 1);
  } finally { await h.close(); }
});

test('체크아웃 시각·청소 시간이 그대로면(다른 칸만 저장) 일정을 건드리지 않고 알리지도 않는다', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations();
    const before = (await h.jobsOn(40))[0];
    const { res, slack } = await h.saveSettings({ checkout_hour: 11, cleaning_duration_hours: 3, host_phone: '010-0000-0000' });
    assert.equal(res.code, 200);
    assert.equal(res.body.slot_change, undefined);
    assert.deepEqual(slack, []);
    assert.equal(new Date((await h.jobsOn(40))[0].updated_at).getTime(), new Date(before.updated_at).getTime());
  } finally { await h.close(); }
});

test('이 규칙 전에 생긴 같은 날 두 일정(옛 11시·지금 12시)이 있어도 예약 가져오기가 멈추지 않는다 — 지금 시각의 일정을 쓰고 나머지 퇴실도 처리한다', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations(); // 11시 일정 셋
    // 예전 코드처럼: 설정만 12시로 바뀌고 40일 뒤엔 12시 일정이 하나 더 생겨 있다(요청 전 둘)
    await h.f.pool.query(`UPDATE property_cleaning_config SET checkout_hour=12 WHERE property_id=$1`, [PROPERTY]);
    await h.f.pool.query(`INSERT INTO cleaning_jobs(property_id,reservation_uid,checkout_at,cleaning_start_at,cleaning_end_at,source,data_origin)
      VALUES($1,'pending@airbnb',$2,$2,$3,'MONTHLY_BATCH','REAL')`, [PROPERTY, at(40, 12), at(40, 15)]);
    await h.f.pool.query(`DELETE FROM cleaning_jobs WHERE property_id=$1 AND (checkout_at AT TIME ZONE 'Asia/Seoul')::date = $2::date`, [PROPERTY, kstDate(60)]);

    await h.importReservations();
    const day40 = await h.jobsOn(40);
    assert.equal(day40.length, 2, '이미 있던 두 일정은 그대로(정리는 운영자 몫) — 하나 더 생기지 않는다');
    assert.equal(day40.find(j => new Date(j.checkout_at).toISOString() === at(40, 12)).cleaning_obligation_id,
      await h.currentObligation('pending@airbnb'), '지금 시각(12시)의 일정을 지금 퇴실에 잇는다');
    assert.equal((await h.jobsOn(60)).length, 1, '뒤의 퇴실도 계속 처리한다(60일 뒤 일정이 새로 생김)');
  } finally { await h.close(); }
});

test('이름을 바꾸며 체크아웃 시각도 바꾸면 바꾸기 전 이름의 값과 비교해 요청 전 일정을 옮긴다', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations();
    const cacheCleared = [];
    const { res, slack } = await h.saveSettings({ checkout_hour: 12, cleaning_duration_hours: 3, previous_property_id: PROPERTY }, {
      propertyId: 'Renamed Property',
      fixture: { calendar: { kv: { del: async key => { cacheCleared.push(key); return 1; }, keys: async () => [] } } }, // 지울 KV 캐시가 없다 — 옛 상태 캐시 코드는 2026-12-14에 지웠다
    });
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.slot_change, { moved: 3, kept: 0 });
    assert.equal(new Date((await h.jobsOn(40, 'Renamed Property'))[0].checkout_at).toISOString(), at(40, 12));
    assert.equal(slack.length, 1);
    assert.deepEqual(cacheCleared, []);
  } finally { await h.close(); }
});

test('그날 새 시간 자리에 취소된 일정이 있어 못 옮긴 요청 전 일정은 알리고, 다음 가져오기는 살아 있는 그 일정을 지금 퇴실에 잇는다', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations();
    await h.f.pool.query(`INSERT INTO cleaning_jobs(property_id,checkout_at,cleaning_start_at,cleaning_end_at,source,data_origin,status)
      VALUES($1,$2,$2,$3,'MONTHLY_BATCH','REAL','CANCELLED')`, [PROPERTY, at(40, 12), at(40, 15)]);
    const { res, slack } = await h.saveSettings({ checkout_hour: 12, cleaning_duration_hours: 3 });
    assert.deepEqual(res.body.slot_change, { moved: 2, kept: 1 });
    assert.match(slack[0], /요청 전 — 못 옮김, 확인 필요/);
    await h.importReservations();
    const day40 = await h.jobsOn(40);
    assert.equal(day40.length, 2, '새로 만들지 않는다');
    const live = day40.find(j => j.status === 'PENDING');
    assert.equal(new Date(live.checkout_at).toISOString(), at(40, 11));
    assert.equal(live.cleaning_obligation_id, await h.currentObligation('pending@airbnb'), '취소된 12시 일정이 아니라 살아 있는 11시 일정에 잇는다');
    assert.equal(day40.find(j => j.status === 'CANCELLED').cleaning_obligation_id, null);
  } finally { await h.close(); }
});

test('첫 요청이 이미 시작된(재시도 대기) 요청 전 일정은 옮기지 않는다 — 옮기면 그 요청이 "일정이 바뀜"으로 멈춘다', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    await h.importReservations();
    const [job] = await h.jobsOn(40);
    await h.f.pool.query(`INSERT INTO cleaning_notifs(job_id,cleaner_id,tier,token,initial_delivery_state,initial_delivery_data)
      VALUES($1,$2,'VIP_1','RTRY01','RETRYABLE',$3::jsonb)`, [job.id, h.f.cleanerId, JSON.stringify({
      kind: 'INITIAL_REQUEST', payload: {}, cleaner: { id: h.f.cleanerId }, expectedStatus: 'PENDING', nextStatus: 'NOTIFYING_VIP_1',
      attempts: 1, propertyId: PROPERTY, checkoutAt: job.checkout_at, cleaningStartAt: job.cleaning_start_at,
      nextAttemptAt: new Date(Date.now() + 120_000).toISOString() })]);
    const { res, slack } = await h.saveSettings({ checkout_hour: 12, cleaning_duration_hours: 3 });
    assert.deepEqual(res.body.slot_change, { moved: 2, kept: 1 });
    assert.equal(new Date((await h.jobsOn(40))[0].checkout_at).toISOString(), at(40, 11), '그대로');
    assert.match(slack[0], /요청 전 — 못 옮김, 확인 필요/);
  } finally { await h.close(); }
});

test('취소된 옛 예약의 일정은 그날 새 예약의 청소를 막지 않는다(체크아웃 시각이 바뀐 뒤에도)', { skip: !enabled }, async () => {
  const h = await harness();
  try {
    // 70일 뒤: 예전 예약(11시 퇴실)이 취소돼 운영자가 그 청소도 취소해 둠 → 그 뒤 체크아웃 시각이 12시로 바뀜 → 그날 새 예약
    await h.f.pool.query(`INSERT INTO property_reservations(property_id,reservation_uid,check_in,check_out,status,source_system,data_origin)
      VALUES($1,'old@airbnb',$2,$3,'CANCELLED','AIRBNB_ICAL','REAL')`, [PROPERTY, at(68, 15), at(70, 11)]);
    await h.f.pool.query(`INSERT INTO cleaning_jobs(property_id,reservation_uid,checkout_at,cleaning_start_at,cleaning_end_at,source,data_origin,status)
      VALUES($1,'old@airbnb',$2,$2,$3,'MONTHLY_BATCH','REAL','CANCELLED')`, [PROPERTY, at(70, 11), at(70, 14)]);
    await h.f.pool.query(`UPDATE property_cleaning_config SET checkout_hour=12 WHERE property_id=$1`, [PROPERTY]);
    BOOKINGS.push({ uid: 'new@airbnb', in: 68, out: 70 });
    try { await h.importReservations(); } finally { BOOKINGS.pop(); }
    const live = (await h.jobsOn(70)).filter(j => j.status !== 'CANCELLED');
    assert.equal(live.length, 1, '새 예약의 청소 일정이 생긴다');
    assert.equal(new Date(live[0].checkout_at).toISOString(), at(70, 12));
  } finally { await h.close(); }
});
