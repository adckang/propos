import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Pool } from 'pg';
import eventsHandler from '../../api/events/[...slug].js';
import { event, request } from '../helpers/eventApiFixture.js';
import { useEnv } from '../helpers/sandbox.js';
import { takeRequestId } from '../helpers/errorEnvelope.js';

function assertNoEffects(result) {
  for (const effect of ['calls', 'notices', 'cache', 'noiseSignals', 'vacantEnergySignals', 'deviceOfflineSignals', 'guestComplaintSignals']) {
    assert.deepEqual(result[effect], [], effect);
  }
}

async function assertVercelWriteAuth(t) {
  const secret = 'fixture-pi-key';
  useEnv(t, {
    PROPOS_AUTH_MODE: 'enforce',
    PROPOS_ADMIN_PASSWORD: 'fixture-admin-password',
    PROPOS_SESSION_SECRET: 'fixture-session-secret-for-tests',
    PROPOS_DATA_PROFILE: 'hybrid',
    PROPOS_PI_SECRET: secret,
    POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none',
  });
  const query = t.mock.method(Pool.prototype, 'query', async () => assert.fail('invalid requests must not reach SQL'));
  t.mock.method(Pool.prototype, 'end', async () => {});
  for (const [headers, code, body] of [
    [{}, 401, { error: 'Unauthorized', code: 'AUTH_REQUIRED' }],
    [{ 'x-pi-secret': secret }, 400, { error: 'Missing required fields: type, property_id, device_time', code: 'VALIDATION_FAILED' }],
  ]) {
    const req = Object.assign(Readable.from([Buffer.from('{}')]), {
      method: 'POST', url: '/api/events/write', query: { slug: ['write'] }, headers,
    });
    const res = {
      status(value) { this.code = value; return this; },
      json(value) { this.body = takeRequestId(value); },
    };
    await eventsHandler(req, res);
    assert.equal(res.code, code);
    assert.deepEqual(res.body, body);
  }
  assert.equal(query.mock.callCount(), 0);
}

describe('RF-06.1: both actual machine-ingestion branches require the existing Pi secret', () => {
  for (const action of ['', 'write']) {
    for (const [label, options] of [
      ['missing request secret', { secret: null }],
      ['wrong request secret', { secret: 'wrong-fixture-key' }],
      ['unconfigured server secret', { serverSecret: null }],
    ]) {
      test(`${action || 'root'} rejects ${label} before SQL or side effects`, async () => {
        const result = await request(action, event, options);
        assert.equal(result.res.code, 401);
        assert.deepEqual(result.res.body, { error: 'Unauthorized' });
        assertNoEffects(result);
      });
    }
    test(`${action || 'root'} rejects unauthenticated malformed input before validation`, async () => {
      const result = await request(action, null, { secret: null, raw: '{' });
      assert.equal(result.res.code, 401);
      assert.deepEqual(result.res.body, { error: 'Unauthorized' });
      assertNoEffects(result);
    });
    test(`${action || 'root'} keeps authenticated processing and DEMO behavior`, async t => {
      const valid = await request(action, event);
      assert.equal(valid.res.code, action ? 200 : 201);
      const inserts = valid.calls.filter(({ sql }) => /INSERT INTO events\b/.test(sql));
      assert.equal(inserts.length, 1);
      const [id, ...values] = inserts[0].params;
      assert.deepEqual(values, [
        'fixture-ingestion-property', 'check_in_detected', false,
        action ? new Date('2026-11-09T03:00:00.000Z') : '2026-11-09T03:00:00.000Z',
        null, 'HA_WATCHER', `ingest:event:${id}`,
      ]);
      const updates = valid.calls.filter(({ sql }) => /UPDATE events\b/.test(sql));
      if (action) {
        assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
        assert.deepEqual(valid.res.body, { inserted: true, id });
        assert.deepEqual(updates, []);
        assert.deepEqual(valid.notices, []);
        assert.deepEqual(valid.cache, []);
      } else {
        assert.equal(id, '123e4567-e89b-42d3-a456-426614174000');
        assert.deepEqual(valid.res.body, { status: 'inserted', id });
        assert.deepEqual(valid.notices, [[id, 'fixture-ingestion-property', 'check_in_detected']]);
        assert.deepEqual(valid.cache, [[
          'state:fixture-ingestion-property', '{"mainStatus":"OCCUPIED","subStatus":"GOOD_CONDITION"}', { ex: 300 },
        ]]);
        assert.equal(updates.length, 1);
        const [status, notifiedAt, updatedId] = updates[0].params;
        assert.equal(status, 'complete');
        assert.ok(Number.isFinite(Date.parse(notifiedAt)), 'successful notification sets notified_at');
        assert.equal(updatedId, id);
      }
      const invalid = await request(action, {});
      assert.equal(invalid.res.code, 400);
      assertNoEffects(invalid);
      const demo = await request(action, event, { demo: true });
      assert.equal(demo.res.code, 403);
      assert.deepEqual(demo.res.body, { error: 'demo profile is read-only', dataProfile: 'demo' });
      assert.equal(demo.allocations, 0);
      assertNoEffects(demo);
      if (action === 'write') await assertVercelWriteAuth(t);
    });
  }
});
