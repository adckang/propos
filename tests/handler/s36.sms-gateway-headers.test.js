import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { installDeliveryIO } from '../helpers/cleaningDeliveryFixture.js';
import { sendSms } from '../../server/cleaning/_sms.js';

describe('actual sendSms — gateway request headers', () => {
  const AUTH = `Basic ${Buffer.from('fixture-id:fixture-pwd').toString('base64')}`;
  for (const [label, options] of [['legacy path', undefined], ['initial-request (detailed) path', { detailed: true }]]) {
    test(`${label} posts JSON with Basic auth built from the gateway id and password`, async t => {
      t.mock.method(console, 'warn', () => {});
      const io = installDeliveryIO();
      t.after(() => io.restore());
      // distinct values so a swapped id/password order is visible (restore() puts the previous values back)
      process.env.PROPOS_SMS_GW_ID = 'fixture-id';
      process.env.PROPOS_SMS_GW_PWD = 'fixture-pwd';
      const result = await sendSms('010-1234-5678', 'Fixture SMS', options);
      assert.equal(io.calls.sms.length, 1);
      assert.equal(io.calls.sms[0].method, 'POST');
      assert.equal(io.calls.sms[0].headers['Content-Type'], 'application/json');
      assert.equal(io.calls.sms[0].headers.Authorization, AUTH);
      assert.deepEqual(io.calls.sms[0].body, { phoneNumbers: ['+821012345678'], message: 'Fixture SMS' });
      if (options?.detailed) assert.deepEqual(result, { outcome: 'ACCEPTED', provider: 'SMS', providerMessageId: 'fixture-provider-id' });
      else assert.equal(result, true);
      assert.deepEqual(io.blocked, []);
    });
  }
});
