import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const enabled = !!process.env.PGLITE_TEST_ROOT;
const schema = new URL('../../data/schema-cleaning.sql', import.meta.url);
const migration = new URL('../../data/migrate-operators.sql', import.meta.url);

async function database(t, migrated) {
  const entry = resolve(process.env.PGLITE_TEST_ROOT, 'node_modules/@electric-sql/pglite/dist/index.js');
  const { PGlite } = await import(pathToFileURL(entry));
  const db = await PGlite.create();
  t.after(() => db.close());
  if (migrated) {
    await db.exec('CREATE TABLE property_cleaning_config (property_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE)');
  }
  await db.exec(await readFile(migrated ? migration : schema, 'utf8'));
  return db;
}

const insertOperator = (db, email) => db.query(
  "INSERT INTO operators (email,password_hash) VALUES ($1,'fixture-hash') RETURNING id,active",
  [email],
);

for (const migrated of [false, true]) {
  const install = migrated ? '기존 DB 마이그레이션' : '신규 설치';

  test(`SQL (${install}): 이메일은 소문자로 유일하고 비밀번호 칼럼은 해시만 둔다`, { skip: !enabled }, async t => {
    const db = await database(t, migrated);
    const { rows: [operator] } = await insertOperator(db, 'fixture@example.invalid');
    assert.equal(operator.active, true, '새 운영자는 기본으로 활성 상태');
    await assert.rejects(insertOperator(db, 'fixture@example.invalid'),
      { code: '23505', constraint: 'operators_email_unique' });
    await assert.rejects(insertOperator(db, 'Upper@example.invalid'), { code: '23514' });
    await assert.rejects(db.query('UPDATE operators SET active=NULL WHERE id=$1', [operator.id]),
      { code: '23502', column: 'active' });
    const { rows } = await db.query(`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='operators'
        AND column_name LIKE 'password%'
      ORDER BY column_name`);
    assert.deepEqual(rows, [{ column_name: 'password_hash' }]);
  });

  test(`SQL (${install}): 숙소 배정은 계정·숙소 쌍별로 유일하며 이름 변경과 삭제를 따라간다`, { skip: !enabled }, async t => {
    const db = await database(t, migrated);
    const { rows: [first] } = await insertOperator(db, 'first@example.invalid');
    const { rows: [second] } = await insertOperator(db, 'second@example.invalid');
    await db.exec("INSERT INTO property_cleaning_config (property_id,name) VALUES ('A','A'),('B','B')");
    const grant = (operator, property) => db.query(
      'INSERT INTO operator_properties (operator_id,property_id) VALUES ($1,$2)', [operator.id, property]);
    const assignments = async operator => (await db.query(
      'SELECT property_id FROM operator_properties WHERE operator_id=$1 ORDER BY property_id', [operator.id]
    )).rows.map(row => row.property_id);
    await grant(first, 'A');
    await grant(first, 'B');
    await grant(second, 'B');
    await assert.rejects(grant(first, 'A'), { code: '23505' });

    await db.query("UPDATE property_cleaning_config SET property_id='Renamed A', name='Renamed A' WHERE property_id='A'");
    assert.deepEqual(await assignments(first), ['B', 'Renamed A']);
    await db.query("DELETE FROM property_cleaning_config WHERE property_id='Renamed A'");
    assert.deepEqual(await assignments(first), ['B']);
    await db.query('DELETE FROM operators WHERE id=$1', [first.id]);
    assert.deepEqual(await assignments(first), []);
    assert.deepEqual(await assignments(second), ['B']);
  });
}
