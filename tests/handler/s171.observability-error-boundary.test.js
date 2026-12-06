/**
 * TC-RUNTIME-ERROR-BOUNDARY — API 오류 경계(server/observability/httpBoundary.js).
 *
 * 2026-12-06 사용자 결정:
 *  - 오류 응답은 "덧붙이기" — error 문자열은 그대로 두고 code·requestId 를 더한다(화면·설치된 담당자 앱이 body.error 를 문자열로 읽는다).
 *  - 5xx 는 고정 문장 + 요청 번호만 응답에 싣고, 원인은 가린 구조화 로그 한 줄에만 남긴다.
 *
 * 가짜 res 로 Vercel 방식(status().json() → send → Content-Length → end)과 Node 방식(statusCode + end(JSON)) 둘 다 실행하고,
 * 실제 API 진입 파일 12개가 모두 이 경계로 감싸였는지, 실제 핸들러의 500 이 원인을 싣지 않는지 확인한다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import {
  decorateErrorBody, internalErrorMessage, logHandledError, newRequestId, operationOf, sendInternalError, withErrorBoundary,
} from '../../server/observability/httpBoundary.js';
import { DependencyError, PersistenceError, ValidationError } from '../../src/domain/appError.js';
import { REQUEST_ID_PATTERN, internalErrorBody, takeRequestId } from '../helpers/errorEnvelope.js';
import { callHandler } from '../helpers/apiHandler.js';
import { useEnv, useFetch } from '../helpers/sandbox.js';
import { extractFunction } from '../helpers/sourceCode.js';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Vercel 의 res 처럼 json 이 본문을 문자열로 만들고 Content-Length 를 정한 뒤 end 를 부른다 */
function vercelRes() {
  const headers = {};
  return {
    statusCode: 200, headersSent: false, body: undefined, headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(obj) {
      const text = JSON.stringify(obj);
      this.setHeader('Content-Type', 'application/json; charset=utf-8');
      this.setHeader('Content-Length', Buffer.byteLength(text));
      return this.end(text);
    },
    end(chunk) { this.body = chunk; this.headersSent = true; return this; },
  };
}

/** Node 방식 — status()·json() 이 없다 */
function nodeRes() {
  const headers = {};
  return {
    statusCode: 200, headersSent: false, body: undefined, headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    end(chunk) { this.body = chunk; this.headersSent = true; return this; },
  };
}

function captureLogs(t) {
  const lines = [];
  for (const method of ['error', 'warn', 'log']) t.mock.method(console, method, line => lines.push({ method, line: String(line) }));
  return lines;
}
const parsedLogs = lines => lines.map(({ method, line }) => ({ method, entry: JSON.parse(line) }));

describe('TC-RUNTIME-ERROR-BOUNDARY: 오류 응답에 code·requestId 를 덧붙인다', () => {
  test('Vercel 방식 — error 문자열은 그대로, code 는 상태 기본값, requestId 는 헤더와 같고 Content-Length 가 본문과 맞다', async t => {
    const logs = captureLogs(t);
    const res = vercelRes();
    await withErrorBoundary('stats', (req, r) => r.status(404).json({ error: '없어요', extra: 1 }))({ method: 'GET', url: '/api/stats', query: {} }, res);
    const body = JSON.parse(res.body);
    assert.match(body.requestId, REQUEST_ID_PATTERN);
    assert.equal(res.headers['x-request-id'], body.requestId);
    assert.deepEqual(takeRequestId(body, res.headers), { error: '없어요', extra: 1, code: 'NOT_FOUND' });
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body));
    assert.deepEqual(logs, [], '4xx 는 로그를 남기지 않는다(소음)');
  });
  test('Node 방식 — 이미 정한 Content-Length 를 덧붙인 본문 길이로 다시 맞춘다', async () => {
    const res = nodeRes();
    await withErrorBoundary('weather', (req, r) => {
      const text = JSON.stringify({ error: 'district required' });
      r.statusCode = 400;
      r.setHeader('Content-Type', 'application/json');
      r.setHeader('Content-Length', Buffer.byteLength(text));
      r.end(text);
    })({ method: 'GET', url: '/api/weather', query: {} }, res);
    assert.deepEqual(takeRequestId(JSON.parse(res.body), res.headers), { error: 'district required', code: 'VALIDATION_FAILED' });
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body));
  });
  test('경로가 준 code 는 바꾸지 않는다', async () => {
    const res = vercelRes();
    await withErrorBoundary('cleaning', (req, r) => r.status(409).json({ error: '이미 있어요', code: 'NAME_TAKEN' }))({ method: 'POST', url: '/api/cleaning/properties', query: {} }, res);
    assert.deepEqual(takeRequestId(JSON.parse(res.body), res.headers), { error: '이미 있어요', code: 'NAME_TAKEN' });
  });
  test('성공 응답·배열·문자열이 아닌 error·HTML·JSON 이 아닌 본문은 건드리지 않는다', async () => {
    const cases = [
      [200, { ok: true }], [400, [1, 2]], [400, { error: { nested: true } }], [400, { message: 'no error field' }],
    ];
    for (const [status, payload] of cases) {
      const res = vercelRes();
      await withErrorBoundary('x', (req, r) => r.status(status).json(payload))({ method: 'GET', url: '/api/x', query: {} }, res);
      assert.deepEqual(JSON.parse(res.body), payload, JSON.stringify(payload));
    }
    const html = nodeRes();
    await withErrorBoundary('cleaning', (req, r) => { r.statusCode = 404; r.end('<html>없음</html>'); })({ method: 'GET', url: '/api/cleaning/d', query: {} }, html);
    assert.equal(html.body, '<html>없음</html>');
    assert.match(html.headers['x-request-id'], REQUEST_ID_PATTERN, 'JSON 이 아니어도 요청 번호 헤더는 붙는다');
  });
  test('decorateErrorBody 는 두 번 거쳐도 같은 결과(같은 객체)', () => {
    const once = decorateErrorBody({ error: 'x' }, 400, 'req_0123456789ab');
    assert.deepEqual(once, { error: 'x', code: 'VALIDATION_FAILED', requestId: 'req_0123456789ab' });
    assert.equal(decorateErrorBody(once, 400, 'req_0123456789ab'), once);
    assert.equal(decorateErrorBody({ error: 'x' }, 302, 'req_0123456789ab').code, undefined);
  });
});

describe('TC-RUNTIME-ERROR-BOUNDARY: 5xx 는 고정 문장 + 요청 번호, 원인은 가린 로그 한 줄에만', () => {
  test('핸들러가 던진 오류 — 500 INTERNAL_ERROR, 응답에 원인이 없고, ERROR 로그 한 줄에 가린 원인과 같은 요청 번호', async t => {
    const logs = captureLogs(t);
    const res = vercelRes();
    const secret = 'connect postgres://neondb_owner:s3cr3t@ep-1.neon.tech/db failed for 010-1234-5678';
    await withErrorBoundary('cleaning', () => { throw new Error(secret); })(
      { method: 'POST', url: '/api/cleaning/d/ABCDEF123456', query: { slug: ['d', 'ABCDEF123456'] } }, res);
    assert.equal(res.statusCode, 500);
    const body = JSON.parse(res.body);
    assert.deepEqual(takeRequestId(body, res.headers), internalErrorBody());
    assert.equal(res.body.includes('s3cr3t') || res.body.includes('neon') || res.body.includes('5678'), false);
    const entries = parsedLogs(logs);
    assert.equal(entries.length, 1, '던진 오류는 ERROR 한 줄만 — 5xx WARN 이 겹치지 않는다');
    const [{ method, entry }] = entries;
    assert.equal(method, 'error');
    assert.equal(entry.level, 'ERROR');
    assert.equal(entry.requestId, body.requestId);
    assert.equal(entry.service, 'cleaning');
    assert.equal(entry.operation, 'cleaning.d', '경로 뒤쪽(거절 토큰)은 로그에 남기지 않는다');
    assert.equal(entry.method, 'POST');
    assert.equal(entry.status, 500);
    assert.equal(entry.errorCode, 'INTERNAL_ERROR');
    assert.ok(Number.isInteger(entry.durationMs));
    assert.match(entry.error.message, /postgres:\/\/ep-1\.neon\.tech\/… failed for \*\*\*-5678/);
    assert.equal(JSON.stringify(entry).includes('s3cr3t') || JSON.stringify(entry).includes('ABCDEF123456'), false);
  });
  test('AppError 4xx — 그 상태·code·문장을 그대로, 로그 없음', async t => {
    const logs = captureLogs(t);
    const res = vercelRes();
    await withErrorBoundary('ha', () => { throw new ValidationError(undefined, 'template 필수'); })({ method: 'POST', url: '/api/ha/template', query: {} }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(takeRequestId(JSON.parse(res.body), res.headers), { error: 'template 필수', code: 'VALIDATION_FAILED' });
    assert.deepEqual(logs, []);
  });
  test('AppError 5xx — 그 상태·code, 문장은 안내 문장(있으면) + 요청 번호, 원래 문장은 로그에만', async t => {
    const logs = captureLogs(t);
    const res = nodeRes();
    await withErrorBoundary('workers', () => {
      throw new PersistenceError('FCM_TOKEN_STORAGE_FAILED', 'INSERT failed: phone 010-2222-3333', { publicMessage: '토큰을 저장하지 못했어요' });
    })({ method: 'POST', url: '/api/workers/register', query: {} }, res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(takeRequestId(JSON.parse(res.body), res.headers), internalErrorBody('FCM_TOKEN_STORAGE_FAILED', '토큰을 저장하지 못했어요'));
    const [{ entry }] = parsedLogs(logs);
    assert.equal(entry.operation, 'workers.register');
    assert.equal(entry.errorCode, 'FCM_TOKEN_STORAGE_FAILED');
    assert.equal(entry.error.message, 'INSERT failed: phone ***-3333');
  });
  test('핸들러가 직접 보낸 5xx — 본문은 그대로 덧붙이기만, 찾을 수 있게 WARN 로그 한 줄(요청 번호·code)', async t => {
    const logs = captureLogs(t);
    const res = vercelRes();
    await withErrorBoundary('ha', (req, r) => r.status(503).json({ error: 'HA 에 닿지 못했어요' }))({ method: 'GET', url: '/api/ha/states', query: {} }, res);
    const body = JSON.parse(res.body);
    assert.deepEqual(takeRequestId(body, res.headers), { error: 'HA 에 닿지 못했어요', code: 'DEPENDENCY_UNAVAILABLE' });
    const [{ method, entry }] = parsedLogs(logs);
    assert.equal(method, 'warn');
    assert.deepEqual([entry.requestId, entry.status, entry.errorCode, entry.operation], [body.requestId, 503, 'DEPENDENCY_UNAVAILABLE', 'ha.states']);
  });
  test('JSON 이 아니거나 깨진 5xx 본문도 WARN 로그 한 줄(요청 번호)로 남긴다 — 본문은 그대로', async t => {
    const logs = captureLogs(t);
    for (const chunk of ['{truncated', 'Bad Gateway']) {
      const res = nodeRes();
      await withErrorBoundary('camera', (req, r) => { r.statusCode = 502; r.end(chunk); })({ method: 'GET', url: '/api/camera/snapshot', query: {} }, res);
      assert.equal(res.body, chunk);
    }
    const entries = parsedLogs(logs);
    assert.deepEqual(entries.map(({ method, entry }) => [method, entry.status, entry.operation]), [['warn', 502, 'camera.snapshot'], ['warn', 502, 'camera.snapshot']]);
    assert.ok(entries.every(({ entry }) => REQUEST_ID_PATTERN.test(entry.requestId)));
  });
  test('응답을 이미 보냈으면 다시 쓰지 않고 로그만 남긴다', async t => {
    const logs = captureLogs(t);
    const res = vercelRes();
    await withErrorBoundary('cron', (req, r) => { r.status(200).json({ ok: true }); throw new Error('after send'); })({ method: 'GET', url: '/api/cron/morning', query: {} }, res);
    assert.deepEqual(JSON.parse(res.body), { ok: true });
    assert.equal(parsedLogs(logs)[0].entry.error.message, 'after send');
  });
  test('경계 밖(로컬 개발 서버의 공용 핸들러)에서도 요청 번호를 새로 만들어 같은 모양으로', t => {
    captureLogs(t);
    const res = nodeRes();
    sendInternalError(res, new Error('boom'), { service: 'config' });
    assert.equal(res.statusCode, 500);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.deepEqual(takeRequestId(JSON.parse(res.body)), internalErrorBody());
  });
  test('internalErrorMessage·newRequestId 의 모양', () => {
    const id = newRequestId();
    assert.match(id, REQUEST_ID_PATTERN);
    assert.notEqual(newRequestId(), id);
    assert.equal(internalErrorMessage('req_0123456789ab'), '서버에서 처리하지 못했어요 (요청 번호 req_0123456789ab)');
    assert.equal(internalErrorMessage('req_0123456789ab', '구글 연결에 실패했어요'), '구글 연결에 실패했어요 (요청 번호 req_0123456789ab)');
  });
});

describe('TC-RUNTIME-ERROR-BOUNDARY: 업무 결과 안의 실패는 응답 대신 로그만(logHandledError, RF-62)', () => {
  test('경계 안 — 그 요청의 번호를 돌려주고, 가린 원인·업무 칸을 ERROR 한 줄로. 응답은 핸들러가 정한 200 그대로', async t => {
    const logs = captureLogs(t);
    const res = vercelRes();
    let returned;
    await withErrorBoundary('cleaning', (req, r) => {
      returned = logHandledError(r, new Error('Google OAuth 실패: invalid_grant owner@example.com'), {
        operation: 'cleaning.ical-sync.assignment-repair', fields: { propertyId: '파주201', service: 'spoofed' },
      });
      r.status(200).json({ ok: true, assignmentRepair: { error: internalErrorMessage(returned), requestId: returned } });
    })({ method: 'POST', url: '/api/cleaning/ical-sync', query: { slug: ['ical-sync'] } }, res);
    assert.equal(returned, res.headers['x-request-id']);
    const body = JSON.parse(res.body);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(body, { ok: true, assignmentRepair: { error: internalErrorMessage(returned), requestId: returned } }, '200 본문은 꾸미지 않는다');
    const entries = parsedLogs(logs);
    assert.equal(entries.length, 1);
    const [{ method, entry }] = entries;
    assert.equal(method, 'error');
    assert.equal(entry.level, 'ERROR');
    assert.equal(entry.requestId, returned);
    assert.equal(entry.service, 'cleaning', '업무 칸이 고정 칸을 덮지 못한다');
    assert.equal(entry.operation, 'cleaning.ical-sync.assignment-repair');
    assert.equal(entry.errorCode, 'INTERNAL_ERROR');
    assert.equal(entry.propertyId, '파주201');
    assert.equal(entry.error.message, 'Google OAuth 실패: invalid_grant o***@example.com');
  });
  test('경계 밖 — 새 번호를 만든다. 로그를 남겨도 뒤이은 5xx 응답의 기록을 막지 않는다', async t => {
    const logs = captureLogs(t);
    const outside = logHandledError(nodeRes(), new Error('boom'), { service: 'cron' });
    assert.match(outside, REQUEST_ID_PATTERN);
    assert.equal(parsedLogs(logs)[0].entry.service, 'cron');
    const res = vercelRes();
    await withErrorBoundary('cleaning', (req, r) => {
      logHandledError(r, new Error('first'));
      r.status(502).json({ error: '워처에 연결할 수 없어요' });
    })({ method: 'GET', url: '/api/cleaning/x', query: {} }, res);
    assert.deepEqual(parsedLogs(logs).slice(1).map(({ entry }) => entry.level), ['ERROR', 'WARN'], '뒤의 5xx 도 한 줄');
  });
  test('관리자 일괄 칸 막기(bootstrap)의 firstError — 날짜와 고정 문장 + 요청 번호, 원문은 로그에만(실제 함수)', async t => {
    const logs = captureLogs(t);
    const dates = Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
    const queries = [];
    const bootstrap = extractFunction('api/cleaning/[...slug].js', 'bootstrapBlockers', {
      readBody: async req => req.body, kv: {}, GOOGLE_AUTH_FAILED: {},
      db: { query: async (sql, params) => {
        queries.push(sql);
        if (/FROM property_cleaning_config/.test(sql)) return { rows: [{ property_id: '파주201', google_calendar_id: 'cal-owner@example.com', checkout_hour: 11, cleaning_duration_hours: 4 }] };
        return { rows: [] };
      } },
      getGoogleToken: async () => 'fixture-token',
      cleaningDaysToKeepOpen: async () => new Set(dates.filter(date => date !== '2026-12-01')),
      createBlockerEvent: async () => {
        throw Object.assign(new Error('duplicate key value violates unique constraint "x" for cal-owner@example.com'), { code: '23505', severity: 'ERROR' });
      },
      deleteBlockerEvent: async () => {},
      sendJson: (res, code, body) => res.status(code).json(body),
      sendInternalError, logHandledError, internalErrorMessage,
    });
    const res = vercelRes();
    await withErrorBoundary('cleaning', bootstrap)({ method: 'POST', url: '/api/cleaning/bootstrap', query: { slug: ['bootstrap'] }, body: { property_id: '파주201', month: '2026-12' } }, res);
    const requestId = res.headers['x-request-id'];
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: false, created: 0, skipped: 31, firstError: `블로커 생성 실패 (2026-12-01) — ${internalErrorMessage(requestId)}`,
    });
    const [{ entry }] = parsedLogs(logs);
    assert.equal(parsedLogs(logs).length, 1);
    assert.deepEqual([entry.level, entry.requestId, entry.operation, entry.propertyId, entry.date],
      ['ERROR', requestId, 'cleaning.bootstrap.blocker', '파주201', '2026-12-01']);
    assert.equal(entry.error.message, 'duplicate key value violates unique constraint "x" for c***@example.com');
    assert.equal(entry.error.sqlstate, '23505');
  });
});

describe('TC-RUNTIME-ERROR-BOUNDARY: 로그의 operation 은 경로 첫 칸만', () => {
  test('토큰·숙소 이름·ID 가 든 칸은 남기지 않는다', () => {
    assert.equal(operationOf('cleaning', { query: { slug: ['d', 'TOKEN123'] } }), 'cleaning.d');
    assert.equal(operationOf('cleaning', { query: { slug: 'jobs/123' } }), 'cleaning.jobs');
    assert.equal(operationOf('events', { query: { slug: ['123e4567-e89b-42d3-a456-426614174000'] } }), 'events.:param');
    assert.equal(operationOf('cleaning', { query: { slug: ['파주201'] } }), 'cleaning.:param');
    assert.equal(operationOf('events', { query: { slug: ['a1b2c3d4-e5f6-4789-a012-3456789abcde'] } }), 'events.:param', '글자로 시작하는 UUID');
    assert.equal(operationOf('cleaning', { query: { slug: ['job-20261206'] } }), 'cleaning.:param', '긴 숫자가 든 ID');
    for (const route of ['daily-plan', 'worker-health-check', 'all-states', 'd', 'oauth2callback']) {
      assert.equal(operationOf('x', { query: { slug: [route] } }), `x.${route}`);
    }
    assert.equal(operationOf('workers', { url: '/api/workers/register?x=1', query: {} }), 'workers.register');
    assert.equal(operationOf('stats', { url: '/api/stats', query: {} }), 'stats');
    assert.equal(operationOf('ha', undefined), 'ha');
  });
});

describe('TC-RUNTIME-ERROR-BOUNDARY: 실제 API', () => {
  const SERVICE_OF = {
    'camera/snapshot.js': 'camera', 'cleaning/[...slug].js': 'cleaning', 'config.js': 'config', 'cron/[...slug].js': 'cron',
    'events/[...slug].js': 'events', 'ha/[...slug].js': 'ha', 'ical.js': 'ical', 'monitoring/[...slug].js': 'monitoring',
    'properties.js': 'properties', 'stats.js': 'stats', 'weather.js': 'weather', 'workers/[...slug].js': 'workers',
  };
  test('Vercel 진입 파일(api/ 아래 _ 로 시작하지 않는 .js) 전부의 기본 내보내기가 오류 경계다', async () => {
    const entries = readdirSync(path.join(ROOT, 'api'), { recursive: true })
      .filter(file => file.endsWith('.js') && !path.basename(file).startsWith('_')).map(file => file.split(path.sep).join('/')).sort();
    assert.deepEqual(entries, Object.keys(SERVICE_OF).sort(), '새 진입 파일이 생기면 여기와 Vercel 함수 한도(12)를 같이 본다');
    for (const file of entries) {
      const mod = await import(path.join(ROOT, 'api', file));
      assert.equal(mod.default?.errorBoundary, SERVICE_OF[file], file);
    }
  });
  test('stats: 405 에 METHOD_NOT_ALLOWED·요청 번호 헤더', async () => {
    const res = await callHandler((await import('../../api/stats.js')).default, '/api/stats', { method: 'POST' });
    assert.equal(res.status, 405);
    assert.deepEqual(res.json, { error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
    assert.match(res.headers['x-request-id'], REQUEST_ID_PATTERN);
  });
  test('cleaning: 화면·관리 창이 부르는 경로의 405 도 JSON(빈 본문 아님)', async () => {
    const { default: cleaningHandler } = await import('../../api/cleaning/[...slug].js');
    for (const [resource, method] of [
      ['stats', 'POST'], ['bootstrap', 'GET'], ['ical-sync', 'GET'],
      ['gmail-watch', 'DELETE'], ['calendar-watch', 'DELETE'], ['blocker-cleanup', 'GET'],
    ]) {
      const res = await callHandler(cleaningHandler, `/api/cleaning/${resource}`, { method, query: { slug: [resource] } });
      assert.equal(res.status, 405, resource);
      assert.deepEqual(res.json, { error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' }, resource);
    }
  });
  test('stats: DB 오류의 500 은 고정 문장만 — SQL 오류 문장·제약 이름은 응답에 없고 로그에만', async t => {
    const logs = captureLogs(t);
    t.mock.method(Pool.prototype, 'query', async () => {
      throw Object.assign(new Error('relation "secret_reservations" does not exist'), { code: '42P01', severity: 'ERROR' });
    });
    t.mock.method(Pool.prototype, 'end', async () => {});
    const res = await callHandler((await import('../../api/stats.js')).default, '/api/stats?period=today',
      { env: { PROPOS_DATA_PROFILE: 'hybrid' }, silent: false });
    assert.equal(res.status, 500);
    assert.deepEqual(res.json, internalErrorBody());
    const errors = parsedLogs(logs).filter(({ entry }) => entry.level === 'ERROR');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].entry.service, 'stats');
    assert.equal(errors[0].entry.error.sqlstate, '42P01');
    assert.match(errors[0].entry.error.message, /secret_reservations/);
  });
  test('weather: 바깥 서비스 오류는 502 + 안내 문장 — 오류 문장(주소)은 응답에 없다', async t => {
    const logs = captureLogs(t);
    useEnv(t, { PROPOS_KMA_API_KEY: undefined });
    useFetch(t, async url => {
      if (String(url).startsWith('https://geocoding-api.open-meteo.com/')) {
        return { ok: true, json: async () => ({ results: [{ name: '파주', latitude: 37.76, longitude: 126.78 }] }) };
      }
      throw new Error(`connect ETIMEDOUT ${url}`);
    });
    const res = await callHandler((await import('../../api/weather.js')).default, '/api/weather?district=파주시', { silent: false });
    assert.equal(res.status, 502);
    assert.deepEqual(res.json, internalErrorBody('UPSTREAM_BAD_RESPONSE', '날씨 정보를 가져오지 못했어요'));
    const [{ entry }] = parsedLogs(logs);
    assert.equal(entry.errorCode, 'UPSTREAM_BAD_RESPONSE');
    assert.equal(entry.error.cause.message, 'connect ETIMEDOUT https://api.open-meteo.com/…');
  });
  test('DependencyError 의 기본 상태는 503', async t => {
    captureLogs(t);
    const res = vercelRes();
    await withErrorBoundary('ha', () => { throw new DependencyError('HA_UNAVAILABLE'); })({ method: 'GET', url: '/api/ha/states', query: {} }, res);
    assert.equal(res.statusCode, 503);
    assert.deepEqual(takeRequestId(JSON.parse(res.body), res.headers), internalErrorBody('HA_UNAVAILABLE'));
  });
});
