/**
 * TC-RUNTIME-SCREEN-ERROR-MESSAGE — 화면이 띄우는 서버 오류 문장(DEC-34, error_observability.md 3.2·10.2).
 *
 * 우리 서버의 오류는 JSON 이고 error 문장을 그대로 띄운다. 함수 시간 초과처럼 Vercel 이 직접 답한 오류는 JSON 이 아니라서
 * 예전엔 영어 원문(`An error occurred with your deployment …`)이나 빈 문장이 토스트에 떴다 — 한국어 고정 문장 + HTTP 번호로.
 * 실제 화면 파일의 apiFetch 와 브라우저 클라이언트를 가짜 fetch 로 실행한다(기기 제어 없음).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readApiResponse, responseErrorMessage } from '../../src/infrastructure/apiResponse.js';
import { requestMonitoringEvent } from '../../src/infrastructure/monitoringClient.js';
import { getState } from '../../src/infrastructure/haBrowserClient.js';
import { extractFunction } from '../helpers/sourceCode.js';
import { useFetch } from '../helpers/sandbox.js';

const PLATFORM_TEXT = 'An error occurred with your deployment\n\nFUNCTION_INVOCATION_TIMEOUT\n\nicn1::fixture-123';
const NO_ANSWER = '서버가 응답하지 못했어요 (HTTP 504)';
const platformTimeout = () => new Response(PLATFORM_TEXT, { status: 504, headers: { 'Content-Type': 'text/plain' } });
const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('responseErrorMessage', () => {
  test('우리 서버의 error 문장은 그대로', () => {
    assert.equal(responseErrorMessage(409, { error: '이미 있는 이름이에요', code: 'NAME_TAKEN' }), '이미 있는 이름이에요');
    assert.equal(responseErrorMessage(500, { error: '서버에서 처리하지 못했어요 (요청 번호 req_0123456789ab)' }), '서버에서 처리하지 못했어요 (요청 번호 req_0123456789ab)');
  });
  test('error 문장이 없으면(글자·빈 본문·다른 모양) 고정 문장 + HTTP 번호', () => {
    for (const body of [PLATFORM_TEXT, '', null, undefined, {}, { error: '' }, { error: { code: 'X' } }]) {
      assert.equal(responseErrorMessage(504, body), NO_ANSWER);
    }
  });
  test('200 인데 내용이 약속과 다르면 "읽지 못했어요" — 응답은 왔으므로', () => {
    assert.equal(responseErrorMessage(200, { ok: true }), '서버 응답을 읽지 못했어요 (HTTP 200)');
  });
});

describe('readApiResponse', () => {
  test('성공은 JSON 이면 객체, 아니면 글자', async () => {
    assert.deepEqual(await readApiResponse(json({ ok: true }, 200)), { ok: true });
    assert.equal(await readApiResponse(new Response('plain', { status: 200 })), 'plain');
  });
  test('JSON 이라고 하면서 깨진 오류 본문도 영어 구문 오류가 아니라 고정 문장', async () => {
    const broken = new Response('<html>', { status: 502, headers: { 'Content-Type': 'application/json' } });
    await assert.rejects(readApiResponse(broken), { message: '서버가 응답하지 못했어요 (HTTP 502)' });
  });
  test('성공이라는데 본문이 끊겼으면 영어 구문 오류 대신 "읽지 못했어요"', async () => {
    const cut = new Response('{"ok":', { status: 200, headers: { 'Content-Type': 'application/json' } });
    await assert.rejects(readApiResponse(cut), { message: '서버 응답을 읽지 못했어요 (HTTP 200)' });
  });
});

describe('실제로 부르는 곳 — Vercel 이 직접 답한 시간 초과', () => {
  const callers = [
    ['청소 관리', () => extractFunction('src/components/v2/CleaningManager.jsx', 'apiFetch', { readApiResponse })('/api/cleaning/fixture')],
    ['기기 관리', () => extractFunction('src/components/v2/DeviceMaintenanceView.jsx', 'apiFetch', { readApiResponse })('/api/cleaning/fixture')],
    ['모니터링 버튼', () => requestMonitoringEvent('cleaning_started', 'fixture-property', 'watcher1')],
    ['스마트홈 조회', () => getState('light.fixture')],
  ];
  for (const [name, call] of callers) {
    test(`${name}: 영어 원문·빈 문장 대신 한국어 문장`, async t => {
      useFetch(t, async () => platformTimeout());
      await assert.rejects(call(), { message: NO_ANSWER });
    });
    test(`${name}: 우리 서버의 문장은 그대로`, async t => {
      useFetch(t, async () => json({ error: 'fixture 안내', code: 'FORBIDDEN' }, 403));
      await assert.rejects(call(), { message: 'fixture 안내' });
    });
  }
});
