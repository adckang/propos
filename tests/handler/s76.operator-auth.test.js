import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  authMode, authConfigured, checkPassword, createSessionToken, verifySessionToken, parseCookies,
  sessionCookie, clearedCookie, guardAdmin, requireAdminSession, requireScope, getSession, parseSessionToken, handleAuthRoute, loginThrottled,
  recordLoginResult, _resetLoginAttempts, COOKIE_NAME, LOGIN_MAX_FAILS, LOGIN_MAX_FAILS_PER_IP,
} from '../../server/auth/operatorAuth.js';
import { passwordFingerprint, verifyPassword } from '../../server/auth/operatorAccounts.js';
import pg from 'pg';
import { useEnv, useGlobal } from '../helpers/sandbox.js';
import { takeRequestId } from '../helpers/errorEnvelope.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');

const SECRET = 'x'.repeat(32);
const env = (extra = {}) => ({ PROPOS_AUTH_MODE: 'enforce', PROPOS_ADMIN_PASSWORD: 'correct horse', PROPOS_SESSION_SECRET: SECRET, ...extra });
const fakeRes = () => { const r = { statusCode: 200, headers: {}, body: null, setHeader(k, v) { r.headers[k] = v; }, end(b) { r.body = b ? JSON.parse(b) : null; } }; return r; };
const reqWith = (token, extra = {}) => ({ method: 'GET', url: '/api/x?y=1', headers: token ? { cookie: `${COOKIE_NAME}=${token}` } : {}, ...extra });

describe('모드·설정', () => {
  test('미설정/알 수 없는 값은 off — 배포해도 동작이 안 바뀐다', () => {
    assert.equal(authMode({}), 'off');
    assert.equal(authMode({ PROPOS_AUTH_MODE: 'whatever' }), 'off');
    assert.equal(authMode({ PROPOS_AUTH_MODE: ' ENFORCE ' }), 'enforce');
    assert.equal(authMode({ PROPOS_AUTH_MODE: 'log' }), 'log');
  });
  test('비밀번호와 16자 이상 서명키가 모두 있어야 설정 완료', () => {
    assert.equal(authConfigured(env()), true);
    assert.equal(authConfigured(env({ PROPOS_SESSION_SECRET: 'x'.repeat(16) })), true);
    assert.equal(authConfigured(env({ PROPOS_SESSION_SECRET: 'x'.repeat(15) })), false);
    assert.equal(authConfigured(env({ PROPOS_ADMIN_PASSWORD: '' })), false);
  });
});

describe('세션 토큰', () => {
  test('발급한 토큰은 검증을 통과한다', () => assert.equal(verifySessionToken(createSessionToken(env()), env()), true));
  test('만료되면 거절', () => {
    const issuedAt = 1_000_000;
    const expiresAt = issuedAt + 12 * 60 * 60 * 1000;
    const t = createSessionToken(env(), issuedAt);
    assert.equal(verifySessionToken(t, env(), expiresAt - 1), true);
    assert.equal(verifySessionToken(t, env(), expiresAt), false);
    assert.equal(verifySessionToken(t, env(), expiresAt + 1), false);
  });
  test('내용을 바꾸거나 다른 키로 서명하면 거절', () => {
    const [payload, sig] = createSessionToken(env()).split('.');
    const forged = Buffer.from(JSON.stringify({ role: 'operator', exp: 9999999999 })).toString('base64url');
    assert.equal(verifySessionToken(`${forged}.${sig}`, env()), false);
    assert.equal(verifySessionToken(`${payload}.${sig}`, env({ PROPOS_SESSION_SECRET: 'y'.repeat(32) })), false);
    assert.equal(verifySessionToken(`${payload}.${sig}.extra`, env()), false);
  });
  test('쓰레기 입력은 예외 없이 거절', () => {
    for (const t of [undefined, null, '', 'abc', '.', 'a.b', 123]) assert.equal(verifySessionToken(t, env()), false);
  });
  test('서명키가 없으면 항상 거절', () => assert.equal(verifySessionToken(createSessionToken(env()), {}), false));
  test('역할이 담긴다: admin(기본) / operator+sub, sub 없는 operator·모르는 역할은 거절', () => {
    assert.deepEqual(parseSessionToken(createSessionToken(env()), env()).role, 'admin');
    const op = parseSessionToken(createSessionToken(env(), Date.now(), { role: 'operator', sub: 'op-1', ph: 'fp' }), env());
    assert.deepEqual([op.role, op.sub, op.ph], ['operator', 'op-1', 'fp']);
    assert.equal(parseSessionToken(createSessionToken(env(), Date.now(), { role: 'operator', sub: null, ph: 'fp' }), env()), null);
    assert.equal(parseSessionToken(createSessionToken(env(), Date.now(), { role: 'operator', sub: 'op-1' }), env()), null); // 비밀번호 지문 없는 운영자 토큰은 거절
    assert.equal(parseSessionToken(createSessionToken(env(), Date.now(), { role: 'root', sub: 'x', ph: 'fp' }), env()), null);
  });
  test('운영자 토큰의 sub 를 바꿔치기하면 서명이 깨져 거절', () => {
    const t = createSessionToken(env(), Date.now(), { role: 'operator', sub: 'op-1', ph: 'fp' });
    const [, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ role: 'operator', sub: 'op-2', ph: 'fp', exp: 9999999999 })).toString('base64url');
    assert.equal(parseSessionToken(`${forged}.${sig}`, env()), null);
    assert.equal(parseSessionToken(t, env())?.sub, 'op-1');
  });
});

describe('비밀번호·쿠키', () => {
  test('비밀번호 비교', () => {
    assert.equal(checkPassword('correct horse', env()), true);
    assert.equal(checkPassword('wrong', env()), false);
    assert.equal(checkPassword('', env()), false);
    assert.equal(checkPassword(undefined, env()), false);
    assert.equal(checkPassword('anything', {}), false);
  });
  test('쿠키는 HttpOnly·SameSite=Strict·Secure, 로컬 http 에서는 Secure 생략', () => {
    assert.deepEqual(sessionCookie('tok').split('; ').sort(), [
      'HttpOnly', 'Max-Age=43200', 'Path=/', 'SameSite=Strict', 'Secure', `${COOKIE_NAME}=tok`,
    ]);
    assert.deepEqual(sessionCookie('tok', { secure: false }).split('; ').sort(), [
      'HttpOnly', 'Max-Age=43200', 'Path=/', 'SameSite=Strict', `${COOKIE_NAME}=tok`,
    ]);
    assert.deepEqual(clearedCookie().split('; ').sort(), [
      'HttpOnly', 'Max-Age=0', 'Path=/', 'SameSite=Strict', 'Secure', `${COOKIE_NAME}=`,
    ]);
  });
  test('쿠키 파싱', () => assert.deepEqual(parseCookies('a=1; propos_session=abc%3D; b=2'), { a: '1', propos_session: 'abc=', b: '2' }));
});

const HASH = `scrypt$${'a'.repeat(32)}$${'b'.repeat(64)}`;
const PH = passwordFingerprint(HASH);
const opToken = (sub = 'op-1', e = env(), ph = PH) => createSessionToken(e, Date.now(), { role: 'operator', sub, ph });
// 운영자 계정을 흉내 내는 가짜 DB: 상태·배정을 한 번에 읽는 쿼리(1회 왕복)만 지원
const fakeDb = ({ operators = { 'op-1': { active: true, props: ['A', 'B'], hash: HASH } } } = {}) => ({
  calls: 0,
  async query(sql, params) {
    this.calls += 1;
    if (sql.includes('FROM operators o LEFT JOIN operator_properties')) {
      const o = operators[params[0]];
      return { rows: o ? [{ active: o.active, password_hash: o.hash ?? HASH, property_ids: o.props }] : [] };
    }
    if (sql.includes('FROM operators WHERE email')) return { rows: [] }; // 가입된 이메일 없음
    throw new Error(`예상 못 한 SQL: ${sql}`);
  },
});

describe('guardAdmin — 관리자 전용 문지기', () => {
  test('off: 누구나 통과, 응답을 건드리지 않는다', () => {
    const res = fakeRes();
    assert.equal(guardAdmin(reqWith(null), res, env({ PROPOS_AUTH_MODE: 'off' })), true);
    assert.equal(res.body, null);
  });
  test('log: 통과시키되 로그인 없는 호출은 경고(쿼리스트링은 안 남김)', () => {
    const logs = [];
    assert.equal(guardAdmin(reqWith(null), fakeRes(), env({ PROPOS_AUTH_MODE: 'log' }), Date.now(), (m) => logs.push(m)), true);
    assert.deepEqual(logs, ['[auth:log] 로그인 없는 호출 GET /api/x']);
  });
  test('enforce: 로그인 없으면 401, 관리자는 통과, 운영자(숙소 제한 계정)는 403', () => {
    let res = fakeRes();
    assert.equal(guardAdmin(reqWith(null), res, env()), false);
    assert.equal(res.statusCode, 401);
    assert.equal(guardAdmin(reqWith(createSessionToken(env())), fakeRes(), env()), true);
    res = fakeRes();
    assert.equal(guardAdmin(reqWith(opToken()), res, env()), false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'FORBIDDEN');
  });
  test('enforce: 위조·만료 토큰은 401', () => {
    const now = Date.parse('2026-11-17T00:00:00Z');
    for (const invalid of ['forged.token', createSessionToken(env(), 1)]) {
      const res = fakeRes();
      assert.equal(guardAdmin(reqWith(invalid), res, env(), now), false);
      assert.equal(res.statusCode, 401);
      assert.deepEqual(res.body, { error: '로그인이 필요해요', code: 'AUTH_REQUIRED' });
      assert.equal(res.headers['Set-Cookie'], undefined);
    }
  });
  test('enforce 인데 비밀번호·키 미설정이면 전부 거절 (설정 실수로 열리지 않는다)', () => {
    const res = fakeRes();
    assert.equal(guardAdmin(reqWith(null), res, { PROPOS_AUTH_MODE: 'enforce' }), false);
    assert.equal(res.statusCode, 500);
  });
});

describe('requireAdminSession — 계정 관리는 어떤 모드에서도 진짜 관리자 세션만', () => {
  test('off·log 모드에서도 익명은 401 (로그인을 켜기 전에 누구나 계정을 만드는 일을 막는다)', () => {
    for (const mode of ['off', 'log', 'enforce']) {
      const res = fakeRes();
      assert.equal(requireAdminSession(reqWith(null), res, env({ PROPOS_AUTH_MODE: mode })), false, mode);
      assert.equal(res.statusCode, 401, mode);
    }
  });
  test('관리자 세션은 통과, 운영자 세션은 403', () => {
    for (const mode of ['off', 'log', 'enforce']) {
      assert.equal(requireAdminSession(reqWith(createSessionToken(env())), fakeRes(), env({ PROPOS_AUTH_MODE: mode })), true, mode);
      const res = fakeRes();
      assert.equal(requireAdminSession(reqWith(opToken()), res, env({ PROPOS_AUTH_MODE: mode })), false, mode);
      assert.equal(res.statusCode, 403, mode);
    }
  });
  test('로그인 설정이 없으면 503 — 계정 관리 자체를 쓸 수 없다', () => {
    const res = fakeRes();
    assert.equal(requireAdminSession(reqWith(null), res, { PROPOS_AUTH_MODE: 'off' }), false);
    assert.equal(res.statusCode, 503);
  });
});

describe('requireScope — 먼저 누구인지 확인하고 볼 수 있는 숙소 범위를 돌려준다', () => {
  test('off: 제한 없음(관리자 범위) — 켜기 전엔 동작이 안 바뀐다', async () => {
    assert.deepEqual(await requireScope(reqWith(null), fakeRes(), fakeDb(), env({ PROPOS_AUTH_MODE: 'off' })), { all: true });
  });
  test('log: 로그인 없으면 경고 후 제한 없이 통과', async () => {
    const logs = [];
    const scope = await requireScope(reqWith(null), fakeRes(), fakeDb(), env({ PROPOS_AUTH_MODE: 'log' }), Date.now(), (m) => logs.push(m));
    assert.equal(scope.all, true);
    assert.equal(logs.length, 1);
  });
  test('enforce: 로그인 없으면 401 + null', async () => {
    const res = fakeRes();
    const db = fakeDb();
    assert.equal(await requireScope(reqWith(null), res, db, env()), null);
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.body, { error: '로그인이 필요해요', code: 'AUTH_REQUIRED' });
    assert.equal(db.calls, 0);
  });
  test('enforce: 관리자 → 전부, 운영자 → 배정된 숙소만', async () => {
    assert.deepEqual(await requireScope(reqWith(createSessionToken(env())), fakeRes(), fakeDb(), env()), { all: true });
    assert.deepEqual(await requireScope(reqWith(opToken()), fakeRes(), fakeDb(), env()), { all: false, propertyIds: ['A', 'B'] });
  });
  test('enforce: 배정이 하나도 없는 운영자는 빈 범위(아무것도 안 보임)', async () => {
    const db = fakeDb({ operators: { 'op-1': { active: true, props: [], hash: HASH } } });
    assert.deepEqual(await requireScope(reqWith(opToken()), fakeRes(), db, env()), { all: false, propertyIds: [] });
  });
  test('enforce: 정지된 계정·삭제된 계정의 기존 세션은 즉시 401', async () => {
    for (const operators of [{ 'op-1': { active: false, props: ['A'], hash: HASH } }, {}]) {
      const res = fakeRes();
      assert.equal(await requireScope(reqWith(opToken()), res, fakeDb({ operators }), env()), null);
      assert.equal(res.statusCode, 401);
    }
  });
  test('enforce 인데 설정 미완료면 500 + null', async () => {
    const res = fakeRes();
    assert.equal(await requireScope(reqWith(null), res, fakeDb(), { PROPOS_AUTH_MODE: 'enforce' }), null);
    assert.equal(res.statusCode, 500);
  });
  test('비밀번호를 재설정하면 이미 발급된 세션이 즉시 무효 (정지만이 유일한 차단 수단이 아니다)', async () => {
    const reset = fakeDb({ operators: { 'op-1': { active: true, props: ['A'], hash: `scrypt$${'c'.repeat(32)}$${'d'.repeat(64)}` } } });
    const res = fakeRes();
    assert.equal(await requireScope(reqWith(opToken()), res, reset, env()), null); // 옛 해시 지문으로 발급된 토큰
    assert.equal(res.statusCode, 401);
  });
  test('★ DB 연결 팩토리는 운영자 세션일 때만 호출된다 (관리자·off·로그인 없음에서는 연결을 만들지 않는다)', async () => {
    let made = 0;
    const factory = () => { made += 1; return fakeDb(); };
    await requireScope(reqWith(createSessionToken(env())), fakeRes(), factory, env());                      // 관리자
    await requireScope(reqWith(null), fakeRes(), factory, env({ PROPOS_AUTH_MODE: 'off' }));                 // off
    await requireScope(reqWith(null), fakeRes(), factory, env());                                           // 로그인 없음(401)
    await requireScope(reqWith(null), fakeRes(), factory, env({ PROPOS_AUTH_MODE: 'log' }), Date.now(), () => {}); // log
    assert.equal(made, 0);
    await requireScope(reqWith(opToken()), fakeRes(), factory, env());                                      // 운영자
    assert.equal(made, 1);
  });
  test('왕복 1회: 상태와 배정을 한 쿼리로 읽는다 (두 번 읽는 틈이 없다)', async () => {
    const db = fakeDb();
    assert.deepEqual(await requireScope(reqWith(opToken()), fakeRes(), db, env()), { all: false, propertyIds: ['A', 'B'] });
    assert.equal(db.calls, 1);
  });
});

describe('로그인 경로 (me/login/logout)', () => {
  beforeEach(() => _resetLoginAttempts());
  const loginReq = (password, ip = '1.1.1.1', email) => {
    const r = reqWith(null, { method: 'POST', headers: { 'x-forwarded-for': ip } });
    r[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(email === undefined ? { password } : { email, password })); };
    return r;
  };

  test('me: enforce 면 required=true, 로그인 여부를 알려준다', async () => {
    let res = fakeRes();
    await handleAuthRoute('me', reqWith(null), res, env());
    assert.deepEqual([res.body.required, res.body.authenticated, res.body.role], [true, false, null]);
    res = fakeRes();
    await handleAuthRoute('me', reqWith(createSessionToken(env())), res, env());
    assert.deepEqual([res.body.authenticated, res.body.role], [true, 'admin']);
    res = fakeRes();
    await handleAuthRoute('me', reqWith(opToken()), res, env(), Date.now(), fakeDb());
    assert.deepEqual([res.body.authenticated, res.body.role], [true, 'operator']);
    res = fakeRes();
    await handleAuthRoute('me', reqWith(opToken()), res, env(), Date.now(), fakeDb({ operators: { 'op-1': { active: false, props: [], hash: HASH } } }));
    assert.equal(res.body.authenticated, false); // 정지된 계정은 로그인 상태로 보이지 않는다
    res = fakeRes();
    await handleAuthRoute('me', reqWith(null), res, env({ PROPOS_AUTH_MODE: 'off' }));
    assert.equal(res.body.required, false);
  });
  test('login 성공: 쿠키 발급, 그 쿠키로 인증된다', async () => {
    const res = fakeRes();
    await handleAuthRoute('login', loginReq('correct horse'), res, env());
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, role: 'admin' });
    assert.equal(res.headers['Cache-Control'], 'no-store');
    const cookie = res.headers['Set-Cookie'];
    const token = parseCookies(cookie)[COOKIE_NAME];
    assert.ok(token);
    assert.deepEqual(cookie.split('; ').slice(1).sort(), ['HttpOnly', 'Max-Age=43200', 'Path=/', 'SameSite=Strict', 'Secure']);
    const me = fakeRes();
    await handleAuthRoute('me', reqWith(token), me, env());
    assert.equal(me.statusCode, 200);
    assert.deepEqual(me.body, { required: true, mode: 'enforce', authenticated: true, role: 'admin' });
  });
  test('login 실패: 401, 쿠키 없음', async () => {
    const res = fakeRes();
    await handleAuthRoute('login', loginReq('nope'), res, env());
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers['Set-Cookie'], undefined);
    assert.deepEqual(res.body, { error: '이메일 또는 비밀번호가 맞지 않아요' });
  });
  test('이메일을 입력하면 환경변수 비밀번호로는 로그인되지 않는다 (운영자는 DB 계정으로만)', async () => {
    const res = fakeRes();
    const db = fakeDb();
    await handleAuthRoute('login', loginReq('correct horse', '2.2.2.2', 'someone@example.com'), res, env(), Date.now(), db);
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.body, { error: '이메일 또는 비밀번호가 맞지 않아요' });
    assert.equal(res.headers['Set-Cookie'], undefined);
    assert.equal(db.calls, 1);
  });
  test('login: 설정 미완료면 503', async () => {
    const res = fakeRes();
    await handleAuthRoute('login', loginReq('x'), res, { PROPOS_AUTH_MODE: 'enforce' });
    assert.equal(res.statusCode, 503);
  });
  test('시도 제한(계정별): 한 계정에 연속 실패가 한도에 이르면 429, 그 계정이 성공하면 초기화, 창이 지나면 해제', async () => {
    for (let i = 0; i < 4; i++) recordLoginResult('acct:x@y.com', false, 1000);
    assert.equal(loginThrottled('acct:x@y.com', 2000), false);
    recordLoginResult('acct:x@y.com', false, 1000);
    assert.equal(loginThrottled('acct:x@y.com', 2000), true);
    assert.equal(loginThrottled('acct:x@y.com', 601000), true);
    assert.equal(loginThrottled('acct:x@y.com', 601001), false);
    recordLoginResult('acct:x@y.com', true, 2000);
    assert.equal(loginThrottled('acct:x@y.com', 2000), false);
  });
  test('시도 제한(관리자 로그인): 틀린 비밀번호가 한도에 이르면 맞는 비밀번호도 429', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILS; i++) recordLoginResult('acct:(admin)', false);
    const res = fakeRes();
    await handleAuthRoute('login', loginReq('correct horse', '8.8.8.8'), res, env());
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers['Set-Cookie'], undefined);
  });
  test('자기 계정으로 로그인에 성공해도 IP 실패 카운터는 지워지지 않는다 (남의 계정 추측 우회 방지)', async () => {
    const ip = '7.7.7.7';
    for (let i = 0; i < LOGIN_MAX_FAILS_PER_IP - 1; i++) recordLoginResult(`ip:${ip}`, false);
    recordLoginResult('acct:mine@x.com', true); // 자기 계정 성공 — 계정 키만 지운다
    recordLoginResult(`ip:${ip}`, false);        // 한도 도달
    assert.equal(loginThrottled(`ip:${ip}`, Date.now(), LOGIN_MAX_FAILS_PER_IP), true);
    const res = fakeRes();
    await handleAuthRoute('login', loginReq('anything', ip, 'victim@x.com'), res, env(), Date.now(), fakeDb());
    assert.equal(res.statusCode, 429);
  });
  test('같은 사무실(IP)의 다른 사람은 계정별 한도 안에서 서로를 잠그지 않는다', () => {
    for (let i = 0; i < LOGIN_MAX_FAILS; i++) recordLoginResult('acct:a@x.com', false);
    assert.equal(loginThrottled('acct:b@x.com'), false);
    assert.equal(loginThrottled('ip:1.1.1.1', Date.now(), LOGIN_MAX_FAILS_PER_IP), false);
  });
  test('logout: 쿠키를 지운다 / POST 아니면 405 / 모르는 action 은 404', async () => {
    let res = fakeRes();
    await handleAuthRoute('logout', reqWith(null, { method: 'POST' }), res, env());
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true });
    const [cookie, ...attributes] = res.headers['Set-Cookie'].split('; ');
    assert.equal(cookie, `${COOKIE_NAME}=`);
    assert.deepEqual(attributes.sort(), ['HttpOnly', 'Max-Age=0', 'Path=/', 'SameSite=Strict', 'Secure']);
    res = fakeRes();
    await handleAuthRoute('login', reqWith(null, { method: 'GET' }), res, env());
    assert.equal(res.statusCode, 405);
    res = fakeRes();
    await handleAuthRoute('nope', reqWith(null, { method: 'POST' }), res, env());
    assert.equal(res.statusCode, 404);
  });
});

// ── 적용 범위 — 실제 핸들러로 확인 (TCR-05) ─────────────────────────────────────
// 예전엔 소스에 `scopeQueryIds(scope, propertyIds)` 같은 글자가 있는지만 봤다. 이제 핸들러를 실제로 부르고,
// DB(pg Pool)는 시험 동안만 가짜로 바꿔 어떤 숙소로 조회했는지 기록한다. 청소 API(api/cleaning)는 s78,
// 스마트홈·CCTV·모니터링·숙소 메타데이터(D-035)는 s79 가 같은 방식으로 본다.
const PG_HASH = `scrypt$${'a'.repeat(32)}$${'b'.repeat(64)}`;
const opCookie = () => `${COOKIE_NAME}=${createSessionToken(env(), Date.now(), { role: 'operator', sub: 'op-1', ph: passwordFingerprint(PG_HASH) })}`;
const adminCookieOf = () => `${COOKIE_NAME}=${createSessionToken(env())}`;

function enforce(t, extra = {}) {
  useEnv(t, { ...env(), PROPOS_DATA_PROFILE: 'hybrid', POSTGRES_URL: 'postgres://nobody@127.0.0.1:1/none', ...extra });
  useGlobal(t, console, 'error', () => {});
  useGlobal(t, console, 'warn', () => {});
}

/** 운영자 op-1 은 숙소 A·B 만. 그 밖의 쿼리는 기록하고 answer 로 답한다 */
function fakePg(t, answer = () => ({ rows: [] })) {
  const log = [];
  useGlobal(t, pg.Pool.prototype, 'query', async (sql, params) => {
    const text = typeof sql === 'string' ? sql : sql.text;
    const values = params ?? sql.values ?? [];
    if (text.includes('FROM operators o LEFT JOIN operator_properties')) {
      return { rows: [{ active: true, password_hash: PG_HASH, property_ids: ['A', 'B'] }] };
    }
    log.push({ sql: text, params: values });
    return answer(text, values) ?? { rows: [] };
  });
  useGlobal(t, pg.Pool.prototype, 'end', async () => {});
  return log;
}

function callApi(handler, { method = 'GET', url, query = {}, cookie, headers = {}, body }) {
  const req = {
    method, url, query, body, headers: { ...headers, ...(cookie ? { cookie } : {}) },
    async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); },
  };
  const res = {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    send(payload) { this.body = payload; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    end(payload) { if (payload) { try { this.body = JSON.parse(payload); } catch { this.body = payload; } } return this; },
  };
  return Promise.resolve(handler(req, res)).then(() => { res.body = takeRequestId(res.body, res.headers); return res; });
}
function assertStatsScope(log, ids) {
  assert.equal(log.length, 1);
  assert.match(log[0].sql, /property_id = ANY\(\$2::text\[\]\)/);
  assert.deepEqual(log[0].params[1], ids);
}

function currentStateRows(_sql, [, ids]) {
  const rows = [
    { property_id: 'A', anchor_type: 'check_in_detected', follow_type: null },
    { property_id: 'B', anchor_type: 'check_out_detected', follow_type: null },
    { property_id: 'Z', anchor_type: 'check_in_detected', follow_type: null },
  ];
  return { rows: rows.filter(row => ids == null || ids.includes(row.property_id)) };
}

describe('적용 범위 — 실제 핸들러로 확인 (TCR-05)', async () => {
  const { default: statsHandler } = await import('../../api/stats.js');
  const { default: eventsHandler } = await import('../../api/events/[...slug].js');
  const { default: configHandler } = await import('../../api/config.js');
  const { default: icalHandler } = await import('../../api/ical.js');

  test('iCal 중계·설정 응답은 관리자 전용 — 로그인 없으면 401, 운영자는 403, 관리자는 통과', async (t) => {
    enforce(t);
    for (const [name, handler, url] of [['ical', icalHandler, '/api/ical?url=x'], ['config', configHandler, '/api/config']]) {
      const anonymous = await callApi(handler, { url });
      assert.equal(anonymous.statusCode, 401, `${name} 로그인 없음`);
      assert.equal(anonymous.body.code, 'AUTH_REQUIRED');
      const operator = await callApi(handler, { url, cookie: opCookie() });
      assert.equal(operator.statusCode, 403, `${name} 운영자`);
      assert.equal(operator.body.code, 'FORBIDDEN');
      // 관리자는 문지기를 지나 핸들러까지 간다 — POST 라 핸들러가 405 로 끝낸다(설정 파일·캘린더 주소를 읽지 않게)
      assert.equal((await callApi(handler, { method: 'POST', url, cookie: adminCookieOf() })).statusCode, 405, `${name} 관리자`);
    }
  });

  test('로그인 경로(/api/auth/me → config?action=me)는 로그인 없이도 열린다 — 설정 문지기보다 먼저', async (t) => {
    enforce(t, { POSTGRES_URL: undefined });
    const res = await callApi(configHandler, { url: '/api/config?action=me', query: { action: 'me' } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { required: true, mode: 'enforce', authenticated: false, role: null });
    assert.equal(res.headers['Cache-Control'], 'no-store');
  });

  test('통계: 로그인 없으면 401 이고 아무것도 조회하지 않는다', async (t) => {
    enforce(t);
    const log = fakePg(t);
    const res = await callApi(statsHandler, { url: '/api/stats?period=today', query: { period: 'today' } });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, 'AUTH_REQUIRED');
    assert.deepEqual(log, []);
  });

  test('통계: 운영자가 요청한 숙소는 허용 숙소와 겹치는 것만 조회한다(허용 밖만 요청하면 일치하는 숙소가 없는 id)', async (t) => {
    enforce(t);
    const onlyOther = fakePg(t, currentStateRows);
    const r1 = await callApi(statsHandler, { url: '/api/stats', query: { period: 'today', property_ids: 'Z' }, cookie: opCookie() });
    assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
    assertStatsScope(onlyOther, ['__no_access__']);
    assert.deepEqual([r1.body.stats.total, r1.body.stats.occupied], [0, 0]);
  });

  test('통계: 허용 숙소와 허용 밖 숙소를 섞어 요청하면 허용 숙소만', async (t) => {
    enforce(t);
    const log = fakePg(t, currentStateRows);
    const res = await callApi(statsHandler, { url: '/api/stats', query: { period: 'today', property_ids: 'A,Z' }, cookie: opCookie() });
    assert.equal(res.statusCode, 200);
    assertStatsScope(log, ['A']);
    assert.deepEqual([res.body.stats.total, res.body.stats.occupied], [1, 1]);
  });

  test('이벤트 조회: 로그인 없으면 401 이고 아무것도 조회하지 않는다', async (t) => {
    enforce(t);
    const log = fakePg(t);
    const res = await callApi(eventsHandler, { url: '/api/events/history', query: { slug: ['history'], period: 'today' } });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, 'AUTH_REQUIRED');
    assert.deepEqual(log, []);
  });

  test('이벤트 목록: 운영자가 허용 밖 숙소를 물으면 일치하는 숙소가 없는 id 로, 숙소를 안 정하면 허용 숙소로만 조회한다', async (t) => {
    enforce(t);
    const rows = ['A', 'B', 'Z'].map(property_id => ({ id: `event-${property_id}`, property_id }));
    const log = fakePg(t, (_sql, [ids]) => ({ rows: Array.isArray(ids) ? rows.filter(row => ids.includes(row.property_id)) : rows }));
    const ask = query => callApi(eventsHandler, { url: '/api/events/history', query: { slug: ['history'], period: 'today', ...query }, cookie: opCookie() });
    for (const [query, ids, expected] of [
      [{ property_id: 'Z' }, ['__no_access__'], { events: [], total: 0 }],
      [{}, ['A', 'B'], { events: [{ id: 'event-A', property_id: 'A' }, { id: 'event-B', property_id: 'B' }], total: 2 }],
    ]) {
      log.length = 0;
      const res = await ask(query);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, expected);
      assert.equal(log.length, 1);
      assert.match(log[0].sql, /property_id = ANY\(\$1::text\[\]\)/);
      assert.deepEqual(log[0].params[0], ids);
    }
  });

  test('이벤트 한 건: 허용 밖 숙소의 이벤트는 없는 것과 같은 404, 자기 숙소는 200', async (t) => {
    enforce(t);
    const UUID = '123e4567-e89b-42d3-a456-426614174000';
    let owner = 'Z';
    const log = fakePg(t, (sql, [id]) => /FROM events WHERE id = \$1/.test(sql) && id === UUID && owner
      ? { rows: [{ id: UUID, property_id: owner, type: 'check_in_detected' }] } : { rows: [] });
    const ask = () => callApi(eventsHandler, { url: `/api/events/${UUID}`, query: { slug: [UUID] }, cookie: opCookie() });
    const forbidden = await ask();
    owner = null;
    const missing = await ask();
    assert.equal(forbidden.statusCode, 404);
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(forbidden.body, { error: 'Event not found', code: 'NOT_FOUND' });
    assert.deepEqual(missing.body, forbidden.body);
    owner = 'A';
    const mine = await ask();
    assert.equal(mine.statusCode, 200);
    assert.deepEqual(mine.body, { id: UUID, property_id: 'A', type: 'check_in_detected' });
    assert.deepEqual(log.map(({ params }) => params), [[UUID], [UUID], [UUID]]);
  });
});

describe('운영자 계정 만들기 — 실제 함수(createOperator), 가짜 DB', async () => {
  const { createOperator } = await import('../../server/auth/operatorAdmin.js');
  function fakeAccountsDb(fail = {}) {
    const calls = [];
    const reads = [];
    let released = 0;
    const client = {
      async query(sql, params = []) {
        calls.push({ sql, params });
        if (/INSERT INTO operators /.test(sql) && fail.insert) throw Object.assign(new Error('dup'), { code: fail.insert });
        if (/INSERT INTO operator_properties/.test(sql) && fail.props) throw Object.assign(new Error('fk'), { code: fail.props });
        if (/INSERT INTO operators /.test(sql)) return { rows: [{ id: 'op-new' }] };
        return { rows: [] };
      },
      release() { released++; },
    };
    const db = {
      connect: async () => client,
      async query(sql, params) {
        reads.push(params);
        if (/FROM operators WHERE id/.test(sql)) return { rows: [{ id: 'op-new', email: 'new@x.com', name: null, active: true }] };
        if (/FROM operator_properties WHERE operator_id/.test(sql)) return { rows: [{ property_id: 'A' }] };
        return { rows: [] };
      },
    };
    return { db, calls, reads, released: () => released };
  }
  const res = () => ({ statusCode: 0, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } });
  const body = { email: ' New@X.com ', password: 'long-enough-password', property_ids: ['A', 'A', ' '] };

  test('한 거래 안에서 소문자 이메일·해시된 비밀번호로 만들고 숙소를 배정한다 — 응답에 비밀번호 해시가 없다', async () => {
    const f = fakeAccountsDb();
    const r = await createOperator(f.db, body, res());
    assert.equal(r.statusCode, 201);
    assert.deepEqual(f.calls.map(c => c.sql.trim().split(/\s+/).slice(0, 3).join(' ')),
      ['BEGIN', 'INSERT INTO operators', 'DELETE FROM operator_properties', 'INSERT INTO operator_properties', 'COMMIT']);
    const [email, name, hash] = f.calls[1].params;
    assert.equal(email, 'new@x.com');
    assert.equal(name, null);
    assert.equal(await verifyPassword('long-enough-password', hash), true);
    assert.equal(await verifyPassword('a-different-password', hash), false);
    assert.ok(!f.calls.some(c => JSON.stringify(c.params).includes('long-enough-password')), '평문 비밀번호가 DB 로 가면 안 된다');
    assert.deepEqual(f.calls[2].params, ['op-new']);
    assert.deepEqual(f.calls[3].params, ['op-new', ['A']], '중복·빈 숙소는 정리');
    assert.deepEqual(f.reads, [['op-new'], ['op-new']]);
    assert.deepEqual(r.body, { id: 'op-new', email: 'new@x.com', name: null, active: true, property_ids: ['A'] });
    assert.equal(f.released(), 1);
  });

  test('이미 있는 이메일이면 409 EMAIL_TAKEN — 되돌리고 연결을 돌려준다', async () => {
    const f = fakeAccountsDb({ insert: '23505' });
    const r = await createOperator(f.db, body, res());
    assert.equal(r.statusCode, 409);
    assert.equal(r.body.code, 'EMAIL_TAKEN');
    assert.equal(f.calls.at(-1).sql, 'ROLLBACK');
    assert.equal(f.calls.length, 3);
    assert.deepEqual(f.reads, []);
    assert.equal(f.released(), 1);
  });

  test('없는 숙소가 섞이면 400 UNKNOWN_PROPERTY — 계정까지 통째로 되돌린다', async () => {
    const f = fakeAccountsDb({ props: '23503' });
    const r = await createOperator(f.db, body, res());
    assert.equal(r.statusCode, 400);
    assert.equal(r.body.code, 'UNKNOWN_PROPERTY');
    assert.equal(f.calls.at(-1).sql, 'ROLLBACK');
    assert.ok(!f.calls.some(c => c.sql === 'COMMIT'));
    assert.deepEqual(f.reads, []);
    assert.equal(f.released(), 1);
  });
});

// 아직 글자로 확인하는 것 — 연결 설정(vercel.json)과 화면(화면 단계에서 바꿀 것). 서버 쪽 범위는 위 실제 핸들러 시험과
// s78(청소 API)·s79(스마트홈·CCTV·모니터링·숙소 메타데이터)가 실행해서 본다(TCR-05).
describe('적용 범위 계약 (소스)', () => {
  test('청소 API: 운영자 허용 목록이 정확히 이것뿐이다 (새 경로는 자동으로 관리자 전용 — 거절은 s78 이 실행해 본다)', async () => {
    const m = await import('../../api/cleaning/[...slug].js');
    assert.deepEqual([...m.OPERATOR_ALLOWED].sort(), [
      'GET cleaners', 'GET jobs', 'GET properties', 'GET stats', 'PATCH jobs', 'POST dispatch', 'POST ical-sync',
    ]);
  });
  test('Vercel 함수는 12개 한도 — api/auth 같은 새 함수 파일을 만들지 않고 rewrite 로 처리', () => {
    const v = JSON.parse(read('vercel.json'));
    assert.ok(v.rewrites.some((r) => r.source === '/api/auth/:action' && r.destination === '/api/config?action=:action'));
  });
  test('프런트: 앱 전체를 AuthGate 로 감싸고 쿠키로 인증한다', () => {
    assert.match(read('src/main.jsx'), /<AuthGate>\s*<App \/>\s*<\/AuthGate>/);
    const g = read('src/components/AuthGate.jsx');
    assert.match(g, /credentials: "same-origin"/);
    assert.ok(!/localStorage/.test(g), '인증 상태를 localStorage 에 두지 않는다');
  });
});

describe('운영자 관리 (D-034) — 소스 계약', () => {
  // 계정 관리 권한은 s78, 목록 SQL은 통합 s76이 실제 동작으로 확인한다.
  test('vercel rewrite: /api/cleaning/operators/:id', () => {
    const v = JSON.parse(read('vercel.json'));
    const rewrite = v.rewrites.find((r) => r.source === '/api/cleaning/operators/:id');
    const target = new URL(rewrite.destination, 'https://fixture.invalid');
    assert.equal(target.pathname, '/api/cleaning/operators');
    assert.deepEqual([...target.searchParams].sort(), [['id', ':id'], ['slug', 'operators']]);
  });
  test('화면: 관리 창은 쿠키로 요청한다', () => {
    const m = read('src/components/OperatorManager.jsx');
    assert.match(m, /credentials: "same-origin"/);
  });
});

describe('독립 코드 리뷰 반영 (D-034) — 회귀 방지', () => {
  test('AuthGate: 레이아웃·컨텍스트·명시적 로그아웃과 관리자 창 조건을 유지한다', () => {
    const g = read('src/components/AuthGate.jsx');
    assert.match(g, /<Fragment key=\{epoch\}>/);
    assert.ok(!/<div key=\{epoch\}>/.test(g));
    assert.ok(!/AuthContext|useAuth/.test(g), '아무도 쓰지 않는 컨텍스트는 false 안심을 준다');
    assert.match(g, /setManaging\(false\);\s*setState\("login"\);\s*\}, \[\]\);/); // 로그아웃
    assert.match(g, /managing && required && role === "admin"/);                   // 관리 창은 관리자일 때만
  });
  test('AuthGate: 로그인 직후 권한 확인이 실패하면 관리자로 가정하지 않는다(최소 권한)', () => {
    assert.match(read('src/components/AuthGate.jsx'), /setRole\(s\.role === "admin" \? "admin" : "operator"\)/);
  });
  // 비밀번호를 바꾸면 옛 세션이 끊기는 것(지문 확인)은 s78 "정지된 운영자·비밀번호가 바뀐 뒤의 옛 세션"이 실행해 본다
});
