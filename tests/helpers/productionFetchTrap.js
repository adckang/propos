// RF-23: `npm test`(단위·기능 시험)가 `node --import` 로 모든 테스트 파일보다 먼저 불러오는 운영 주소 차단 장치.
// 예외 주소 없이 건다 — 단위·기능 시험은 어떤 실연동도 하지 않는다. 동작은 productionFetchTrapCore.js.
import { installProductionFetchTrap } from './productionFetchTrapCore.js';

installProductionFetchTrap();
