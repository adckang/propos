/**
 * stateActions.js — 방 상태 전환 시 실행할 기기 제어 액션 정의
 *
 * mainStatus가 바뀔 때 해당 배열의 액션이 순서대로 실행된다(부르는 곳: Pi 워처 server/occupancyWatcher.js 하나).
 * 예외 두 가지: ① PRE_STAY_READY는 상태가 바뀔 때가 아니라 입실 준비의 사전 점검이 끝난 뒤(afterPreflight)에 돈다.
 * ② OCCUPIED·PRE_STAY_READY의 냉난방(AC_MAIN) 줄은 워처가 건너뛴다 — 입실 준비 냉난방은
 *    PreStayOptimizationController 한 곳이 맡는다(skipRoles).
 * entity_id는 없음 — 역할(DEVICE_ROLE)만 사용.
 * 숙소에 매핑되지 않은 역할은 executor가 조용히 건너뜀.
 */

import { DEVICE_ROLE, CMD } from './deviceRoles.js';

export const STATE_DEVICE_ACTIONS = Object.freeze({

  OCCUPIED: [
    // 게스트 입실: 조명·TV 켬 (아래 냉방 줄은 실행되지 않는다 — 머리말 ②)
    { role: DEVICE_ROLE.AC_MAIN,        cmd: { type: CMD.SET_TEMP, value: 24, hvacMode: 'cool' } },
    { role: DEVICE_ROLE.LIGHT_ENTRANCE, cmd: { type: CMD.ON, brightness: 100 } },
    { role: DEVICE_ROLE.LIGHT_LIVING,   cmd: { type: CMD.ON, brightness: 80 } },
    { role: DEVICE_ROLE.PLUG_TV,        cmd: { type: CMD.ON } },
  ],

  CLEANING: [
    // 청소 모드: 에어컨 off, 전체 조명 최대, 환기팬 on
    { role: DEVICE_ROLE.AC_MAIN,          cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_LIVING,     cmd: { type: CMD.ON, brightness: 100 } },
    { role: DEVICE_ROLE.LIGHT_BEDROOM,    cmd: { type: CMD.ON, brightness: 100 } },
    { role: DEVICE_ROLE.LIGHT_BATHROOM,   cmd: { type: CMD.ON, brightness: 100 } },
    { role: DEVICE_ROLE.LIGHT_ENTRANCE,   cmd: { type: CMD.ON, brightness: 100 } },
    { role: DEVICE_ROLE.FAN_VENTILATION,  cmd: { type: CMD.ON } },
  ],

  PRE_STAY_READY: [
    // 입실 준비 시작 때(체크인 60·90·120분 전 — preparationLeadMs): 조명·환기팬 끔
    // (아래 냉방 줄은 실행되지 않는다 — 머리말 ②)
    { role: DEVICE_ROLE.AC_MAIN,          cmd: { type: CMD.SET_TEMP, value: 23, hvacMode: 'cool' } },
    { role: DEVICE_ROLE.FAN_VENTILATION,  cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_LIVING,     cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_BEDROOM,    cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_BATHROOM,   cmd: { type: CMD.OFF } },
  ],

  VACANT: [
    // 공실: 전체 절전 + 도어락 잠금
    { role: DEVICE_ROLE.AC_MAIN,          cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_LIVING,     cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_BEDROOM,    cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_BATHROOM,   cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LIGHT_ENTRANCE,   cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.PLUG_TV,          cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.FAN_VENTILATION,  cmd: { type: CMD.OFF } },
    { role: DEVICE_ROLE.LOCK_ENTRANCE,    cmd: { type: CMD.LOCK } },
  ],
});
