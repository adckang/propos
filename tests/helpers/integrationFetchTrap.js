// TC-R06: `npm run test:integration` 이 모든 통합 시험 파일보다 먼저 불러오는 운영 주소 차단 장치.
// 단위 시험과 같이 운영 쪽 주소를 막되, 실연동을 명시적으로 고른 실행에서만 그 시험이 실제로 쓰는 요청을 연다.
//   RUN_LIVE_HA=1                      → 집 HA(192.168.45.76)로 가는 요청(s30 IT-001·002)
//   RUN_LIVE_DB=1 + RUN_LIVE_GOOGLE=1  → 구글 토큰 발급(POST)과 캘린더 일정 읽기(GET)만(s85)
//                                        운영 DB 접속(pg)은 fetch 가 아니라 여기서 막지 않는다.
// 그 밖의 운영 주소(운영 사이트·Pi 워처·Slack·KV, 구글 캘린더 쓰기 등)는 어떤 경우에도 막는다.
// HA 를 다른 주소(터널 등)로 쓰더라도 그 주소가 운영 쪽 주소 목록에 있으면 열지 않는다 — 환경변수 실수로
// 운영 사이트가 열리는 것보다 HA 시험이 막혀 실패하는 쪽이 안전하다.
import { installProductionFetchTrap } from './productionFetchTrapCore.js';

const HOME_HA_HOST = '192.168.45.76';
const env = process.env;
const liveHa = env.RUN_LIVE_HA === '1';
const liveGoogle = env.RUN_LIVE_DB === '1' && env.RUN_LIVE_GOOGLE === '1';

function allow(method, url) {
  if (liveHa && url.hostname === HOME_HA_HOST) return true;
  if (liveGoogle) {
    if (method === 'POST' && url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') return true;
    if (method === 'GET' && url.origin === 'https://www.googleapis.com'
      && /^\/calendar\/v3\/calendars\/[^/]+\/events$/.test(url.pathname)) return true;
  }
  return false;
}

installProductionFetchTrap({ allow });
