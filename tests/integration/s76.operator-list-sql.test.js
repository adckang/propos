import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listOperators } from '../../server/auth/operatorAdmin.js';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';

test('운영자 목록은 배정 숙소와 공개 필드만 반환한다', {
  skip: !(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL),
}, async t => {
  const fixture = await createCleaningSqlFixture();
  t.after(() => fixture.close());
  const { pool } = fixture;
  const { rows: [assigned, unassigned] } = await pool.query(`
    INSERT INTO operators (email,name,password_hash,active,created_at)
    VALUES ('assigned@example.invalid','Assigned','fixture-hash-1',true,'2026-10-01T00:00:00Z'),
           ('unassigned@example.invalid',NULL,'fixture-hash-2',false,'2026-10-02T00:00:00Z')
    RETURNING id,email,name,active,created_at`);
  await pool.query(`
    INSERT INTO property_cleaning_config (property_id, name, data_origin)
    VALUES ('fixture-property-z', 'Second fixture property', 'REAL')`);
  await pool.query(`
    INSERT INTO operator_properties (operator_id,property_id)
    VALUES ($1,'fixture-property-z'), ($1,'fixture-property')`, [assigned.id]);

  const expected = [
    { ...assigned, property_ids: ['fixture-property', 'fixture-property-z'] },
    { ...unassigned, property_ids: [] },
  ];
  const response = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
  const db = { async query(sql, params) {
    const result = await pool.query(sql, params);
    assert.deepEqual(result.rows, expected, '목록 SQL은 공개 필드와 배정 숙소만 조회한다');
    return result;
  } };
  await listOperators(db, response);
  assert.equal(response.code, 200);
  assert.deepEqual(response.body, expected);
});
