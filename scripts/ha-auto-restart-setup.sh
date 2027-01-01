#!/bin/sh
# PROPOS 0-0j — SSH 애드온 자동 재시작과 "PROPOS 점검 중" 스위치를 HA 설정에 붙인다
# (기기 13절 14번 · 런북 docs/runbooks/pi-watcher-rollout.md#ssh-auto-restart).
#
# HA Terminal(SSH 애드온)에서 한 번: sh ha-auto-restart-setup.sh
# 하는 일
#   - 읽기만 하는 센서 다섯: 같은 Pi 안의 워처 응답 · SSH 포트 · .watcher-stop · 자기 시험 둘(틀린 키 · 닫힌 포트)
#   - 도우미: "PROPOS 점검 중" 스위치(켜면 2시간 뒤 꺼짐) · 켠 시각 · 재시작 시각 · 이번 멈춤 시도 표시 · 오늘 횟수
#   - 자동화 둘: SSH 자동 재시작(조건을 모두 만족할 때 한 번) · 관리(스위치 시각·2시간 끄기·시도 표시 풀기·자정 0)
#   - 집 안 신호(0-0g)에 위 값을 실어 보낸다
#   숙소 기기를 켜고 끄지 않는다. 다시 시작하는 것은 SSH 애드온 하나뿐이다.
# 0-0h 시험 센서 덩이("# PROPOS 0-0h 시험")는 지운다 — 같은 값을 새 이름으로 계속 잰다.
# 되돌리기: cp /config/configuration.yaml.before-0-0j /config/configuration.yaml 후 YAML 다시 읽기.
#
# 시험용 환경변수(평소에는 쓰지 않는다): PROPOS_CONF(설정 파일) · PROPOS_DIR(/config/propos) · PROPOS_CHECK(설정 확인 명령)
set -u
CONF="${PROPOS_CONF:-/config/configuration.yaml}"
PDIR="${PROPOS_DIR:-/config/propos}"
CHECK="${PROPOS_CHECK:-ha core check}"
WORK="$(mktemp -d)" || exit 1
trap 'rm -rf "$WORK"' EXIT

stop() { echo "멈춤: $1" >&2; echo "설정은 바꾸지 않았어요. 위 줄을 그대로 알려 주세요." >&2; exit 2; }

[ -f "$CONF" ] || stop "$CONF 이 없어요"
grep -q '^PROPOS_PI_SECRET=' "$PDIR/.env.watcher" 2>/dev/null || stop "$PDIR/.env.watcher 에 PROPOS_PI_SECRET 이 없어요"
grep -q 'propos_watcher_probe' "$CONF" && stop "이미 붙어 있어요(propos_watcher_probe)"
if grep -nE '^(input_boolean|input_datetime|counter|automation propos):' "$CONF" >&2; then
  stop "위 최상위 줄이 이미 있어요 — 합쳐야 해서 사람이 봐야 해요"
fi
[ "$(grep -c '"haStartedAt":.*"}[[:space:]]*$' "$CONF")" = 1 ] || stop "집 안 신호 payload 의 끝줄(\"haStartedAt\": …\"})이 런북과 달라요"
SSH_ENTITY="$(sed -n "s/.*\"ssh\": \"{{ states('\([a-z0-9_.]*\)') }}\".*/\1/p" "$CONF" | head -n 1)"
[ -n "$SSH_ENTITY" ] || stop "집 안 신호 payload 에서 SSH 애드온 실행 상태 엔터티(\"ssh\": …)를 못 찾았어요"

# 1) 집 안 신호에 실을 값 — payload 끝줄 뒤에 같은 들여쓰기로 붙인다
cat > "$WORK/fields" <<'FIELDS'
"probe": "{{ states('sensor.propos_watcher_probe') }}",
"sshPort": "{{ states('sensor.propos_ssh_port') }}",
"stopFlag": "{{ states('sensor.propos_stop_flag') }}",
"maintenance": "{{ states('input_boolean.propos_maintenance') }}",
"maintenanceAt": {{ state_attr('input_datetime.propos_maintenance_at', 'timestamp') | int(0) }},
"restartAt": {{ state_attr('input_datetime.propos_ssh_restart_at', 'timestamp') | int(0) }},
"autoRestart": "{{ states.automation | selectattr('attributes.id', 'eq', 'propos_ssh_auto_restart') | map(attribute='state') | first | default('unknown') }}",
"selfWrong": "{{ states('sensor.propos_self_wrongkey') }}",
"selfClosed": "{{ states('sensor.propos_self_closed') }}"}
FIELDS

awk -v fields="$WORK/fields" '
  /^# PROPOS 0-0h 시험/ { skip = 1; next }
  skip && /^command_line:/ { next }
  skip && /^[^ #]/ { skip = 0 }
  skip { next }
  /"haStartedAt":/ && /"}[ \t]*$/ {
    match($0, /^[ \t]*/); ind = substr($0, 1, RLENGTH)
    sub(/"}[ \t]*$/, "\",")
    print
    while ((getline line < fields) > 0) print ind line
    close(fields); done++
    next
  }
  { print }
  END { if (done != 1) exit 3 }
' "$CONF" > "$WORK/conf" || stop "payload 에 값을 붙이지 못했어요"
grep -n '^command_line:' "$WORK/conf" >&2 && stop "0-0h 시험 덩이 말고 다른 command_line: 이 있어요 — 합쳐야 해서 사람이 봐야 해요"

# 2) 센서·도우미·자동화
sed "s/__SSH_ENTITY__/$SSH_ENTITY/g" >> "$WORK/conf" <<'BLOCK'

# PROPOS 0-0j 자동 복구 — 기기 13절 14번 · 런북 #ssh-auto-restart. 되돌리기: configuration.yaml.before-0-0j
command_line:
  - sensor:
      name: propos_watcher_probe
      command: "sh /config/propos/probe.sh 3001 right"
      scan_interval: 60
  - sensor:
      name: propos_self_wrongkey
      command: "sh /config/propos/probe.sh 3001 wrong"
      scan_interval: 300
  - sensor:
      name: propos_self_closed
      command: "sh /config/propos/probe.sh 3999 right"
      scan_interval: 300
  - sensor:
      name: propos_stop_flag
      command: "test -f /config/propos/.watcher-stop && echo stop || echo none"
      scan_interval: 60
  - sensor:
      name: propos_ssh_port
      command: "python3 -c \"import socket; socket.create_connection(('127.0.0.1', 22), 2); print('open')\" 2>/dev/null || echo closed"
      scan_interval: 60

input_boolean:
  propos_maintenance:
    name: PROPOS 점검 중
    icon: mdi:account-wrench
  propos_ssh_restart_tried:
    name: PROPOS SSH 재시작 이번 멈춤에 시도함
    icon: mdi:restart

input_datetime:
  propos_maintenance_at:
    name: PROPOS 점검 중 켠 시각
    has_date: true
    has_time: true
  propos_ssh_restart_at:
    name: PROPOS SSH 자동 재시작 시각
    has_date: true
    has_time: true

counter:
  propos_ssh_restart_today:
    name: PROPOS SSH 자동 재시작 오늘
    icon: mdi:counter

automation propos:
  - id: propos_ssh_auto_restart
    alias: PROPOS SSH 자동 재시작
    description: 기기 13절 14번 — 조건을 모두 만족할 때만 SSH 애드온을 한 번 다시 시작한다(숙소 기기 제어 없음)
    mode: single
    triggers:
      - trigger: time_pattern
        minutes: /1
    conditions:
      # 같은 Pi 안에서 물어도 워처가 10분 넘게 무응답(연결 거절 7 · 시간 초과 28)
      - "{{ states('sensor.propos_watcher_probe') in ['000 exit=7', '000 exit=28'] }}"
      - "{{ now() - states.sensor.propos_watcher_probe.last_changed > timedelta(minutes=10) }}"
      # SSH 애드온이 켜진 채 준비되지 않음 — 실행 상태는 켜짐(사람이 끈 애드온은 켜지 않는다), SSH 포트는 닫힘(평소 open)
      - condition: state
        entity_id: __SSH_ENTITY__
        state: "on"
      - condition: state
        entity_id: sensor.propos_ssh_port
        state: "closed"
      # 일부러 멈춘 것이 아님(.watcher-stop 을 읽지 못하면 none 이 아니라 보류)
      - condition: state
        entity_id: sensor.propos_stop_flag
        state: "none"
      # 사람이 점검 중이 아님
      - condition: state
        entity_id: input_boolean.propos_maintenance
        state: "off"
      # 이 멈춤에 아직 시도하지 않음 · 한 시간에 한 번 · 하루 세 번
      - condition: state
        entity_id: input_boolean.propos_ssh_restart_tried
        state: "off"
      - "{{ now().timestamp() - (state_attr('input_datetime.propos_ssh_restart_at', 'timestamp') | float(0)) > 3600 }}"
      - "{{ states('counter.propos_ssh_restart_today') | int(99) < 3 }}"
      # 묻는 방법이 맞는지 — 아무도 없는 포트는 연결 거절이어야 한다
      - condition: state
        entity_id: sensor.propos_self_closed
        state: "000 exit=7"
    actions:
      - action: input_boolean.turn_on
        target:
          entity_id: input_boolean.propos_ssh_restart_tried
      - action: input_datetime.set_datetime
        target:
          entity_id: input_datetime.propos_ssh_restart_at
        data:
          timestamp: "{{ now().timestamp() }}"
      - action: counter.increment
        target:
          entity_id: counter.propos_ssh_restart_today
      # 다시 시작하기 전에 서버에 시도를 남긴다(보내지 못해도 재시작은 한다)
      - action: rest_command.propos_home_beacon
        continue_on_error: true
      - action: hassio.addon_restart
        data:
          addon: a0d7b954_ssh

  - id: propos_auto_recovery_upkeep
    alias: PROPOS 자동 복구 관리
    description: 점검 중 스위치를 켜면 시각을 남기고 2시간 뒤 끈다 · 워처가 5분 답하면 시도 표시를 푼다 · 자정에 하루 횟수를 0으로
    mode: queued
    triggers:
      - trigger: state
        entity_id: input_boolean.propos_maintenance
        from: "off"
        to: "on"
        id: maintenance_on
      - trigger: state
        entity_id: input_boolean.propos_maintenance
        from: "on"
        to: "off"
        id: maintenance_off
      - trigger: time_pattern
        minutes: /5
        id: tick
      - trigger: state
        entity_id: sensor.propos_watcher_probe
        to: "200 exit=0"
        for: "00:05:00"
        id: watcher_back
      - trigger: time
        at: "00:00:00"
        id: midnight
    actions:
      - choose:
          - conditions:
              - condition: trigger
                id: maintenance_on
            sequence:
              - action: input_datetime.set_datetime
                target:
                  entity_id: input_datetime.propos_maintenance_at
                data:
                  timestamp: "{{ now().timestamp() }}"
              - action: rest_command.propos_home_beacon
                continue_on_error: true
          - conditions:
              - condition: trigger
                id: maintenance_off
            sequence:
              - action: rest_command.propos_home_beacon
                continue_on_error: true
          - conditions:
              - condition: trigger
                id: tick
              - condition: state
                entity_id: input_boolean.propos_maintenance
                state: "on"
              - "{{ now().timestamp() - (state_attr('input_datetime.propos_maintenance_at', 'timestamp') | float(0)) > 7200 }}"
            sequence:
              - action: input_boolean.turn_off
                target:
                  entity_id: input_boolean.propos_maintenance
          - conditions:
              - condition: trigger
                id: watcher_back
            sequence:
              - action: input_boolean.turn_off
                target:
                  entity_id: input_boolean.propos_ssh_restart_tried
          - conditions:
              - condition: trigger
                id: midnight
            sequence:
              - action: counter.reset
                target:
                  entity_id: counter.propos_ssh_restart_today
BLOCK

# 3) 워처에 묻는 스크립트 — 0-0h probe-test.sh 와 같은 내용, 이름만 바꾼다
cat > "$PDIR/probe.sh" <<'PROBE'
# PROPOS 워처 묻기 — 같은 Pi 의 워처 주소에 묻고 "상태번호 exit=종료코드"만 찍는다(읽기만, 기기 13절 14번)
PORT="${1:-3001}"; MODE="${2:-right}"
KEY=wrong
[ "$MODE" = right ] && KEY="$(grep '^PROPOS_PI_SECRET=' /config/propos/.env.watcher | cut -d= -f2- | tr -d '"')"
CODE=$(curl -s -o /dev/null -m 5 -w '%{http_code}' -H "x-pi-secret: $KEY" "http://127.0.0.1:$PORT/api/monitoring/state")
echo "$CODE exit=$?"
PROBE

# 4) 사본을 두고 바꾼 뒤 HA 설정 확인 — 통과하지 못하면 되돌린다
cp "$CONF" "$CONF.before-0-0j" || stop "사본을 만들지 못했어요"
cat "$WORK/conf" > "$CONF"
if $CHECK; then
  rm -f "$PDIR/probe-test.sh"
  echo "붙였어요. 사본: $CONF.before-0-0j"
  echo "다음: 개발자 도구 → YAML → '모든 YAML 구성' 다시 읽기(엔터티가 안 보이면 HA 다시 시작)"
else
  cat "$CONF.before-0-0j" > "$CONF"
  rm -f "$PDIR/probe.sh"
  stop "HA 설정 확인이 통과하지 않아 되돌렸어요"
fi
