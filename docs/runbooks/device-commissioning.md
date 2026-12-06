# 새 기기 설치 검수 (기기 대장 등록)

> 대상: 숙소에 기기를 새로 붙이거나 바꾸는 운영자·관리자
>
> 근거: [기기 유지보수 6.3 설치 검수](../device_maintenance.md#commissioning). 소프트웨어를 배포하기 전에 시험하듯, 기기도 붙일 때 확인하고 결과를 기기 대장에 남긴다.

## 언제 하나

- 새 숙소를 세팅할 때(신규 숙소 세팅 가이드의 "기기 설치 검수" 단계).
- 기존 숙소에 기기를 더하거나 바꿀 때. 기기를 바꾸면 옛 기기는 대장에서 **폐기**로 바꾸고 새 기기를 등록한다.
- 기기 관리 화면이나 아침 브리핑에 **"대장에 없는 새 기기"(DM-19)** 가 보일 때.

**손님이 머무는 동안에는 하지 않는다.** 3번 동작 시험은 현장에서 사람이 직접 문을 열고 스위치를 누르는 일이다. PROPOS 화면이나 HA에서 기기를 원격으로 켜고 끄는 방법으로 시험하지 않는다.

## 체크리스트

| # | 할 일 | 확인 방법 | 대장에 남기는 칸 |
| --- | --- | --- | --- |
| 1 | 기기를 HA에 붙이고 이름을 정한다 | HA 기기 목록에 보인다 | 이름·역할 |
| 2 | HA 영역을 **숙소 이름과 똑같이** 지정한다(D-016) | HA 영역 화면에서 그 숙소 영역에 들어 있다 | 숙소 |
| 3 | 동작을 시험한다 — 문을 열면 몇 초 안에 열림이 오는가, 움직이면 감지되는가, 벽 스위치·플러그를 손으로 켜면 HA 상태가 바뀌는가 | HA 기록(로그북)에 그 시각의 변화가 남는다 | — (안 되면 등록하지 말고 설치를 다시 본다) |
| 4 | 기준값을 적는다 — 배터리 %, 신호 세기(주는 기기만; 안 주면 설치 위치에서 휴대폰으로 와이파이 세기를 재서 메모), 설치일 | HA 기기 화면 | 설치일, 마지막 배터리 교체일(새 배터리면 설치일), 배터리 규격, 메모 |
| 5 | 처음 24시간의 보고 간격을 보고 **기대 보고 간격**을 정한다 | HA 기록에서 `last_reported`가 갱신된 간격 중 가장 긴 값 | 기대 보고 간격(시간, 올림) |
| 6 | 등급·전원·연결 경로·전원 스위치를 정한다([6.2](../device_maintenance.md#registry-grades)) | 입실·퇴실·청소 판정이나 안전에 쓰면 A, 시스템이 켜고 끄면 B, 보기만 하면 C | 등급, 안전 기기 여부(A만), 전원 종류, 연결 경로, 전원 스위치 |
| 7 | 대장에 등록한다(아래 "등록") | 기기 관리 화면에 그 기기가 보인다 | — |
| 8 | 다음 매시 점검 뒤 확인한다 | 기기 관리 화면 › 숙소 › **기기 보기**에서 연결됨·배터리 막대가 보이고, 정비 목록에 그 기기의 "대장 빈칸"(DM-20)·"등록 필요"(DM-19)가 없다 | — |

5번의 값을 너무 짧게 적으면 정상 기기가 바로 "주의"가 된다 — 보고 신선도(DM-02)는 이 값을 넘으면 주의, 2배를 넘으면 조치 필요다. 처음 24시간 동안 본 가장 긴 간격보다 짧게 적지 않는다.

## 등록

대장은 운영 DB의 `device_registry` 표다. 아직 화면에서 등록하는 기능은 없다(관리자가 SQL로 넣는다). **운영 DB에 쓰는 일이므로 넣기 전에 값을 한 번 더 확인받는다.**

```sql
BEGIN;
INSERT INTO device_registry (
  property_id, entity_id, name, role, grade, safety, power_type, battery_spec, battery_entity_id,
  connection_path, power_switch_entity_id, installed_on, battery_replaced_on, expected_report_interval_hours, note
) VALUES (
  '<숙소 이름>', '<HA 엔터티 ID>', '<이름>', '<역할>', '<A|B|C>', <true|false>, '<battery|mains|adapter>', '<배터리 규격 또는 NULL>',
  '<배터리 엔터티 ID 또는 NULL>', '<tuya_cloud|smartthings_cloud|zigbee_gateway|wifi_direct|pi_local|other>',
  '<전원 스위치 엔터티 ID 또는 NULL>', '<설치일 YYYY-MM-DD>', '<배터리 교체일 또는 NULL>', <기대 보고 간격(시간)>, '<기준값 메모>'
);
-- 넣은 줄을 다시 읽어 본다. 이상하면 ROLLBACK;
SELECT property_id, entity_id, name, grade, safety, power_type, connection_path, installed_on, expected_report_interval_hours
  FROM device_registry WHERE property_id = '<숙소 이름>' AND entity_id = '<HA 엔터티 ID>';
COMMIT;
```

- 안전 기기(`safety = true`)는 A급만 된다(DB가 막는다). 연기감지기처럼 손님 안전에 필요한 기기다 — 이상이 생기면 손님이 있을 때 "지금 바로 1회" 알림이 간다.
- 기기를 바꿨으면 옛 줄은 지우지 않고 `UPDATE device_registry SET lifecycle='retired', updated_at=NOW() WHERE property_id=... AND entity_id=...` 로 폐기한다(정비 기록이 그 기기를 가리킨다).
- Pi는 매시 대장을 다시 읽는다. 등록 뒤 첫 매시 점검부터 그 기기를 본다.

## 하지 않는 것

- HA에 있다고 자동으로 대장에 넣지 않는다 — 관리할 기기만 넣는다(13절 6번).
- 동작 시험을 원격 제어로 하지 않는다.
- 엔터티 ID·숙소 주소 같은 실제 값을 저장소 문서에 적지 않는다(이 문서의 `<...>`는 자리 표시다).
