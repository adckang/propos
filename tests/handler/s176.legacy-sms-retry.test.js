/**
 * TC-WRK-LEGACY-SMS-RETRY — 옛 알림 경로(단체 요청·재안내·배정 완료·취소·하루 전)의 문자 재시도(DEC-38, error_observability.md 4.2·10.2).
 *
 * 운영에는 문자 설정이 없어 지금은 돌지 않는다(ACT-11). 문자를 다시 켜면 이 경로가 응답 불명(5xx·연결 끊김)에도 3번 다시 보내
 * 담당자가 같은 문자를 여러 번 받을 수 있었다. 최초 요청과 같은 규칙으로 맞춘다 — 게이트웨이가 "아직 안 보냈다"고 확실히 말하는
 * 429만 다시 보내고(최대 3번, 기다림은 Retry-After 또는 2초, 길어도 10초), 나머지는 실패로 돌려 호출부가 운영자에게 넘긴다.
 * 실제 sendSms 를 가짜 게이트웨이(cleaningDeliveryFixture)로 실행한다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { installDeliveryIO } from '../helpers/cleaningDeliveryFixture.js';
import { sendSms } from '../../server/cleaning/_sms.js';

const reply = (status, retryAfter) => ({ ok: status < 300, status, json: async () => ({}),
  headers: { get: name => (name.toLowerCase() === 'retry-after' ? retryAfter ?? null : null) } });
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

function gateway(t, answers) {
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
  t.mock.method(console, 'warn', () => {});
  const io = installDeliveryIO({ sms: async count => {
    const answer = answers[Math.min(count, answers.length) - 1];
    if (answer instanceof Error) throw answer;
    return answer;
  } });
  t.after(() => { assert.deepEqual(io.blocked, []); io.restore(); });
  return { io, errors };
}

describe('legacy sendSms — only a 429 is sent again', () => {
  test('429 twice then accepted: three posts, success', async t => {
    const { io, errors } = gateway(t, [reply(429, '0'), reply(429, '0'), reply(200)]);
    assert.equal(await sendSms('010-1234-5678', 'Fixture SMS'), true);
    assert.equal(io.calls.sms.length, 3);
    assert.deepEqual(errors, []);
  });

  test('429 three times: gives up after three posts, one masked log line', async t => {
    const { io, errors } = gateway(t, [reply(429, '0')]);
    assert.equal(await sendSms('010-1234-5678', 'Fixture SMS'), false);
    assert.equal(io.calls.sms.length, 3);
    assert.equal(errors.length, 1);
    assert.doesNotMatch(errors[0], /1234-5678|01012345678/);
    assert.match(errors[0], /429/);
  });

  for (const [label, answer] of [['5xx (may already be sent)', reply(503)], ['4xx (input rejected)', reply(400)],
    ['lost response / timeout', Object.assign(new Error('fixture socket hang up'), { name: 'TimeoutError' })]]) {
    test(`${label}: one post only, failure`, async t => {
      const { io, errors } = gateway(t, [answer, reply(200)]);
      assert.equal(await sendSms('010-1234-5678', 'Fixture SMS'), false);
      assert.equal(io.calls.sms.length, 1);
      assert.equal(errors.length, 1);
      assert.doesNotMatch(errors[0], /1234-5678|01012345678/);
    });
  }

  test('every post carries a timeout so a hung gateway cannot hold the job', async t => {
    const { io } = gateway(t, [reply(200)]);
    await sendSms('010-1234-5678', 'Fixture SMS');
    assert.ok(io.calls.sms[0].signal instanceof AbortSignal);
  });

  for (const [header, waitMs] of [[undefined, 2_000], ['3', 3_000], ['600', 10_000]]) {
    test(`429 waits ${waitMs}ms before the next post (Retry-After ${header ?? 'none'})`, async t => {
      const { io } = gateway(t, [reply(429, header), reply(200)]);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const sending = sendSms('010-1234-5678', 'Fixture SMS');
      await flush();
      assert.equal(io.calls.sms.length, 1);
      t.mock.timers.tick(waitMs - 1); await flush();
      assert.equal(io.calls.sms.length, 1, 'not before the wait');
      t.mock.timers.tick(1); await flush();
      assert.equal(io.calls.sms.length, 2);
      assert.equal(await sending, true);
    });
  }
});
