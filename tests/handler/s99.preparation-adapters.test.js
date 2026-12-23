import { test, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useEnv, useGlobal } from '../helpers/sandbox.js';
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_TOKEN = 'test-token';
const { getPreparationWeather, checkOperatorChannel, alertPreparationFailure } = await import('../../server/preparationAdapters.js');
const { fetchWeather } = await import('../../server/weatherService.js');
const originalFetch = global.fetch;
const previousWebhook = process.env.PROPOS_SLACK_WEBHOOK;
delete process.env.PROPOS_SLACK_WEBHOOK;
afterEach(() => { global.fetch = originalFetch; delete process.env.PROPOS_SLACK_WEBHOOK; });
after(() => { if (previousWebhook !== undefined) process.env.PROPOS_SLACK_WEBHOOK = previousWebhook; });
const response = data => ({ ok: true, json: async () => data, text: async () => JSON.stringify(data) });

test('HA weather preserves 0°C and the source observation time', async () => {
  const observedAt = new Date(Date.now() - 20 * 60_000).toISOString();
  global.fetch = async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    assert.match(url, /states\/weather\.fixture$/);
    return response({ state: 'cloudy', attributes: { temperature: 0, temperature_unit: '°C', humidity: 80 }, last_reported: observedAt });
  };
  const weather = await getPreparationWeather({ optimization: { weatherEntity: 'weather.fixture' } });
  assert.deepEqual(weather, { temp: 0, humidity: 80, source: 'ha:weather.fixture', observedAt });
});

test('operator notification service must actually exist in HA before automatic control', async () => {
  const calls = [];
  global.fetch = async url => {
    calls.push(url);
    return response([
      { domain: 'notify', services: { mobile_app_operator: {} } },
      { domain: 'fixture_domain', services: { nonexistent: {} } },
    ]);
  };
  assert.equal(await checkOperatorChannel(null), false);
  assert.deepEqual(calls, []);
  assert.equal(await checkOperatorChannel('notify.mobile_app_operator'), true);
  assert.equal(await checkOperatorChannel('notify.nonexistent'), false);
  assert.deepEqual(calls, ['http://ha.test/api/services', 'http://ha.test/api/services']);
});

test('persistent notices alone cannot be mistaken for real-time operator delivery', async () => {
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, method: options.method, body: JSON.parse(options.body) });
    return url.includes('/notify/') ? { ok: false, status: 500, text: async () => 'fixture error' } : response({});
  };
  await assert.rejects(alertPreparationFailure({ runId: 'fixture', propertyId: 'fixture-property', reason: 'sensor_lost',
    stopUnconfirmed: true, operatorNotifyService: 'notify.mobile_app_operator' }), {
    message: 'Operator notification delivery was not acknowledged',
  });
  const [history, mobile] = calls;
  assert.equal(calls.length, 2);
  assert.equal(history.url, 'http://ha.test/api/services/persistent_notification/create');
  assert.equal(history.method, 'POST');
  assert.equal(history.body.notification_id, 'propos_preparation_fixture');
  assert.match(history.body.message, /장치 꺼짐을 확인하지 못했으니 즉시 확인해 주세요\. 원인: sensor_lost$/);
  assert.deepEqual(mobile, {
    url: 'http://ha.test/api/services/notify/mobile_app_operator', method: 'POST',
    body: { title: 'PROPOS fixture-property 입실 준비 안전 중단', message: history.body.message },
  });
});

test('operator delivery still proceeds if creating a persistent HA notice fails', async () => {
  const calls = [];
  global.fetch = async url => { calls.push(url); return url.includes('/persistent_notification/') ? { ok: false, status: 500, text: async () => 'fixture error' } : response({}); };
  await alertPreparationFailure({ runId: 'fixture', reason: 'sensor_lost', stopUnconfirmed: false, operatorNotifyService: 'notify.mobile_app_operator' });
  assert.ok(calls.some(url => url.endsWith('/notify/mobile_app_operator')));
});

test('exact property coordinates avoid ambiguous district-name geocoding', async () => {
  const calls = [], time = new Date().toISOString();
  global.fetch = async url => { calls.push(url); return response({ current: { temperature_2m: 12, relative_humidity_2m: 65, time } }); };
  const result = await fetchWeather('ambiguous-fixture', null, { location: { name: 'fixture', latitude: 37.7, longitude: 126.7 } });
  assert.equal(result.data.temp, 12);
  assert.equal(result.data.humidity, 65);
  assert.equal(result.data.observedAt, time);
  assert.equal(result.data.source, 'open-meteo');
  assert.equal(calls.length, 1);
  const forecast = new URL(calls[0]);
  assert.equal(forecast.origin + forecast.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(forecast.searchParams.get('latitude'), '37.7');
  assert.equal(forecast.searchParams.get('longitude'), '126.7');
});

test('invalid property coordinates are rejected before any external request', async () => {
  const calls = [];
  global.fetch = async url => { calls.push(url); return response({}); };
  for (const location of [{ latitude: 999, longitude: 126 }, { latitude: 37, longitude: -181 }, { latitude: null, longitude: 126 }]) {
    assert.deepEqual(await fetchWeather('fixture', null, { location }), { error: '잘못된 숙소 좌표', status: 400 });
  }
  assert.deepEqual(calls, []);
});

test('stale regional weather cannot be restamped as a fresh observation', async t => {
  const now = Date.parse('2026-11-05T04:00:00.000Z');
  const calls = [];
  useEnv(t, { PROPOS_KMA_API_KEY: undefined });
  useGlobal(t, Date, 'now', () => now);
  global.fetch = async url => {
    const latitude = new URL(url).searchParams.get('latitude');
    calls.push(latitude);
    const time = latitude === '37.71' ? '2026-11-05T02:30:00.001Z' : '2026-11-05T02:29:59.999Z';
    return response({ current: { temperature_2m: 12, relative_humidity_2m: 65, time } });
  };
  const fresh = await getPreparationWeather({ optimization: { location: { name: 'fresh-fixture', latitude: 37.71, longitude: 126.71 } } });
  const stale = await getPreparationWeather({ optimization: { location: { name: 'stale-fixture', latitude: 37.72, longitude: 126.71 } } });
  assert.equal(fresh.temp, 12);
  assert.equal(fresh.observedAt, '2026-11-05T02:30:00.001Z');
  assert.equal(stale, null);
  assert.deepEqual(calls, ['37.71', '37.72']);
});

test('an existing independent Slack channel can notify the operator when HA is unreachable', async () => {
  process.env.PROPOS_SLACK_WEBHOOK = 'https://hooks.slack.fixture/test';
  const sent = [];
  global.fetch = async (url, options) => {
    if (!url.startsWith('https://hooks.slack.fixture/')) throw new Error('fixture HA outage');
    sent.push({ url, method: options.method, body: JSON.parse(options.body), timeout: options.signal instanceof AbortSignal });
    return response({});
  };
  assert.equal(await checkOperatorChannel(null), true);
  await alertPreparationFailure({ runId: 'fixture', propertyId: 'fixture-property', reason: 'critical_device_read_failed', stopUnconfirmed: true });
  assert.deepEqual(sent, [{
    url: 'https://hooks.slack.fixture/test', method: 'POST',
    body: { text: '[fixture-property] 입실 준비 자동제어를 안전 중단했습니다. 장치 꺼짐을 확인하지 못했으니 즉시 확인해 주세요. 원인: critical_device_read_failed' },
    timeout: true, // 제한 시간 없이 보내면 Slack 이 답하지 않을 때 실패 알림 처리가 끝나지 않는다
  }]);
});
