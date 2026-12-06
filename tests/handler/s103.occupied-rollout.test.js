import { TEST_DATA_DIR } from '../helpers/isolateDataDir.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_WS_URL = 'ws://ha.test/api/websocket';
process.env.PROPOS_HA_TOKEN = 'fixture-token';
process.env.PROPOS_PI_SECRET = 'fixture-secret';
process.env.PROPOS_EVENT_API_URL = 'https://events.fixture.invalid/api/events/write';

test('occupied Pi restart preserves the stay without preparation, device commands or notifications', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-03T05:00:00.000Z'));
  const previousFetch = global.fetch, previousWs = global.WebSocket;
  const calls = [];
  class FixtureWebSocket {
    static OPEN = 1;
    constructor() { this.readyState = 1; }
    addEventListener() {}
    close() { this.readyState = 3; }
  }
  global.WebSocket = FixtureWebSocket;
  const ids = ['sensor.fixture_temperature', 'sensor.fixture_humidity', 'binary_sensor.fixture_motion', 'binary_sensor.fixture_door', 'climate.fixture'];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET' });
    if (url.includes('/api/template')) return { ok: true, text: async () => JSON.stringify(ids) };
    const entity = String(url).split('/api/states/')[1];
    const data = entity === ids[0] ? { state: '24', attributes: { device_class: 'temperature', unit_of_measurement: '°C' } }
      : entity === ids[1] ? { state: '48', attributes: { device_class: 'humidity', unit_of_measurement: '%' } }
        : entity === ids[2] ? { state: 'on', attributes: { device_class: 'motion' } }
          : entity === ids[3] ? { state: 'off', attributes: { device_class: 'door' } }
            : { state: 'cool', attributes: { temperature: 24, hvac_modes: ['off', 'cool', 'heat'], temperature_unit: '°C' } };
    return { ok: true, json: async () => ({ ...data, last_updated: new Date().toISOString() }) };
  };
  try {
    for (const [index, arrivalOffset] of [-60, 20].entries()) {
      const now = Date.now();
      writeFileSync(join(TEST_DATA_DIR, 'monitoring-state.json'), JSON.stringify({ roomState: { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' }, updatedAt: now }));
      const reservation = {
        uid: `fixture-booking-${index}`,
        checkIn: new Date(now + arrivalOffset * 60_000).toISOString(),
        checkOut: new Date(now + 48 * 60 * 60_000).toISOString(),
      };
      const configFile = join(TEST_DATA_DIR, 'monitoring-config.json');
      writeFileSync(configFile, JSON.stringify({
        areaName: 'fixture-occupied-property', dataOrigin: 'REAL', reservation, devices: { AC_MAIN: 'climate.fixture' },
      }));
      const watcher = await import(`../../server/occupancyWatcher.js?occupied-rollout=${index}`);
      try {
        watcher.startWatcher();
        for (let attempt = 0; attempt < 30 && !watcher.getMonitoringState().wsConnected; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
        const state = watcher.getMonitoringState();
        assert.equal(state.wsConnected, true);
        assert.deepEqual(state.config, { areaName: 'fixture-occupied-property' });
        assert.deepEqual(state.roomState, { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' });
        assert.equal(state.preparation.run, null);
        assert.equal(state.eventLog.length, 0);
        assert.equal(state.softEventLog.length, 0);
        watcher.setMonitoringConfig({});
        const persisted = JSON.parse(readFileSync(configFile, 'utf8'));
        assert.deepEqual(persisted.reservation, reservation);
        assert.deepEqual(persisted.devices, { AC_MAIN: 'climate.fixture' });
        await watcher.shutdownPreparation();
      } finally { watcher.stopWatcher(); }
    }
    assert.ok(calls.some(call => call.url.includes('/api/states/')), 'actual startup must have read the fake sensors');
    // 기기 대장 읽기(GET device-registry)는 허용한다 — 사전 점검 직전에 서버의 할 일 목록을 다시 읽는다(기기 유지보수 4단계). 제어·보내기는 0건이어야 한다.
    const registryRead = call => call.method === 'GET' && call.url.startsWith('https://events.fixture.invalid/api/events/device-registry?');
    assert.deepEqual(
      calls.filter(call => call.url.includes('/api/services/') || (call.url.includes('/api/events/') && !registryRead(call))),
      [],
      'startup and shutdown must not control occupied equipment or publish events',
    );
  } finally { global.fetch = previousFetch; global.WebSocket = previousWs; }
});
