/**
 * 캘린더 알림 구독(Calendar Watch)은 캘린더마다 따로 적는다 — DEC-37(error_observability.md 10.2).
 *
 * 갱신 날짜·실패·복구 기록(_tokenHealth.js)의 이름을 캘린더마다 나누고, 알림·아침 브리핑에는 캘린더 주소 대신
 * 그 캘린더를 쓰는 숙소 이름을 쓴다. 아침 자동 갱신·아침 브리핑·관리자 수동 등록이 같이 쓴다.
 * 캘린더 목록을 읽지 못한 날은 어느 캘린더인지 모르므로 하나로 묶은 이름(CALENDAR_WATCH_LIST)으로 알린다.
 */

/** 캘린더 목록을 읽지 못해 갱신을 못 한 날의 이름 — 목록이 다시 읽히면 "복구됨". 구독 자체의 복구로 읽히지 않게 이름표를 따로 둔다 */
export const CALENDAR_WATCH_LIST = Object.freeze({ name: 'calendar_watch_list', label: 'Calendar Watch 캘린더 목록 읽기' });

/** 아침 브리핑이 캘린더 목록을 못 읽은 날 — 캘린더별 줄 대신 */
export const CALENDAR_WATCH_UNREADABLE = '🔌 Calendar Watch 상태를 확인하지 못했어요 — 캘린더 목록을 읽지 못함';

/** 그 캘린더의 기록 이름 */
export const calendarWatchName = calendarId => `calendar_watch:${calendarId}`;

/** 알림·브리핑에 쓰는 이름 — `파주201 Calendar Watch 갱신` (숙소가 같은 캘린더를 같이 쓰면 `·`로 잇는다) */
export const calendarWatchLabel = properties => (properties?.length ? `${properties.join('·')} Calendar Watch 갱신` : 'Calendar Watch 갱신');

/**
 * 구글 캘린더가 설정된 숙소를 캘린더마다 묶는다.
 * @param {{ query: Function }} db
 * @param {{ calendarId?: string }} [options]  calendarId: 그 캘린더만
 * @returns {Promise<{ calendarId: string, properties: string[] }[]>}
 */
export async function listWatchedCalendars(db, { calendarId } = {}) {
  const { rows } = await db.query(
    `SELECT google_calendar_id, array_agg(property_id ORDER BY property_id) AS properties
       FROM property_cleaning_config
      WHERE google_calendar_id IS NOT NULL${calendarId ? ' AND google_calendar_id = $1' : ''}
      GROUP BY google_calendar_id
      ORDER BY google_calendar_id`,
    calendarId ? [calendarId] : []);
  return rows.map(row => ({ calendarId: row.google_calendar_id, properties: row.properties ?? [] }));
}
