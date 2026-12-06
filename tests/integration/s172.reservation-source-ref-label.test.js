// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s172.reservation-source-ref-label.test.js
// RF-63 정리 SQL 연습 — 예약 행 source_ref 에 복사된 캘린더 주소(비밀 토큰이 든 URL)를 이름표 `ical:<숙소>` 로 바꾼다.
// 운영 DB·외부 요청 없음. 운영 DB 적용은 2026-12-06 사용자 승인으로 끝났다(error_observability.md 10.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const enabled = !!process.env.PGLITE_TEST_ROOT;
const readSql = name => readFile(new URL(`../../data/${name}.sql`, import.meta.url), 'utf8');
const SECRET = 'fixture-secret-token';
const FEED = `https://www.airbnb.example/calendar/ical/123.ics?s=${SECRET}`;
const REAL = '실제 숙소';
const SIM = '가상 숙소';
const STAMP = '2026-11-01T00:00:00.000Z';

async function database(t) {
  const dist = resolve(process.env.PGLITE_TEST_ROOT, 'node_modules/@electric-sql/pglite/dist');
  const { PGlite } = await import(pathToFileURL(resolve(dist, 'index.js')));
  const { pgcrypto } = await import(pathToFileURL(resolve(dist, 'contrib/pgcrypto.js')));
  const db = await PGlite.create({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await db.exec(await readSql('schema-cleaning'));
  await db.exec(await readSql('schema'));
  return db;
}

async function seed(db) {
  await db.query(`INSERT INTO property_cleaning_config (property_id,name,ical_url) VALUES ($1,$1,$2)`, [REAL, FEED]);
  await db.query(`INSERT INTO property_cleaning_config (property_id,name,data_origin,source_system) VALUES ($1,$1,'SIMULATED','SIMULATED_FIXTURE')`, [SIM]);
  const insert = (property, uid, checkIn, checkOut, sourceSystem, sourceRef, origin = 'REAL') => db.query(
    `INSERT INTO property_reservations
       (property_id,reservation_uid,guest_name,check_in,check_out,source_system,source_ref,raw_data,data_origin,
        first_seen_at,last_seen_at,created_at,updated_at)
     VALUES ($1,$2,'손님',$3,$4,$5,$6,$7,$8,$9,$9,$9,$9)`,
    [property, uid, checkIn, checkOut, sourceSystem, sourceRef, { uid }, origin, STAMP]);
  // 동기화가 주소를 복사해 둔 행 — 지난 예약(피드에서 빠짐)과 다가올 예약
  await insert(REAL, 'past-url', '2026-09-01T06:00Z', '2026-09-03T02:00Z', 'AIRBNB_ICAL', FEED);
  await insert(REAL, 'future-url', '2027-01-10T06:00Z', '2027-01-12T02:00Z', 'AIRBNB_ICAL', FEED);
  // 숙소 설정의 주소는 앞뒤 공백을 다듬지 않고 저장된다 — 동기화는 그대로 복사했다
  await insert(REAL, 'spaced-url', '2026-08-01T06:00Z', '2026-08-03T02:00Z', 'AIRBNB_ICAL', ` ${FEED}`);
  // 그대로 둬야 하는 행 — 이미 이름표, 출처 없음, 가상 숙소, 다른 출처의 행(범위 밖)
  await insert(REAL, 'labelled', '2026-10-01T06:00Z', '2026-10-03T02:00Z', 'AIRBNB_ICAL', `ical:${REAL}`);
  await insert(REAL, 'no-ref', '2026-10-05T06:00Z', '2026-10-07T02:00Z', 'AIRBNB_ICAL', null);
  await insert(SIM, 'sim', '2026-10-01T06:00Z', '2026-10-03T02:00Z', 'SIMULATED_FIXTURE', 'fixture:sim', 'SIMULATED');
  await insert(REAL, 'manual', '2026-10-10T06:00Z', '2026-10-12T02:00Z', 'MANUAL', 'https://example.invalid/manual');
}

const snapshot = async db => (await db.query(
  `SELECT property_id, reservation_uid, guest_name, check_in, check_out, status, source_system, source_ref, raw_data,
          data_origin, first_seen_at, last_seen_at, created_at, updated_at
     FROM property_reservations ORDER BY property_id, reservation_uid`)).rows;

test('RF-63 정리: 캘린더 주소가 든 예약 행만 이름표로 — 다른 칸·다른 행·숙소 설정은 그대로', { skip: !enabled }, async t => {
  const db = await database(t);
  await seed(db);
  const before = await snapshot(db);

  await db.exec(await readSql('migrate-reservation-source-ref-label'));
  const after = await snapshot(db);

  const byUid = rows => Object.fromEntries(rows.map(row => [row.reservation_uid, row]));
  const was = byUid(before);
  const now = byUid(after);
  assert.equal(now['past-url'].source_ref, `ical:${REAL}`, '피드에서 빠진 지난 예약도 이름표로');
  assert.equal(now['future-url'].source_ref, `ical:${REAL}`);
  assert.equal(now['spaced-url'].source_ref, `ical:${REAL}`, '앞에 공백이 붙은 주소도');
  for (const uid of ['past-url', 'future-url', 'spaced-url']) {
    // source_ref 말고는 한 칸도 바뀌지 않는다 — updated_at 도(예약 내용은 바뀌지 않았다)
    assert.deepEqual({ ...now[uid], source_ref: null }, { ...was[uid], source_ref: null }, uid);
  }
  for (const uid of ['labelled', 'no-ref', 'sim', 'manual']) assert.deepEqual(now[uid], was[uid], `${uid} 는 그대로`);

  const leaked = await db.query(`SELECT count(*)::int AS n FROM property_reservations WHERE source_ref LIKE '%' || $1 || '%'
                                   AND source_system = 'AIRBNB_ICAL'`, [SECRET]);
  assert.equal(leaked.rows[0].n, 0, '캘린더 동기화 행에 비밀 토큰이 남지 않는다');
  const config = await db.query('SELECT ical_url FROM property_cleaning_config WHERE property_id=$1', [REAL]);
  assert.equal(config.rows[0].ical_url, FEED, '캘린더 주소의 정본(숙소 설정)은 그대로');
});

test('RF-63 정리: 다시 실행해도 바뀌는 행이 없다', { skip: !enabled }, async t => {
  const db = await database(t);
  await seed(db);
  await db.exec(await readSql('migrate-reservation-source-ref-label'));
  const once = await snapshot(db);
  await db.exec(await readSql('migrate-reservation-source-ref-label'));
  assert.deepEqual(await snapshot(db), once);
});
