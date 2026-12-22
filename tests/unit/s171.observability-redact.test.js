/**
 * TC-RUNTIME-REDACT — 로그에 남기기 전 가리기(error_observability.md 7.4)·구조화 로그 한 줄(7.3)·공통 오류 타입(7.1).
 *
 * 실제 모듈을 그대로 부른다(재구현 없음). 가려야 하는 것과 함께 "가리면 안 되는 것"(날짜·UUID·ms 시각·IP)도 단언한다 —
 * 전화번호 정규식이 넓어져 운영 로그의 시각·ID 를 지우는 회귀를 잡기 위해서다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REDACTED, maskEmail, maskPhone, maskText, redactFields, safeUrl, summarizeError,
} from '../../server/observability/redact.js';
import { logStructured } from '../../server/observability/logger.js';
import {
  AppError, AuthenticationError, AuthorizationError, ConflictError, DependencyError, InternalError, NotFoundError,
  PersistenceError, RateLimitError, ValidationError, dbErrorDetails, isAppError,
} from '../../src/domain/appError.js';
import { googleOAuthReason } from '../../server/cleaning/_calendar.js';

describe('TC-RUNTIME-REDACT: 전화·이메일·URL 한 칸 가리기', () => {
  test('전화번호는 끝 4자리만', () => {
    assert.equal(maskPhone('010-1234-5678'), '***-5678');
    assert.equal(maskPhone('+82 10 9876 5432'), '***-5432');
    assert.equal(maskPhone('12'), '***');
    assert.equal(maskPhone(undefined), '***');
  });
  test('이메일은 첫 글자 + 도메인', () => {
    assert.equal(maskEmail('cleaner@example.com'), 'c***@example.com');
    assert.equal(maskEmail('@example.com'), '***');
    assert.equal(maskEmail('no-at-sign'), '***');
  });
  test('URL 은 출처만 — 경로·query·사용자 정보는 버리고, 경로가 있었다는 것만 "/…" 로', () => {
    assert.equal(safeUrl('https://www.airbnb.com/calendar/ical/123.ics?s=SECRET'), 'https://www.airbnb.com/…');
    assert.equal(safeUrl('https://hooks.slack.com/'), 'https://hooks.slack.com');
    assert.equal(safeUrl('postgres://user:pw@db.example.com:5432/neondb'), 'postgres://db.example.com:5432/…');
    assert.equal(safeUrl('not a url'), '[URL]');
  });
});

describe('TC-RUNTIME-REDACT: 자유 문장(오류 message) 가리기', () => {
  test('URL·인증 헤더·이메일·전화번호를 문장 안에서 가린다', () => {
    const text = maskText('fetch https://calendar.google.com/ical/abc/private-xyz/basic.ics failed; '
      + 'Authorization: Bearer ya29.a0-SECRET_token; owner nam@example.com, call 010-1234-5678 or 02-123-4567; '
      + 'db postgres://neondb_owner:s3cr3t@ep-1.neon.tech/neondb');
    assert.doesNotMatch(text, /private-xyz|ya29|SECRET|nam@|1234-5678|123-4567|s3cr3t|neondb_owner/);
    assert.match(text, /https:\/\/calendar\.google\.com\/…/);
    assert.match(text, new RegExp(`Bearer \\${REDACTED.slice(0, -1)}\\]`));
    assert.match(text, /n\*\*\*@example\.com/);
    assert.match(text, /\*\*\*-5678/);
    assert.match(text, /\*\*\*-4567/);
    assert.match(text, /postgres:\/\/ep-1\.neon\.tech\/…/);
  });
  test('날짜·시각·UUID·ms 시각·IP·금액은 전화번호로 오인하지 않는다', () => {
    const kept = '2026-12-06T09:00:00+09:00 job 123e4567-e89b-42d3-a456-426614174000 at 1733456789012 '
      + 'from 192.168.0.10:8123 total 0.123456789 sqlstate 23505 msg 17010123456789 ref A-010-1234-5678 id 01012345678901';
    assert.equal(maskText(kept), kept);
  });
  test('괄호 안의 URL 은 괄호에서 끊는다', () => {
    assert.equal(maskText('at fetch (https://api.example.com/v1/x?key=SECRET)'), 'at fetch (https://api.example.com/…)');
  });
  test('긴 문장은 500자에서 자른다', () => {
    const text = maskText('가'.repeat(600));
    assert.equal(text.length, 501);
    assert.ok(text.endsWith('…'));
  });
  test('@ 가 없는 아주 긴 줄도 바로 끝난다 — 이메일 검사가 글자 수의 제곱으로 느려지지 않는다', () => {
    // 시험 도구는 핸들러를 data: 주소(코드의 base64)로 불러와 호출 위치 한 줄이 30만 자가 된다. 글자로 된 코드의 base64 는
    // `/`·`+` 가 거의 없어 이메일 앞부분 글자가 끊기지 않고 이어진다. 전에는 이런 줄 하나에 몇 초씩 걸려 오류를 기록하는
    // 시험(TC-WRK-WORKER-TOKEN-RECOVERY 등)이 파일 하나에 50초를 넘겼다(2026-12-22 CPU 기록으로 확인). 아래 5만 자 줄은 전에 4초쯤
    const code = Buffer.from('export const x = 1;\n'.repeat(2000)).toString('base64');
    const line = `at handler (data:text/javascript;base64,${code})`;
    const started = performance.now();
    const text = maskText(line, 300);
    const took = performance.now() - started;
    assert.equal(text, `${line.slice(0, 300)}…`);
    assert.ok(took < 1000, `${Math.round(took)}ms`);
  });
  test('@ 가 섞인 아주 긴 줄도 바로 끝나고, 이메일 앞부분은 길이와 상관없이 통째로 가린다', () => {
    // 코드 리뷰 지적: `node_modules/@vercel/kv` 같은 경로 하나만 섞여도 몇 초씩 걸렸다.
    // 앞부분 길이에 상한(64자)을 두면 빨라지지만 그보다 긴 앞부분의 앞쪽이 드러난다 — 두 번째 리뷰 지적
    const code = Buffer.from('export const x = 1;\n'.repeat(2000)).toString('base64');
    for (const line of [
      `at handler (data:text/javascript;base64,${code}) node_modules/@vercel/kv`,
      `${'a'.repeat(50_000)}@`,
      `${'a'.repeat(1000)}@`.repeat(50),
    ]) {
      const started = performance.now();
      maskText(line, 300);
      const took = performance.now() - started;
      assert.ok(took < 1000, `${Math.round(took)}ms`);
    }
    assert.equal(maskText(`owner ${'c'.repeat(200)}@example.com`), 'owner c***@example.com');
    // 빠르게 바꾸기 전 정규식과 같은 자리를 가린다(바꾸기 전 코드로 계산한 값)
    assert.equal(maskText('a@b.com.x@c.org'), 'a***@b.com.***@c.org');
    assert.equal(maskText('a@b@c.com'), 'a@b***@c.com');
    assert.equal(maskText('x a@b.com@c.org'), 'x a***@b.com@c.org');
    assert.equal(maskText('a@b..co x@y.z @foo.com a@'), 'a@b..co x@y.z @foo.com a@');
  });
});

describe('TC-RUNTIME-REDACT: 칸 이름으로 가리기(redactFields)', () => {
  test('비밀 칸은 값을 통째로 버리고, 있는지 여부(boolean)만 남긴다', () => {
    const out = redactFields({
      password: 'pw', sessionToken: 'tok', cookie: 'propos_session=x', authorization: 'Bearer x', apiKey: 'k',
      PROPOS_SLACK_WEBHOOK: 'https://hooks.slack.com/services/T/B/X', refresh_token: 'r', hasToken: true,
    });
    for (const key of ['password', 'sessionToken', 'cookie', 'authorization', 'apiKey', 'PROPOS_SLACK_WEBHOOK', 'refresh_token']) {
      assert.equal(out[key], REDACTED, key);
    }
    assert.equal(out.hasToken, true);
  });
  test('비밀처럼 보이는 이름이어도 개수(number)는 남기고, refreshed_at 같은 시각은 비밀이 아니다', () => {
    assert.deepEqual(redactFields({ tokenCount: 3, sessions: 5, refreshed_at: '2026-12-06T00:00:00.000Z', session: { id: 'x' } }),
      { tokenCount: 3, sessions: 5, refreshed_at: '2026-12-06T00:00:00.000Z', session: REDACTED });
  });
  test('전화·이메일·URL 칸은 칸 규칙대로, 그 밖의 글자는 문장 규칙대로', () => {
    const out = redactFields({
      phone: '01012345678', email: 'kim@example.com', ical_url: 'https://www.airbnb.com/calendar/ical/1.ics?s=x',
      note: '담당자 010-1111-2222 에게 보냄', count: 3, at: new Date('2026-12-06T00:00:00.000Z'),
    });
    assert.deepEqual(out, {
      phone: '***-5678', email: 'k***@example.com', ical_url: 'https://www.airbnb.com/…',
      note: '담당자 ***-2222 에게 보냄', count: 3, at: '2026-12-06T00:00:00.000Z',
    });
  });
  test('중첩·배열도 같은 규칙, 깊이·개수에 상한이 있다', () => {
    const out = redactFields({ worker: { contact: { phone: '010-3333-4444' } }, list: [{ token: 'x' }], deep: { a: { b: { c: { d: 1 } } } } });
    assert.equal(out.worker.contact.phone, '***-4444');
    assert.equal(out.list[0].token, REDACTED);
    assert.equal(out.deep.a.b.c, '[…]');
    assert.equal(redactFields(Array.from({ length: 30 }, (_, i) => i)).length, 20);
  });
});

describe('TC-RUNTIME-REDACT: 오류 요약(summarizeError)', () => {
  test('pg 오류는 SQLSTATE·제약 이름만 — DETAIL(행 값)·WHERE 는 담지 않는다', () => {
    const pgError = Object.assign(new Error('duplicate key value violates unique constraint "cleaners_phone_key"'), {
      code: '23505', severity: 'ERROR', constraint: 'cleaners_phone_key',
      detail: 'Key (phone)=(010-1234-5678) already exists.', where: 'SQL statement "INSERT …"',
    });
    const out = summarizeError(pgError);
    assert.equal(out.sqlstate, '23505');
    assert.equal(out.constraint, 'cleaners_phone_key');
    assert.equal(out.code, '23505');
    assert.equal(JSON.stringify(out).includes('1234-5678'), false);
    assert.equal('detail' in out || 'where' in out, false);
    assert.ok(out.stack.length >= 1 && out.stack.length <= 8);
  });
  test('호출 위치(file:// 경로·줄·칸)는 가리지 않는다 — 5xx 를 요청 번호로 찾은 뒤 코드 위치를 알아야 한다', () => {
    const out = summarizeError(new Error('x'));
    assert.match(out.stack[0], /^at .*file:\/\/.*s171\.observability-redact\.test\.js:\d+:\d+\)?$/);
  });
  test('cause 를 두 단계까지 따라가고, message 는 가린다', () => {
    const root = new Error('ECONNREFUSED https://ha.local:8123/api/states?token=x');
    const out = summarizeError(new PersistenceError('FCM_TOKEN_STORAGE_FAILED', 'save failed', { cause: root, details: dbErrorDetails({ code: '08006' }) }));
    assert.equal(out.name, 'PersistenceError');
    assert.equal(out.code, 'FCM_TOKEN_STORAGE_FAILED');
    assert.equal(out.status, 500);
    assert.equal(out.sqlstate, '08006');
    assert.equal(out.cause.message, 'ECONNREFUSED https://ha.local:8123/…');
  });
  test('Error 가 아닌 값·없는 값', () => {
    assert.equal(summarizeError(null), null);
    assert.deepEqual(summarizeError('call 010-1234-5678'), { message: 'call ***-5678' });
  });
});

describe('TC-RUNTIME-REDACT: 구조화 로그 한 줄(logStructured)', () => {
  test('JSON 한 줄 — 검색용 고정 칸은 그대로, 나머지 값은 가리고, 오류는 요약한다', () => {
    const lines = [];
    const entry = logStructured('error', {
      service: 'cleaning', operation: 'cleaning.dispatch', requestId: 'req_0123456789ab', status: 500, errorCode: 'INTERNAL_ERROR',
      phone: '010-1234-5678', token: 'secret', skipped: undefined, error: new Error('boom'),
    }, { sink: (level, line) => lines.push([level, line]), now: () => new Date('2026-12-06T01:02:03.000Z') });
    assert.equal(lines.length, 1);
    assert.equal(lines[0][0], 'error');
    assert.deepEqual(JSON.parse(lines[0][1]), entry);
    assert.equal(entry.timestamp, '2026-12-06T01:02:03.000Z');
    assert.equal(entry.level, 'ERROR');
    assert.equal(entry.requestId, 'req_0123456789ab');
    assert.equal(entry.operation, 'cleaning.dispatch');
    assert.equal(entry.phone, '***-5678');
    assert.equal(entry.token, REDACTED);
    assert.equal('skipped' in entry, false);
    assert.equal(entry.error.message, 'boom');
  });
  test('모르는 수준은 INFO, 기본 출력은 부를 때의 console 을 쓴다', t => {
    const seen = [];
    t.mock.method(console, 'log', line => seen.push(line));
    logStructured('verbose', { service: 'x' });
    assert.equal(seen.length, 1);
    assert.equal(JSON.parse(seen[0]).level, 'INFO');
  });
});

describe('TC-RUNTIME-REDACT: 공통 오류 타입(AppError)', () => {
  test('하위 타입마다 상태·기본 code 가 고정이다', () => {
    const cases = [
      [ValidationError, 400, 'VALIDATION_FAILED', false], [AuthenticationError, 401, 'AUTH_REQUIRED', false],
      [AuthorizationError, 403, 'FORBIDDEN', false], [NotFoundError, 404, 'NOT_FOUND', false], [ConflictError, 409, 'CONFLICT', false],
      [RateLimitError, 429, 'RATE_LIMITED', true], [DependencyError, 503, 'DEPENDENCY_UNAVAILABLE', true],
      [PersistenceError, 500, 'PERSISTENCE_FAILED', false], [InternalError, 500, 'INTERNAL_ERROR', false],
    ];
    for (const [Type, status, code, retryable] of cases) {
      const error = new Type();
      assert.equal(error.status, status, Type.name);
      assert.equal(error.code, code, Type.name);
      assert.equal(error.message, code, `${Type.name}: 문장을 안 주면 code`);
      assert.equal(error.retryable, retryable, Type.name);
      assert.equal(error.name, Type.name);
      assert.ok(isAppError(error) && error instanceof Error);
    }
  });
  test('4xx 타입은 상태를 바꿀 수 없고, 의존성·저장 오류는 바꿀 수 있다', () => {
    assert.equal(new ValidationError(undefined, 'x', { status: 500 }).status, 400);
    assert.equal(new DependencyError('UPSTREAM_BAD_RESPONSE', undefined, { status: 502 }).status, 502);
    assert.equal(new PersistenceError(undefined, undefined, { status: 503 }).status, 503);
  });
  test('cause·publicMessage·details 를 싣는다', () => {
    const cause = new Error('root');
    const error = new AppError('GOOGLE_AUTH_FAILED', 'token', { cause, publicMessage: '구글 연결을 확인해 주세요', details: { a: 1 } });
    assert.equal(error.cause, cause);
    assert.equal(error.publicMessage, '구글 연결을 확인해 주세요');
    assert.deepEqual(error.details, { a: 1 });
    assert.equal('cause' in new AppError('X'), false);
  });
  test('dbErrorDetails 는 SQLSTATE 모양일 때만, 제약 이름은 그대로', () => {
    assert.deepEqual(dbErrorDetails({ code: '23505', constraint: 'c', detail: 'Key (phone)=(010…)' }), { sqlstate: '23505', constraint: 'c' });
    assert.deepEqual(dbErrorDetails({ code: 'ECONNREFUSED' }), {});
    assert.deepEqual(dbErrorDetails(null), {});
  });
});

describe('TC-RUNTIME-REDACT: 구글 토큰 실패 사유는 정해진 두 칸만', () => {
  test('error·error_description 만 꺼내고 나머지 응답은 버린다', () => {
    assert.equal(googleOAuthReason({ error: 'invalid_grant', error_description: 'Token has been\n expired or revoked.', refresh_token: 'x' }),
      'invalid_grant — Token has been expired or revoked.');
    assert.equal(googleOAuthReason({ error: 'invalid_client' }), 'invalid_client');
    assert.equal(googleOAuthReason({ access: 'x' }), '알 수 없는 응답');
    assert.equal(googleOAuthReason(null), '알 수 없는 응답');
    assert.equal(googleOAuthReason({ error: 'x'.repeat(300) }).length, 200);
  });
});
