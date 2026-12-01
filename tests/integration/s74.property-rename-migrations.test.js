import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { renamePropertyId, RENAMED_TABLES } from '../../src/infrastructure/propertyRenameRepository.js';

const enabled = !!process.env.PGLITE_TEST_ROOT;
const readSql = name => readFile(new URL(`../../data/${name}.sql`, import.meta.url), 'utf8');
const oldName = '기존 숙소';
const newName = '변경한 숙소';
const propertyKeys = {
  property_reservations: 'property_reservations_property_fk',
  cleaning_jobs: 'cleaning_jobs_property_fk',
  property_calendar_blockers: 'property_calendar_blockers_property_fk',
  events: 'events_property_fk',
};
const reservationKey = 'cleaning_jobs_reservation_fk';
const migrationKeys = [...Object.values(propertyKeys), reservationKey];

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

async function dropPropertyKeys(db) {
  for (const [table, constraint] of Object.entries(propertyKeys)) {
    await db.exec(`ALTER TABLE ${table} DROP CONSTRAINT ${constraint}`);
  }
  await db.exec(`ALTER TABLE cleaning_jobs DROP CONSTRAINT ${reservationKey}`);
}

async function expectMigrationKeys(db, validated) {
  const { rows } = await db.query(`
    SELECT conname, confupdtype, convalidated, condeferrable, condeferred
      FROM pg_constraint WHERE conname = ANY($1::text[]) ORDER BY conname`, [migrationKeys]);
  assert.deepEqual(rows, [...migrationKeys].sort().map(name => ({
    conname: name, confupdtype: 'c', convalidated: validated,
    condeferrable: name === reservationKey, condeferred: name === reservationKey,
  })));
}

async function seedHistory(db) {
  await db.query('INSERT INTO property_cleaning_config (property_id,name) VALUES ($1,$1)', [oldName]);
  await db.query(`INSERT INTO property_reservations (property_id,reservation_uid,check_in,check_out,source_system)
    VALUES ($1,'valid-booking','2026-10-01T06:00Z','2026-10-03T02:00Z','AIRBNB_ICAL')`, [oldName]);
  await db.query(`INSERT INTO cleaning_jobs (property_id,reservation_uid,checkout_at,cleaning_start_at,source,source_ref)
    VALUES ($1,'valid-booking','2026-10-03T02:00Z','2026-10-03T02:00Z','MONTHLY_BATCH','valid-source')`, [oldName]);
  await db.query("INSERT INTO property_calendar_blockers (property_id,block_date,event_id) VALUES ($1,'2026-10-03','blocker')", [oldName]);
  await db.query("INSERT INTO events (property_id,type,device_time) VALUES ($1,'CHECKOUT_DETECTED','2026-10-03T02:00Z')", [oldName]);
  await db.query(`WITH added_operator AS (
    INSERT INTO operators (email,password_hash) VALUES ('operator@example.invalid','fixture-hash') RETURNING id
  )
  INSERT INTO operator_properties (operator_id,property_id) SELECT id,$1 FROM added_operator`, [oldName]);
}

async function upgradeLegacyKeys(db) {
  await db.exec(`ALTER TABLE events ADD CONSTRAINT events_property_fk
    FOREIGN KEY (property_id) REFERENCES property_cleaning_config(property_id)`);
  await db.query(`INSERT INTO cleaning_jobs (property_id,reservation_uid,checkout_at,cleaning_start_at,source,source_ref)
    VALUES ($1,'legacy-with-source','2026-10-04T02:00Z','2026-10-04T02:00Z','MONTHLY_BATCH','stored-source'),
           ($1,'legacy-without-source','2026-10-05T02:00Z','2026-10-05T02:00Z','MONTHLY_BATCH',NULL)`, [oldName]);
  const migration = await readSql('migrate-property-fk-cascade');
  await db.exec(migration);
  await db.exec(migration);
  const { rows } = await db.query('SELECT reservation_uid,source_ref FROM cleaning_jobs ORDER BY checkout_at');
  assert.deepEqual(rows, [
    { reservation_uid: 'valid-booking', source_ref: 'valid-source' },
    { reservation_uid: null, source_ref: 'stored-source | legacy_reservation_uid:legacy-with-source' },
    { reservation_uid: null, source_ref: 'legacy_reservation_uid:legacy-without-source' },
  ]);
}

for (const migrated of [false, true]) {
  const install = migrated ? '기존 DB 마이그레이션' : '신규 설치';

  test(`SQL (${install}): 숙소 이름 변경이 전체 이력과 운영자 권한에 전파되고 이전 건수가 정확하다`, { skip: !enabled }, async t => {
    const db = await database(t);
    if (migrated) await dropPropertyKeys(db);
    await seedHistory(db);
    if (migrated) await upgradeLegacyKeys(db);
    await expectMigrationKeys(db, !migrated);

    const pool = { connect: async () => ({
      async query(sql, params) {
        const { rows, affectedRows } = await db.query(sql, params);
        return { rows, rowCount: affectedRows ?? rows.length };
      },
      release() {},
    }) };
    const moved = { property_cleaning_config: 1, property_reservations: 1, cleaning_jobs: migrated ? 3 : 1,
      property_calendar_blockers: 1, events: 1 };
    assert.deepEqual(await renamePropertyId(pool, oldName, newName), { ok: true, moved });
    assert.deepEqual((await db.query('SELECT property_id,name FROM property_cleaning_config')).rows,
      [{ property_id: newName, name: newName }]);
    for (const [table, count] of Object.entries({ ...moved, operator_properties: 1 })) {
      const { rows } = await db.query(`SELECT property_id FROM ${table}`);
      assert.deepEqual(rows, Array.from({ length: count }, () => ({ property_id: newName })), table);
    }
  });
}

test('SQL: 출처 마이그레이션은 기존 고아 이벤트를 보존하고 새 고아 이벤트는 거절한다', { skip: !enabled }, async t => {
  const db = await database(t);
  await dropPropertyKeys(db);
  await db.exec("INSERT INTO events (property_id,type,device_time) VALUES ('old-orphan','CHECKOUT_DETECTED','2026-10-03T02:00Z')");
  await db.exec(await readSql('migrate-source-aware-data'));
  await expectMigrationKeys(db, false);

  await assert.rejects(db.query("INSERT INTO events (property_id,type,device_time) VALUES ('new-orphan','CHECKOUT_DETECTED','2026-10-03T02:00Z')"),
    { code: '23503', constraint: 'events_property_fk' });
  assert.deepEqual((await db.query('SELECT property_id FROM events')).rows, [{ property_id: 'old-orphan' }]);
});

test('SQL: 월별 요약 폐기는 데이터나 의존 객체가 있으면 중단하고 빈 테이블만 제거한다', { skip: !enabled }, async t => {
  const db = await database(t);
  const exists = async () => (await db.query("SELECT to_regclass('monthly_summaries') IS NOT NULL AS present")).rows[0].present;
  assert.equal(await exists(), false, '신규 설치에는 월별 요약 테이블이 없다');
  assert.ok(!RENAMED_TABLES.includes('monthly_summaries'));
  const migration = await readSql('migrate-drop-monthly-summaries');
  await db.exec('CREATE TABLE monthly_summaries (id INT); INSERT INTO monthly_summaries VALUES (1)');
  await assert.rejects(db.exec(migration), { code: 'P0001' });
  assert.deepEqual((await db.query('SELECT id FROM monthly_summaries')).rows, [{ id: 1 }]);
  await db.exec('DELETE FROM monthly_summaries; CREATE VIEW archive_reader AS SELECT id FROM monthly_summaries');
  await assert.rejects(db.exec(migration), { code: '2BP01' });
  assert.equal(await exists(), true);
  await db.exec('DROP VIEW archive_reader');
  await db.exec(migration);
  await db.exec(migration);
  assert.equal(await exists(), false);
});
