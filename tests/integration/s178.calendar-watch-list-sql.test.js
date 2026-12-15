// PGLITE_TEST_ROOT=<pglite 설치 폴더> node --test tests/integration/s178.calendar-watch-list-sql.test.js
// 또는 격리된 CLEANING_TEST_DATABASE_URL. 운영 DB·구글 캘린더는 쓰지 않는다.
//
// s178 — 캘린더 알림 구독(Calendar Watch)은 캘린더마다 따로 적는다(DEC-37, error_observability.md 10.2).
// 아침 자동 갱신·아침 브리핑·관리자 수동 등록이 구글 캘린더가 설정된 숙소를 캘린더마다 묶어 읽는다 —
// 알림에는 캘린더 주소 대신 그 캘린더를 쓰는 숙소 이름이 간다. 이 시험은 그 묶음을 실제 SQL로 읽어 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCleaningSqlFixture } from '../helpers/cleaningDeliveryFixture.js';
import { listWatchedCalendars } from '../../server/cleaning/_calendarWatch.js';

const enabled = !!(process.env.PGLITE_TEST_ROOT || process.env.CLEANING_TEST_DATABASE_URL);

test('구글 캘린더가 있는 숙소만, 캘린더마다 숙소 이름을 묶어 — 같은 캘린더를 쓰는 숙소는 한 줄, 한 캘린더만 물을 수도 있다', { skip: !enabled }, async () => {
  const f = await createCleaningSqlFixture();
  try {
    await f.pool.query(`UPDATE property_cleaning_config SET google_calendar_id='cal-b@group.calendar.google.com' WHERE property_id='fixture-property'`);
    for (const [id, cal] of [['논현F', 'cal-b@group.calendar.google.com'], ['파주201', 'cal-a@group.calendar.google.com'], ['캘린더 없음', null], ['논현E', 'cal-b@group.calendar.google.com']]) {
      await f.pool.query(`INSERT INTO property_cleaning_config(property_id,name,google_calendar_id,data_origin) VALUES($1,$1,$2,'REAL')`, [id, cal]);
    }
    assert.deepEqual(await listWatchedCalendars(f.pool), [
      { calendarId: 'cal-a@group.calendar.google.com', properties: ['파주201'] },
      { calendarId: 'cal-b@group.calendar.google.com', properties: ['fixture-property', '논현E', '논현F'] },
    ]);
    assert.deepEqual(await listWatchedCalendars(f.pool, { calendarId: 'cal-a@group.calendar.google.com' }),
      [{ calendarId: 'cal-a@group.calendar.google.com', properties: ['파주201'] }]);
    assert.deepEqual(await listWatchedCalendars(f.pool, { calendarId: 'cal-unknown' }), []);
  } finally { await f.close(); }
});
