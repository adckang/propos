import { beforeEach, afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';

// haProxy를 mock하기 위해 global.fetch를 제어한다
let originalFetch;
beforeEach(() => { originalFetch = global.fetch; });
afterEach(() => { global.fetch = originalFetch; });

// haProxy는 PROPOS_HA_BASE_URL, PROPOS_HA_TOKEN 환경변수를 읽는다
// 테스트에서는 fetch를 가로채므로 실제 URL·토큰 불필요
process.env.PROPOS_HA_BASE_URL = 'http://ha.test';
process.env.PROPOS_HA_TOKEN    = 'test-token';

const { executeStateActions } = await import('../../server/deviceActionExecutor.js');

// ── 헬퍼 ─────────────────────────────────────────────────────────────────────
function capturingFetch(failUrl) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, method: opts?.method, body: opts?.body ? JSON.parse(opts.body) : null });
    if (url === failUrl) {
      return { ok: false, status: 500, async text() { return 'HA 에러'; } };
    }
    return { ok: true, status: 200, async json() { return {}; }, async text() { return '{}'; } };
  };
  return calls;
}

function serviceCall(service, entityId, options = {}) {
  return {
    url: `http://ha.test/api/services/${service}`,
    method: 'POST',
    body: { entity_id: entityId, ...options },
  };
}

const vacantRoles = [
  'AC_MAIN', 'LIGHT_LIVING', 'LIGHT_BEDROOM', 'LIGHT_BATHROOM',
  'LIGHT_ENTRANCE', 'PLUG_TV', 'FAN_VENTILATION', 'LOCK_ENTRANCE',
];

// ── 기본 동작 ─────────────────────────────────────────────────────────────────
describe('executeStateActions — 기본', () => {
  test('알 수 없는 mainStatus → executed/skipped 모두 빈 배열', async () => {
    const calls = capturingFetch();
    const result = await executeStateActions('UNKNOWN_STATUS', { LOCK_ENTRANCE: 'lock.test_door' });
    assert.deepEqual(result, { executed: [], skipped: [] });
    assert.deepEqual(calls, []);
  });

  test('deviceMap이 비어있으면 모든 액션이 skipped(매핑 없음)', async () => {
    const calls = capturingFetch();
    const result = await executeStateActions('VACANT', {});
    assert.deepEqual(result, {
      executed: [],
      skipped: vacantRoles.map(role => ({ role, reason: '매핑 없음' })),
    });
    assert.deepEqual(calls, []);
  });

  test('null 매핑된 역할은 건너뜀', async () => {
    const calls = capturingFetch();
    const result = await executeStateActions('VACANT', { AC_MAIN: null });
    assert.deepEqual(result.skipped.find(item => item.role === 'AC_MAIN'), {
      role: 'AC_MAIN', reason: '매핑 없음',
    });
    assert.deepEqual(result.executed, []);
    assert.deepEqual(calls, []);
  });
});

// ── HA 호출 검증 ──────────────────────────────────────────────────────────────
describe('executeStateActions — VACANT HA 호출', () => {
  test('LIGHT_LIVING 매핑 시 light.turn_off 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('VACANT', { LIGHT_LIVING: 'light.test_living' });
    assert.deepEqual(calls, [serviceCall('light/turn_off', 'light.test_living')]);
  });

  test('LOCK_ENTRANCE 매핑 시 lock.lock 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('VACANT', { LOCK_ENTRANCE: 'lock.test_door' });
    assert.deepEqual(calls, [serviceCall('lock/lock', 'lock.test_door')]);
  });

  test('PLUG_TV 매핑 시 switch.turn_off 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('VACANT', { PLUG_TV: 'switch.test_tv' });
    assert.deepEqual(calls, [serviceCall('switch/turn_off', 'switch.test_tv')]);
  });
});

describe('executeStateActions — OCCUPIED HA 호출', () => {
  test('AC_MAIN 매핑 시 climate.set_temperature 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('OCCUPIED', { AC_MAIN: 'climate.test_ac' });
    assert.deepEqual(calls, [
      serviceCall('climate/set_temperature', 'climate.test_ac', { temperature: 24, hvac_mode: 'cool' }),
    ]);
  });

  test('AC_MAIN SET_TEMP에 hvac_mode 포함 (꺼진 에어컨 켜기)', async () => {
    const calls = capturingFetch();
    await executeStateActions('OCCUPIED', { AC_MAIN: 'climate.test_ac', PLUG_TV: 'switch.test_tv' });
    assert.deepEqual(calls, [
      serviceCall('climate/set_temperature', 'climate.test_ac', { temperature: 24, hvac_mode: 'cool' }),
      serviceCall('switch/turn_on', 'switch.test_tv'),
    ]);
  });

  test('LIGHT_LIVING 매핑 시 light.turn_on + brightness_pct 포함', async () => {
    const calls = capturingFetch();
    await executeStateActions('OCCUPIED', { LIGHT_LIVING: 'light.test_living' });
    assert.deepEqual(calls, [
      serviceCall('light/turn_on', 'light.test_living', { brightness_pct: 80 }),
    ]);
  });
});

describe('executeStateActions — CLEANING HA 호출', () => {
  test('AC_MAIN 매핑 시 climate.turn_off 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('CLEANING', { AC_MAIN: 'climate.test_ac' });
    assert.deepEqual(calls, [serviceCall('climate/turn_off', 'climate.test_ac')]);
  });

  test('FAN_VENTILATION 매핑 시 switch.turn_on 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('CLEANING', { FAN_VENTILATION: 'switch.test_fan' });
    assert.deepEqual(calls, [serviceCall('switch/turn_on', 'switch.test_fan')]);
  });

  test('조명 brightness_pct: 100으로 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('CLEANING', { LIGHT_LIVING: 'light.test_living' });
    assert.deepEqual(calls, [
      serviceCall('light/turn_on', 'light.test_living', { brightness_pct: 100 }),
    ]);
  });
});

describe('executeStateActions — PRE_STAY_READY HA 호출', () => {
  test('AC_MAIN SET_TEMP + hvac_mode 포함 (예냉 시작)', async () => {
    const calls = capturingFetch();
    await executeStateActions('PRE_STAY_READY', { AC_MAIN: 'climate.test_ac' });
    assert.deepEqual(calls, [
      serviceCall('climate/set_temperature', 'climate.test_ac', { temperature: 23, hvac_mode: 'cool' }),
    ]);
  });
});

// ── 복수 entity_id ────────────────────────────────────────────────────────────
describe('executeStateActions — 복수 entity_id', () => {
  test('배열로 매핑된 역할은 각 entity_id마다 HA 호출', async () => {
    const calls = capturingFetch();
    await executeStateActions('VACANT', {
      LIGHT_LIVING: ['light.ceiling', 'light.floor_lamp'],
    });
    assert.deepEqual(calls, [
      serviceCall('light/turn_off', 'light.ceiling'),
      serviceCall('light/turn_off', 'light.floor_lamp'),
    ]);
  });

  test('배열 내 null은 무시됨', async () => {
    const calls = capturingFetch();
    await executeStateActions('VACANT', {
      LIGHT_LIVING: ['light.ceiling', null, 'light.floor_lamp'],
    });
    assert.deepEqual(calls, [
      serviceCall('light/turn_off', 'light.ceiling'),
      serviceCall('light/turn_off', 'light.floor_lamp'),
    ]);
  });
});

// ── 에러 처리 ─────────────────────────────────────────────────────────────────
describe('executeStateActions — 에러 처리', () => {
  test('HA 호출 실패 시 해당 역할이 skipped에 포함되고 다음 액션 계속 실행', async () => {
    const acOff = serviceCall('climate/turn_off', 'climate.test_ac');
    const calls = capturingFetch(acOff.url);

    const result = await executeStateActions('VACANT', {
      AC_MAIN:      'climate.test_ac',
      LIGHT_LIVING: 'light.test_living',
    });

    assert.deepEqual(calls, [acOff, serviceCall('light/turn_off', 'light.test_living')]);
    assert.deepEqual(result.skipped.find(item => item.role === 'AC_MAIN'), {
      role: 'AC_MAIN', entityId: 'climate.test_ac', reason: 'HA 500: HA 에러',
    });
    assert.deepEqual(result.executed, [
      { role: 'LIGHT_LIVING', entityId: 'light.test_living', cmd: { type: 'OFF' } },
    ]);
  });

  test('executed는 성공한 것만, skipped는 실패/미매핑만 포함', async () => {
    const calls = capturingFetch();
    const result = await executeStateActions('VACANT', {
      LIGHT_LIVING: 'light.test_living',
      // 나머지 역할은 미매핑
    });
    assert.deepEqual(calls, [serviceCall('light/turn_off', 'light.test_living')]);
    assert.deepEqual(result, {
      executed: [{ role: 'LIGHT_LIVING', entityId: 'light.test_living', cmd: { type: 'OFF' } }],
      skipped: vacantRoles.filter(role => role !== 'LIGHT_LIVING').map(role => ({ role, reason: '매핑 없음' })),
    });
  });
});

// ── executed / skipped 형태 ───────────────────────────────────────────────────
describe('executeStateActions — 반환값 형태', () => {
  test('executed 항목에 role, entityId, cmd 포함', async () => {
    capturingFetch();
    const result = await executeStateActions('VACANT', { LIGHT_LIVING: 'light.test' });
    const item = result.executed.find(e => e.role === 'LIGHT_LIVING');
    assert.deepEqual(item, { role: 'LIGHT_LIVING', entityId: 'light.test', cmd: { type: 'OFF' } });
  });

  test('skipped(미매핑) 항목에 role, reason 포함', async () => {
    capturingFetch();
    const result = await executeStateActions('CLEANING', {});
    assert.deepEqual(result.skipped.find(item => item.role === 'FAN_VENTILATION'), {
      role: 'FAN_VENTILATION', reason: '매핑 없음',
    });
  });
});
