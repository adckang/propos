/**
 * s80 — 토큰 매니저 레이어 (_tokenHealth.js) — 2026-10-27
 *
 * 배경: 2026-11 Google Calendar 리프레시 토큰이 죽었는데 콘솔 로그만 남고 아무도
 * 못 알아채서 한 달간 블로커 생성이 통째로 스킵된 사고. 호출부마다 try/catch +
 * Slack 코드를 반복하는 대신, 토큰을 발급하는 함수(getGoogleToken/getGmailToken)
 * 자신이 이 공용 레이어를 거치게 해서 모든 호출부가 자동으로 혜택을 받게 한다.
 *
 * 요구사항(사용자): 과설계 없이 필요한 것만, 코드 중복 없이, 만료 전 사전 경고까지.
 *
 * /code-review high 자체 리뷰로 찾아 반영한 결함 5건(2026-10-27):
 *   1. 매일 돌아야 하는 checkStaleness가 morning 핸들러 맨 끝에 있어, 그 앞의 네 단계
 *      (daily-plan/worker-health-check/cleaning-followup/monthly-cleaning) 중 하나라도
 *      throw하면 그날 staleness 점검 자체가 안 돎 → 네 단계를 개별 try/catch로 격리.
 *   2. markRenewed("calendar_watch")가 "캘린더 전부 성공"일 때만 돌아서, 숙소가 늘어 캘린더가
 *      여러 개면 하나만 영구히 깨져도 markRenewed가 다시는 안 되고 staleness 경고가 매일 영구
 *      오탐으로 남음 → 갱신 메커니즘 자체가 살았는지만 추적하도록 무조건 markRenewed.
 *      (2026-12-04 RF-59: 하나도 성공하지 못한 날은 기록하지 않는다 — 모두 거절돼도 경고가 가게)
 *      (2026-12-14 DEC-37: 캘린더마다 따로 기록한다 — 갱신 날짜·실패·복구가 캘린더마다, 알림은 숙소 이름으로)
 *   3. Gmail Watch 성공 응답에 expiration이 없으면 Slack 메시지 포맷팅(new Date(NaN))이 throw해서
 *      catch가 "실패"로 잘못 보고(이미 markRenewed는 됐는데 모순되는 알림) → expiration 없으면
 *      "알 수 없음"으로 안전하게 표시.
 *   4. failingSince의 KV TTL을 최초 1회만 세팅해서, 장애가 TTL(원래 30일)보다 길면 lastAlertAt은
 *      계속 갱신되는데 failingSince만 사라져 복구 시 "장애 지속 시간"이 축소 보고됨 → 실패마다
 *      TTL을 갱신(값은 유지).
 *   5. _tokenHealth.js가 @vercel/kv를 server/에서 직접 import해서 CLAUDE.md 규칙
 *      ("@vercel/kv는 api/ 폴더에서만 import")과 kv를 인자로 주입받던 기존 관례를 깨뜸 →
 *      kv를 인자로 주입받도록 전면 수정, getGoogleToken/getGmailToken도 kv를 받아 전달.
 *
 * 레이어:
 *   L1 — _tokenHealth.js의 실제 동작(끊긴 동안 한 번, 복구 알림, 브리핑 한 줄, staleness 판정, TTL 갱신)을
 *        @vercel/kv가 내부적으로 쓰는 fetch를 가짜로 바꿔 진짜로 실행해서 검증.
 *   L2 — 실제 호출부를 실행해 이 레이어를 거치는지 확인(TCR-05, 예전엔 소스 글자 검사):
 *        토큰 함수(getGoogleToken/getGmailToken)는 가짜 구글로, 관리자 재등록(calendar-watch·
 *        gmail-watch)은 api 파일에서 함수를 꺼내, 아침 정기 작업의 Calendar Watch 갱신은 실제 크론
 *        핸들러로. Gmail Watch 자동 갱신은 s36 이 실제 핸들러로 본다.
 *   글자 검사로 남긴 것 — kv 를 모든 호출 자리에서 넘기는지(실행으로는 모든 자리를 못 돈다),
 *        _calendar.js 의 kv 직접 import 금지, _notify.js 의 Slack 구현 중복 금지, 청소 관리 화면 버튼(화면 단계에서 바꿀 것).
 */

import { describe, test, beforeEach } from 'node:test';
import { useFetch, useEnv, useGlobal } from '../helpers/sandbox.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parse } from '@babel/parser';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// ── 가짜 KV(Upstash REST pipeline 프로토콜) + Slack 웹훅 recorder ──────────────
// @vercel/kv는 모든 명령을 POST {KV_REST_API_URL}/pipeline, body=[[cmd,...args]]
// 로 보내고 [{result}] 형태로 응답받는다(실제 패키지 동작 확인 후 작성).
const kvStore = new Map();
const slackMessages = [];
let slackAccepts = true; // false 면 Slack 이 받지 않는다(전송 실패)
const kvCommands = []; // [cmd, key, ...] 전체 로그 — "set이 매번 실제로 호출되는지"(TTL 갱신) 같은
                        // 값만으로는 구분 안 되는 동작을 검증하려면 호출 자체를 봐야 한다.

function installFetchMock(t) {
  kvStore.clear();
  slackMessages.length = 0;
  kvCommands.length = 0;
  slackAccepts = true;
  const fake = async (url, opts) => {
    const u = String(url);
    if (u.includes('hooks.slack.test')) {
      if (!slackAccepts) return { ok: false, status: 500, headers: { get: () => null }, text: async () => '', json: async () => ({}) };
      slackMessages.push(JSON.parse(opts.body).text);
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}', json: async () => ({}) };
    }
    if (u.includes('fake-kv.test')) {
      const body = JSON.parse(opts.body);
      const results = body.map(([cmd, ...args]) => {
        kvCommands.push([cmd, ...args]);
        if (cmd === 'get') return { result: kvStore.has(args[0]) ? kvStore.get(args[0]) : null };
        if (cmd === 'set') {
          if (args.includes('nx') && kvStore.has(args[0])) return { result: null };
          kvStore.set(args[0], args[1]); return { result: 'OK' };
        }
        if (cmd === 'del') { const had = kvStore.has(args[0]); kvStore.delete(args[0]); return { result: had ? 1 : 0 }; }
        return { result: null };
      });
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(results), json: async () => results };
    }
    throw new Error(`예상 못 한 fetch 호출: ${u}`);
  };
  // 시험마다 깔 때는 그 시험이 끝나면 되돌린다(TCR-04). 파일 맨 위의 한 번은 모듈을 불러올 때 쓰려고 그대로 둔다.
  if (t) useFetch(t, fake); else global.fetch = fake;
}

process.env.PROPOS_SLACK_WEBHOOK = 'https://hooks.slack.test/webhook';
process.env.KV_REST_API_URL = 'https://fake-kv.test';
process.env.KV_REST_API_TOKEN = 'fake-token';
installFetchMock(); // _tokenHealth.js를 import하는 순간 _slack.js가 webhook URL을 캡처하므로 import 전에 설치

const { kv } = await import('@vercel/kv'); // _tokenHealth.js에 인자로 주입할 실제 kv 클라이언트(가짜 fetch 경유)
const { reportTokenFailure, reportTokenSuccess, markRenewed, checkStaleness, isRenewalDue, googleBriefingLines } =
  await import('../../server/cleaning/_tokenHealth.js');
const { calendarWatchName, calendarWatchLabel, listWatchedCalendars } = await import('../../server/cleaning/_calendarWatch.js');

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-17T00:00:00Z');
const STATE_TTL = 5_184_000;
const setsFor = key => kvCommands.filter(([cmd, name]) => cmd === 'set' && name === key);
function isolateClock(t) {
  installFetchMock(t);
  useGlobal(t, Date, 'now', () => NOW);
}
const failureMessage = (label, reason) => [
  '🚨 [PROPOS] ' + label + ' 실패',
  '사유: ' + reason,
  '→ 자동 갱신이 안 되는 종류면 수동 갱신 필요(scripts/get-refresh-token.mjs 등)',
].join('\n');
// 사람이 움직일 알림 끝의 안내 링크 — 가리기 뒤에 붙어 경로가 그대로 남는다(DEC-36)
const WATCH_RUNBOOK_LINE = '할 일: https://github.com/adckang/propos/blob/main/docs/operator-runbook.md#google-watch';

describe('_tokenHealth — reportTokenFailure: 끊긴 동안 처음 한 번만 알림 (DEC-33)', () => {
  beforeEach(isolateClock);

  test('첫 실패 → Slack 1건 발송 + failing_since/last_alert_at 기록', async () => {
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom'));
    assert.deepEqual(slackMessages, [failureMessage('T1 토큰', 'boom')]);
    assert.deepEqual(kvCommands.filter(([cmd]) => cmd === 'set'), [
      ['set', 'token_health:t1:failing_since', NOW, 'ex', STATE_TTL],
      ['set', 'token_health:t1:last_alert_at', NOW, 'ex', STATE_TTL],
    ]);
  });

  test('바로 또 실패해도, 3시간·30일이 지나 또 실패해도 다시 알리지 않는다 — 알린 기록은 실패할 때마다 이어진다', async () => {
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom'));
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom again'));
    for (const ago of [3 * 3600_000 + 1, 30 * DAY_MS]) {
      kvStore.set('token_health:t1:failing_since', NOW - ago);
      kvStore.set('token_health:t1:last_alert_at', NOW - ago);
      await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('still boom'));
      assert.deepEqual(setsFor('token_health:t1:last_alert_at').at(-1),
        ['set', 'token_health:t1:last_alert_at', NOW - ago, 'ex', STATE_TTL], '알린 시각은 그대로, 보관 기간만 늘린다');
    }
    assert.deepEqual(slackMessages, [failureMessage('T1 토큰', 'boom')]);
  });

  test('복구된 뒤 다시 끊기면 새로 한 번 알린다', async () => {
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom'));
    await reportTokenSuccess(kv, 't1', 'T1 토큰');
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom 2'));
    assert.deepEqual(slackMessages, [failureMessage('T1 토큰', 'boom'), '✅ [PROPOS] T1 토큰 복구됨 (장애 지속 약 0분)', failureMessage('T1 토큰', 'boom 2')]);
  });

  test('지난 장애를 알린 기록이 지워지지 않고 남아 있어도 새 장애는 알린다 — 첫 전송이 실패했으면 다음 실패 때', async () => {
    kvStore.set('token_health:t1:last_alert_at', NOW - 20 * DAY_MS);
    slackAccepts = false;
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom'));
    slackAccepts = true;
    for (const reason of ['boom 2', 'boom 3']) await reportTokenFailure(kv, 't1', 'T1 토큰', new Error(reason));
    assert.deepEqual(slackMessages, [failureMessage('T1 토큰', 'boom 2')]);
  });

  test('첫 알림을 Slack 이 받지 않으면 알린 것으로 남기지 않아, 다음 실패 때 다시 보낸다', async () => {
    slackAccepts = false;
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom'));
    assert.equal(kvStore.has('token_health:t1:last_alert_at'), false);
    assert.equal(kvStore.get('token_health:t1:failing_since'), NOW, '실패 중이라는 기록은 남는다(아침 브리핑)');
    slackAccepts = true;
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom again'));
    assert.deepEqual(slackMessages, [failureMessage('T1 토큰', 'boom again')]);
  });

  test('두 요청이 동시에 처음 실패해 시작 시각이 엇갈려도, 그 뒤의 실패는 다시 알리지 않는다', async t => {
    let clock = NOW;
    useGlobal(t, Date, 'now', () => clock);
    // 이 요청이 Slack 을 기다리는 사이 5ms 늦은 다른 요청이 시작 시각을 덮어썼다
    const racing = { get: key => kv.get(key), set: async (key, value, options) => {
      await kv.set(key, value, options);
      if (key.endsWith('failing_since')) { clock = NOW + 5; kvStore.set(key, NOW + 5); }
    } };
    await reportTokenFailure(racing, 't1', 'T1 토큰', new Error('boom'));
    await reportTokenFailure(kv, 't1', 'T1 토큰', new Error('boom again'));
    assert.deepEqual(slackMessages, [failureMessage('T1 토큰', 'boom')]);
  });

  test('그 사이 갱신됐는데 장애 기록만 지우지 못한 Watch 가 다시 끊기면 새 장애로 알린다', async () => {
    for (const key of ['failing_since', 'last_alert_at']) kvStore.set(`token_health:t1:${key}`, NOW - 10 * DAY_MS);
    kvStore.set('token_health:t1:last_renewed_at', NOW - 7 * DAY_MS);
    for (const reason of ['boom', 'boom again']) await reportTokenFailure(kv, 't1', 'T1 갱신', new Error(reason));
    assert.deepEqual(slackMessages, [failureMessage('T1 갱신', 'boom')]);
    assert.equal(kvStore.get('token_health:t1:failing_since'), NOW);
  });

  test('KV 가 안 되면 이미 알렸는지 모르므로 알린다 — 같은 인스턴스에서는 한 번, 되었다가 또 끊기면 새로', async () => {
    const down = async () => { throw new Error('kv down'); };
    const broken = { get: down, set: down, del: down };
    for (const reason of ['boom', 'boom again']) await reportTokenFailure(broken, 'kv-down', 'T1 토큰', new Error(reason));
    assert.deepEqual(slackMessages, [failureMessage('T1 토큰', 'boom')]);
    await reportTokenSuccess(broken, 'kv-down', 'T1 토큰');
    await reportTokenFailure(broken, 'kv-down', 'T1 토큰', new Error('boom 3'));
    assert.deepEqual(slackMessages.slice(1), [failureMessage('T1 토큰', 'boom 3')]);
  });

  for (const broken of ['get', 'set']) {
    test(`처음 끊길 때 KV ${broken} 이 한 번 흔들려도 다음 날 같은 장애를 또 알리지 않고 브리핑에도 나온다`, async t => {
      let blips = 1, clock = NOW;
      useGlobal(t, Date, 'now', () => clock);
      const shaky = { get: key => kv.get(key), set: (...args) => kv.set(...args),
        [broken]: async (...args) => { if (blips-- > 0) throw new Error('kv blip'); return kv[broken](...args); } };
      await reportTokenFailure(shaky, 'gmail_watch', 'Gmail Watch 갱신', new Error('boom'));
      clock = NOW + DAY_MS;
      await reportTokenFailure(shaky, 'gmail_watch', 'Gmail Watch 갱신', new Error('boom again'));
      assert.deepEqual(slackMessages, [failureMessage('Gmail Watch 갱신', 'boom')]);
      assert.deepEqual(await googleBriefingLines(kv), ['🔌 구글 연결 실패 중 — Gmail Watch 갱신(2026-11-17부터)']);
    });
  }

  test('이미 남아 있는 끊긴 시각은 KV 가 흔들려도 덮어쓰지 않는다', async () => {
    kvStore.set('token_health:t1:failing_since', NOW - DAY_MS);
    let reads = 0;
    const shaky = { get: key => { if (++reads === 3) throw new Error('kv blip'); return kv.get(key); }, set: (...args) => kv.set(...args) };
    await reportTokenFailure(shaky, 't1', 'T1 토큰', new Error('boom'));
    assert.equal(slackMessages.length, 1);
    assert.equal(kvStore.get('token_health:t1:failing_since'), NOW - DAY_MS);
  });

  test('문장을 따로 주면 그 문장으로 한 번만 보낸다(캘린더 전부 갱신 실패)', async () => {
    for (let i = 0; i < 2; i += 1) await reportTokenFailure(kv, 't1', 'T1 갱신', null, { text: 'fixture 0/2 모두 실패' });
    assert.deepEqual(slackMessages, ['fixture 0/2 모두 실패']);
  });

  test('(버그 수정 확인) 재실패마다 failing_since의 set이 다시 호출된다(TTL 갱신) — 값은 유지하면서', async () => {
    // 값이 바뀌지 않는 것만으론 "TTL이 갱신되는지"를 구분할 수 없다(옛 버그 코드도 값은 그대로
    // 유지했다 — if(!since)라 두 번째 호출에서 set 자체를 스킵했을 뿐). set이 "호출됐는지" 자체를
    // 봐야 한다: 실제 KV에서 set을 다시 호출해야 TTL 타이머가 리셋되기 때문.
    await reportTokenFailure(kv, 't3', 'T3 토큰', new Error('boom'));
    const options = ['set', 'token_health:t3:failing_since', NOW, 'ex', STATE_TTL];
    assert.deepEqual(setsFor('token_health:t3:failing_since'), [options]);

    await reportTokenFailure(kv, 't3', 'T3 토큰', new Error('boom again'));
    assert.deepEqual(setsFor('token_health:t3:failing_since'), [options, options]);
    assert.equal(slackMessages.length, 1);
  });
});

describe('_tokenHealth — reportTokenSuccess: 실패 상태였을 때만 복구 알림', () => {
  beforeEach(isolateClock);

  test('실패 기록 없이 성공 → 알림 없음(정상 흐름을 스팸하지 않음)', async () => {
    await reportTokenSuccess(kv, 't2', 'T2 토큰');
    assert.deepEqual(slackMessages, []);
    assert.deepEqual(kvCommands, [['get', 'token_health:t2:failing_since']]);
  });

  test('실패 직후 성공 → 복구 알림 1건 + 상태 초기화', async () => {
    await reportTokenFailure(kv, 't2', 'T2 토큰', new Error('down'));
    await reportTokenSuccess(kv, 't2', 'T2 토큰');
    assert.deepEqual(slackMessages, [failureMessage('T2 토큰', 'down'), '✅ [PROPOS] T2 토큰 복구됨 (장애 지속 약 0분)']);
    assert.equal(kvStore.has('token_health:t2:failing_since'), false);
    assert.equal(kvStore.has('token_health:t2:last_alert_at'), false);
  });

  test('복구 후 재성공 → 더 이상 알림 없음(이미 초기화됐으므로)', async () => {
    await reportTokenFailure(kv, 't2', 'T2 토큰', new Error('down'));
    await reportTokenSuccess(kv, 't2', 'T2 토큰');
    await reportTokenSuccess(kv, 't2', 'T2 토큰');
    assert.deepEqual(slackMessages, [failureMessage('T2 토큰', 'down'), '✅ [PROPOS] T2 토큰 복구됨 (장애 지속 약 0분)']);
  });

  test('장기 지속 장애(29일) 후 복구 시 지속 시간이 분 단위로 정확히 보고된다', async () => {
    const longAgo = Date.now() - 29 * DAY_MS;
    kvStore.set('token_health:t4:failing_since', longAgo); // 최초 실패 시각을 29일 전으로 소급 설정
    await reportTokenSuccess(kv, 't4', 'T4 토큰');
    assert.deepEqual(slackMessages, ['✅ [PROPOS] T4 토큰 복구됨 (장애 지속 약 41760분)']);
  });
});

describe('_tokenHealth — googleBriefingLines: 끊긴 동안 아침 브리핑에 한 줄 (DEC-33)', () => {
  beforeEach(isolateClock);
  const since = (name, at) => kvStore.set(`token_health:${name}:failing_since`, at);
  const NOV15 = Date.parse('2026-11-14T16:00:00Z'); // 한국 11월 15일 새벽 1시
  const stillDown = { google_calendar: async () => { throw new Error('down'); }, google_gmail: async () => { throw new Error('down'); } };

  test('끊긴 연결이 없으면 줄이 없고 구글에 묻지 않는다', async () => {
    const asked = [];
    const recheck = { google_calendar: async () => asked.push('c'), google_gmail: async () => asked.push('g') };
    assert.deepEqual(await googleBriefingLines(kv, recheck), []);
    assert.deepEqual(asked, []);
  });

  test('끊긴 연결을 실패 알림과 같은 이름·한국 날짜로 한 줄에 모은다 — 갱신 실패와 갱신 지연은 하나로', async () => {
    since('google_calendar', NOV15);
    since('gmail_watch', NOW - DAY_MS);
    since('gmail_watch_stale', NOW);
    assert.deepEqual(await googleBriefingLines(kv, stillDown),
      ['🔌 구글 연결 실패 중 — Google Calendar 토큰 발급(2026-11-15부터) · Gmail Watch 갱신(2026-11-16부터)']);
  });

  test('캘린더 구독은 캘린더마다 숙소 이름으로 — 하나가 살아나도 다른 하나는 남는다(DEC-37)', async () => {
    const calendarWatches = [
      { name: calendarWatchName('cal-A'), label: calendarWatchLabel(['파주201']) },
      { name: calendarWatchName('cal-B'), label: calendarWatchLabel(['논현E', '논현F']) },
    ];
    since('calendar_watch:cal-A', NOV15);
    since('calendar_watch:cal-B_stale', NOW);
    assert.deepEqual(await googleBriefingLines(kv, stillDown, { calendarWatches }),
      ['🔌 구글 연결 실패 중 — 파주201 Calendar Watch 갱신(2026-11-15부터) · 논현E·논현F Calendar Watch 갱신(2026-11-17부터)']);
    await markRenewed(kv, 'calendar_watch:cal-A'); // 파주201 캘린더만 다시 등록됨
    assert.deepEqual(await googleBriefingLines(kv, stillDown, { calendarWatches }),
      ['🔌 구글 연결 실패 중 — 논현E·논현F Calendar Watch 갱신(2026-11-17부터)']);
    assert.deepEqual(await googleBriefingLines(kv, stillDown), [], '캘린더 목록을 넘기지 않으면 캘린더별 기록은 보지 않는다');
  });

  test('적기 전에 다시 확인한다 — 그 사이 고쳐졌으면 "복구됨"을 보내고 줄에서 뺀다', async () => {
    since('google_calendar', NOV15); since('google_gmail', NOV15);
    const recheck = { ...stillDown, google_calendar: () => reportTokenSuccess(kv, 'google_calendar', 'Google Calendar 토큰') };
    assert.deepEqual(await googleBriefingLines(kv, recheck), ['🔌 구글 연결 실패 중 — Gmail 토큰 발급(2026-11-15부터)']);
    assert.equal(slackMessages.length, 1); assert.match(slackMessages[0], /Google Calendar 토큰 복구됨/);
  });

  test('다시 확인이 됐으면 기록이 남아 있어도 실패 중으로 적지 않는다', async () => {
    since('google_calendar', NOV15);
    assert.deepEqual(await googleBriefingLines(kv, { google_calendar: async () => 'fixture-token' }), []);
  });

  test('직접 다시 등록해 갱신된 Watch 는 다음 지연 점검 전이라도 실패 중으로 적지 않는다', async () => {
    since('gmail_watch_stale', NOW - DAY_MS);
    await markRenewed(kv, 'gmail_watch');
    assert.deepEqual(await googleBriefingLines(kv, stillDown), []);
  });

  test('구글이 답하지 않아도 브리핑을 붙잡지 않는다', async () => {
    since('google_calendar', NOV15);
    const lines = await googleBriefingLines(kv, { google_calendar: () => new Promise(() => {}) }, { timeoutMs: 5 });
    assert.deepEqual(lines, ['🔌 구글 연결 실패 중 — Google Calendar 토큰 발급(2026-11-15부터)']);
  });

  test('기록을 읽지 못하면 줄을 빼지 않고 확인하지 못했다고 적는다', async () => {
    const broken = { get: async () => { throw new Error('kv down'); } };
    assert.deepEqual(await googleBriefingLines(broken, stillDown), ['🔌 구글 연결 상태를 확인하지 못했어요']);
  });

  test('실패를 기록하는 이름은 모두 브리핑이 본다(새 이름을 빠뜨리면 여기서 걸린다)', async () => {
    const PER_CALENDAR = 'calendarWatchName(…)';
    const declarators = ast => { const out = []; (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier') out.push(n);
      for (const v of Object.values(n)) Array.isArray(v) ? v.forEach(walk) : walk(v);
    })(ast); return out; };
    const nameOf = (node, ast) => {
      if (node.type === 'StringLiteral') return node.value;
      if (node.type === 'CallExpression' && node.callee.name === 'calendarWatchName') return PER_CALENDAR;
      // const name = calendarWatchName(…) 로 받아 둔 변수 — 그 파일에서 같은 이름의 선언이 모두 그 모양이어야 한다
      if (node.type === 'Identifier') {
        const inits = declarators(ast).filter(d => d.id.name === node.name).map(d => d.init);
        if (inits.length && inits.every(init => init?.type === 'CallExpression' && init.callee.name === 'calendarWatchName')) return PER_CALENDAR;
      }
      if (node.type === 'MemberExpression' && node.object.name === 'CALENDAR_WATCH_LIST' && node.property.name === 'name') return 'calendar_watch_list';
      return `알 수 없는 이름 모양 ${node.type}`;
    };
    const names = new Set();
    for (const file of ['server/cleaning/_calendar.js', 'api/cron/[...slug].js', 'api/cleaning/[...slug].js']) {
      const ast = parse(read(file), { sourceType: 'module' });
      for (const call of callsNamed(ast, ['reportTokenFailure', 'checkStaleness'])) names.add(nameOf(call.arguments[1], ast));
    }
    assert.deepEqual([...names].sort(), ['calendar_watch_list', PER_CALENDAR, 'gmail_watch', 'google_calendar', 'google_gmail'].sort());
    const calendarWatches = [{ name: calendarWatchName('cal-X'), label: calendarWatchLabel(['파주201']) }];
    for (const name of names) {
      for (const recorded of name === PER_CALENDAR ? ['calendar_watch:cal-X', 'calendar_watch:cal-X_stale'] : [name]) {
        kvStore.clear(); since(recorded, NOV15);
        assert.equal((await googleBriefingLines(kv, stillDown, { calendarWatches })).length, 1, recorded);
      }
    }
  });
});

describe('_tokenHealth — markRenewed / checkStaleness: 갱신 지연 사전 경고', () => {
  beforeEach(isolateClock);

  test('갱신 기록이 전혀 없으면(배포 직후 등) 조용히 건너뜀 — 오탐 방지', async () => {
    await checkStaleness(kv, 'watchX', 'Watch X', 6 * DAY_MS);
    assert.equal(slackMessages.length, 0);
    assert.deepEqual(kvCommands, [['get', 'token_health:watchX:last_renewed_at']]);
  });

  test('최근 갱신됨(staleMs 이내) → 알림 없음', async () => {
    await markRenewed(kv, 'watchX');
    assert.deepEqual(setsFor('token_health:watchX:last_renewed_at'), [['set', 'token_health:watchX:last_renewed_at', NOW, 'ex', STATE_TTL]]);
    kvStore.set('token_health:watchX:last_renewed_at', NOW - 6 * DAY_MS);
    await checkStaleness(kv, 'watchX', 'Watch X', 6 * DAY_MS);
    assert.equal(slackMessages.length, 0);
  });

  test('갱신 안 된 지 staleMs 초과 → 사전 경고 알림 (만료 전에 미리 통보)', async () => {
    kvStore.set('token_health:watchX:last_renewed_at', Date.now() - 6.5 * DAY_MS);
    await checkStaleness(kv, 'watchX', 'Watch X', 6 * DAY_MS);
    assert.deepEqual(slackMessages, [`${failureMessage('Watch X 갱신 지연', '마지막 성공 갱신 후 6.5일 경과 — 만료 전 확인 필요')}\n${WATCH_RUNBOOK_LINE}`]);
    assert.equal(kvStore.get('token_health:watchX_stale:failing_since'), NOW);
  });

  test('갱신 실패를 이미 알렸으면 지연 경고를 겹쳐 보내지 않는다 — 다시 갱신되면 "복구됨"도 한 번', async () => {
    kvStore.set('token_health:watchX:last_renewed_at', NOW - 6.5 * DAY_MS);
    await reportTokenFailure(kv, 'watchX', 'Watch X 갱신', new Error('거절'));
    await checkStaleness(kv, 'watchX', 'Watch X', 6 * DAY_MS);
    assert.deepEqual(slackMessages, [failureMessage('Watch X 갱신', '거절')]);
    await markRenewed(kv, 'watchX');
    await reportTokenSuccess(kv, 'watchX', 'Watch X 갱신');
    await checkStaleness(kv, 'watchX', 'Watch X', 6 * DAY_MS);
    assert.deepEqual(slackMessages.slice(1), ['✅ [PROPOS] Watch X 갱신 복구됨 (장애 지속 약 0분)']);
  });

  test('경고 상태에서 실제로 다시 갱신되면 복구 알림', async () => {
    kvStore.set('token_health:watchX:last_renewed_at', Date.now() - 6.5 * DAY_MS);
    await checkStaleness(kv, 'watchX', 'Watch X', 6 * DAY_MS); // 경고 1건
    await markRenewed(kv, 'watchX');
    await checkStaleness(kv, 'watchX', 'Watch X', 6 * DAY_MS); // 복구 1건
    assert.deepEqual(slackMessages, [
      `${failureMessage('Watch X 갱신 지연', '마지막 성공 갱신 후 6.5일 경과 — 만료 전 확인 필요')}\n${WATCH_RUNBOOK_LINE}`,
      '✅ [PROPOS] Watch X 복구됨 (장애 지속 약 0분)',
    ]);
    assert.equal(kvStore.has('token_health:watchX_stale:failing_since'), false);
  });
});

describe('_tokenHealth — isRenewalDue: "지금 시도해야 하는지" (요일 대신 경과 시간 기반 재시도 게이트)', () => {
  beforeEach(isolateClock);

  test('기록이 전혀 없으면(최초 배포 등) true — 한 번도 안 갱신됐으면 시도해야 함', async () => {
    assert.equal(await isRenewalDue(kv, 'watchY', 6 * DAY_MS), true);
  });

  test('막 갱신됨 → false (threshold 이내)', async () => {
    await markRenewed(kv, 'watchY');
    assert.equal(kvStore.get('token_health:watchY:last_renewed_at'), NOW);
    assert.equal(await isRenewalDue(kv, 'watchY', 6 * DAY_MS), false);
  });

  test('threshold 초과 → true (매주 1회꼴로 자연히 다시 시도하게 됨)', async () => {
    kvStore.set('token_health:watchY:last_renewed_at', NOW - 6 * DAY_MS);
    assert.equal(await isRenewalDue(kv, 'watchY', 6 * DAY_MS), false);
    kvStore.set('token_health:watchY:last_renewed_at', NOW - 6 * DAY_MS - 1);
    assert.equal(await isRenewalDue(kv, 'watchY', 6 * DAY_MS), true);
  });

  test('(재발 방지 핵심) 갱신 시도가 계속 실패해도(markRenewed 호출 안 됨) 다음 날에도 계속 true로 남는다', async t => {
    // 월요일에만 시도하던 옛 방식의 결함: 그날 시도가 실패하면 다음 시도가 일주일 뒤였다.
    // isRenewalDue는 "성공 갱신" 기준이라 실패가 계속되는 한 매일 다시 true — 매일 재시도된다.
    let clock = NOW;
    useGlobal(t, Date, 'now', () => clock);
    const lastRenewedAt = NOW - 6.5 * DAY_MS;
    kvStore.set('token_health:watchY:last_renewed_at', lastRenewedAt);
    assert.equal(await isRenewalDue(kv, 'watchY', 6 * DAY_MS), true, '하루 1일차 실패 가정');
    // markRenewed를 호출하지 않은 채(= 그날 갱신 시도가 실패) 하루 더 지남
    assert.equal(kvStore.get('token_health:watchY:last_renewed_at'), lastRenewedAt);
    clock += DAY_MS;
    assert.equal(await isRenewalDue(kv, 'watchY', 6 * DAY_MS), true, '이틀째도 여전히 재시도 대상이어야 함');
    assert.equal(kvStore.get('token_health:watchY:last_renewed_at'), lastRenewedAt);
  });
});

// ── 실제 호출부가 이 레이어를 거치는지 — 실제 코드를 가짜 구글·가짜 KV·가짜 Slack 으로 실행(TCR-05) ──────
// 예전엔 소스에 `reportTokenFailure(kv, "google_calendar"` 같은 글자가 있는지만 봤다(글자만 맞으면 동작이 틀려도 통과).

// 구글 토큰 발급(oauth2)·캘린더/Gmail 구독 요청만 이 시험이 대답하고, 나머지(KV·Slack)는 위의 가짜로 넘긴다
function withGoogle(t, reply) {
  const base = globalThis.fetch;
  const requests = [];
  requests.others = []; // 구글 밖으로 나간 요청(가짜 KV·Slack 포함) — 정기 작업은 단계마다 오류를 삼키므로 따로 기록한다
  useFetch(t, async (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/') || u.startsWith('https://www.googleapis.com/') || u.startsWith('https://gmail.googleapis.com/')) {
      requests.push({ url: u, opts });
      const { status = 200, body } = await reply(u, opts);
      return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
    }
    requests.others.push(u);
    return base(url, opts);
  });
  return requests;
}

// 토큰 캐시가 모듈 안에 있어 시험마다 새로 불러온다(같은 _tokenHealth·가짜 KV 를 쓴다)
let freshCount = 0;
const freshCalendar = () => import(`../../server/cleaning/_calendar.js?s80=${++freshCount}`);

describe('Google OAuth — Calendar·Gmail 리프레시 토큰 선택', () => {
  beforeEach((t) => installFetchMock(t));

  for (const [label, calendarToken, gmailToken, expected] of [
    ['둘 다 설정하면 각 서비스의 토큰으로 따로 발급', 'fixture-calendar', 'fixture-gmail', ['fixture-calendar', 'fixture-gmail']],
    ['Calendar 토큰만 설정하면 Gmail도 그 값으로 발급', 'fixture-calendar', undefined, ['fixture-calendar', 'fixture-calendar']],
    ['Gmail 토큰만 설정하면 Calendar도 그 값으로 발급', undefined, 'fixture-gmail', ['fixture-gmail', 'fixture-gmail']],
  ]) {
    test(label, async (t) => {
      useEnv(t, {
        GOOGLE_CALENDAR_REFRESH_TOKEN: calendarToken, GOOGLE_REFRESH_TOKEN: gmailToken,
        GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_CLIENT_SECRET: 'fixture-secret',
      });
      const requests = withGoogle(t, () => ({ body: { access_token: 'fixture-access' } }));
      const { getGoogleToken, getGmailToken } = await freshCalendar();
      assert.deepEqual([await getGoogleToken(kv), await getGmailToken(kv)], ['fixture-access', 'fixture-access']);
      assert.deepEqual(requests.map(({ url, opts }) => [url, opts.method, opts.headers, Object.fromEntries(opts.body)]),
        expected.map(refresh_token => [
          'https://oauth2.googleapis.com/token', 'POST', { 'Content-Type': 'application/x-www-form-urlencoded' },
          { client_id: 'fixture-client', client_secret: 'fixture-secret', refresh_token, grant_type: 'refresh_token' },
        ]));
    });
  }
});

for (const [fnName, name, label] of [['getGoogleToken', 'google_calendar', 'Google Calendar 토큰'], ['getGmailToken', 'google_gmail', 'Gmail 토큰']]) {
  describe(`${fnName}(kv) — 토큰 발급 실패·복구가 공용 레이어(_tokenHealth)로 알려진다`, () => {
    beforeEach(t => {
      isolateClock(t);
      useEnv(t, { GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_CLIENT_SECRET: 'fixture-secret',
        GOOGLE_CALENDAR_REFRESH_TOKEN: 'fixture-calendar', GOOGLE_REFRESH_TOKEN: 'fixture-gmail' });
    });

    test('발급이 거절되면 오류를 그대로 던지고, 장애를 기록하고, Slack 에 한 번 알린다', async (t) => {
      withGoogle(t, () => ({ status: 400, body: { error: 'invalid_grant' } }));
      const mod = await freshCalendar();
      await assert.rejects(mod[fnName](kv), /Google OAuth 실패: .*invalid_grant/);
      assert.deepEqual(setsFor(`token_health:${name}:failing_since`), [['set', `token_health:${name}:failing_since`, NOW, 'ex', STATE_TTL]]);
      assert.equal(slackMessages.length, 1);
      assert.match(slackMessages[0], /사유: Google OAuth 실패: .*invalid_grant/);
      assert.equal(slackMessages[0].split('\n')[0], '🚨 [PROPOS] ' + label + ' 발급 실패');
    });

    test('장애 뒤 발급이 되면 토큰을 돌려주고, 복구를 알리고, 장애 기록을 지운다', async (t) => {
      kvStore.set(`token_health:${name}:failing_since`, Date.now() - 3600_000);
      const requests = withGoogle(t, () => ({ body: { access_token: 'fixture-access', expires_in: 3600 } }));
      const mod = await freshCalendar();
      assert.equal(await mod[fnName](kv), 'fixture-access');
      assert.equal(requests.length, 1);
      assert.match(requests[0].opts.body.toString(), /grant_type=refresh_token/);
      assert.equal(kvStore.has(`token_health:${name}:failing_since`), false);
      assert.deepEqual(kvCommands.filter(([cmd]) => cmd === 'del'), [
        ['del', `token_health:${name}:failing_since`], ['del', `token_health:${name}:last_alert_at`],
      ]);
      assert.equal(slackMessages.length, 1);
      assert.match(slackMessages[0], /복구됨/);
    });

    test('받아 둔 토큰이 남아 있어도 fresh 면 구글에 다시 묻는다(브리핑의 재확인)', async (t) => {
      let alive = true;
      const requests = withGoogle(t, () => alive ? { body: { access_token: 'fixture-access', expires_in: 3600 } } : { status: 400, body: { error: 'invalid_grant' } });
      const mod = await freshCalendar();
      await mod[fnName](kv);
      await mod[fnName](kv);
      assert.equal(requests.length, 1, '평소에는 받아 둔 토큰을 쓴다');
      kvStore.set(`token_health:${name}:failing_since`, NOW - 3600_000);
      await mod[fnName](kv, { fresh: true });
      assert.equal(requests.length, 2);
      assert.equal(kvStore.has(`token_health:${name}:failing_since`), false);
      alive = false;
      await assert.rejects(mod[fnName](kv, { fresh: true }), /invalid_grant/, '받아 둔 토큰으로 되는 척하지 않는다');
    });

  });
}

const gmailStarts = [];
describe('관리자 Watch 재등록(calendar-watch·gmail-watch) — 실제 함수 실행', async () => {
  const { extractFunction } = await import('../helpers/sourceCode.js');
  const { saveCalendarWatchExpiration, googleApiReason } = await import('../../server/cleaning/_calendar.js');
  const { sendInternalError } = await import('../../server/observability/httpBoundary.js');
  const { DependencyError } = await import('../../src/domain/appError.js');
  const { takeRequestId, internalErrorBody } = await import('../helpers/errorEnvelope.js');
  const API = 'api/cleaning/[...slug].js';
  const googleRejection = extractFunction(API, 'googleRejection', { DependencyError, googleApiReason });
  /** 실제 sendInternalError 가 쓰는 Vercel 방식 res — 응답을 { code, body } 로 돌려준다 */
  const recordingRes = () => {
    const headers = {};
    return {
      setHeader(k, v) { headers[k] = v; },
      status(code) { this.code = code; return this; },
      json(body) { return { code: this.code, body: takeRequestId(body, headers) }; },
    };
  };
  const calendarQueries = [];
  const db = { query: async (sql, params = []) => { calendarQueries.push(params); return { rows: params[0] === 'cal-A' ? [{ google_calendar_id: 'cal-A', properties: ['파주201'] }] : [] }; } };
  const deps = {
    kv, db, markRenewed, reportTokenSuccess, saveCalendarWatchExpiration, sendInternalError, googleRejection,
    calendarWatchName, calendarWatchLabel, listWatchedCalendars,
    getGoogleToken: async () => 'fixture-token', getGmailToken: async () => 'fixture-gmail-token',
    sendJson: (_res, code, body) => ({ code, body }),
    readBody: async (req) => req.body ?? {},
    rememberGmailStart: async (_kv, historyId) => { gmailStarts.push(historyId); },
    BASE_URL: 'https://propos.test', CALENDAR_API: 'https://www.googleapis.com/calendar/v3', GMAIL_API: 'https://gmail.googleapis.com/gmail/v1',
  };
  const registerCalendarWatch = extractFunction(API, 'registerCalendarWatch', deps);
  const registerGmailWatch = extractFunction(API, 'registerGmailWatch', deps);
  beforeEach(t => { isolateClock(t); gmailStarts.length = 0; calendarQueries.length = 0; });

  test('캘린더 구독 상태는 캘린더마다 따로 — 없으면 unknown, 만료 전이면 active, 지났으면 expired', async () => {
    const future = String(Date.now() + 3 * DAY_MS), past = String(Date.now() - DAY_MS);
    await saveCalendarWatchExpiration(kv, 'cal-A', future);
    kvStore.set('calendar_watch_expiration:cal-B', past);
    const get = (id) => registerCalendarWatch({ method: 'GET', query: id ? { calendar_id: id } : {} }, {});
    assert.deepEqual(await get(), { code: 200, body: { ok: true, status: 'unknown' } });
    const active = await get('cal-A');
    assert.equal(active.body.status, 'active');
    assert.equal(Number(active.body.expiration), Number(future), 'KV 는 숫자 모양 글자를 숫자로 돌려준다');
    assert.equal((await get('cal-B')).body.status, 'expired');
    assert.equal((await get('cal-C')).body.status, 'unknown', '다른 캘린더의 기록과 섞이지 않는다');
    kvStore.set('calendar_watch_expiration:cal-B', NOW);
    assert.deepEqual(await get('cal-B'), { code: 200, body: { ok: true, status: 'active', expiration: NOW } });
    kvStore.set('calendar_watch_expiration:cal-B', NOW - 1);
    assert.deepEqual(await get('cal-B'), { code: 200, body: { ok: true, status: 'expired', expiration: NOW - 1 } });
  });

  test('캘린더 재등록이 되면 그 캘린더의 만료 시각을 남기고, 그 캘린더만 갱신으로 기록하고, 장애를 풀어 숙소 이름으로 복구를 알린다', async (t) => {
    useEnv(t, { GOOGLE_WEBHOOK_SECRET: 'fixture-webhook-secret' });
    kvStore.set('token_health:calendar_watch:cal-A:failing_since', Date.now() - DAY_MS);
    kvStore.set('token_health:calendar_watch:cal-B:failing_since', Date.now() - DAY_MS);
    const expiration = String(Date.now() + 7 * DAY_MS);
    const requests = withGoogle(t, () => ({ body: { id: 'channel-1', expiration } }));
    const r = await registerCalendarWatch({ method: 'POST', body: { calendar_id: 'cal-A' } }, {});
    assert.deepEqual(r, { code: 200, body: { ok: true, channelId: 'channel-1', expiration,
      webhookUrl: 'https://propos.test/api/cleaning/calendar-webhook' } });
    assert.equal(requests[0].url, 'https://www.googleapis.com/calendar/v3/calendars/cal-A/events/watch');
    assert.equal(requests[0].opts.headers.Authorization, 'Bearer fixture-token');
    assert.deepEqual(JSON.parse(requests[0].opts.body), {
      id: 'propos-cal-cal-A-' + NOW, type: 'web_hook', address: 'https://propos.test/api/cleaning/calendar-webhook',
      token: 'fixture-webhook-secret', params: { ttl: '604800' },
    });
    assert.deepEqual(setsFor('calendar_watch_expiration:cal-A').map(cmd => cmd.slice(3)), [['ex', 1_814_400]]);
    assert.equal((await registerCalendarWatch({ method: 'GET', query: { calendar_id: 'cal-A' } }, {})).body.status, 'active');
    assert.ok(kvStore.has('token_health:calendar_watch:cal-A:last_renewed_at'), '수동 복구도 갱신으로 기록 — 안 하면 다음 날까지 지연 경고가 남는다');
    assert.equal(kvStore.has('token_health:calendar_watch:cal-A:failing_since'), false);
    assert.ok(kvStore.has('token_health:calendar_watch:cal-B:failing_since'), '다른 캘린더의 장애는 그대로(DEC-37)');
    assert.equal(kvStore.has('token_health:calendar_watch:cal-B:last_renewed_at'), false);
    assert.deepEqual(calendarQueries, [['cal-A']], '그 캘린더의 숙소만 묻는다');
    assert.equal(slackMessages.length, 1);
    assert.match(slackMessages[0], /^✅ \[PROPOS\] 파주201 Calendar Watch 갱신 복구됨/);
  });

  test('숙소 목록을 읽지 못해도 재등록은 되고 이름 없이 복구를 알린다', async (t) => {
    t.mock.method(db, 'query', async () => { throw new Error('db down'); });
    kvStore.set('token_health:calendar_watch:cal-A:failing_since', Date.now() - DAY_MS);
    withGoogle(t, () => ({ body: { id: 'channel-1', expiration: String(Date.now() + 7 * DAY_MS) } }));
    assert.equal((await registerCalendarWatch({ method: 'POST', body: { calendar_id: 'cal-A' } }, {})).code, 200);
    assert.match(slackMessages[0], /^✅ \[PROPOS\] Calendar Watch 갱신 복구됨/);
  });

  test('구글이 캘린더 재등록을 거절하면 502 — 만료 시각·갱신 기록·장애 상태를 건드리지 않는다', async (t) => {
    kvStore.set('token_health:calendar_watch:cal-A:failing_since', Date.now() - DAY_MS);
    const logs = [];
    t.mock.method(console, 'error', line => logs.push(String(line)));
    withGoogle(t, () => ({ status: 403, body: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'No access to cal-owner@example.com',
      errors: [{ reason: 'forbidden', message: 'No access to cal-owner@example.com' }] } } }));
    const r = await registerCalendarWatch({ method: 'POST', body: { calendar_id: 'cal-A' } }, recordingRes());
    // RF-62: 구글 응답 본문(detail)을 화면에 싣지 않는다 — 고정 문장 + 요청 번호, 정해진 칸만 서버 로그에
    assert.deepEqual(r, { code: 502, body: internalErrorBody('UPSTREAM_BAD_RESPONSE', '구글에서 등록하지 못했어요') });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /Google Calendar watch 403: PERMISSION_DENIED · forbidden/);
    assert.doesNotMatch(logs[0], /cal-owner|example\.com/, '구글 오류 문장(캘린더 주소)은 로그에도 싣지 않는다');
    assert.equal(kvStore.has('calendar_watch_expiration:cal-A'), false);
    assert.equal(kvStore.has('token_health:calendar_watch:cal-A:last_renewed_at'), false);
    assert.ok(kvStore.has('token_health:calendar_watch:cal-A:failing_since'));
    assert.deepEqual(slackMessages, []);
    assert.equal((await registerCalendarWatch({ method: 'POST', body: {} }, {})).code, 400, 'calendar_id 없으면 400');
  });

  test('구글이 Gmail 재등록을 거절하면 502 — 고정 문장 + 요청 번호, 갱신 기록 없음(RF-62)', async (t) => {
    useEnv(t, { GOOGLE_PUBSUB_TOPIC: 'projects/fixture/topics/gmail' });
    const logs = [];
    t.mock.method(console, 'error', line => logs.push(String(line)));
    withGoogle(t, () => ({ status: 400, body: { error: { code: 400, status: 'FAILED_PRECONDITION', message: 'topic projects/x denied' } } }));
    const r = await registerGmailWatch({ method: 'POST' }, recordingRes());
    assert.deepEqual(r, { code: 502, body: internalErrorBody('UPSTREAM_BAD_RESPONSE', '구글에서 등록하지 못했어요') });
    assert.match(logs.join('\n'), /Gmail watch 400: FAILED_PRECONDITION/);
    assert.equal(kvStore.has('token_health:gmail_watch:last_renewed_at'), false);
    assert.deepEqual(gmailStarts, []);
  });

  test('Gmail 재등록이 되면 갱신으로 기록하고 장애를 풀어 복구를 알린다', async (t) => {
    useEnv(t, { GOOGLE_PUBSUB_TOPIC: 'projects/fixture/topics/gmail' });
    kvStore.set('token_health:gmail_watch:failing_since', Date.now() - DAY_MS);
    const expiration = String(Date.now() + 7 * DAY_MS);
    const requests = withGoogle(t, () => ({ body: { historyId: '7', expiration } }));
    const r = await registerGmailWatch({ method: 'POST' }, {});
    assert.equal(r.code, 200);
    assert.equal(requests[0].url, 'https://gmail.googleapis.com/gmail/v1/users/me/watch');
    assert.equal(requests[0].opts.headers.Authorization, 'Bearer fixture-gmail-token');
    assert.deepEqual(JSON.parse(requests[0].opts.body), { topicName: 'projects/fixture/topics/gmail', labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE' });
    const status = await registerGmailWatch({ method: 'GET' }, {});
    assert.equal(status.body.status, 'active', '관리 화면이 다시 물으면 방금 남긴 만료 시각으로 답한다');
    assert.equal(Number(status.body.expiration), Number(expiration));
    assert.deepEqual(setsFor('gmail_watch_expiration').map(cmd => cmd.slice(3)), [['ex', 608_400]]);
    assert.deepEqual(gmailStarts, ['7'], '구독 응답의 번호를 읽기 시작점 후보로 넘긴다');
    assert.ok(kvStore.has('token_health:gmail_watch:last_renewed_at'));
    assert.equal(kvStore.has('token_health:gmail_watch:failing_since'), false);
    assert.match(slackMessages.join('\n'), /Gmail Watch 갱신 복구됨/);
  });
});

describe('아침 정기 작업 — Calendar Watch 자동 갱신, 캘린더마다 따로 (실제 핸들러, 의존은 기록용 가짜, DEC-37)', async () => {
  const { actualCronModule, cronResponse, installCronIO } = await import('../helpers/cronHandlerFixture.js');
  const TUESDAY_0800_KST = '2026-11-16T23:00:00.000Z';
  const DAY15_0800_KST = '2026-11-14T23:00:00.000Z'; // 15일에만 월간 작업이 돈다
  const PAJU = { id: 'cal-A', properties: ['파주201'] }, NONHYEON = { id: 'cal-B', properties: ['논현E', '논현F'] };
  beforeEach((t) => installFetchMock(t));

  /** due: true = 모든 캘린더, 배열 = 그 이름만, false = 없음 */
  async function morning(t, { now = TUESDAY_0800_KST, due = true, calendars = [PAJU, NONHYEON], reply = () => ({ body: { expiration: '1' } }), behavior = {} } = {}) {
    useGlobal(t, Date, 'now', () => Date.parse(now));
    useEnv(t, { PROPOS_BASE_URL: 'https://propos.test', GOOGLE_WEBHOOK_SECRET: 'fixture-webhook-secret' });
    const requests = withGoogle(t, reply);
    const { default: handler } = await actualCronModule();
    const fixture = installCronIO({ behavior: {
      isRenewalDue: async (_kv, name) => (Array.isArray(due) ? due.includes(name) : due && name.startsWith('calendar_watch:')),
      getGoogleToken: async () => 'fixture-token',
      'db.query': async (sql) => /google_calendar_id/.test(sql)
        ? { rows: calendars.map(c => ({ google_calendar_id: c.id, properties: c.properties })) } : { rows: [] },
      ...behavior,
    } });
    t.after(() => fixture.restore());
    const res = cronResponse();
    await handler({ method: 'GET', url: '/api/cron/morning', query: {}, headers: { authorization: 'Bearer fixture-cron-secret' } }, res);
    const named = name => fixture.calls.filter(c => c.name === name).map(c => c.args);
    assert.deepEqual(requests.others, [], '아침 작업이 구글 밖으로 예상 못 한 요청을 보냈다(단계가 오류를 삼켜 다른 단언으로는 안 보인다)');
    return { res, requests, named };
  }
  const watchFailures = named => named('reportTokenFailure').filter(a => String(a[1]).startsWith('calendar_watch'));

  test('캘린더 하나가 실패하면 성공한 캘린더만 갱신·만료 시각·복구를 적고, 실패한 캘린더는 그 숙소 이름으로 따로 알린다', async (t) => {
    const { res, requests, named } = await morning(t, {
      reply: (url) => url.includes('/cal-B/') ? { status: 500, body: {} } : { body: { expiration: '1800000000000' } },
    });
    assert.equal(res.code, 200);
    assert.deepEqual(requests.map(r => r.url.split('/calendars/')[1]), ['cal-A/events/watch', 'cal-B/events/watch']);
    assert.deepEqual(requests.map(({ opts }) => [opts.method, opts.headers.Authorization, JSON.parse(opts.body)]),
      ['cal-A', 'cal-B'].map(id => ['POST', 'Bearer fixture-token', {
        id: 'propos-cal-' + id + '-' + Date.parse(TUESDAY_0800_KST), type: 'web_hook',
        address: 'https://propos.test/api/cleaning/calendar-webhook', token: 'fixture-webhook-secret', params: { ttl: '604800' },
      }]));
    assert.deepEqual(named('saveCalendarWatchExpiration').map(a => a.slice(1)), [['cal-A', '1800000000000']]);
    assert.deepEqual(named('markRenewed').map(a => a[1]), ['calendar_watch:cal-A'], '실패한 캘린더는 갱신으로 적지 않는다 — 다음 날 다시 시도하고 끊긴 것으로 남는다');
    assert.deepEqual(named('reportTokenSuccess').map(a => a.slice(1, 3)),
      [['calendar_watch_list', 'Calendar Watch 캘린더 목록 읽기'], ['calendar_watch:cal-A', '파주201 Calendar Watch 갱신']]);
    const failures = watchFailures(named);
    assert.deepEqual(failures.map(a => [a[1], a[2], a[3]?.message, a[4]]),
      [['calendar_watch:cal-B', '논현E·논현F Calendar Watch 갱신', 'HTTP 500 알 수 없는 응답', { text: '[PROPOS] ⚠️ 논현E·논현F Calendar Watch 갱신 실패 — 아침마다 다시 시도해요', runbook: 'google-watch' }]]);
    assert.ok(named('postSlack').some(a => a[0] === '[PROPOS] 📅 Calendar Watch 자동 갱신 완료 (파주201)'));
    assert.ok(res.body.ran.includes('calendar-watch-renewed'));
  });

  test('모든 캘린더가 실패하면 갱신 기록·완료 알림 없이 캘린더마다 처음 한 번씩(공용 레이어)', async (t) => {
    const { res, named, requests } = await morning(t, { reply: () => ({ status: 500, body: {} }) });
    assert.deepEqual(named('markRenewed'), []);
    assert.deepEqual(named('reportTokenSuccess').map(a => a[1]), ['calendar_watch_list'], '목록을 읽은 것만 — 캘린더 복구는 없다');
    assert.deepEqual(named('saveCalendarWatchExpiration'), []);
    assert.deepEqual(named('postSlack').map(a => a[0]).filter(line => line.includes('Calendar Watch')), [], '아침마다 다시 보내지 않게 공용 레이어로 한 번만');
    assert.deepEqual(watchFailures(named).map(a => a[1]), ['calendar_watch:cal-A', 'calendar_watch:cal-B']);
    assert.ok(!res.body.ran.includes('calendar-watch-renewed'));
    assert.deepEqual(requests.map(({ opts }) => JSON.parse(opts.body).address),
      ['https://propos.test/api/cleaning/calendar-webhook', 'https://propos.test/api/cleaning/calendar-webhook']);
  });

  test('갱신 날짜도 캘린더마다 — 때가 된 캘린더만 다시 등록한다', async (t) => {
    const { requests, named } = await morning(t, { due: ['calendar_watch:cal-B'] });
    assert.deepEqual(requests.map(r => r.url.split('/calendars/')[1]), ['cal-B/events/watch']);
    assert.deepEqual(named('isRenewalDue').map(a => a[1]), ['gmail_watch', 'calendar_watch:cal-A', 'calendar_watch:cal-B']);
    assert.deepEqual(named('markRenewed').map(a => a[1]), ['calendar_watch:cal-B']);
    assert.ok(named('postSlack').some(a => a[0] === '[PROPOS] 📅 Calendar Watch 자동 갱신 완료 (논현E·논현F)'));
  });

  test('토큰이 안 나오면 구독 요청 없이 때가 된 캘린더마다 공용 레이어로만 알리고(따로 Slack 없음), 갱신으로 기록하지 않는다', async (t) => {
    const boom = new Error('token dead');
    const { res, requests, named } = await morning(t, { behavior: { getGoogleToken: async () => { throw boom; } } });
    assert.equal(res.code, 200);
    assert.equal(requests.length, 0);
    assert.deepEqual(watchFailures(named).map(a => a.slice(1)), [
      ['calendar_watch:cal-A', '파주201 Calendar Watch 갱신', boom, { text: '[PROPOS] ⚠️ 파주201 Calendar Watch 갱신 실패 — 구글 토큰을 받지 못했어요. 아침마다 다시 시도해요', runbook: 'google-token' }],
      ['calendar_watch:cal-B', '논현E·논현F Calendar Watch 갱신', boom, { text: '[PROPOS] ⚠️ 논현E·논현F Calendar Watch 갱신 실패 — 구글 토큰을 받지 못했어요. 아침마다 다시 시도해요', runbook: 'google-token' }],
    ], '사유는 토큰 알림이 싣는다 — 구독 알림은 짧게');
    assert.deepEqual(named('markRenewed'), []);
    assert.ok(!named('postSlack').some(a => /Calendar Watch/.test(a[0])), JSON.stringify(named('postSlack')));
  });

  test('캘린더 목록을 못 읽으면 하나로 묶어(구독 복구로 읽히지 않는 이름표) 처음 한 번 알리고, 캘린더별 갱신·지연 점검은 건너뛴다. 브리핑은 확인하지 못했다고 적는다', async (t) => {
    const { res, requests, named } = await morning(t, { behavior: { 'db.query': new Error('db down') } });
    assert.equal(res.code, 200);
    assert.equal(requests.length, 0);
    assert.deepEqual(watchFailures(named).map(a => [a[1], a[2], a[3]?.message, a[4]]),
      [['calendar_watch_list', 'Calendar Watch 캘린더 목록 읽기', 'db down', { text: '[PROPOS] ⚠️ Calendar Watch 갱신 실패 — 캘린더 목록을 읽지 못했어요. 아침마다 다시 시도해요', runbook: 'google-watch' }]]);
    assert.deepEqual(named('checkStaleness').map(a => a[1]), ['gmail_watch']);
  });

  test('브리핑이 캘린더 목록을 못 읽은 날은 끊긴 캘린더 줄이 조용히 사라지지 않고 "확인하지 못했어요" 한 줄', async (t) => {
    const { named } = await morning(t, { due: false, behavior: {
      'db.query': async (sql) => { if (/google_calendar_id/.test(sql)) throw new Error('db blip'); return { rows: [] }; },
      googleBriefingLines: async () => [], getGmailToken: async () => 'fixture',
    } });
    const briefing = named('postSlack').flat().find(text => text.includes('일일 브리핑')).split('\n');
    assert.ok(briefing.includes('🔌 Calendar Watch 상태를 확인하지 못했어요 — 캘린더 목록을 읽지 못함'), briefing.join('\n'));
    assert.deepEqual(named('googleBriefingLines')[0][2], { calendarWatches: [] });
  });

  test('구글 연결이 끊겨 있으면 아침 브리핑에 그 줄이 있다 — 두 토큰을 다시 확인할 길과 캘린더 목록(숙소 이름)을 넘긴다', async (t) => {
    const line = '🔌 구글 연결 실패 중 — fixture';
    const { named } = await morning(t, { due: false, behavior: { googleBriefingLines: async () => [line], getGmailToken: async () => 'fixture' } });
    const briefing = named('postSlack').flat().find(text => text.includes('일일 브리핑')).split('\n');
    assert.ok(briefing.includes(line));
    assert.match(briefing.at(-1), /^→ /);
    const [[, recheck, options]] = named('googleBriefingLines');
    assert.deepEqual(Object.keys(recheck).sort(), ['google_calendar', 'google_gmail']);
    assert.deepEqual(options, { calendarWatches: [
      { name: 'calendar_watch:cal-A', label: '파주201 Calendar Watch 갱신' },
      { name: 'calendar_watch:cal-B', label: '논현E·논현F Calendar Watch 갱신' },
    ] });
    await recheck.google_calendar(); await recheck.google_gmail();
    for (const name of ['getGoogleToken', 'getGmailToken']) {
      assert.deepEqual(named(name).map(a => a[1]), [{ fresh: true }], `${name}: 기억해 둔 토큰으로는 지금도 되는지 알 수 없다`);
    }
  });

  test('갱신할 때가 아니면 구독을 요청하지 않고, 캘린더마다 지연 점검만 한다', async (t) => {
    const { res, requests, named } = await morning(t, { due: false });
    assert.equal(requests.length, 0);
    assert.deepEqual(named('markRenewed'), []);
    assert.ok(!res.body.ran.includes('calendar-watch-renewed'));
    assert.deepEqual(named('checkStaleness').map(a => a.slice(1)), [
      ['gmail_watch', 'Gmail Watch', 5.5 * DAY_MS],
      ['calendar_watch:cal-A', '파주201 Calendar Watch', 5.5 * DAY_MS],
      ['calendar_watch:cal-B', '논현E·논현F Calendar Watch', 5.5 * DAY_MS],
    ]);
  });

  const STEPS = ['ical-sync', 'watcher-reservation', 'daily-plan', 'worker-health-check', 'monthly-cleaning', 'cleaning-followup'];

  test('15일 아침에는 앞 단계 여섯 개가 모두 돈다(아래 실패 시험의 기준)', async (t) => {
    const { res } = await morning(t, { now: DAY15_0800_KST, due: false });
    assert.deepEqual(res.body.ran.filter(step => STEPS.includes(step)), STEPS);
  });

  test('앞 단계 여섯 개가 모두 실패해도 아침 작업은 끝나고, 매일 Gmail Watch 지연 점검과 캘린더 목록 실패 알림은 돈다', async (t) => {
    const { res, named } = await morning(t, { now: DAY15_0800_KST, due: false, behavior: {
      'db.query': new Error('db down'), getStatsForPeriod: new Error('stats down'),
      syncAllPropertiesIcal: new Error('ical down'), pushCurrentReservationsToWatchers: new Error('pi down'),
    } });
    assert.equal(res.code, 200);
    assert.deepEqual(STEPS.filter(step => res.body.ran.includes(step)), [], '실패한 단계는 했다고 적지 않는다');
    assert.deepEqual(named('checkStaleness').map(a => a.slice(1)), [['gmail_watch', 'Gmail Watch', 5.5 * DAY_MS]]);
    assert.deepEqual(named('isRenewalDue').map(a => a.slice(1)), [['gmail_watch', 5.5 * DAY_MS]]);
    assert.deepEqual(watchFailures(named).map(a => a[1]), ['calendar_watch_list']);
  });

  // 정기 작업은 08:00(KST) 예정이지만 Vercel Hobby 는 그 한 시간 안 아무 때나 돈다(2026-12-09 갱신은 08:26). Watch 는 등록 7일 뒤 끝난다.
  // 기준이 6일이면 6일째 아침이 지난 갱신보다 이른 시각에 돌 때 갱신이 7일째로 밀리고, 7일째가 늦게 돌면 그 사이 구독이 끊긴다.
  test('갱신 기준은 아침 작업이 한 시간 안에서 흔들려도 6일째에 반드시 갱신하고(7일 만료 전), 5일째엔 하지 않는다', async (t) => {
    const { named } = await morning(t, { due: false });
    const thresholds = new Set(named('isRenewalDue').map(a => a[2]));
    assert.equal(thresholds.size, 1, 'Gmail·Calendar Watch 가 같은 기준');
    const [threshold] = thresholds;
    const HOUR = 3_600_000;
    // isRenewalDue 는 "지난 시간 > 기준"이면 갱신한다. 6일째 아침이 지난 갱신보다 거의 한 시간 이르게 돌아도 지난 시간은 6일 − 1시간 이상
    assert.ok(6 * DAY_MS - HOUR > threshold, `6일째 아침에 갱신하지 않는 날이 생긴다(기준 ${threshold / HOUR}시간)`);
    // 5일째 아침은 늦게 돌아도 5일 + 1시간 미만 — 하루 일찍 갱신하지 않는다
    assert.ok(5 * DAY_MS + HOUR <= threshold, `5일째에도 갱신한다(기준 ${threshold / HOUR}시간)`);
    assert.deepEqual(named('checkStaleness').map(a => a[3]).filter(ms => ms !== threshold), [], '지연 경고도 같은 기준');
  });

  // 기준을 6일에서 5일 반으로 바꿨을 때 청소 관리 › 숙소 탭 설명이 "6일 후"로 남았다(2026-12-15) — 운영자가 보는 설명도 같은 기준
  test('청소 관리 화면의 Watch 설명은 실제 갱신 기준과 같다', async (t) => {
    const { named } = await morning(t, { due: false });
    const [threshold] = new Set(named('isRenewalDue').map(a => a[2]));
    const days = threshold / DAY_MS;
    assert.ok(Number.isInteger(days * 2), `기준이 반나절 단위가 아니다(${days}일) — 화면 설명 문구를 다시 정한다`);
    const phrase = Number.isInteger(days) ? `${days}일` : `${Math.floor(days)}일 반`;
    const lines = read('src/components/v2/CleaningManager.jsx').split('\n').filter(line => line.includes('7일마다 만료되며'));
    assert.equal(lines.length, 2, 'Calendar·Gmail Watch 설명 두 줄');
    for (const line of lines) assert.ok(line.includes(`마지막 성공 ${phrase} 뒤 자동 갱신`), line.trim());
  });
});

function callsNamed(nodes, names) {
  const calls = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && names.includes(node.callee.name)) calls.push(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }
  visit(nodes);
  return calls;
}

describe('소스 계약 — 토큰 함수는 kv 를 넘겨받아 쓴다', () => {
  test('_calendar.js 는 @vercel/kv 를 직접 불러오지 않는다(kv 는 인자로 받는다 — 시험에서 가짜로 바꿀 수 있게)', () => {
    const ast = parse(read('server/cleaning/_calendar.js'), { sourceType: 'module' });
    assert.deepEqual(ast.program.body.filter(node => node.type === 'ImportDeclaration' && node.source.value === '@vercel/kv'), []);
  });

  for (const file of ['api/cleaning/[...slug].js', 'api/cron/[...slug].js']) {
    test(`${file} — getGoogleToken()/getGmailToken() 을 kv 없이 부르는 곳이 없다(장애가 기록되지 않는다)`, () => {
      const calls = callsNamed(parse(read(file), { sourceType: 'module' }), ['getGoogleToken', 'getGmailToken']);
      assert.ok(calls.length > 0, file);
      for (const call of calls) assert.equal(call.arguments[0]?.name, 'kv', file + ':' + call.loc.start.line);
    });
  }
  test('api/cleaning 은 토큰을 kv 와 함께 여러 곳(10곳 이상)에서 부른다', () => {
    const calls = callsNamed(parse(read('api/cleaning/[...slug].js'), { sourceType: 'module' }), ['getGoogleToken', 'getGmailToken']);
    assert.ok(calls.length >= 10);
    assert.ok(calls.every(call => call.arguments.length === 1 && call.arguments[0].type === 'Identifier' && call.arguments[0].name === 'kv'));
  });
});

describe('Slack 보내기는 _slack.js 한 곳', () => {
  test('_dispatch.js 의 postSlack 은 _slack.js 의 것과 같은 함수다(따로 구현하지 않는다)', async () => {
    const dispatch = await import('../../server/cleaning/_dispatch.js');
    const slack = await import('../../server/cleaning/_slack.js');
    assert.equal(dispatch.postSlack, slack.postSlack);
  });

  test('_notify.js 는 자기 Slack 보내기 없이 _slack.js 의 postSlack 을 쓴다', () => {
    const src = read('server/cleaning/_notify.js');
    assert.match(src, /import\s*\{\s*postSlack\s*\}\s*from\s*["']\.\/_slack\.js["']/);
    assert.doesNotMatch(src, /postSlackInternal/);
    assert.doesNotMatch(src, /const SLACK_WEBHOOK = process\.env\.PROPOS_SLACK_WEBHOOK/);
    const calls = callsNamed(parse(src, { sourceType: 'module' }), ['postSlack']);
    assert.equal(calls.length, 2);
  });
});
