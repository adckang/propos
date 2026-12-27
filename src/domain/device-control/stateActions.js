/**
 * stateActions.js — 방 상태 전환 시 실행할 기기 제어 액션 정의
 *
 * mainStatus가 바뀔 때 해당 배열의 액션이 순서대로 실행된다(부르는 곳: Pi 워처 server/occupancyWatcher.js 하나).
 * 예외: ① PRE_STAY_READY는 상태가 바뀔 때가 아니라 입실 준비의 사전 점검이 끝난 뒤(afterPreflight)에 돈다.
 * ② OCCUPIED·PRE_STAY_READY의 냉난방(AC_MAIN) 줄은 워처가 건너뛴다 — 입실 준비 냉난방은
 *    PreStayOptimizationController 한 곳이 맡는다(skipRoles).
 * ③ 입실 시각이 지나 시작한 입실 준비는 PRE_STAY_READY 대신 아래 LATE_WELCOME_ACTIONS(조명 켜기만, 지금 상태를 보고)를 쓰고,
 *    같은 날 교대의 청소 끝(입실 1분 전)은 VACANT 중 잠금만 한다(PREP-07).
 * ④ 청소 담당자가 나간 것을 아직 확인하지 못했으면 입실 준비 시작 때 PRE_STAY_READY 줄을 건너뛰고(조명·환풍기를 끄지 않음),
 *    나간 것을 확인하면 VACANT 줄을 냉난방(AC_MAIN) 빼고 한다(PREP-Q2).
 *    그동안(끝내 못 봐 운영자에게 넘긴 뒤엔 다음 일정까지) 빈방 에너지 낭비 절전도 VACANT 줄을 돌리지 않는다(PREP-Q3).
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

/**
 * 입실 시각이 지나서야 입실 준비를 시작할 때(같은 날 교대·청소가 늦게 끝남)의 맞이 조명 — PREP-07, 2026-12-27 사용자 결정.
 * 손님이 곧 오므로 입실 준비 시작(PRE_STAY_READY)처럼 조명을 끄지 않고, 체류 입실 때와 같은 밝기로 켠다. 켜기만 한다 —
 * 담당자가 아직 안에 있을 수 있다. 워처가 지금 상태를 읽고 바꿔야 할 것만 보낸다(executeActionsForCurrentState).
 * 냉난방은 입실 준비가 실내 센서를 보고 맞춘다.
 */
export const LATE_WELCOME_ACTIONS = Object.freeze(STATE_DEVICE_ACTIONS.OCCUPIED
  .filter(action => action.role === DEVICE_ROLE.LIGHT_ENTRANCE || action.role === DEVICE_ROLE.LIGHT_LIVING));
