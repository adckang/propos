import { TEST_DATA_DIR } from '../helpers/isolateDataDir.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { useGlobal } from '../helpers/sandbox.js';
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_WS_URL = 'ws://ha.test/api/websocket';
process.env.PROPOS_HA_TOKEN = 'fixture-token';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let sequence = 0;
async function fixture({ blocked = false } = {}) {
  const originalFetch = global.fetch, originalWs = global.WebSocket;
  const sockets = [], socketWaiters = new Map(), requests = [];
  const restStarted = Promise.withResolvers();
  const gate = Promise.withResolvers();
  if (!blocked) gate.resolve();
  class FakeSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.handlers = {};
      sockets.push(this);
      socketWaiters.get(sockets.length - 1)?.resolve(this);
    }
    addEventListener(name, fn) { (this.handlers[name] ??= []).push(fn); }
    close() { this.readyState = 3; }
    send() {}
    lateClose() { this.close(); for (const fn of this.handlers.close ?? []) fn({ code: 1000 }); }
  }
  global.WebSocket = FakeSocket;
  const fetchFixture = async url => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path === '/api/template') {
      restStarted.resolve();
      await gate.promise;
      return { ok: true, text: async () => '["binary_sensor.fixture_door"]' };
    }
    if (path.startsWith('/api/history/')) return { ok: true, json: async () => [[]] };
    assert.equal(path, '/api/states/binary_sensor.fixture_door');
    return { ok: true, json: async () => ({ state: 'off', attributes: { device_class: 'door' } }) };
  };
  global.fetch = fetchFixture;
  writeFileSync(join(TEST_DATA_DIR, 'monitoring-config.json'), JSON.stringify({ areaName: 'fixture-property', reservation: null }));
  writeFileSync(join(TEST_DATA_DIR, 'monitoring-state.json'), JSON.stringify({ roomState: { mainStatus: 'OCCUPIED', subStatus: 'GOOD_CONDITION' } }));
  const watcher = await import(`../../server/occupancyWatcher.js?shutdown-regression=${++sequence}`);
  function socketAt(index) {
    if (sockets[index]) return Promise.resolve(sockets[index]);
    const waiting = Promise.withResolvers();
    socketWaiters.set(index, waiting);
    return waiting.promise;
  }
  return { watcher, sockets, socketAt, requests, fetchFixture, restStarted: restStarted.promise, release: gate.resolve,
    cleanup: () => { watcher.stopWatcher(); global.fetch = originalFetch; global.WebSocket = originalWs; } };
}

test('actual watcher cannot reconnect when the close event arrives after stop', { timeout: 5000 }, async () => {
  const f = await fixture();
  try {
    f.watcher.startWatcher();
    const socket = await f.socketAt(0);
    assert.equal(socket.url, 'ws://ha.test/api/websocket');
    assert.equal(f.watcher.getMonitoringState().wsConnected, true);
    const requestCount = f.requests.length;
    f.watcher.stopWatcher();
    assert.equal(socket.readyState, 3);
    socket.lateClose();
    await wait(1150);
    assert.equal(f.sockets.length, 1, 'late close must not schedule a new connection');
    assert.equal(f.requests.length, requestCount, 'a stopped watcher does not refresh HA');
  } finally { f.cleanup(); }
});

test('a closed previous socket cannot clear the replacement socket after restart', { timeout: 5000 }, async () => {
  const f = await fixture();
  try {
    f.watcher.startWatcher();
    const previous = await f.socketAt(0);
    f.watcher.stopWatcher(); f.watcher.startWatcher();
    const replacement = await f.socketAt(1);
    assert.equal(f.sockets.length, 2);
    previous.lateClose();
    assert.equal(f.watcher.getMonitoringState().wsConnected, true);
    assert.equal(replacement.readyState, 1);
  } finally { f.cleanup(); }
});

test('stopping during initial REST loading prevents a late WebSocket connection', { timeout: 5000 }, async t => {
  const f = await fixture({ blocked: true });
  try {
    const before = f.watcher.getMonitoringState().lastEventAt;
    useGlobal(t, Date, 'now', () => before + 1000);
    f.watcher.startWatcher();
    await f.restStarted;
    f.watcher.stopWatcher();
    f.release();
    await setImmediate();
    assert.equal(f.sockets.length, 0);
    assert.equal(f.watcher.getMonitoringState().lastEventAt, before, 'stale REST must not enter the monitor cycle');
  } finally { f.release(); f.cleanup(); }
});

test('an old reconnect already loading REST cannot connect after a stop and fresh start', { timeout: 5000 }, async () => {
  const f = await fixture();
  const reconnectStarted = Promise.withResolvers();
  const gate = Promise.withResolvers();
  try {
    f.watcher.startWatcher();
    const previous = await f.socketAt(0);
    global.fetch = async url => {
      assert.equal(new URL(url).pathname, '/api/template');
      reconnectStarted.resolve();
      await gate.promise;
      return f.fetchFixture(url);
    };
    previous.lateClose();
    await reconnectStarted.promise;
    global.fetch = f.fetchFixture;
    f.watcher.stopWatcher();
    f.watcher.startWatcher();
    await f.socketAt(1);
    gate.resolve();
    await setImmediate();
    assert.equal(f.sockets.length, 2, 'only the fresh start may create the replacement');
    assert.equal(f.watcher.getMonitoringState().wsConnected, true);
    assert.deepEqual(f.requests.filter(path => path.startsWith('/api/history/')), [], 'stale reconnect must not replay HA history');
  } finally { gate.resolve(); f.cleanup(); }
});
