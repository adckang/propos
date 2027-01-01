/**
 * TC-RUNTIME-REQUEST-CONTEXT — 요청 맥락·호출자·서버 console 구조화(error_observability.md 8절 3번, ERR-L05·L06, 10절).
 *
 * - 오류 경계가 핸들러를 요청 맥락 안에서 실행해, 그 요청이 부르는 함수(await 를 넘어도)의 로그 한 줄에
 *   같은 요청 번호·service·operation·호출자(actorType)가 저절로 붙는다. 동시에 도는 두 요청은 섞이지 않는다.
 * - 호출자는 자격을 확인한 곳이 req.actorType 에 적은 정해진 이름만 남는다(사람 이름·계정 ID 는 안 남는다).
 * - 서버 전용 파일의 console.* 는 가린 JSON 한 줄이 된다 — [태그]·문장·객체·Error 를 각 칸으로.
 * - 계약: Pi 와 같이 쓰지 않는 api/·server/ 파일이 console 을 쓰면 구조화 console 을 가져온다. Pi 와 같이 쓰는 파일은 가져오지 않는다.
 * - Slack: 서버 Slack 의 출구 하나(postSlack)가 보내기 전에 일부러 싣지 않는 것(경로 있는 URL·전화·이메일·Bearer)을 가린다.
 *   이름·숙소·날짜·건수는 그대로. 청소·정기 작업과 Pi 이벤트·기기 점검 알림이 이 출구로 가고, 이벤트 링크·할 일 링크는 가린 뒤 붙인다.
 *   Pi 의 입실 준비 안전 알림만 Pi 출구(slackNotifier.js)로 따로 간다(봇 지도 ALR.1.1, MP-7 K8).
 */
import '../helpers/isolateDataDir.js'; // 계약 시험이 Pi 파일 이름(워처·숙소 저장소)을 글자로 다룬다 — 가져오지는 않지만 s50 규칙대로
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendInternalError, withErrorBoundary } from '../../server/observability/httpBoundary.js';
import { logStructured } from '../../server/observability/logger.js';
import { console as serverConsole } from '../../server/observability/console.js';
import { ACTOR_TYPES, actorTypeOf, currentRequestContext, runOutsideRequestContext, runWithRequestContext } from '../../server/observability/requestContext.js';
import { createWatcherPropertyLookup } from '../../server/auth/watcherScope.js';
import { slackSafeText } from '../../server/cleaning/_slack.js';
import { useEnv, useFetch } from '../helpers/sandbox.js';
import { COOKIE_NAME, createSessionToken, guardAdmin, requireAdminSession, requireScope } from '../../server/auth/operatorAuth.js';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** 진짜 console 을 잠시 바꿔 남은 줄을 모은다(서버 console 은 부를 때마다 진짜 console 을 찾는다) */
function captureLines(t) {
  const lines = [];
  for (const method of ['error', 'warn', 'log']) {
    t.mock.method(globalThis.console, method, (...args) => lines.push({ method, args }));
  }
  return {
    lines,
    parsed: () => lines.map(({ method, args }) => {
      assert.equal(args.length, 1, '한 줄 = 인자 하나');
      return { method, ...JSON.parse(args[0]) };
    }),
  };
}

function fakeRes() {
  const headers = {};
  return {
    statusCode: 200, headersSent: false, headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(obj) { return this.end(JSON.stringify(obj)); },
    end(chunk) { this.body = chunk; this.headersSent = true; return this; },
  };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('요청 맥락 — 경계 안에서 부른 로그에 요청 번호·호출자가 붙는다', () => {
  test('요청 밖에서는 맥락이 없고, 로그 줄에 요청 칸이 생기지 않는다', t => {
    const out = captureLines(t);
    assert.equal(currentRequestContext(), null);
    const entry = logStructured('info', { message: '요청 밖' });
    assert.equal(entry.requestId, undefined); assert.equal(entry.service, undefined); assert.equal(entry.actorType, undefined);
    assert.equal(out.lines.length, 1);
  });

  test('await 를 넘은 깊은 함수의 console.error 도 같은 요청 번호·service·operation·호출자를 단다', async t => {
    const out = captureLines(t);
    async function deepWork() { await tick(); serverConsole.error('[deep] 무엇이 실패 (숙소A):', 'fixture down'); }
    const handler = withErrorBoundary('cron', async (req, res) => {
      req.actorType = 'cron';
      await deepWork();
      return res.status(200).json({ ok: true });
    });
    const res = fakeRes();
    await handler({ method: 'GET', url: '/api/cron/morning', query: { slug: ['morning'] }, headers: {} }, res);
    const [line] = out.parsed();
    assert.equal(line.method, 'error');
    assert.equal(line.level, 'ERROR');
    assert.equal(line.requestId, res.headers['x-request-id'], '응답 헤더의 번호와 같은 번호');
    assert.equal(line.service, 'cron'); assert.equal(line.operation, 'cron.morning');
    assert.equal(line.actorType, 'cron');
    assert.equal(line.tag, 'deep'); assert.equal(line.message, '무엇이 실패 (숙소A): fixture down');
  });

  test('동시에 도는 두 요청의 로그는 각자의 번호·호출자를 단다', async t => {
    const out = captureLines(t);
    const handler = withErrorBoundary('workers', async (req, res) => {
      req.actorType = req.headers['x-who'];
      await tick(); await tick();
      serverConsole.warn(`[w] ${req.headers['x-who']} 처리 중`);
      return res.status(200).json({ ok: true });
    });
    const resA = fakeRes(); const resB = fakeRes();
    await Promise.all([
      handler({ method: 'POST', url: '/api/workers/heartbeat', query: {}, headers: { 'x-who': 'worker' } }, resA),
      handler({ method: 'POST', url: '/api/workers/heartbeat', query: {}, headers: { 'x-who': 'pi' } }, resB),
    ]);
    const lines = out.parsed();
    assert.equal(lines.length, 2);
    const byActor = Object.fromEntries(lines.map(line => [line.actorType, line]));
    assert.equal(byActor.worker.requestId, resA.headers['x-request-id']);
    assert.equal(byActor.pi.requestId, resB.headers['x-request-id']);
    assert.notEqual(resA.headers['x-request-id'], resB.headers['x-request-id']);
    assert.equal(byActor.worker.message, 'worker 처리 중');
  });

  test('부른 쪽이 준 칸이 맥락보다 먼저다', async t => {
    captureLines(t);
    await runWithRequestContext({ requestId: 'req_aaaaaaaaaaaa', service: 'cron', operation: 'cron.morning' }, async () => {
      const entry = logStructured('info', { operation: 'cron.morning.sms', jobId: 'j1' });
      assert.equal(entry.operation, 'cron.morning.sms');
      assert.equal(entry.requestId, 'req_aaaaaaaaaaaa');
      assert.equal(entry.jobId, 'j1');
    });
  });

  test('호출자는 정해진 이름만 — 그 밖의 값(사람 이름·계정 ID·대소문자 다름)은 비운다', async t => {
    const out = captureLines(t);
    assert.deepEqual([...ACTOR_TYPES], ['admin', 'operator', 'anonymous', 'pi', 'cron', 'worker', 'google', 'cleaner-link', 'cloudflare', 'monitor']);
    for (const value of ACTOR_TYPES) assert.equal(actorTypeOf({ actorType: value }), value);
    for (const value of ['홍길동', 'operator-42', 'ADMIN', '', null, 7, { role: 'admin' }]) {
      assert.equal(actorTypeOf({ actorType: value }), undefined, String(value));
    }
    assert.equal(actorTypeOf(undefined), undefined); assert.equal(actorTypeOf(null), undefined);
    const handler = withErrorBoundary('cleaning', async (req, res) => {
      req.actorType = 'kim@example.com';
      serverConsole.error('[x] 실패');
      return res.status(200).json({ ok: true });
    });
    await handler({ method: 'GET', url: '/api/cleaning/jobs', query: { slug: ['jobs'] }, headers: {} }, fakeRes());
    const [line] = out.parsed();
    assert.equal('actorType' in line, false);
    assert.doesNotMatch(JSON.stringify(line), /kim@example\.com/);
  });

  test('여러 요청이 같이 기다리는 일은 맥락 밖 — 처음 부른 요청의 번호가 붙지 않는다(워처 숙소 목록 조회)', async t => {
    const out = captureLines(t);
    let calls = 0;
    const lookup = createWatcherPropertyLookup({
      getUrls: () => ['http://watcher.invalid'],
      fetchImpl: async () => { calls += 1; await tick(); throw new Error('fixture watcher down'); },
    });
    const [first, second] = await Promise.all([
      runWithRequestContext({ requestId: 'req_111111111111', service: 'properties', operation: 'properties', actorType: 'operator' }, () => lookup()),
      runWithRequestContext({ requestId: 'req_222222222222', service: 'cron', operation: 'cron.morning', actorType: 'cron' }, () => lookup()),
    ]);
    assert.equal(calls, 1, '두 요청이 조회 하나를 같이 기다린다');
    assert.deepEqual(first, []); assert.deepEqual(second, []);
    const [line] = out.parsed();
    assert.equal(line.tag, 'watcherScope');
    assert.equal(line.requestId, undefined); assert.equal(line.actorType, undefined);
    assert.equal(runOutsideRequestContext(() => currentRequestContext()), null);
  });

  test('경계의 응답이 아닌 응답 객체에 보낸 5xx 는 번호만 빌린다 — 바깥 요청의 5xx 기록을 막지 않는다', async t => {
    const out = captureLines(t);
    const handler = withErrorBoundary('cron', async (req, res) => {
      req.actorType = 'cron';
      const sub = fakeRes(); // 크론 하위 단계에 넘기는 가짜 응답과 같은 경우
      sendInternalError(sub, new Error('fixture sub-step failed'));
      assert.equal(sub.statusCode, 500, '하위 응답에도 답한다');
      return res.status(500).json({ error: '아침 작업 실패' });
    });
    const res = fakeRes();
    await handler({ method: 'GET', url: '/api/cron/morning', query: { slug: ['morning'] }, headers: {} }, res);
    const lines = out.parsed();
    const requestId = res.headers['x-request-id'];
    assert.deepEqual(lines.map(({ level, requestId: id, actorType }) => [level, id, actorType]), [
      ['ERROR', requestId, 'cron'], // 하위 단계의 원인
      ['WARN', requestId, 'cron'], // 바깥 요청이 보낸 500 도 한 줄
    ]);
  });

  test('핸들러가 던진 500 의 원인 줄에도 호출자가 붙는다', async t => {
    const out = captureLines(t);
    const handler = withErrorBoundary('events', async req => {
      req.actorType = 'pi';
      throw new Error('fixture crash');
    });
    const res = fakeRes();
    await handler({ method: 'POST', url: '/api/events/write', query: { slug: ['write'] }, headers: {} }, res);
    assert.equal(res.statusCode, 500);
    const errorLine = out.parsed().find(line => line.level === 'ERROR');
    assert.equal(errorLine.actorType, 'pi');
    assert.equal(errorLine.requestId, res.headers['x-request-id']);
  });
});

describe('로그인 문지기가 호출자 칸을 적는다 — 역할만(계정 ID 는 적지 않는다)', () => {
  const SECRET = 'fixture-session-secret-0123456789';
  const env = { PROPOS_AUTH_MODE: 'enforce', PROPOS_ADMIN_PASSWORD: 'correct horse', PROPOS_SESSION_SECRET: SECRET };
  const NOW = Date.parse('2026-12-06T03:00:00Z');
  const cookieReq = session => ({
    method: 'GET', url: '/api/x', headers: session ? { cookie: `${COOKIE_NAME}=${createSessionToken(env, NOW, session)}` } : {},
  });

  test('guardAdmin — 로그인 없음 anonymous, 관리자 admin, 운영자 operator', () => {
    const none = cookieReq(null); guardAdmin(none, fakeRes(), env, NOW); assert.equal(none.actorType, 'anonymous');
    const admin = cookieReq({ role: 'admin' }); assert.equal(guardAdmin(admin, fakeRes(), env, NOW), true); assert.equal(admin.actorType, 'admin');
    const op = cookieReq({ role: 'operator', sub: 'op-1', ph: 'x' }); guardAdmin(op, fakeRes(), env, NOW);
    assert.equal(op.actorType, 'operator', '운영자 번호(op-1)는 남기지 않는다');
  });

  test('requireAdminSession — 같은 규칙', () => {
    const none = cookieReq(null); requireAdminSession(none, fakeRes(), env, NOW); assert.equal(none.actorType, 'anonymous');
    const admin = cookieReq({ role: 'admin' }); requireAdminSession(admin, fakeRes(), env, NOW); assert.equal(admin.actorType, 'admin');
  });

  test('requireScope — 관리자는 DB 없이 admin, 로그인 없음 anonymous', async () => {
    const admin = cookieReq({ role: 'admin' });
    await requireScope(admin, fakeRes(), () => { throw new Error('관리자는 DB 를 열지 않는다'); }, env, NOW);
    assert.equal(admin.actorType, 'admin');
    const none = cookieReq(null);
    await requireScope(none, fakeRes(), () => { throw new Error('로그인 없음도 DB 를 열지 않는다'); }, env, NOW);
    assert.equal(none.actorType, 'anonymous');
  });

  test('requireScope — 정지·삭제된 계정(DB 확인에서 거절)은 operator 가 아니라 anonymous', async () => {
    const op = cookieReq({ role: 'operator', sub: 'op-1', ph: 'x' });
    const res = fakeRes();
    assert.equal(await requireScope(op, res, () => ({ query: async () => ({ rows: [] }) }), env, NOW), null);
    assert.equal(res.statusCode, 401);
    assert.equal(op.actorType, 'anonymous');
  });

  test('인증 off 에서는 적지 않는다(호출자를 모른다)', () => {
    const req = cookieReq(null);
    assert.equal(guardAdmin(req, fakeRes(), { PROPOS_AUTH_MODE: 'off' }, NOW), true);
    assert.equal(req.actorType, undefined);
  });
});

describe('서버 console — 가린 JSON 한 줄', () => {
  test('수준: log·info → INFO(console.log), warn → WARN, error → ERROR, debug → DEBUG', t => {
    const out = captureLines(t);
    serverConsole.log('a'); serverConsole.info('b'); serverConsole.warn('c'); serverConsole.error('d'); serverConsole.debug('e');
    assert.deepEqual(out.parsed().map(({ method, level, message }) => [method, level, message]), [
      ['log', 'INFO', 'a'], ['log', 'INFO', 'b'], ['warn', 'WARN', 'c'], ['error', 'ERROR', 'd'], ['log', 'DEBUG', 'e'],
    ]);
  });

  test('맨 앞 영문 [태그] 만 tag 칸으로 — 한글·숫자로 시작하는 대괄호는 문장에 남는다', t => {
    const out = captureLines(t);
    serverConsole.error('[cancelJob] 취소 알림 실패 (c1):', 'down');
    serverConsole.error('[auth:log] 로그인 없는 호출 GET /api/x');
    serverConsole.error('[파주201] 숙소 이름이 태그 자리에');
    serverConsole.error('[42] 숫자');
    serverConsole.error('앞에 없음 [tag] 가운데');
    assert.deepEqual(out.parsed().map(({ tag, message }) => [tag, message]), [
      ['cancelJob', '취소 알림 실패 (c1): down'],
      ['auth:log', '로그인 없는 호출 GET /api/x'],
      [undefined, '[파주201] 숙소 이름이 태그 자리에'],
      [undefined, '[42] 숫자'],
      [undefined, '앞에 없음 [tag] 가운데'],
    ]);
  });

  test('문장 속 주소·전화·이메일·Bearer 값은 가린다', t => {
    const out = captureLines(t);
    serverConsole.error('[ical] 실패 https://www.airbnb.co.kr/calendar/ical/123.ics?s=SECRETTOKEN 010-1234-5678 owner@example.com Bearer abc.def.ghi');
    const [line] = out.parsed();
    assert.doesNotMatch(line.message, /SECRETTOKEN|calendar\/ical|1234-5678|010-1234|owner@|abc\.def\.ghi/);
    assert.match(line.message, /https:\/\/www\.airbnb\.co\.kr/, 'URL 은 출처만');
    assert.match(line.message, /5678/, '전화는 끝 4자리');
    assert.match(line.message, /o\*\*\*@example\.com/, '이메일은 첫 글자와 도메인');
  });

  test('객체 인자는 details 칸 — 비밀 이름의 칸은 [REDACTED], 여러 개면 배열', t => {
    const out = captureLines(t);
    serverConsole.warn('[push] 실패:', { code: 'x', token: 'fcm-secret-token', phone: '010-9999-0000' });
    serverConsole.warn('[two]', { a: 1 }, { b: 2 });
    const [one, two] = out.parsed();
    assert.equal(one.details.code, 'x');
    assert.equal(one.details.token, '[REDACTED]');
    assert.doesNotMatch(JSON.stringify(one), /fcm-secret-token|9999-0000/);
    assert.deepEqual(two.details, [{ a: 1 }, { b: 2 }]);
  });

  test('Error 인자는 error 칸에 요약 — 가린 message·SQLSTATE, DB 오류 DETAIL 은 남기지 않는다', t => {
    const out = captureLines(t);
    const dbError = Object.assign(new Error('duplicate key owner@example.com'), { code: '23505', detail: 'Key (phone)=(010-1234-5678) already exists.' });
    serverConsole.error('[db] 저장 실패', dbError, new Error('두 번째 오류'));
    const [line] = out.parsed();
    assert.equal(line.error.code, '23505');
    assert.doesNotMatch(JSON.stringify(line), /owner@example|1234-5678|already exists/);
    assert.equal(line.message, '저장 실패 두 번째 오류', '두 번째 Error 는 문장으로(가려서)');
  });

  test('대체 줄은 부른 쪽이 준 요청 번호를 먼저 쓴다(요청 맥락이 없는 개발 서버) — 주입한 시각도', t => {
    const out = captureLines(t);
    const broken = { get boom() { throw new Error('getter'); } };
    logStructured('error', { requestId: 'req_cccccccccccc', service: 'cleaning', detail: broken }, { now: () => new Date('2026-12-06T00:00:00Z') });
    const [line] = out.parsed();
    assert.equal(line.requestId, 'req_cccccccccccc'); assert.equal(line.service, 'cleaning');
    assert.equal(line.timestamp, '2026-12-06T00:00:00.000Z');
    assert.match(line.message, /로그 한 줄을 만들지 못했어요/);
  });

  test('로그는 요청을 깨지 않는다 — BigInt 는 글자로, JSON 이 안 되는 값은 맥락과 안내만 남긴다', async t => {
    const out = captureLines(t);
    serverConsole.warn('[n] 큰 수', { count: 10n });
    const broken = { get boom() { throw new Error('getter 01012345678'); } };
    await runWithRequestContext({ requestId: 'req_bbbbbbbbbbbb', service: 'cron', operation: 'cron.evening', actorType: 'cron' }, async () => {
      assert.doesNotThrow(() => serverConsole.error('[x] 실패', broken));
    });
    const [big, fallback] = out.parsed();
    assert.deepEqual(big.details, { count: '10' });
    assert.equal(fallback.level, 'ERROR');
    assert.equal(fallback.requestId, 'req_bbbbbbbbbbbb'); assert.equal(fallback.actorType, 'cron');
    assert.match(fallback.message, /로그 한 줄을 만들지 못했어요/);
    assert.doesNotMatch(JSON.stringify(fallback), /01012345678/);
  });
});

describe('Slack 보내기 전 가리기 — 청소·정기 작업 Slack 의 출구(postSlack)', () => {
  test('주소는 출처만, 이메일은 첫 글자 + 도메인, 전화는 끝 4자리, Bearer 값은 지운다 — 이름·숙소·날짜·건수·줄바꿈은 그대로', () => {
    const text = [
      '🚨 [PROPOS] Gmail Watch 갱신 실패',
      '사유: fetch failed https://kv.example.invalid/set/key?token=SECRET Bearer abc.def',
      '[PROPOS] ⚠️ 파주201 12월 7일 청소 — 미등록 담당자 stranger@example.com — 수동 확인 필요',
      '연락처 010-1234-5678 · 김담당 · 3건',
      '→ https://www.proposonline.com',
    ].join('\n');
    const safe = slackSafeText(text);
    assert.doesNotMatch(safe, /SECRET|set\/key|abc\.def|1234-5678|stranger@/);
    assert.match(safe, /https:\/\/kv\.example\.invalid\/…/);
    assert.match(safe, /파주201 12월 7일 청소 — 미등록 담당자 s\*\*\*@example\.com — 수동 확인 필요/, '누구인지는 구글 캘린더 그 날짜 일정에서 확인한다(DEC-31)');
    assert.match(safe, /\*\*\*-5678/);
    assert.match(safe, /김담당 · 3건/);
    assert.match(safe, /→ https:\/\/www\.proposonline\.com$/, '경로 없는 대시보드 주소는 그대로');
    assert.equal(safe.split('\n').length, 5, '줄바꿈은 그대로');
  });

  test('보통 길이는 그대로, Slack 이 자르는 40,000자 근처만 자른다', () => {
    assert.equal(slackSafeText('가'.repeat(5000)), '가'.repeat(5000));
    const safe = slackSafeText('가'.repeat(45_000));
    assert.equal(safe.length, 39_001);
    assert.ok(safe.endsWith('…'));
  });

  test('실제 postSlack 이 가린 문장을 웹훅으로 보낸다', async t => {
    useEnv(t, { PROPOS_SLACK_WEBHOOK: 'https://hooks.slack.invalid/services/fixture' });
    const bodies = [];
    useFetch(t, async (url, init) => { bodies.push({ url: String(url), text: JSON.parse(init.body).text }); return new Response('ok'); });
    const { postSlack } = await import(`../../server/cleaning/_slack.js?masked=${Date.now()}`);
    assert.equal(await postSlack('사유: fetch failed https://x.invalid/a/b?token=S 010-2222-3333'), true);
    assert.deepEqual(bodies, [{ url: 'https://hooks.slack.invalid/services/fixture', text: '사유: fetch failed https://x.invalid/… ***-3333' }]);
  });
});

describe('서버 Slack 은 출구 하나로 가린다 — Pi 이벤트·기기 점검 알림도(봇 지도 ALR.1.1, MP-7 K8)', () => {
  const WEBHOOK = 'https://hooks.slack.invalid/services/fixture';
  const EVENT_ID = '11111111-1111-4111-8111-111111111111';
  /** 웹훅 주소를 정하고 진짜 출구를 새로 읽는다(주소는 읽을 때 한 번 정해진다). 보낸 것을 모은다 */
  async function slackExit(t, { respond = async () => new Response('ok'), ...options } = {}) {
    const webhook = 'webhook' in options ? options.webhook : WEBHOOK; // webhook: undefined = 설정 없음
    useEnv(t, { PROPOS_SLACK_WEBHOOK: webhook, PROPOS_BASE_URL: 'https://propos.fixture.test' });
    const sent = [];
    useFetch(t, async (url, init) => { sent.push({ url: String(url), text: JSON.parse(init.body).text, signal: init.signal }); return respond(); });
    const exit = await import(`../../server/cleaning/_slack.js?exit=${Date.now()}-${Math.random()}`);
    return { ...exit, sent };
  }

  test('이벤트 알림 — 문장은 가리고 이벤트 링크는 가린 뒤 그대로 붙인다. 부른 쪽의 제한 시간을 넘긴다', async t => {
    const { notifyEvent, sent } = await slackExit(t);
    const signal = AbortSignal.timeout(5_000);
    const label = '소음 — 사유: https://ha.invalid/api/x?token=S 010-2222-3333 guest@example.com';
    assert.deepEqual(await notifyEvent(EVENT_ID, '파주201', 'noise_detected', { signal, label }), { sent: true });
    assert.deepEqual(sent.map(({ url, text }) => ({ url, text })), [{
      url: WEBHOOK,
      text: `[파주201] 소음 — 사유: https://ha.invalid/… ***-3333 g***@example.com → https://propos.fixture.test/events/${EVENT_ID}`,
    }]);
    assert.equal(sent[0].signal, signal);
  });

  test('이벤트 알림 — 웹훅이 없으면 보내지 않고, 보내기가 실패해도 던지지 않고 { sent:false }', async t => {
    captureLines(t);
    const none = await slackExit(t, { webhook: undefined });
    assert.deepEqual(await none.notifyEvent(EVENT_ID, '파주201', 'checkin_not_detected'), { sent: false });
    assert.deepEqual(none.sent, []);
    const down = await slackExit(t, { respond: async () => { throw new Error('fetch failed'); } });
    assert.deepEqual(await down.notifyEvent(EVENT_ID, '파주201', 'checkin_not_detected'), { sent: false });
    const refused = await slackExit(t, { respond: async () => new Response('no', { status: 500 }) });
    assert.deepEqual(await refused.notifyEvent(EVENT_ID, '파주201', 'checkin_not_detected'), { sent: false });
  });

  test('기기 알림 — 문장을 가리고 5초 제한을 붙인다. 부른 쪽이 준 제한 시간은 그대로 쓴다', async t => {
    const { notifyDeviceAlert, sent } = await slackExit(t);
    const text = '[파주201] 🔧 감시 멈춤 — 거실 센서: 응답 없음 https://ha.invalid/api/states/x · 할 일: 010-2222-3333 로 연락';
    assert.deepEqual(await notifyDeviceAlert(text), { sent: true });
    assert.equal(sent[0].text, '[파주201] 🔧 감시 멈춤 — 거실 센서: 응답 없음 https://ha.invalid/… · 할 일: ***-3333 로 연락');
    assert.ok(sent[0].signal instanceof AbortSignal, '제한 시간 없이 보내면 Pi 요청 제한(10초)을 넘길 수 있다');
    const signal = AbortSignal.timeout(1_000);
    await notifyDeviceAlert('[파주201] ✅ 감시 다시 정상 — 거실 센서', { signal });
    assert.equal(sent[1].signal, signal);
  });

  test('기기 알림 — 웹훅이 없거나 https 가 아니면 { sent:false, skipped:true }(다시 보내지 않음), 보내기 실패는 { sent:false }(다시 보냄)', async t => {
    captureLines(t);
    for (const webhook of [undefined, 'http://hooks.slack.invalid/services/fixture']) {
      const { notifyDeviceAlert, sent } = await slackExit(t, { webhook });
      assert.deepEqual(await notifyDeviceAlert('[파주201] 🔧 감시 멈춤'), { sent: false, skipped: true }, String(webhook));
      assert.deepEqual(sent, []);
    }
    const down = await slackExit(t, { respond: async () => { throw new Error('fetch failed'); } });
    assert.deepEqual(await down.notifyDeviceAlert('[파주201] 🔧 감시 멈춤'), { sent: false });
    const refused = await slackExit(t, { respond: async () => new Response('no', { status: 500 }) });
    assert.deepEqual(await refused.notifyDeviceAlert('[파주201] 🔧 감시 멈춤'), { sent: false });
  });
  test('계약 — 서버에서 Slack 웹훅으로 보내는 곳은 postSlack 하나, Pi 출구는 입실 준비 안전 알림 하나', () => {
    const rel = file => path.relative(ROOT, file);
    const files = [...walk(path.join(ROOT, 'api')), ...walk(path.join(ROOT, 'server'))];
    const source = file => withoutComments(readFileSync(file, 'utf8'));
    const SEND = /\bfetch\(\s*(?:slackWebhook|SLACK_WEBHOOK|WEBHOOK_URL|process\.env\.PROPOS_SLACK_WEBHOOK)\b/g;
    const senders = files.flatMap(file => (source(file).match(SEND) ?? []).map(() => rel(file))).sort();
    assert.deepEqual(senders, ['server/cleaning/_slack.js', 'server/slackNotifier.js'], '새 Slack 알림은 postSlack 을 부른다(보내기 전에 가린다)');
    const readers = files.filter(file => source(file).includes('PROPOS_SLACK_WEBHOOK')).map(rel).sort();
    assert.deepEqual(readers, ['api/cron/[...slug].js', 'server/cleaning/_slack.js', 'server/slackNotifier.js'],
      '웹훅 주소를 읽는 곳이 늘면 그곳도 postSlack 을 거치는지 본다');
    const pi = piSharedFiles();
    assert.ok(pi.has(path.join(ROOT, 'server/slackNotifier.js')), 'Pi 출구는 Pi 와 같이 쓰는 파일이다');
    assert.ok(!pi.has(path.join(ROOT, 'server/cleaning/_slack.js')), '서버 출구는 Pi 로 보내지 않는다 — 서버 전용 로그 모듈을 가져온다');
  });
});

// ── 계약: 서버 console 을 쓰는 곳 ──────────────────────────────────────────

const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^;]*?\sfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function localImports(file) {
  const source = readFileSync(file, 'utf8');
  const found = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (!spec?.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), spec);
    if (existsSync(target) && statSync(target).isFile()) found.push(target);
  }
  return found;
}

/** Pi 워처 진입 파일에서 닿는 저장소 파일 전부 — Pi 와 같이 쓰는 파일 */
function piSharedFiles() {
  const seen = new Set();
  const queue = [path.join(ROOT, 'scripts/occupancy-watcher-standalone.mjs')];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...localImports(file));
  }
  return seen;
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(full);
    return /\.(m?js)$/.test(entry.name) ? [full] : [];
  });
}

const CONSOLE_CALL = /\bconsole\.(?:log|info|warn|error|debug)\s*\(/;
const STRUCTURED_IMPORT = /import\s*\{\s*console\s*\}\s*from\s*['"][./]+(?:server\/)?observability\/console\.js['"]/;
const withoutComments = source => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('계약 — 서버 console 을 쓰는 곳', () => {
  const pi = piSharedFiles();
  const rel = file => path.relative(ROOT, file);

  test('Pi 와 같이 쓰는 파일 목록을 찾았다(워처·숙소 저장소·HA 프록시·감지기 핸들러)', () => {
    for (const expected of ['server/occupancyWatcher.js', 'server/propertiesStore.js', 'server/haProxy.js', 'server/monitoringEventHandler.js', 'server/watcherAuth.js']) {
      assert.ok([...pi].some(file => rel(file) === expected), expected);
    }
  });

  test('Pi 와 같이 쓰지 않는 api/·server/ 파일이 console 을 쓰면 구조화 console 을 가져온다', () => {
    const files = [...walk(path.join(ROOT, 'api')), ...walk(path.join(ROOT, 'server'))]
      .filter(file => !pi.has(file) && !rel(file).startsWith('server/observability/'));
    const missing = files.filter(file => {
      const source = readFileSync(file, 'utf8');
      return CONSOLE_CALL.test(withoutComments(source)) && !STRUCTURED_IMPORT.test(source);
    }).map(rel);
    assert.deepEqual(missing, [], '이 파일들은 console 을 쓰지만 가린 구조화 console 을 가져오지 않는다');
  });

  test('Pi 와 같이 쓰는 파일은 구조화 console·요청 맥락을 가져오지 않는다(Pi 로 보내는 파일 목록이 늘지 않게)', () => {
    const offenders = [...pi].filter(file => /observability\/(console|requestContext|logger|httpBoundary)\.js/.test(readFileSync(file, 'utf8'))).map(rel);
    assert.deepEqual(offenders, []);
  });

  test('자격을 확인한 곳이 호출자를 적는다 — 크론 키·Pi 키(집 안 신호 포함)·담당자 앱·구글 알림·담당자 문자 링크·Cloudflare 터널 알림·외부 감시 서비스', () => {
    const read = file => readFileSync(path.join(ROOT, file), 'utf8');
    const cron = read('api/cron/[...slug].js');
    assert.match(cron, /if \(cronSecret\) req\.actorType = "cron";/);
    const events = read('api/events/[...slug].js');
    assert.match(events, /if \(!hasWatcherSecret\(req\.headers, process\.env\)\) \{\s*return sendJson\(res, 401, [^}]+\}\);\s*\}\s*req\.actorType = "pi";/,
      'Pi 키를 확인한 뒤에만 pi');
    assert.match(events, /if \(action === "home-beacon" && req\.method === "POST"\) \{\s*if \(!hasWatcherSecret\(req\.headers, process\.env\)\) return sendJson\(res, 401, [^;]+;\s*req\.actorType = "pi";/,
      '집 안 신호(DM-Q5)도 Pi 키를 확인한 뒤에만 pi');
    assert.match(events, /if \(!hasCloudflareWebhookSecret\(req\.headers, process\.env\)\) return sendJson\(res, 401, [^;]+;\s*req\.actorType = "cloudflare";/,
      'Cloudflare 비밀값을 확인한 뒤에만 cloudflare');
    assert.match(events, /if \(!hasHealthKey\(key, process\.env\)\) return sendJson\(res, 401, [^;]+;\s*req\.actorType = "monitor";/,
      '층별 확인 비밀값을 확인한 뒤에만 monitor');
    assert.match(read('api/workers/[...slug].js'), /req\.actorType = "worker";/);
    const cleaning = read('api/cleaning/[...slug].js');
    assert.match(cleaning, /if \(webhookSecret\) req\.actorType = "google";/);
    assert.match(cleaning, /if \(!secretMatches\(qs\.get\("secret"\), webhookSecret\)\) \{[\s\S]{0,200}?return res\.status\(200\)\.end\(\);\s*\}\s*req\.actorType = "google";/,
      '메일 알림 비밀값을 확인한 뒤에만 google');
    assert.equal(cleaning.match(/req\.actorType = "cleaner-link";/g)?.length, 2, '확인 링크 c·거절 링크 d');
    for (const [file, source] of [['cron', cron], ['events', events], ['cleaning', cleaning]]) {
      for (const [, value] of source.matchAll(/req\.actorType = "([^"]+)"/g)) assert.ok(ACTOR_TYPES.includes(value), `${file}: ${value}`);
    }
  });
});
