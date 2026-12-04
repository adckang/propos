import '../helpers/isolateDataDir.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';

const root = fileURLToPath(new URL('../../', import.meta.url));
const setupUrl = new URL('../integration/helpers/setup.js', import.meta.url).href;
const watcherUrl = new URL('../integration/helpers/watcherHelper.js', import.meta.url).href;
const haHelperUrl = new URL('../integration/helpers/haHelper.js', import.meta.url).href;
const fixtureEnv = {
  ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
  PROPOS_HA_BASE_URL: 'http://ha.fixture.invalid',
  PROPOS_HA_WS_URL: 'ws://ha.fixture.invalid/api/websocket',
  PROPOS_HA_TOKEN: 'fixture-token',
};
const useExampleConfig = `
  const { default: fs } = await import('node:fs');
  const existsSync = fs.existsSync;
  fs.existsSync = path => path === ${JSON.stringify(join(root, 'src', 'config', 'propos.config.json'))} ? false : existsSync(path);
`;

test('통합 워처 helper는 상속받은 저장 경로와 운영 인증값을 격리한다', t => {
  const canary = mkdtempSync(join(tmpdir(), 'propos-integration-canary-'));
  t.after(() => rmSync(canary, { recursive: true, force: true })); // 끝나면 지운다(TCR-04)
  const files = ['monitoring-state.json', 'monitoring-config.json'];
  const sentinel = JSON.stringify({ testCanary: true });
  for (const file of files) writeFileSync(join(canary, file), sentinel);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    ${useExampleConfig}
    const {readFileSync} = await import('node:fs');
    const {join} = await import('node:path');
    globalThis.fetch = async () => { throw new Error('Unexpected network blocked by canary'); };
    const helper = await import(${JSON.stringify(watcherUrl)});
    const setup = await import(${JSON.stringify(setupUrl)});
    let piWrites = 0;
    globalThis.fetch = async url => {
      const path = new URL(url).pathname;
      if (path === '/api/events/write') piWrites++;
      return {ok:true,text:async()=>'[]',json:async()=>({inserted:true})};
    };
    helper.setRoomState({mainStatus:'VACANT',subStatus:'CLEANING_FINISHED'});
    helper.setMonitoringConfig({areaName:'fixture-property',reservation:null});
    await new Promise(resolve=>setTimeout(resolve,30));
    const watcher = await import(${JSON.stringify(new URL('../../server/occupancyWatcher.js', import.meta.url).href)});
    await watcher.dispatchMonitoringEvent({type:'maintenance_started',propertyId:'fixture-property'});
    helper.stopWatcher();
    console.log('__ISOLATION_RESULT__'+JSON.stringify({
      isolated:process.env.PROPOS_DATA_DIR!==${JSON.stringify(canary)},
      live:setup.HA_AVAILABLE,
      piSecretPresent:!!process.env.PROPOS_PI_SECRET,
      slackPresent:!!process.env.PROPOS_SLACK_WEBHOOK,
      piWrites,
      canariesIntact:${JSON.stringify(files)}.every(file=>readFileSync(join(${JSON.stringify(canary)},file),'utf8')===${JSON.stringify(sentinel)})
    }));
  `], {
    cwd: root, encoding: 'utf8', timeout: 10_000,
    env: { ...fixtureEnv, RUN_LIVE_HA: '0', PROPOS_DATA_DIR: canary,
      PROPOS_PI_SECRET: 'fixture-pi-secret', PROPOS_SLACK_WEBHOOK: 'https://slack.fixture.invalid/test' },
  });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.split('\n').find(line => line.startsWith('__ISOLATION_RESULT__'));
  assert.ok(line, 'Child process must report isolation results');
  assert.deepEqual(JSON.parse(line.slice('__ISOLATION_RESULT__'.length)), {
    isolated: true, live: false, piSecretPresent: false, slackPresent: false, piWrites: 0, canariesIntact: true,
  });
  for (const file of files) assert.equal(readFileSync(join(canary, file), 'utf8'), sentinel);
});

for (const enabled of [false, true]) test(`HA 통합시험은 명시적 실행값과 대상 호스트를 확인한다 — live=${enabled}`, () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    ${useExampleConfig}
    const assert = (await import('node:assert/strict')).default;
    const calls = [];
    globalThis.fetch=async url=>{calls.push(String(url));return {ok:true};};
    const setup=await import(${JSON.stringify(setupUrl)});
    assert.equal(setup.HA_AVAILABLE,${enabled});
    assert.equal(setup.HA_BASE_URL, 'http://ha.fixture.invalid');
    await assert.rejects(fetch('https://proposonline.com/api/events/write',{method:'POST'}));
    await assert.rejects(fetch('https://slack.fixture.invalid/test',{method:'POST'}));
    assert.deepEqual(calls, []);
    if(${enabled}){
      await fetch(setup.HA_BASE_URL+'/api/');
      assert.deepEqual(calls, ['http://ha.fixture.invalid/api/']);
    }else{
      await assert.rejects(fetch(setup.HA_BASE_URL+'/api/'));
      assert.deepEqual(calls, []);
    }
  `], {
    cwd: root, encoding: 'utf8', timeout: 10_000,
    env: { ...fixtureEnv, RUN_LIVE_HA: enabled ? '1' : '0' },
  });
  assert.equal(result.status, 0, result.stderr);
});

// 실제 집 HA 를 쓰는 IT-002 는 TCR-03 에서 tests/live 로 나눴다(허락이 없으면 이유를 단 건너뜀으로 등록하는 liveDescribe).
const liveTestSource = readFileSync(new URL('../live/s30.watcher-ha-live.test.js', import.meta.url), 'utf8');
const liveSuite = parse(liveTestSource, { sourceType: 'module' }).program.body.find(node =>
  ['describe', 'liveDescribe'].includes(node.expression?.callee?.name) && node.expression.arguments[0]?.value?.startsWith('IT-002'));
assert.ok(liveSuite, 'Actual IT-002 suite must exist');
const liveTest = liveSuite.expression.arguments.at(-1).body.body.find(node => node.expression?.callee?.name === 'test');
assert.ok(liveTest, 'Actual switch test must exist');
const callback = liveTest.expression.arguments.at(-1);
const liveTestBody = liveTestSource.slice(callback.start, callback.end);

for (const initial of ['on', 'off']) {
  for (const fails of [false, true]) {
    test(`실장치 시험의 실제 본문은 원래 상태를 finally에서 복원한다 — ${initial}, failure=${fails}`, () => {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        ${useExampleConfig}
        const assert = (await import('node:assert/strict')).default;
        let state = ${JSON.stringify(initial)};
        const commands = [];
        globalThis.fetch = async (url, options = {}) => {
          const target = new URL(url);
          assert.equal(target.origin, 'http://ha.fixture.invalid');
          if (['/api/states/input_boolean.propos_test_door', '/api/states/binary_sensor.propos_test_door'].includes(target.pathname)) {
            return {ok:true, json:async()=>({state})};
          }
          const body = JSON.parse(options.body);
          assert.equal(body.entity_id, 'input_boolean.propos_test_door');
          assert.ok(['/api/services/input_boolean/turn_on', '/api/services/input_boolean/turn_off'].includes(target.pathname));
          state = target.pathname.endsWith('/turn_on') ? 'on' : 'off';
          commands.push(state);
          return {ok:true, json:async()=>({})};
        };
        const ha = await import(${JSON.stringify(haHelperUrl)});
        class OccupancyMonitor { process() {} }
        const processing = { mock: { calls: [] } };
        const context = { mock: { method(target, key) {
          assert.equal(target, OccupancyMonitor.prototype);
          assert.equal(key, 'process');
          return processing;
        } } };
        const waitForWatcherState = async predicate => {
          if (${fails}) throw new Error('fixture monitoring failure');
          processing.mock.calls.push({ arguments: [{ snap: { doorOpen: state === 'on' } }] });
          const observed = {lastEventAt:2, lastError:null};
          assert.equal(predicate(observed), true);
          return observed;
        };
        const exercise = new Function('assert', 'getEntityState', 'setInputBoolean', 'waitForEntityState', 'getMonitoringState', 'waitForWatcherState', 'OccupancyMonitor',
          'return (' + ${JSON.stringify(liveTestBody)} + ');')(assert, ha.getEntityState, ha.setInputBoolean, ha.waitForEntityState,
            ()=>({lastEventAt:1}), waitForWatcherState, OccupancyMonitor);
        if (${fails}) await assert.rejects(exercise(context), /fixture monitoring failure/);
        else await exercise(context);
        assert.equal(state, ${JSON.stringify(initial)});
        assert.deepEqual(commands, ${JSON.stringify(initial === 'on' ? ['off', 'on'] : ['on', 'off'])});
      `], {
        cwd: root, encoding: 'utf8', timeout: 10_000,
        env: { ...fixtureEnv, RUN_LIVE_HA: '1' },
      });
      assert.equal(result.status, 0, result.stderr);
    });
  }
}
