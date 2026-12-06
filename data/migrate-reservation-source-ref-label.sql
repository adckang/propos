-- 예약 행의 출처(source_ref)에 복사된 캘린더 주소 지우기 (RF-63, 2026-12-06) — 한 번만 실행
--
-- 무엇: 서버 예약 동기화(server/cleaning/_icalSync.js)가 예약 행마다 source_ref 에 숙소의 Airbnb 캘린더 주소를
--       그대로 넣고 있었다. 그 주소는 비밀 토큰이 든 URL 이라 숙소 설정(property_cleaning_config.ical_url) 한 곳에만
--       있어야 한다(CLAUDE.md). 코드는 이름표 `ical:<숙소>` 만 넣도록 고쳤고(백필 스크립트와 같은 값),
--       이 파일은 이미 저장된 행을 같은 이름표로 바꾼다.
-- 언제: 반드시 _icalSync.js 수정이 배포된 뒤. 먼저 돌리면 다음 동기화(크론 하루 두 번·화면이 열려 있으면 15분마다·
--       예약 확정 메일)가 피드에 남은 예약에 주소를 다시 써 넣는다.
-- 왜 한 번: 동기화는 피드에 아직 있는 예약만 다시 쓴다 — 피드에서 빠진 지난 예약은 주소를 계속 들고 있다.
-- 범위: 캘린더 동기화가 만든 행(source_system='AIRBNB_ICAL') 중 source_ref 에 `://` 가 든 것만(숙소 설정의 주소는
--       앞뒤 공백을 다듬지 않고 저장되므로 맨 앞만 보지 않는다. 이름표에는 `://` 가 없다).
--       이름표·가상 숙소(SIMULATED) 행·다른 출처의 행·다른 칸은 건드리지 않는다. updated_at 도 그대로 둔다(예약 내용은 바뀌지 않았다).
-- 다시 실행해도 안전: 두 번째부터는 바꿀 행이 0개다.
-- 확인: 실행 뒤 아래 세기가 0 이어야 한다(UPDATE 와 같은 조건).
--   SELECT count(*) FROM property_reservations WHERE source_system = 'AIRBNB_ICAL' AND source_ref LIKE '%://%';
-- 연습: tests/integration/s172.reservation-source-ref-label.test.js (PGlite)
-- 운영 DB 적용: 2026-12-06, 사용자 승인 — 26행, 실행 뒤 확인 쿼리 0(error_observability.md 10.3)

BEGIN;

UPDATE property_reservations
   SET source_ref = 'ical:' || property_id
 WHERE source_system = 'AIRBNB_ICAL'
   AND source_ref LIKE '%://%';

COMMIT;
