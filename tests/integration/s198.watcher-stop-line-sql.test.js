// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s198.watcher-stop-line-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·Pi·Slack 은 쓰지 않는다(Pi 응답은 가짜).
//
// s198 — 감시 멈춤 한 줄의 "마지막 Pi 기록"을 실제 SQL 로 (기기 DM-Q1, 2026-12-29 사용자 결정).
//
// 사용자 상황: Pi가 12-20 15:00 뒤로 기록을 보내지 않는데, 서버는 그 뒤에도 같은 숙소에 문제 기록(청소 미배정 등)을 쓴다.
// 그 서버 기록을 "마지막 Pi 기록"으로 세면 줄이 "마지막 기록 12-28"이라고 적어 Pi가 어제까지 살아 있던 것처럼 보인다.
// 가상 숙소(SIMULATED)의 기록도 실제 Pi가 아니다. 실제 이벤트 표·insertEvent 로 넣고 진짜 SQL 로 고른다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { insertEvent } from '../../src/infrastructure/eventRepository.js';
import { watcherStopLines } from '../../server/watcherLiveness.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);
const eventSchema = readFileSync(new URL('../../data/schema.sql', import.meta.url), 'utf8');
const ENV = { PROPOS_WATCHER_URL: 'https://watcher.invalid', PROPOS_PI_SECRET: 'fixture-pi-secret' };
const down = async () => { throw new TypeError('fetch failed'); };

test('마지막 Pi 기록 — Pi가 보낸 실제 숙소 기록만, 가장 늦게 받은 것', { skip: !enabled }, async t => {
  const fixture = await createCleaningSqlFixture();
  t.after(() => fixture.close());
  const db = fixture.pool;
  await fixture.engine.exec(eventSchema.slice(eventSchema.indexOf('CREATE TABLE IF NOT EXISTS events')));
  await db.query(`INSERT INTO property_cleaning_config(property_id,name,data_origin)
    VALUES('second-property','Second Property','REAL'),('simulated-property','Simulated Property','SIMULATED')`);

  async function store(propertyId, type, receivedAt, sourceSystem) {
    const id = randomUUID();
    const event = { id, property_id: propertyId, type, device_time: new Date(receivedAt), source_ref: `fixture:${id}` };
    if (sourceSystem) event.source_system = sourceSystem; // 없으면 옛 Pi 요청처럼 기본 출처(HA_WATCHER)
    const { id: stored } = await insertEvent(db, event, false);
    await db.query('UPDATE events SET server_time=$2 WHERE id=$1', [stored, receivedAt]);
  }

  // fixture-property: Pi 마지막 기록 12-20 15:00 KST, 그 뒤엔 서버가 쓴 문제 기록만
  await store('fixture-property', 'scheduled_cleaning_started', '2026-12-20T03:00:00Z', 'HA_WATCHER');
  await store('fixture-property', 'scheduled_cleaning_finished', '2026-12-20T06:00:00Z');
  await store('fixture-property', 'cleaning_unassigned_at_start', '2026-12-28T03:00:00Z', 'PROPOS_CLEANING');
  // second-property: Pi 기록이 더 늦다(12-27 10:30 KST)
  await store('second-property', 'scheduled_checkout_reached', '2026-12-27T01:30:00Z', 'HA_WATCHER');
  // 가상 숙소는 Pi 기록 모양이어도 세지 않는다
  await store('simulated-property', 'scheduled_checkout_reached', '2026-12-28T02:00:00Z', 'HA_WATCHER');

  const lines = await watcherStopLines(db, { env: ENV, fetchImpl: down, log: () => {} });
  // 앞의 "…에 처음 확인"은 이번에 연 워처 응답 항목(DM-23)의 시각이다 — 그 SQL 은 s199 통합 시험이 본다
  assert.deepEqual(lines.map(line => line.match(/^⚠ (\S+) 감시가 멈춰 있어요 — Pi가 응답하지 않아요\((?:[^·)]+ · )?마지막 Pi 기록 ([^)]+)\)/)?.slice(1)), [
    ['fixture-property', '12-20 15:00'],
    ['second-property', '12-27 10:30'],
  ]);
});
