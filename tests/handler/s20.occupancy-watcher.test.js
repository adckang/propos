/**
 * S20 단위 테스트 — OccupancyWatcher (WebSocket 방식)
 * 검증 대상: Pi 워처의 HA WebSocket 처리 6가지
 * (워처 파일 이름을 이 주석에 쓰지 않는다 — s50이 격리 도우미 import보다 먼저 나오는 그 이름을 격리 누락으로 본다)
 * (7월 전환 설계서 docs/ha-websocket-migration.md 는 2026-12-10 지웠다 — git log -- docs/ha-websocket-migration.md)
 *
 * TC-OW-001: WebSocket 정상 연결 + 이벤트 수신
 * TC-OW-002: 끊김 감지 + 재연결 + 히스토리 재처리
 * TC-OW-003: debounce — 마지막 이벤트 500ms 후 정확히 1회만 처리
 * TC-OW-004: OccupancyMonitor 직렬 처리 사이클 안정성
 * TC-OW-005: 캘린더 이벤트 — 입실 준비 시작 시간(preparationLeadMs) 안이면 발동
 * TC-OW-006: 과거 checkIn → 캘린더 이벤트 무시
 */

import '../helpers/isolateDataDir.js'; // 감시 프로그램이 실제 data/ 를 덮어쓰지 않도록 (반드시 첫 import)
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OccupancyMonitor } from '../../src/application/occupancyMonitor.js';

// ── MockWebSocket — addEventListener 방식 ─────────────────────────────────────
class MockWebSocket {
  constructor(url) {
    this.url       = url;
    this.readyState = MockWebSocket.CONNECTING;
    this._handlers = {};
    this.sent      = [];
    MockWebSocket.instances.push(this);
  }

  static get CONNECTING() { return 0; }
  static get OPEN()       { return 1; }
  static get CLOSING()    { return 2; }
  static get CLOSED()     { return 3; }

  addEventListener(type, fn) {
    (this._handlers[type] ??= []).push(fn);
  }
  send(data)  { this.sent.push(JSON.parse(data)); }
  close()     { this.readyState = MockWebSocket.CLOSED; this._emit('close', { code: 1000 }); }
  _emit(type, data) { (this._handlers[type] ?? []).forEach(h => h(data)); }

  // 테스트 헬퍼
  triggerOpen()          { this.readyState = MockWebSocket.OPEN; this._emit('open', {}); }
  triggerMessage(obj)    { this._emit('message', { data: JSON.stringify(obj) }); }
  triggerClose(code=1006){ this.readyState = MockWebSocket.CLOSED; this._emit('close', { code }); }

  // HA 인증 흐름 한 번에
  triggerAuthOk() {
    this.triggerOpen();
    this.triggerMessage({ type: 'auth_required' });
    this.triggerMessage({ type: 'auth_ok', ha_version: '2025.1.0' });
  }
}
MockWebSocket.instances = [];

// ── 모듈 로드 전 글로벌 설정 ─────────────────────────────────────────────────
global.WebSocket           = MockWebSocket;
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_WS_URL   = 'ws://ha.test/api/websocket';
process.env.PROPOS_HA_TOKEN    = 'test-token';

const localConfig = fileURLToPath(new URL('../../src/config/propos.config.json', import.meta.url));
const existsSync = fs.existsSync;
fs.existsSync = path => path === localConfig ? false : existsSync(path);
const {
  startWatcher, stopWatcher,
  getMonitoringState, setMonitoringConfig, setRoomState,
} = await import('../../server/occupancyWatcher.js').finally(() => { fs.existsSync = existsSync; });

// ── fetch 모크 헬퍼 ───────────────────────────────────────────────────────────
function mockFetch({ template = '[]', states = {}, history = {}, services = [] } = {}) {
  const callLog = [];
  global.fetch = async (url, opts) => {
    callLog.push(url);
    if (url.endsWith('/api/services')) return { ok: true, json: async () => services };
    if (url.includes('/api/template')) {
      return { ok: true, async text() { return template; }, async json() { return {}; } };
    }
    if (url.includes('/api/history/')) {
      const entityId = decodeURIComponent(new URL(url).searchParams.get('filter_entity_id') ?? '');
      const data     = history[entityId] ?? [];
      return { ok: true, async json() { return [data]; }, async text() { return '[]'; } };
    }
    const match = url.match(/\/api\/states\/(.+)$/);
    if (match) {
      const state = states[decodeURIComponent(match[1])] ?? null;
      return { ok: true, async json() { return state; }, async text() { return JSON.stringify(state); } };
    }
    return { ok: true, async json() { return {}; }, async text() { return '{}'; } };
  };
  return callLog;
}

// ── 상태 초기화 헬퍼 ─────────────────────────────────────────────────────────
function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

function mockPreparation() {
  const reported = new Date().toISOString();
  mockFetch({ template: '["sensor.test_temperature","sensor.test_humidity","climate.test"]', services: [{ domain: 'notify', services: { mobile_app_operator: {} } }], states: {
    'sensor.test_temperature': { state: '29', last_reported: reported, attributes: { unit_of_measurement: '°C' } },
    'sensor.test_humidity': { state: '48', last_reported: reported, attributes: { unit_of_measurement: '%' } },
    'climate.test': { state: 'off', attributes: { hvac_modes: ['off', 'cool', 'heat'], temperature_unit: '°C' } },
  } });
  return { rooms: [{ id: 'living', temperatureEntity: 'sensor.test_temperature', humidityEntity: 'sensor.test_humidity', climateEntity: 'climate.test' }], operatorNotifyService: 'notify.mobile_app_operator' };
}

function resetWatcher() {
  stopWatcher();
  MockWebSocket.instances = [];
  setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
  // areaName null → initEntityMap 즉시 반환, checkCalendarEvents도 no-op
  setMonitoringConfig({ areaName: null, reservation: null });
}

beforeEach(() => {
  resetWatcher();
  mockFetch();
});
// 시험이 끝나면 원래 fetch(운영 주소 차단 장치)로 되돌린다 — 예전엔 undefined 로 바꿔 첫 시험 뒤로 차단 장치가 사라졌다(TCR-04)
const ORIGINAL_FETCH = globalThis.fetch;
afterEach(() => {
  stopWatcher();
  global.fetch = ORIGINAL_FETCH;
});

// ── TC-OW-001: WebSocket 정상 연결 + 이벤트 수신 ─────────────────────────────
describe('TC-OW-001: WebSocket 정상 연결 + 이벤트 수신', () => {

  test('auth_ok 후 wsConnected = true', async () => {
    mockFetch({ template: '[]' });
    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(80); // initEntityMap 완료 + connectWebSocket 호출 대기

    const ws = MockWebSocket.instances.at(-1);
    assert.ok(ws, 'WebSocket 인스턴스가 생성되어야 한다');
    ws.triggerAuthOk();

    assert.ok(getMonitoringState().wsConnected, 'auth_ok 후 wsConnected = true');
    assert.equal(ws.sent.filter(message => message.type === 'auth' && message.access_token === 'test-token').length, 1);
    assert.equal(ws.sent.filter(message => message.type === 'subscribe_events' && message.event_type === 'state_changed').length, 1);
  });

  test('상태에 Pi 가 켜진 시각·워처가 시작한 시각 — 서버가 멈춤 뒤 왜 멈췄는지 가른다(기기 13절 11번)', () => {
    const before = Date.now();
    const state = getMonitoringState();
    const booted = Date.parse(state.hostBootedAt);
    const started = Date.parse(state.watcherStartedAt);
    assert.ok(Number.isFinite(booted) && booted <= before + 1_000, `Pi 켜진 시각: ${state.hostBootedAt}`);
    assert.ok(Number.isFinite(started) && started <= before && started >= booted - 1_000, `워처 시작 시각: ${state.watcherStartedAt}`);
    assert.equal(getMonitoringState().watcherStartedAt, state.watcherStartedAt, '워처 시작 시각은 프로그램이 켜질 때 한 번 정한다');
  });

  test('state_changed 이벤트 수신 후 debounce 완료 → lastEventAt 업데이트', async t => {
    mockFetch({
      template: '["binary_sensor.motion_test"]',
      states: {
        'binary_sensor.motion_test': {
          state: 'off',
          attributes: { device_class: 'motion', friendly_name: '모션' },
        },
      },
    });
    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(100);

    const ws = MockWebSocket.instances.at(-1);
    ws.triggerAuthOk();

    const processed = t.mock.method(OccupancyMonitor.prototype, 'process');
    const beforeAt = getMonitoringState().lastEventAt;

    ws.triggerMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'binary_sensor.motion_test',
          new_state: { state: 'on', attributes: { device_class: 'motion', friendly_name: '모션' } },
          old_state: { state: 'off', attributes: {} },
        },
      },
    });

    await wait(600); // debounce 500ms + 여유

    assert.ok(
      getMonitoringState().lastEventAt > beforeAt,
      'state_changed 후 lastEventAt이 갱신되어야 한다',
    );
    assert.deepEqual(processed.mock.calls.map(call => call.arguments[0].snap.motionDetected), [true]);
  });

  test('도어 관측값은 감시 영역의 WebSocket 상태를 판정에 사용한 뒤에만 기록한다', async t => {
    const door = 'binary_sensor.door_test';
    const motion = 'binary_sensor.motion_test';
    const initial = { state: 'on', last_changed: '2026-12-03T01:00:00Z', attributes: { device_class: 'door' } };
    mockFetch({ template: JSON.stringify([door, motion]), states: { [door]: initial } });
    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(100);
    const ws = MockWebSocket.instances.at(-1);
    ws.triggerAuthOk();
    const processed = t.mock.method(OccupancyMonitor.prototype, 'process');
    const observe = () => getMonitoringState(door).doorObservation;
    const receive = (entity_id, new_state) => ws.triggerMessage({ type: 'event', event: {
      event_type: 'state_changed', data: { entity_id, new_state },
    } });

    assert.deepEqual(observe(), { ready: true, lastProcessed: null });
    assert.equal(Object.hasOwn(getMonitoringState(), 'doorObservation'), false);
    const before = getMonitoringState().lastEventAt;
    receive(motion, { state: 'on', attributes: { device_class: 'motion' } });
    receive('binary_sensor.other_door', initial);
    await wait(600);
    assert.ok(getMonitoringState().lastEventAt > before);
    assert.deepEqual(processed.mock.calls.map(call => call.arguments[0].snap.doorOpen), [true]);
    assert.equal(observe().lastProcessed, null);

    const lastChanged = '2026-12-03T01:01:00Z';
    receive(door, { ...initial, state: 'off', last_changed: lastChanged });
    assert.equal(observe().lastProcessed, null, 'debounce 전에 완료로 표시하지 않는다');
    await wait(600);
    assert.deepEqual(processed.mock.calls.map(call => call.arguments[0].snap.doorOpen), [true, false]);
    assert.deepEqual(observe(), { ready: true, lastProcessed: { entityId: door, state: 'off', lastChanged, doorOpen: false } });
    setMonitoringConfig({ areaName: '다른룸' });
    assert.deepEqual(observe(), { ready: false, lastProcessed: null });
  });

  test('이 숙소 엔티티가 아닌 state_changed는 무시', async () => {
    mockFetch({ template: '["binary_sensor.motion_test"]' });
    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(80);

    const ws = MockWebSocket.instances.at(-1);
    ws.triggerAuthOk();

    const beforeAt = getMonitoringState().lastEventAt;

    ws.triggerMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'binary_sensor.other_room_motion', // 다른 숙소 엔티티
          new_state: { state: 'on', attributes: { device_class: 'motion' } },
          old_state: { state: 'off', attributes: {} },
        },
      },
    });

    await wait(600);

    // 다른 방 엔티티라 debounce → processNow가 안 불려야 하는데...
    // 실제로는 processNow가 안 불리므로 lastEventAt은 변하지 않아야 한다
    assert.equal(
      getMonitoringState().lastEventAt, beforeAt,
      '관련 없는 엔티티 이벤트는 lastEventAt을 바꾸지 않아야 한다',
    );
  });
});

// ── TC-OW-002: 끊김 + 재연결 + 히스토리 재처리 ───────────────────────────────
describe('TC-OW-002: 끊김 + 재연결 + 히스토리 재처리', () => {

  test('WebSocket 끊김 → 새 WebSocket 인스턴스 생성 (재연결)', async () => {
    const callLog = mockFetch({
      template: '["binary_sensor.door_test"]',
      states: {
        'binary_sensor.door_test': {
          state: 'off',
          attributes: { device_class: 'door', friendly_name: '현관문' },
        },
      },
      history: {
        'binary_sensor.door_test': [
          {
            entity_id: 'binary_sensor.door_test',
            state: 'on',
            last_changed: new Date(Date.now() - 30_000).toISOString(),
            attributes: { device_class: 'door', friendly_name: '현관문' },
          },
        ],
      },
    });

    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(100);

    const firstWs = MockWebSocket.instances.at(-1);
    firstWs.triggerAuthOk();
    await wait(50);

    const instancesBefore = MockWebSocket.instances.length;

    // 연결 끊김 시뮬레이션 (비정상 종료)
    firstWs.triggerClose(1006);
    assert.equal(getMonitoringState().wsConnected, false);

    // 재연결 기본 딜레이 1초 + async 완료 여유
    await wait(1500);

    assert.equal(MockWebSocket.instances.length, instancesBefore + 1);
    assert.equal(MockWebSocket.instances.at(-1).url, firstWs.url);

    // 히스토리 API 호출 확인
    const historyCalls = callLog.filter(u => u.includes('/api/history/')).map(url => new URL(url));
    assert.deepEqual(historyCalls.map(url => url.searchParams.get('filter_entity_id')), ['binary_sensor.door_test']);
    assert.ok(historyCalls[0].pathname.startsWith('/api/history/period/'));
  });

  test('재연결 성공 후 auth_ok → wsConnected = true', async () => {
    mockFetch({ template: '[]' });
    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(100);

    const firstWs = MockWebSocket.instances.at(-1);
    firstWs.triggerAuthOk();
    firstWs.triggerClose(1006);

    await wait(1500);

    const secondWs = MockWebSocket.instances.at(-1);
    assert.ok(secondWs !== firstWs, '새 WebSocket이어야 한다');
    secondWs.triggerAuthOk();

    assert.ok(getMonitoringState().wsConnected, '재연결 후 wsConnected = true');
    assert.deepEqual(secondWs.sent.map(({ id, ...message }) => message), [
      { type: 'auth', access_token: 'test-token' },
      { type: 'subscribe_events', event_type: 'state_changed' },
    ]);
  });
});

// ── TC-OW-003: debounce — 여러 이벤트 → 1회만 처리 ─────────────────────────
describe('TC-OW-003: debounce — 마지막 이벤트 500ms 후 정확히 1회만 처리', () => {

  test('5개 이벤트 연속 전송 → debounce 진행 중엔 처리 안 됨, 완료 후 정확히 1회', async t => {
    mockFetch({
      template: '["binary_sensor.motion_test"]',
      states: {
        'binary_sensor.motion_test': {
          state: 'off',
          attributes: { device_class: 'motion', friendly_name: '모션' },
        },
      },
    });
    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(100); // startWatcher 초기 processNow 완료 대기

    const ws = MockWebSocket.instances.at(-1);
    ws.triggerAuthOk();
    const processed = t.mock.method(OccupancyMonitor.prototype, 'process');

    const stateChange = (stateVal) => ws.triggerMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'binary_sensor.motion_test',
          new_state: { state: stateVal, attributes: { device_class: 'motion', friendly_name: '모션' } },
          old_state: { state: stateVal === 'on' ? 'off' : 'on', attributes: {} },
        },
      },
    });

    const beforeAt = getMonitoringState().lastEventAt;

    // 5개 이벤트를 20ms 간격으로 전송 (총 80ms) — 매번 debounce 타이머 리셋
    stateChange('on');
    await wait(20); stateChange('off');
    await wait(20); stateChange('on');
    await wait(20); stateChange('off');
    await wait(20); stateChange('on'); // ← 이 시점부터 500ms debounce 카운트

    // [단계 1] 마지막 이벤트 후 300ms — debounce 아직 진행 중
    await wait(300);
    assert.equal(
      getMonitoringState().lastEventAt, beforeAt,
      'debounce 진행 중에는 처리 안 됨',
    );

    // [단계 2] 추가 300ms — debounce 완료(500ms 경과) + 처리 완료
    await wait(300);
    const afterAt = getMonitoringState().lastEventAt;
    assert.ok(afterAt > beforeAt, 'debounce 완료 후 1회 처리됨');

    // [단계 3] 추가 600ms — 더 이상 새 debounce 없으므로 추가 처리 없어야 함
    await wait(600);
    assert.equal(
      getMonitoringState().lastEventAt, afterAt,
      '이후 추가 처리 없음 — 정확히 1회만 실행',
    );
    assert.equal(processed.mock.callCount(), 1);
    assert.equal(getMonitoringState().lastError, null, '오류 없음');
  });
});

// ── TC-OW-004: OccupancyMonitor 직렬 처리 사이클 안정성 ──────────────────────
// isProcessing + pendingProcess 패턴은 단일 스레드 + debounce 구조상 unit test로
// race condition 재현이 어려움. 대신 독립 사이클 2회를 통해 OccupancyMonitor의
// 내부 상태 누적 없이 반복 호출이 안전함을 검증한다.
describe('TC-OW-004: OccupancyMonitor 직렬 처리 사이클 안정성', () => {

  test('독립 이벤트 사이클 2회 — 각 사이클 오류 없이 완료', async t => {
    mockFetch({
      template: '["binary_sensor.motion_test"]',
      states: {
        'binary_sensor.motion_test': {
          state: 'off',
          attributes: { device_class: 'motion', friendly_name: '모션' },
        },
      },
    });
    setMonitoringConfig({ areaName: '테스트룸', reservation: null });
    startWatcher();
    await wait(100);

    const ws = MockWebSocket.instances.at(-1);
    ws.triggerAuthOk();
    const processed = t.mock.method(OccupancyMonitor.prototype, 'process');

    const stateChange = (s) => ws.triggerMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'binary_sensor.motion_test',
          new_state: { state: s, attributes: { device_class: 'motion', friendly_name: '모션' } },
          old_state: { state: s === 'on' ? 'off' : 'on', attributes: {} },
        },
      },
    });

    // ── 첫 번째 처리 사이클 ──
    stateChange('on');
    await wait(700); // debounce 500ms + 처리 여유
    assert.equal(getMonitoringState().lastError, null, '1사이클 오류 없음');
    const firstAt = getMonitoringState().lastEventAt;
    assert.deepEqual(processed.mock.calls.map(call => call.arguments[0].snap.motionDetected), [true]);

    // ── 두 번째 처리 사이클 ──
    // OccupancyMonitor가 내부 상태를 누적하지 않고 안전하게 재실행되는지 확인
    stateChange('off');
    await wait(700);
    assert.equal(getMonitoringState().lastError, null, '2사이클 오류 없음');
    assert.ok(getMonitoringState().lastEventAt > firstAt);
    assert.deepEqual(processed.mock.calls.map(call => call.arguments[0].snap.motionDetected), [true, false]);
  });
});

// ── TC-OW-005: 캘린더 이벤트 발동 ───────────────────────────────────────────
describe('TC-OW-005: 캘린더 이벤트 — 체크인 시각 전 발동', () => {

  test('checkIn 45분 전 → VACANT에서 PRE_STAY_READY/OPTIMIZING 전환', async () => {
    const optimization = mockPreparation();
    const checkIn = new Date(Date.now() + 45 * 60 * 1000).toISOString(); // 45분 후

    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    setMonitoringConfig({ areaName: 'test', optimization, reservation: { checkIn, checkOut: new Date(Date.now() + 25 * 3600 * 1000).toISOString() } });

    await wait(200); // checkCalendarEvents async 완료 대기

    const { roomState } = getMonitoringState();
    // 45분 후 체크인 → 1시간 전 조건 만족 → checkin_prep_time_reached 발동
    // 30분 전 조건 불만족 → OPTIMIZING 유지
    assert.equal(roomState.mainStatus, 'PRE_STAY_READY');
    assert.equal(roomState.subStatus,  'OPTIMIZING');
  });

  test('checkIn 20분 전이어도 목표 미달 센서값이면 최적화 중으로 유지', async () => {
    const optimization = mockPreparation();
    const checkIn = new Date(Date.now() + 20 * 60 * 1000).toISOString(); // 20분 후

    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    setMonitoringConfig({ areaName: 'test', optimization, reservation: { checkIn, checkOut: new Date(Date.now() + 25 * 3600 * 1000).toISOString() } });

    await wait(200);

    const { roomState } = getMonitoringState();
    // Approved DEC-01 replaces timer success with measured environmental success.
    assert.equal(roomState.mainStatus, 'PRE_STAY_READY');
    assert.equal(roomState.subStatus,  'OPTIMIZING');
    assert.equal(getMonitoringState().preparation.run.status, 'PREPARING');
  });

  test('checkIn 2시간 후 → 상태 변화 없음', async () => {
    const optimization = mockPreparation();
    const checkIn = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(); // 2시간 후

    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    setMonitoringConfig({ areaName: 'test', optimization, reservation: { checkIn, checkOut: new Date(Date.now() + 26 * 3600 * 1000).toISOString() } });

    await wait(200);

    const { roomState } = getMonitoringState();
    // 2시간 후 → 아직 1시간 전 아님 → 상태 변화 없음
    assert.equal(roomState.mainStatus, 'VACANT');
    assert.equal(roomState.subStatus,  'CLEANING_FINISHED');
  });
});

// ── TC-OW-007: 예약 취소 → 상태 복귀 ────────────────────────────────────────
describe('TC-OW-007: reservation 취소 감지 — 상태 복귀', () => {

  test('PRE_STAY_READY 중 reservation null → VACANT/CLEANING_FINISHED 직접 복귀', async () => {
    mockFetch({ template: '[]' });

    // 체크인 20분 후 → OPTIMIZED 상태로 만들기
    const checkIn = new Date(Date.now() + 20 * 60 * 1000).toISOString();
    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    setMonitoringConfig({ areaName: 'test', reservation: { checkIn, checkOut: new Date(Date.now() + 25 * 3600 * 1000).toISOString() } });
    await wait(200);

    assert.equal(getMonitoringState().roomState.mainStatus, 'PRE_STAY_READY', '사전 조건: PRE_STAY_READY');

    // 예약 취소 — reservation null로 업데이트
    setMonitoringConfig({ areaName: 'test', reservation: null });
    await wait(50);

    const { roomState } = getMonitoringState();
    assert.equal(roomState.mainStatus, 'VACANT',            '예약 취소 후 VACANT 복귀');
    assert.equal(roomState.subStatus,  'CLEANING_FINISHED', '예약 취소 후 CLEANING_FINISHED 복귀');
  });

  test('VACANT 중 reservation null → reservation_cancelled 이벤트 기록', async () => {
    mockFetch({ template: '[]' });

    // VACANT에서 예약 세팅 후 취소
    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    setMonitoringConfig({ areaName: 'test', reservation: { checkIn: new Date(Date.now() + 5 * 3600 * 1000).toISOString(), checkOut: new Date(Date.now() + 29 * 3600 * 1000).toISOString() } });
    await wait(50);
    const before = getMonitoringState().eventLog.filter(event => event.type === 'reservation_cancelled').length;

    setMonitoringConfig({ areaName: 'test', reservation: null });
    await wait(100); // applyTransition async 완료 대기

    const { roomState, eventLog } = getMonitoringState();
    assert.equal(roomState.mainStatus, 'VACANT', '상태 유지 (자기전환)');
    const cancellations = eventLog.filter(event => event.type === 'reservation_cancelled');
    assert.equal(cancellations.length, before + 1);
    assert.deepEqual(cancellations.at(-1).newState, { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
  });
});

// ── TC-OW-006: 과거 checkIn → 캘린더 이벤트 무시 ────────────────────────────
describe('TC-OW-006: 과거 checkIn → 캘린더 이벤트 무시', () => {

  test('체크아웃까지 지난 예약 → 상태 변화 없음 (청소 지연 후 유효 예약 준비와 구분)', async () => {
    mockFetch({ template: '[]' });
    const checkIn = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // 1시간 전 (과거)

    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    setMonitoringConfig({ areaName: 'test', reservation: { checkIn, checkOut: new Date(Date.now() - 10 * 60 * 1000).toISOString() } });

    await wait(200);

    const { roomState } = getMonitoringState();
    assert.equal(roomState.mainStatus, 'VACANT',            '상태 변화 없어야 한다');
    assert.equal(roomState.subStatus,  'CLEANING_FINISHED', '상태 변화 없어야 한다');
  });

  test('reservation 자체가 없을 때 → 상태 변화 없음', async () => {
    mockFetch({ template: '[]' });

    setRoomState({ mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    const initialLog = getMonitoringState().eventLog;
    setMonitoringConfig({ areaName: 'test', reservation: null });

    await wait(200);

    const { roomState, eventLog } = getMonitoringState();
    assert.deepEqual(roomState, { mainStatus: 'VACANT', subStatus: 'CLEANING_FINISHED' });
    assert.deepEqual(eventLog, initialLog);
  });
});
