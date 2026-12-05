-- 기기 유지보수 2단계 — 기기 대장·건강 기록·점검 실행 기록·정비 항목 (docs/device_maintenance.md 6·10·11·16절).
--
-- 추가만 하는 마이그레이션이다. 기존 표는 바꾸지 않는다. 다시 실행해도 같은 결과다(IF NOT EXISTS).
-- 숙소를 가리키는 칸은 모두 ON UPDATE CASCADE(숙소 이름 변경을 따라감, D-016·D-032).
-- 숙소를 지울 때: 설정인 기기 대장은 같이 지우고(ON DELETE CASCADE), 이력인 실행 기록·건강 기록·정비 항목은
-- 남아 있으면 숙소 삭제를 막는다(기본값 — events·cleaning_jobs·자동화 이상 기록과 같은 삭제 방어, D-032).
-- 허브(집 Pi·HA·워처) 기록은 그 허브가 맡는 숙소 이름으로 남긴다 — 지금은 파주201 하나(13절 6번).

-- 기기 대장(6.1): 관리하는 기기 하나 = 한 줄. HA 에 있다고 자동으로 들어오지 않는다(DM-19 가 "등록 필요"를 알린다).
CREATE TABLE IF NOT EXISTS device_registry (
  property_id                    TEXT NOT NULL REFERENCES property_cleaning_config(property_id) ON UPDATE CASCADE ON DELETE CASCADE,
  entity_id                      TEXT NOT NULL CHECK (entity_id ~ '^[a-z_]+\.[a-z0-9_]+$'),
  name                           TEXT NOT NULL CHECK (btrim(name) <> ''),
  role                           TEXT,
  grade                          TEXT NOT NULL CHECK (grade IN ('A','B','C','HUB','REFERENCE')),
  safety                         BOOLEAN NOT NULL DEFAULT false,
  -- 허브 점검이 이 기기의 값을 어디에 쓰는지: Pi 저전압(DM-12) · Pi 온도(DM-13) · HA 백업(DM-16) · 게이트웨이 문제(DM-15)
  hub_signal                     TEXT CHECK (hub_signal IN ('pi_power','pi_temperature','ha_backup','gateway_problem')),
  power_type                     TEXT NOT NULL CHECK (power_type IN ('battery','mains','adapter')),
  battery_spec                   TEXT,
  battery_entity_id              TEXT CHECK (battery_entity_id ~ '^[a-z_]+\.[a-z0-9_]+$'),
  tamper_entity_id               TEXT CHECK (tamper_entity_id ~ '^[a-z_]+\.[a-z0-9_]+$'),
  related_entity_ids             TEXT[] NOT NULL DEFAULT '{}',
  connection_path                TEXT NOT NULL CHECK (connection_path IN ('tuya_cloud','smartthings_cloud','zigbee_gateway','wifi_direct','pi_local','other')),
  power_switch_entity_id         TEXT CHECK (power_switch_entity_id ~ '^[a-z_]+\.[a-z0-9_]+$'),
  installed_on                   DATE,
  battery_replaced_on            DATE,
  last_battery_life_days         INT CHECK (last_battery_life_days > 0),
  expected_report_interval_hours NUMERIC CHECK (expected_report_interval_hours > 0),
  lifecycle                      TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active','maintenance','retired')),
  note                           TEXT,
  created_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (property_id, entity_id),
  CHECK (NOT safety OR grade = 'A'),
  CHECK (hub_signal IS NULL OR grade = 'HUB')
);

-- 점검 실행 기록(11.3·11.4): 실행 한 번 = 한 줄. 받은 시각(received_at, 서버 시계)이 감시의 감시(DM-18)의 기준이다 —
-- Pi 가 적은 시각(started_at)을 쓰지 않으므로 Pi 시계가 어긋나도 판정이 틀어지지 않는다.
CREATE TABLE IF NOT EXISTS device_check_runs (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id        TEXT NOT NULL REFERENCES property_cleaning_config(property_id) ON UPDATE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('hourly','daily','server')),
  started_at         TIMESTAMPTZ NOT NULL,
  received_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checks_total       INT NOT NULL CHECK (checks_total >= 0),
  ok_count           INT NOT NULL CHECK (ok_count >= 0),
  warn_count         INT NOT NULL CHECK (warn_count >= 0),
  action_count       INT NOT NULL CHECK (action_count >= 0),
  unmeasurable_count INT NOT NULL CHECK (unmeasurable_count >= 0),
  excluded_count     INT NOT NULL CHECK (excluded_count >= 0),
  device_count       INT NOT NULL CHECK (device_count >= 0),
  -- 결과를 정비 항목에 반영했는지 — 늦게 도착한 옛 실행은 기록만 남기고 항목을 바꾸지 않는다
  applied            BOOLEAN NOT NULL DEFAULT false,
  source_ref         TEXT NOT NULL UNIQUE CHECK (btrim(source_ref) <> ''),
  CHECK (checks_total = ok_count + warn_count + action_count + unmeasurable_count + excluded_count)
);

CREATE INDEX IF NOT EXISTS device_check_runs_property_received_idx
  ON device_check_runs(property_id, received_at DESC);

-- 건강 기록(13절 1번): 상태가 바뀔 때 한 줄(change) + 기기마다 하루 요약 한 줄(daily).
-- HA 는 켜짐/꺼짐·끊김 기록을 약 10일 뒤 지우므로, 원인을 가리는 데 필요한 기록은 여기에만 남는다.
CREATE TABLE IF NOT EXISTS device_health_records (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id TEXT NOT NULL REFERENCES property_cleaning_config(property_id) ON UPDATE CASCADE,
  target_ref  TEXT NOT NULL CHECK (btrim(target_ref) <> ''),
  kind        TEXT NOT NULL CHECK (kind IN ('change','daily')),
  observed_at TIMESTAMPTZ NOT NULL,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
  source_ref  TEXT NOT NULL UNIQUE CHECK (btrim(source_ref) <> ''),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS device_health_records_target_idx
  ON device_health_records(property_id, target_ref, observed_at DESC);

-- 정비 항목(10.2): 문제 하나 = 한 줄 + 상태 변화 이력(history). 같은 문제는 진행 중인 항목 하나로 둔다(아래 부분 유일 색인).
-- 끝난 항목은 다시 열지 않고, 30일 안 재발은 새 항목이 recurrence_of 로 잇는다.
CREATE TABLE IF NOT EXISTS device_maintenance_items (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id    TEXT NOT NULL REFERENCES property_cleaning_config(property_id) ON UPDATE CASCADE,
  target_ref     TEXT NOT NULL CHECK (btrim(target_ref) <> ''),
  check_id       TEXT NOT NULL CHECK (check_id ~ '^DM-[0-9]{2}$'),
  status         TEXT NOT NULL CHECK (status IN ('open','scheduled','acted','deferred','confirmed','auto_recovered')),
  verdict        TEXT NOT NULL CHECK (verdict IN ('warn','action')),
  reason         TEXT NOT NULL CHECK (btrim(reason) <> ''),
  todo           TEXT,
  opened_at      TIMESTAMPTZ NOT NULL,
  last_seen_at   TIMESTAMPTZ NOT NULL,
  due_at         TIMESTAMPTZ,
  scheduled_for  TIMESTAMPTZ,
  deferred_until TIMESTAMPTZ,
  defer_reason   TEXT,
  acted_at       TIMESTAMPTZ,
  close_cause    TEXT CHECK (close_cause IN ('battery_replaced','reconnected','relocated','power_replaced','turned_off_by_person','unknown')),
  note           TEXT,
  closed_at      TIMESTAMPTZ,
  recurrence_of  UUID REFERENCES device_maintenance_items(id) ON DELETE SET NULL,
  history        JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(history) = 'array'),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status IN ('confirmed','auto_recovered')) = (closed_at IS NOT NULL)),
  CHECK (status <> 'deferred' OR (deferred_until IS NOT NULL AND defer_reason IS NOT NULL AND btrim(defer_reason) <> '')),
  CHECK (status NOT IN ('acted','confirmed') OR (acted_at IS NOT NULL AND close_cause IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS device_maintenance_items_live_unique
  ON device_maintenance_items(property_id, target_ref, check_id)
  WHERE status IN ('open','scheduled','acted','deferred');

CREATE INDEX IF NOT EXISTS device_maintenance_items_closed_idx
  ON device_maintenance_items(property_id, target_ref, check_id, closed_at DESC)
  WHERE closed_at IS NOT NULL;
