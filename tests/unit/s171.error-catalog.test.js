/**
 * TC-RUNTIME-ERROR-CATALOG — API 오류 응답 code 목록(server/observability/errorCatalog.js, error_observability.md 8절 1번).
 *
 * 1. 목록 자체가 맞는가(상태 기본값·공통 오류 타입 기본 code 가 모두 목록에 있고 상태가 같다).
 * 2. 서버 코드가 응답에 싣는 code 가 전부 목록에 있는가 — 새 code 를 쓰고 목록에 안 올리면 여기서 실패한다.
 * 3. 서버 코드가 5xx 응답에 오류 원문(err.message)을 싣지 않는가(2026-12-06 사용자 결정 — 5xx 는 고정 문장 + 요청 번호).
 *
 * 2·3 은 소스 글자 검사(T0)다. 응답 동작 자체는 TC-RUNTIME-ERROR-BOUNDARY 가 실제로 실행해 본다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CODE_BY_STATUS, ERROR_CATALOG, defaultCodeForStatus, isCatalogCode } from '../../server/observability/errorCatalog.js';
import * as appErrors from '../../src/domain/appError.js';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8');
const list = (dir, filter = () => true) => readdirSync(path.join(ROOT, dir), { recursive: true })
  .filter(file => file.endsWith('.js') && filter(file)).map(file => path.join(dir, file).split(path.sep).join('/'));

/** 응답 본문을 만드는 서버 코드 — Pi 와 같이 쓰는 파일(haProxy·Pi 워처)과 업무 결과 code(_push 의 FCM_*)는 뺀다 */
const RESPONSE_SOURCES = [
  ...list('api'),
  ...list('server/auth'),
  ...list('server', file => !file.includes(path.sep) && /ApiHandlers\.js$/.test(file)),
  'server/deviceHealthStore.js',
  // Pi 이상 기록을 받는 곳 — 기준이 다르면 던지는 AppError(422)가 이벤트 API 응답이 된다(DEC-41)
  'server/noiseAnomalies.js', 'server/vacantEnergyAnomalies.js', 'server/deviceOfflineAnomalies.js',
];

const allMatches = (text, re) => [...text.matchAll(re)].map(m => m[1]);

describe('TC-RUNTIME-ERROR-CATALOG: 목록 자체', () => {
  test('상태 코드 기본값은 모두 목록에 있고 같은 상태다', () => {
    for (const [status, code] of Object.entries(DEFAULT_CODE_BY_STATUS)) {
      assert.ok(isCatalogCode(code), code);
      assert.equal(ERROR_CATALOG[code].status, Number(status), code);
      assert.equal(defaultCodeForStatus(Number(status)), code);
    }
    assert.equal(defaultCodeForStatus(507), 'INTERNAL_ERROR', '목록에 없는 5xx');
    assert.equal(defaultCodeForStatus(418), 'VALIDATION_FAILED', '목록에 없는 4xx');
  });
  test('공통 오류 타입의 기본 code 는 모두 목록에 있고 상태가 같다', () => {
    const types = Object.values(appErrors).filter(value => typeof value === 'function' && value.prototype instanceof appErrors.AppError);
    assert.ok(types.length >= 9);
    for (const Type of types) {
      const error = new Type();
      assert.ok(isCatalogCode(error.code), `${Type.name} → ${error.code}`);
      assert.equal(ERROR_CATALOG[error.code].status, error.status, Type.name);
    }
  });
  test('모든 항목은 상태(100~599)와 뜻을 갖는다, 상속 이름은 code 가 아니다', () => {
    for (const [code, { status, meaning }] of Object.entries(ERROR_CATALOG)) {
      assert.match(code, /^[A-Z][A-Z0-9_]+$/);
      assert.ok(Number.isInteger(status) && status >= 400 && status <= 599, code);
      assert.ok(typeof meaning === 'string' && meaning.length > 0, code);
    }
    assert.equal(isCatalogCode('constructor'), false);
    assert.equal(isCatalogCode('toString'), false);
  });
});

describe('TC-RUNTIME-ERROR-CATALOG: 서버 코드가 쓰는 code 는 전부 목록에 있다', () => {
  test('응답 본문의 code 문자열', () => {
    const missing = [];
    for (const file of RESPONSE_SOURCES) {
      for (const code of allMatches(read(file), /\bcode:\s*["']([A-Z][A-Z0-9_]+)["']/g)) {
        if (!isCatalogCode(code)) missing.push(`${file}: ${code}`);
      }
    }
    assert.deepEqual(missing, []);
  });
  test('AppError 를 만드는 자리의 code(new XxxError("CODE"))', () => {
    const missing = [];
    for (const file of [...RESPONSE_SOURCES, ...list('server/cleaning')]) {
      // 이름 있는 오류 타입만 — new Error('INITIAL_DELIVERY_STORAGE_FAILED') 같은 내부 문장은 응답 code 가 아니다(응답은 INTERNAL_ERROR)
      for (const code of allMatches(read(file), /new [A-Z][A-Za-z]+Error\(\s*["']([A-Z][A-Z0-9_]+)["']/g)) {
        if (!isCatalogCode(code)) missing.push(`${file}: ${code}`);
      }
    }
    assert.deepEqual(missing, []);
  });
  test('숙소 이름 변경 오류(PropertyRenameError)의 code', () => {
    const codes = allMatches(read('src/infrastructure/propertyRenameRepository.js'), /new PropertyRenameError\(\s*["']([A-Z_]+)["']/g);
    assert.deepEqual([...new Set(codes)].sort(), ['CONFLICT', 'INVALID', 'TARGET_EXISTS']);
    for (const code of codes) assert.ok(isCatalogCode(code), code);
  });
  test('기기 정비 동작 오류(planOperatorAction 의 fail)·상태 표(ACTION_ERROR_STATUS)', () => {
    const planned = new Set(allMatches(read('src/domain/deviceMaintenanceScreenDomain.js'), /\bfail\(\s*["']([A-Z_]+)["']/g));
    const table = read('server/deviceHealthStore.js').match(/const ACTION_ERROR_STATUS = Object\.freeze\(\{([^}]*)\}\)/);
    assert.ok(table, 'ACTION_ERROR_STATUS 표');
    const statusOf = Object.fromEntries(allMatches(table[1], /([A-Z_]+:\s*\d{3})/g).map(pair => pair.split(/:\s*/)).map(([k, v]) => [k, Number(v)]));
    assert.ok(planned.size >= 4);
    for (const code of planned) {
      assert.ok(isCatalogCode(code), code);
      assert.equal(statusOf[code], ERROR_CATALOG[code].status, `${code}: 화면 동작 상태와 목록 상태`);
    }
  });
});

describe('TC-RUNTIME-ERROR-CATALOG: 목록에는 실제로 쓰는 code 만', () => {
  test('목록의 code 는 상태 기본값·공통 오류 타입·서버 코드 중 어딘가에서 쓰인다', () => {
    const used = new Set(Object.values(DEFAULT_CODE_BY_STATUS));
    for (const Type of Object.values(appErrors)) {
      if (typeof Type === 'function' && Type.prototype instanceof appErrors.AppError) used.add(new Type().code);
    }
    const sources = [...RESPONSE_SOURCES, ...list('server/cleaning'), 'src/infrastructure/propertyRenameRepository.js', 'src/domain/deviceMaintenanceScreenDomain.js'];
    for (const file of sources) {
      for (const code of allMatches(read(file), /["']([A-Z][A-Z0-9_]{2,})["']/g)) used.add(code);
    }
    assert.deepEqual(Object.keys(ERROR_CATALOG).filter(code => !used.has(code)), []);
  });
});

describe('TC-RUNTIME-ERROR-CATALOG: 5xx 응답에 오류 원문을 싣지 않는다', () => {
  // 응답을 만드는 세 모양 — res.status(5xx).json({ … }), sendJson(res, 5xx, { … }), res.statusCode = 5xx … res.end(JSON.stringify({ … }))
  // — 의 본문 객체 안 어디에든 오류 원문(X.message, 조건식 뒤도)이나 외부 응답 본문(detail:)이 있으면 찾는다(RF-62 포함).
  // 본문은 문장 끝(;)까지 본다 — `}` 에서 끊으면 `${id}` 같은 템플릿 뒤의 원문을 놓친다. 원인은 sendInternalError·sendWatcherFailure 로 로그에만.
  const BODY = '\\{[^;]{0,400}?';
  const RAW_5XX = [
    new RegExp(`status\\(5\\d\\d\\)\\.json\\(${BODY}\\.message\\b`, 'g'),
    new RegExp(`sendJson\\(res,\\s*5\\d\\d,\\s*${BODY}(?:\\.message\\b|\\bdetail:)`, 'g'),
    new RegExp(`statusCode\\s*=\\s*5\\d\\d[\\s\\S]{0,200}?end\\(JSON\\.stringify\\(${BODY}\\.message\\b`, 'g'),
  ];
  test('api/·server/*ApiHandlers·server/auth·server/cleaning', () => {
    const found = [];
    for (const file of [...RESPONSE_SOURCES, ...list('server/cleaning')]) {
      const text = read(file);
      for (const re of RAW_5XX) for (const m of text.matchAll(re)) found.push(`${file}: ${m[0].slice(0, 80)}`);
    }
    assert.deepEqual(found, []);
  });
  test('검사식이 실제로 잡는다(옛 모양)', () => {
    const samples = [
      'return res.status(500).json({ error: err.message });',
      'sendJson(res, 500, { error: error.message })',
      'sendJson(res, 502, { error: `실패: ${e.message}` })',
      'sendJson(res, 502, { error: !isAdminScope(scope) ? "워처에 연결할 수 없어요" : err.message });',
      'sendJson(res, 502, { error: "Calendar Watch 등록 실패", detail: result });',
      'sendJson(res, 502, { error: `Watch 실패 (${calendarId})`, detail: result });',
      'return res.status(500).json({ error: `실패 ${id}`, reason: e.message });',
      'res.statusCode = 500;\n  res.setHeader("Content-Type", "application/json");\n  res.end(JSON.stringify({ error: error.message }));',
    ];
    for (const sample of samples) assert.ok(RAW_5XX.some(re => { re.lastIndex = 0; return re.test(sample); }), sample);
    for (const kept of ['sendJson(res, 404, { error: error.message })', 'sendJson(res, 502, WATCHER_AUTH_REJECTED)',
      'sendJson(res, 503, { error: "PROPOS_WATCHER_URL not configured" })']) {
      assert.equal(RAW_5XX.some(re => { re.lastIndex = 0; return re.test(kept); }), false, `${kept} — 4xx 문장·고정 문장은 그대로 둔다`);
    }
  });
});
