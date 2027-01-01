// 0-0j HA 설정 붙이기(scripts/ha-auto-restart-setup.sh, 기기 13절 14번) — 실제 스크립트를 임시 폴더의 설정 파일에 돌려 본다.
// HA 는 PyYAML(YAML 1.1)로 읽어 따옴표 없는 on/off 가 참·거짓이 된다 — 그래서 1.1 로 읽어 확인한다.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { parseHomeBeacon } from '../../server/watcherLiveness.js';

const SCRIPT = fileURLToPath(new URL('../../scripts/ha-auto-restart-setup.sh', import.meta.url));
const SSH_ENTITY = 'binary_sensor.ssh_addon_running_fixture'; // 0-0g 에서 사람이 고른 이름 — 스크립트가 payload 에서 읽어 와야 한다

// 0-0g(런북 #home-beacon) + 0-0h(시험 센서 덩이)를 붙인 뒤의 설정 — 런북과 같은 모양
const BEFORE = `default_config:

automation: !include automations.yaml
script: !include scripts.yaml
scene: !include scenes.yaml

rest:
  - resource: http://127.0.0.1:3001/api/monitoring/state
    headers:
      x-pi-secret: !secret propos_pi_secret
    scan_interval: 120
    timeout: 5
    sensor:
      - name: propos_watcher_local
        value_template: "{{ 'rejected' if value_json is defined and value_json.error is defined else 'ok' }}"

rest_command:
  propos_home_beacon:
    url: https://www.proposonline.com/api/events/home-beacon
    method: POST
    headers:
      x-pi-secret: !secret propos_pi_secret
    content_type: application/json
    timeout: 10
    payload: >-
      {"property": "시험숙소",
       "tunnel": "{{ states('binary_sensor.cloudflared_running') }}",
       "ssh": "{{ states('${SSH_ENTITY}') }}",
       "watcher": "{{ 'fail' if is_state('sensor.propos_watcher_local', 'unavailable') else states('sensor.propos_watcher_local') }}",
       "haStartedAt": "{{ states('sensor.uptime') }}"}

# PROPOS 0-0h 시험 — 끝나면 이 표시부터 끝까지 지운다
command_line:
  - sensor:
      name: propos_test_right
      command: "sh /config/propos/probe-test.sh 3001 right"
      scan_interval: 60
  - sensor:
      name: propos_test_sshport
      command: "python3 -c \\"import socket; socket.create_connection(('127.0.0.1', 22), 2); print('open')\\" 2>/dev/null || echo closed"
      scan_interval: 60
`;

const HA_TAGS = ['!secret', '!include', '!include_dir_merge_named', '!include_dir_merge_list'].map(tag => ({ tag, resolve: value => `${tag} ${value}` }));
const readHa = text => parse(text, { version: '1.1', customTags: HA_TAGS, uniqueKeys: true });

function setup(t, { config = BEFORE, env = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'propos-s202-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pdir = join(root, 'propos');
  mkdirSync(pdir);
  const conf = join(root, 'configuration.yaml');
  writeFileSync(conf, config);
  writeFileSync(join(pdir, 'probe-test.sh'), '# 0-0h\n');
  if (env) writeFileSync(join(pdir, '.env.watcher'), 'PROPOS_PI_SECRET="fixture-not-a-secret"\n');
  const run = (check = 'true') => spawnSync('sh', [SCRIPT], {
    encoding: 'utf8', env: { PATH: process.env.PATH, PROPOS_CONF: conf, PROPOS_DIR: pdir, PROPOS_CHECK: check },
  });
  return { conf, pdir, run, read: () => readFileSync(conf, 'utf8') };
}

describe('0-0j HA 설정 붙이기 — 센서·도우미·자동화·집 안 신호', () => {
  test('붙이면 — 사본을 두고, 0-0h 시험 덩이를 지우고, 같은 키(YAML 1.1) 없이 읽힌다', t => {
    const s = setup(t);
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(`${s.conf}.before-0-0j`, 'utf8'), BEFORE);
    assert.ok(existsSync(join(s.pdir, 'probe.sh')) && !existsSync(join(s.pdir, 'probe-test.sh')), 'probe-test.sh → probe.sh');
    assert.match(readFileSync(join(s.pdir, 'probe.sh'), 'utf8'), /curl -s -o \/dev\/null -m 5 -w '%\{http_code\}'/, '0-0h 와 같은 묻기(5초·상태번호·종료코드)');
    const ha = readHa(s.read());
    assert.doesNotMatch(s.read(), /propos_test_/);
    assert.deepEqual(ha.command_line.map(x => x.sensor.name), ['propos_watcher_probe', 'propos_self_wrongkey', 'propos_self_closed', 'propos_stop_flag', 'propos_ssh_port']);
    assert.deepEqual(ha.command_line.map(x => x.sensor.command.split(' ').slice(0, 4).join(' ')).slice(0, 3),
      ['sh /config/propos/probe.sh 3001 right', 'sh /config/propos/probe.sh 3001 wrong', 'sh /config/propos/probe.sh 3999 right']);
    assert.equal(ha.input_boolean.propos_maintenance.name, 'PROPOS 점검 중');
    assert.deepEqual(Object.keys(ha.input_datetime), ['propos_maintenance_at', 'propos_ssh_restart_at']);
    assert.ok(ha.counter.propos_ssh_restart_today);
    assert.equal(ha.rest[0].sensor[0].name, 'propos_watcher_local', '0-0g 덩이는 그대로');
  });

  test('집 안 신호 — 서버가 읽는 키 그대로, 값을 넣으면 JSON 이고 서버가 모두 알아듣는다', t => {
    const s = setup(t);
    assert.equal(s.run().status, 0);
    const { payload } = readHa(s.read()).rest_command.propos_home_beacon;
    const body = JSON.parse(payload.replace(/\{\{[\s\S]*?\}\}/g, '0'));
    assert.deepEqual(Object.keys(body), ['property', 'tunnel', 'ssh', 'watcher', 'haStartedAt', 'probe', 'sshPort', 'stopFlag',
      'maintenance', 'maintenanceAt', 'restartAt', 'autoRestart', 'selfWrong', 'selfClosed']);
    assert.equal(typeof body.maintenanceAt, 'number', '시각은 숫자(초)로 — 한 번도 안 켰으면 HA 가 만든 날 00:00(한국 시각)을 넣어 서버가 없음으로 읽는다');
    const { beacon } = parseHomeBeacon({ ...body, tunnel: 'on', ssh: 'on', watcher: 'ok', probe: '000 exit=7', sshPort: 'closed', stopFlag: 'none',
      maintenance: 'off', maintenanceAt: Math.floor((Date.now() / 1000 + 9 * 3600) / 86400) * 86400 - 9 * 3600, restartAt: Math.floor(Date.now() / 1000) - 60, autoRestart: 'on', selfWrong: '000 exit=7', selfClosed: '000 exit=7' });
    assert.deepEqual([beacon.probe, beacon.sshPort, beacon.stopFlag, beacon.maintenance, beacon.maintenanceAt, typeof beacon.restartAt, beacon.autoRestart, beacon.selfTest],
      ['refused', 'closed', 'none', 'off', null, 'string', 'on', 'ok']);
    assert.match(payload, /selectattr\('attributes\.id', 'eq', 'propos_ssh_auto_restart'\)/, '자동화 켜짐은 이름 대신 id 로 찾는다(한글 이름은 엔터티 ID 가 로마자로 바뀐다)');
  });

  test('SSH 자동 재시작 — 조건을 모두 볼 때만, 시도를 먼저 남기고 SSH 애드온 하나만 다시 시작', t => {
    const s = setup(t);
    assert.equal(s.run().status, 0);
    const [restart, upkeep] = readHa(s.read())['automation propos'];
    assert.deepEqual([restart.id, upkeep.id], ['propos_ssh_auto_restart', 'propos_auto_recovery_upkeep']);
    const states = Object.fromEntries(restart.conditions.filter(c => c.condition === 'state').map(c => [c.entity_id, c.state]));
    assert.deepEqual(states, {
      [SSH_ENTITY]: 'on', 'sensor.propos_ssh_port': 'closed', 'sensor.propos_stop_flag': 'none', 'input_boolean.propos_maintenance': 'off',
      'input_boolean.propos_ssh_restart_tried': 'off', 'sensor.propos_self_closed': '000 exit=7',
    }, 'on/off 가 문자열로 읽혀야 한다(YAML 1.1)');
    const templates = restart.conditions.filter(c => typeof c === 'string').join('\n');
    for (const rule of ["['000 exit=7', '000 exit=28']", 'timedelta(minutes=10)', '> 3600', '< 3']) assert.ok(templates.includes(rule), rule);
    assert.deepEqual(restart.actions.map(a => a.action), ['input_boolean.turn_on', 'input_datetime.set_datetime', 'counter.increment', 'rest_command.propos_home_beacon', 'hassio.addon_restart']);
    assert.equal(restart.actions[3].continue_on_error, true, '신호를 못 보내도 재시작은 한다');
    assert.deepEqual(restart.actions[4].data, { addon: 'a0d7b954_ssh' });
    const all = JSON.stringify(readHa(s.read()));
    assert.equal(all.match(/hassio\.addon_restart/g).length, 1, '다시 시작하는 곳은 하나 — Cloudflared 는 다시 시작하지 않는다');
  });

  test('관리 — 켜면 시각·신호, 2시간 뒤 끄기, 워처가 5분 답하면 시도 표시 풀기, 자정에 0', t => {
    const s = setup(t);
    assert.equal(s.run().status, 0);
    const upkeep = readHa(s.read())['automation propos'][1];
    assert.deepEqual(upkeep.triggers.map(x => x.id), ['maintenance_on', 'maintenance_off', 'tick', 'watcher_back', 'midnight']);
    assert.deepEqual([upkeep.triggers[0].from, upkeep.triggers[0].to], ['off', 'on'], 'HA 재시작 때 복원으로 시각이 다시 찍히지 않게 off → on 만');
    assert.deepEqual([upkeep.triggers[3].to, upkeep.triggers[3].for], ['200 exit=0', '00:05:00']);
    const branch = id => upkeep.actions[0].choose.find(o => o.conditions[0].id === id);
    assert.deepEqual(branch('maintenance_on').sequence.map(a => a.action), ['input_datetime.set_datetime', 'rest_command.propos_home_beacon']);
    assert.ok(branch('tick').conditions.some(c => typeof c === 'string' && c.includes('> 7200')), '2시간');
    assert.equal(branch('tick').sequence[0].action, 'input_boolean.turn_off');
    assert.equal(branch('watcher_back').sequence[0].target.entity_id, 'input_boolean.propos_ssh_restart_tried');
    assert.equal(branch('midnight').sequence[0].action, 'counter.reset');
  });

  test('부르는 엔터티는 모두 이 설정이 만든다', t => {
    const s = setup(t);
    assert.equal(s.run().status, 0);
    const text = s.read();
    const ha = readHa(text);
    const made = new Set([
      ...ha.command_line.map(x => `sensor.${x.sensor.name}`), 'sensor.propos_watcher_local',
      ...['input_boolean', 'input_datetime', 'counter'].flatMap(d => Object.keys(ha[d]).map(k => `${d}.${k}`)),
    ]);
    const used = new Set(text.match(/\b(?:sensor|input_boolean|input_datetime|counter)\.propos_[a-z_]+/g));
    assert.deepEqual([...used].filter(e => !made.has(e)), []);
  });

  test('멈추는 경우 — 설정도 파일도 그대로(사본도 안 만든다)', t => {
    const cases = [
      ['이미 있는 input_boolean:', { config: `${BEFORE}\ninput_boolean:\n  other:\n    name: x\n` }, /최상위 줄이 이미/],
      ['다른 command_line:', { config: BEFORE.replace('rest:\n', 'command_line:\n  - sensor:\n      name: other\n      command: "echo 1"\n\nrest:\n') }, /다른 command_line/],
      ['payload 끝줄이 다름', { config: BEFORE.replace(`"haStartedAt": "{{ states('sensor.uptime') }}"}`, `"haStartedAt": "x"\n       }`) }, /끝줄/],
      ['공유키 파일 없음', { env: false }, /PROPOS_PI_SECRET/],
    ];
    for (const [name, opts, message] of cases) {
      const s = setup(t, opts);
      const before = s.read();
      const r = s.run();
      assert.equal(r.status, 2, name);
      assert.match(r.stderr, message, name);
      assert.equal(s.read(), before, name);
      assert.ok(!existsSync(`${s.conf}.before-0-0j`) && !existsSync(join(s.pdir, 'probe.sh')) && existsSync(join(s.pdir, 'probe-test.sh')), name);
    }
  });

  test('HA 설정 확인이 통과하지 않으면 되돌린다 · 두 번 붙이지 않는다', t => {
    const s = setup(t);
    const failed = s.run('false');
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /되돌렸어요/);
    assert.equal(s.read(), BEFORE);
    assert.ok(!existsSync(join(s.pdir, 'probe.sh')) && existsSync(join(s.pdir, 'probe-test.sh')));
    assert.equal(s.run().status, 0);
    const again = s.run();
    assert.equal(again.status, 2);
    assert.match(again.stderr, /이미 붙어 있어요/);
  });
});
