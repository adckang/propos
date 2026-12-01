/**
 * s85 — 실제 운영 DB의 파주201 청소 배정/담당자 연결 진단
 *
 * 읽기 전용 진단 테스트다. 기본 테스트 실행에는 포함하지 않고
 * RUN_LIVE_DB=1일 때만 실행한다.
 *
 * 목적:
 *   - cleaning_jobs.status가 ASSIGNED인지
 *   - assigned_cleaner_id가 실제로 채워져 있는지
 *   - cleaners 조인이 이름을 찾는지
 * 를 집계해서 디테일뷰의 "담당자 미정"이 화면 문제인지 DB 관계 문제인지 구분한다.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { calendarCleaningTimes, attendeeEmailsForCleaner } from '../../src/domain/calendarAssignmentDomain.js';
import { googleCalendarRead, restrictFetch } from './liveFetchGuard.js';

// 운영 DB 와 구글 캘린더를 읽기만 하는 진단 — 구글에는 토큰 발급과 캘린더 일정 읽기만 보낼 수 있다(TCR-03).
restrictFetch(googleCalendarRead, 's85');

function loadLocalEnv() {
  try {
    for (const line of readFileSync('.env.local', 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq);
      const value = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (!process.env[key]) process.env[key] = value;
    }
  } catch {
    // CI/기본 테스트에서는 .env.local 없이 skip 된다.
  }
}

loadLocalEnv();

const runLive = process.env.RUN_LIVE_DB === '1';

// 운영 DB 는 읽기 전용 거래 안에서만 조회한다 — 실수로 쓰는 문장이 들어와도 DB 가 거절한다(TCR-04, s37·s95 와 같은 방식).
async function readOnlyDb() {
  const client = new pg.Client({ connectionString: process.env.POSTGRES_URL, connectionTimeoutMillis: 8000 });
  await client.connect();
  try { await client.query('BEGIN READ ONLY'); } catch (error) { await client.end(); throw error; }
  return {
    query: (sql, params) => client.query(sql, params),
    async end() { try { await client.query('ROLLBACK'); } finally { await client.end(); } },
  };
}
const runLiveGoogle = process.env.RUN_LIVE_GOOGLE === '1';

test('실DB: 파주201 청소 작업의 담당자 연결 상태 진단', { skip: !runLive && 'RUN_LIVE_DB=1 필요 — 운영 DB 진단' }, async () => {
  assert.ok(process.env.POSTGRES_URL, 'POSTGRES_URL이 필요합니다.');
  const pool = await readOnlyDb();

  try {
    const { rows } = await pool.query(`
      SELECT
        p.property_id,
        p.name,
        p.data_origin,
        j.status,
        j.assigned_cleaner_id,
        j.google_event_id,
        c.name AS cleaner_name
      FROM property_cleaning_config p
      LEFT JOIN cleaning_jobs j ON j.property_id = p.property_id
      LEFT JOIN cleaners c ON c.id = j.assigned_cleaner_id
      WHERE (p.property_id = $1 OR p.name = $1)
        AND p.data_origin = 'REAL'
      ORDER BY j.checkout_at
    `, ['파주201']);

    const { rows: cleanerRows } = await pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE active)::int AS active,
        COUNT(*) FILTER (WHERE email IS NOT NULL AND email <> '')::int AS with_email
      FROM cleaners
    `);

    const { rows: shapeRows } = await pool.query(`
      SELECT
        COALESCE(j.source, '<null>') AS source,
        COALESCE(j.data_origin, '<null>') AS data_origin,
        j.status,
        COUNT(*)::int AS count,
        COUNT(*) FILTER (WHERE j.assigned_cleaner_id IS NOT NULL)::int AS with_cleaner_id,
        COUNT(*) FILTER (WHERE j.google_event_id IS NOT NULL)::int AS with_google_event
      FROM cleaning_jobs j
      JOIN property_cleaning_config p ON p.property_id = j.property_id
      WHERE (p.property_id = $1 OR p.name = $1)
        AND p.data_origin = 'REAL'
      GROUP BY 1, 2, 3
      ORDER BY 1, 2, 3
    `, ['파주201']);

    assert.ok(rows.length > 0, 'REAL 숙소 파주201 또는 해당 청소 작업이 없습니다.');

    const jobs = rows.filter(row => row.status != null);
    const assigned = jobs.filter(row => ['ASSIGNED', 'COMPLETED'].includes(row.status));
    const assignedWithoutId = assigned.filter(row => !row.assigned_cleaner_id);
    const assignedWithoutName = assigned.filter(row => row.assigned_cleaner_id && !row.cleaner_name);
    const assignedWithName = assigned.filter(row => row.cleaner_name);

    // 민감한 예약/이메일/식별자는 출력하지 않고 집계만 남긴다.
    console.log(JSON.stringify({
      propertyRows: rows.length,
      jobRows: jobs.length,
      assigned: assigned.length,
      assignedWithoutId: assignedWithoutId.length,
      assignedWithoutName: assignedWithoutName.length,
      assignedWithName: assignedWithName.length,
      cleaners: cleanerRows[0],
      assignedWithGoogleEvent: assigned.filter(row => row.google_event_id).length,
      jobShapes: shapeRows,
      statuses: [...new Set(jobs.map(row => row.status))].sort(),
    }));

    assert.equal(assignedWithoutId.length, 0,
      `배정 완료 ${assigned.length}건 중 ${assignedWithoutId.length}건의 담당자 ID가 비어 있습니다.`);
    assert.equal(assignedWithoutName.length, 0,
      `담당자 ID가 있지만 이름을 조회할 수 없는 배정이 ${assignedWithoutName.length}건입니다.`);
  } finally {
    await pool.end();
  }
});

test('실Google API: 파주201 배정 이벤트의 참석자 순서와 cleaners 이메일 매칭 진단', { skip: (!runLive || !runLiveGoogle) && 'RUN_LIVE_DB=1 과 RUN_LIVE_GOOGLE=1 필요 — 운영 DB·구글 캘린더 진단' }, async () => {
  assert.ok(process.env.POSTGRES_URL, 'POSTGRES_URL이 필요합니다.');
  assert.ok(process.env.GOOGLE_CLIENT_ID, 'GOOGLE_CLIENT_ID가 필요합니다.');
  assert.ok(process.env.GOOGLE_CLIENT_SECRET, 'GOOGLE_CLIENT_SECRET가 필요합니다.');
  const refreshToken = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN || process.env.GOOGLE_REFRESH_TOKEN;
  assert.ok(refreshToken, 'Calendar refresh token이 필요합니다.');

  const pool = await readOnlyDb();
  try {
    const { rows: [property] } = await pool.query(`
      SELECT google_calendar_id,
             MIN(j.checkout_at) AS min_checkout,
             MAX(j.checkout_at) AS max_checkout
      FROM property_cleaning_config p
      JOIN cleaning_jobs j ON j.property_id = p.property_id
      WHERE (p.property_id = $1 OR p.name = $1)
        AND p.data_origin = 'REAL'
        AND j.status IN ('ASSIGNED', 'COMPLETED')
      GROUP BY google_calendar_id
      LIMIT 1
    `, ['파주201']);
    assert.ok(property?.google_calendar_id, '파주201의 Google Calendar ID가 없습니다.');

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const tokenBody = await tokenResponse.json();
    assert.ok(
      tokenResponse.ok && tokenBody.access_token,
      `Google token 발급 실패 (${tokenResponse.status}, ${tokenBody.error ?? 'unknown'}: ${tokenBody.error_description ?? 'no description'})`
    );

    const timeMin = new Date(new Date(property.min_checkout).getTime() - 24 * 3600_000).toISOString();
    const timeMax = new Date(new Date(property.max_checkout).getTime() + 24 * 3600_000).toISOString();
    const params = new URLSearchParams({
      timeMin,
      timeMax,
      singleEvents: 'true',
      showDeleted: 'false',
      maxResults: '250',
    });
    const calendarEvents = [];
    let nextPageToken;
    do {
      if (nextPageToken) params.set('pageToken', nextPageToken);
      const eventsResponse = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(property.google_calendar_id)}/events?${params}`,
        { headers: { Authorization: `Bearer ${tokenBody.access_token}` } },
      );
      const eventsBody = await eventsResponse.json();
      assert.ok(eventsResponse.ok, `Google Calendar 조회 실패 (${eventsResponse.status})`);
      calendarEvents.push(...(eventsBody.items ?? []));
      nextPageToken = eventsBody.nextPageToken;
    } while (nextPageToken);

    const { rows: cleanerRows } = await pool.query(
      `SELECT lower(trim(email)) AS email FROM cleaners WHERE email IS NOT NULL AND email <> ''`
    );
    const cleanerEmails = new Set(cleanerRows.map(row => row.email));
    const events = calendarEvents
      .filter(event => event.extendedProperties?.private?.propos !== 'blocker')
      .filter(event => Array.isArray(event.attendees) && event.attendees.length > 0);
    const firstMatches = events.filter(event => cleanerEmails.has(String(event.attendees[0].email ?? '').toLowerCase())).length;
    const anyMatches = events.filter(event => event.attendees.some(attendee => cleanerEmails.has(String(attendee.email ?? '').toLowerCase()))).length;
    const firstMissesButAnyMatches = events.filter(event =>
      !cleanerEmails.has(String(event.attendees[0].email ?? '').toLowerCase()) &&
      event.attendees.some(attendee => cleanerEmails.has(String(attendee.email ?? '').toLowerCase()))
    ).length;

    // 날짜가 같다는 이유로 다른 예약을 연결하지 않는다. 저장된 이벤트 ID와 원본 시각을 검수한다.
    const { rows: assignedJobs } = await pool.query(`
      SELECT j.google_event_id,j.checkout_at,j.cleaning_start_at,j.cleaning_end_at,c.email
      FROM cleaning_jobs j LEFT JOIN cleaners c ON c.id=j.assigned_cleaner_id
      WHERE j.property_id=$1 AND j.data_origin='REAL' AND j.status='ASSIGNED'
    `, ['파주201']);
    assert.ok(assignedJobs.length > 0, '원본과 대조할 배정 작업이 없습니다.');
    let matchingTimes = 0;
    for (const job of assignedJobs) {
      const event = events.find(item => item.id === job.google_event_id);
      assert.ok(event && event.status !== 'cancelled', '배정 작업이 현재 유효한 Google 이벤트와 연결되지 않았습니다.');
      const emails = attendeeEmailsForCleaner(event.attendees, event.organizer?.email);
      assert.ok(emails.includes(job.email?.trim().toLowerCase()), '배정 담당자와 Google 참석자가 다릅니다.');
      const times = calendarCleaningTimes(event, job.checkout_at);
      assert.ok(times, 'Google 청소 예약 시각이 유효하지 않거나 체크아웃과 충돌합니다.');
      assert.equal(new Date(job.cleaning_start_at).toISOString(), times.cleaning_start_at, 'DB 청소 시작과 Google 예약 시작이 다릅니다.');
      assert.equal(new Date(job.cleaning_end_at).toISOString(), times.cleaning_end_at, 'DB 청소 종료와 Google 예약 종료가 다릅니다.');
      matchingTimes++;
    }

    console.log(JSON.stringify({
      calendarEventsWithAttendees: events.length,
      cleanersWithEmail: cleanerEmails.size,
      firstAttendeeMatchesCleaner: firstMatches,
      anyAttendeeMatchesCleaner: anyMatches,
      firstAttendeeMissesButLaterAttendeeMatches: firstMissesButAnyMatches,
      assignedJobsMatchedToSourceTimes: matchingTimes,
    }));
  } finally {
    await pool.end();
  }
});
