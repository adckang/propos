/**
 * HA 통합시험 연결 설정. RUN_LIVE_HA=1로 실제 연결 시험을 선택한다.
 *
 * 우선순위:
 *   1. 환경변수 PROPOS_HA_BASE_URL + PROPOS_HA_TOKEN (CI / Vercel)
 *   2. src/config/propos.config.json
 */

import { isProductionHost } from '../../helpers/productionHosts.js';

const runLive = process.env.RUN_LIVE_HA === '1';
const config = runLive ? (await import('../../../src/config/privateConfig.js')).default : null;
const HOME_HA_HOST = '192.168.45.76';
const liveTarget = runLive ? process.env.PROPOS_HA_BASE_URL || config?.ha?.baseUrl || '' : '';

// 실제 HA 주소가 집 HA 가 아닌 운영 쪽 주소(운영 사이트·Pi 워처 터널·Vercel 등)를 가리키면 실장치 시험을 하지 않는다 —
// 설정 실수로 시험 스위치 요청이 운영 사이트로 가는 것보다 시험이 건너뛰어지는 쪽이 안전하다.
function unsafeHost(url) {
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    return isProductionHost(host) && host !== HOME_HA_HOST ? host : null;
  } catch { return url; }
}
export const HA_UNSAFE_TARGET = unsafeHost(liveTarget);

export const HA_BASE_URL = runLive && !HA_UNSAFE_TARGET ? liveTarget : 'http://ha.fixture.invalid';
export const HA_TOKEN = runLive && !HA_UNSAFE_TARGET ? process.env.PROPOS_HA_TOKEN || config?.ha?.token || '' : 'fixture-token';
export const HA_AVAILABLE = runLive && !HA_UNSAFE_TARGET && !!(liveTarget && HA_TOKEN);

process.env.PROPOS_HA_BASE_URL = HA_BASE_URL;
process.env.PROPOS_HA_WS_URL = HA_AVAILABLE
  ? process.env.PROPOS_HA_WS_URL || config?.ha?.wsUrl || HA_BASE_URL.replace(/^http/, 'ws') + '/api/websocket'
  : 'ws://ha.fixture.invalid/api/websocket';
process.env.PROPOS_HA_TOKEN = HA_TOKEN;
process.env.PROPOS_PI_SECRET = '';
delete process.env.PROPOS_SLACK_WEBHOOK;

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!HA_AVAILABLE || new URL(url).origin !== new URL(HA_BASE_URL).origin) {
    throw new Error('External request blocked by HA integration test isolation');
  }
  return originalFetch(url, options);
};

export const wait = ms => new Promise(r => setTimeout(r, ms));
