#!/usr/bin/env node
/**
 * occupancy-watcher-standalone.mjs
 * Pi 운영용 독립 프로세스. Vite 없이 단독으로 돌린다.
 *
 * 시작:
 *   node scripts/occupancy-watcher-standalone.mjs
 *   pm2 start scripts/occupancy-watcher-standalone.mjs --name propos-watcher
 *
 * HTTP 포트 3001 에서 상태 서빙:
 *   GET  /api/monitoring/state   → 현재 roomState + 이벤트 로그
 *   POST /api/monitoring/config  → 모니터링 설정 업데이트 (브라우저에서 호출)
 *   PUT  /api/monitoring/state   → roomState 수동 덮어쓰기
 *   POST /api/monitoring/event   → 청소·정비 요청 (센서 준비와 같은 직렬 처리)
 */

import http from 'node:http';
import { startWatcher, stopWatcher, shutdownPreparation, getMonitoringState, setMonitoringConfig, setRoomState } from '../server/occupancyWatcher.js';
import { loadProperties, saveProperties } from '../server/propertiesStore.js';
import { getHaBaseUrl, getHaToken } from '../server/haProxy.js';
import { handleMonitoringEventRequest } from '../server/monitoringEventHandler.js';
import { createUnauthenticatedLogger, decideWatcherRequest, watcherAuthStartupMessage } from '../server/watcherAuth.js';
import { installLogTimestamps } from '../server/logTimestamps.js';

// watcher.log 의 줄마다 한국 시각을 붙인다(RF-30) — 가장 먼저 설치해 시작 기록부터 시각이 붙는다
installLogTimestamps(console);

const PORT = Number(process.env.PROPOS_WATCHER_PORT ?? 3001);
// 키가 없거나 틀린 요청 기록(처리한 것·거절한 것 모두) — 같은 경로는 10분에 한 번만(인터넷의 봇이 기록 파일을 채우지 않게)
const logUnauthenticated = createUnauthenticatedLogger({
  knownPaths: new Set(['/api/monitoring/event', '/api/monitoring/state', '/api/monitoring/config', '/api/properties', '/api/camera/snapshot']),
});

// ── HTTP 서버 ─────────────────────────────────────────────────────────────────
function sendJson(res, status, body, headers = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    ...headers,
  });
  res.end(json);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return {}; }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { sendJson(res, 204, {}); return; }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  // RF-21: 서버(Vercel)만 공유키를 붙여 부른다 — 키가 없거나 틀린 요청은 기록하고, 차단 모드(기본)에선 401, 기록 모드에선 처리
  const access = decideWatcherRequest(req.headers);
  if (access !== 'allow') logUnauthenticated(req.method, url.pathname, { rejected: access === 'reject' });
  if (access === 'reject') { sendJson(res, 401, { error: 'Unauthorized' }); return; }

  if (req.method === 'POST' && url.pathname === '/api/monitoring/event') {
    await handleMonitoringEventRequest(req, res);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/monitoring/state') {
    const doorEntityIds = url.searchParams.getAll('doorEntityId');
    if (doorEntityIds.length) {
      if (access !== 'allow') { sendJson(res, 401, { error: 'Unauthorized' }); return; }
      if (doorEntityIds.length !== 1 || !/^binary_sensor\.[a-z0-9_]+$/.test(doorEntityIds[0])) {
        sendJson(res, 400, { error: 'Invalid door entity ID' });
        return;
      }
      sendJson(res, 200, getMonitoringState(doorEntityIds[0]), { 'Cache-Control': 'private, no-store' });
      return;
    }
    sendJson(res, 200, getMonitoringState());
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/monitoring/config') {
    const body = await readBody(req);
    setMonitoringConfig(body);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'PUT' && url.pathname === '/api/monitoring/state') {
    const body = await readBody(req);
    if (body.roomState) { setRoomState(body.roomState); }
    sendJson(res, 200, { ok: true });
    return;
  }

  // ── 워처 메타데이터 (Pi 파일 영구 저장, 예약 원본 아님) ─────────────────────
  if (req.method === 'GET' && url.pathname === '/api/properties') {
    sendJson(res, 200, loadProperties());
    return;
  }

  if (req.method === 'PUT' && url.pathname === '/api/properties') {
    const body = await readBody(req);
    const list = Array.isArray(body) ? body : [];
    saveProperties(list);
    sendJson(res, 200, { ok: true });
    return;
  }

  // ── 카메라 스냅샷 이미지 프록시 ───────────────────────────────────────────────
  // GET /api/camera/snapshot?path=/local/snapshots/entry_XXX.jpg
  // HA가 /config/www/snapshots/에 저장한 이미지를 브라우저에 중계
  if (req.method === 'GET' && url.pathname === '/api/camera/snapshot') {
    const imgPath = url.searchParams.get('path') ?? '';
    if (!imgPath.startsWith('/local/snapshots/') || imgPath.includes('..')) {
      sendJson(res, 400, { error: 'invalid path' });
      return;
    }
    try {
      const imgUrl = `${getHaBaseUrl()}${imgPath}`;
      const imgRes = await fetch(imgUrl, {
        headers: { Authorization: `Bearer ${getHaToken()}` },
      });
      if (!imgRes.ok) { res.writeHead(404); res.end(); return; }
      const buf = Buffer.from(await imgRes.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': imgRes.headers.get('content-type') || 'image/jpeg',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(buf);
    } catch { res.writeHead(502); res.end(); }
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, () => {
  console.log(`[PROPOS Watcher] HTTP :${PORT}`);
  // 시작할 때마다 모드를 남긴다 — 확인용으로 켠 기록 모드(PROPOS_WATCHER_AUTH_MODE=log)를 잊고 두거나, 차단 모드인데 키가 안 읽혔으면 바로 보이게(RF-21)
  console.log(watcherAuthStartupMessage());
  startWatcher();
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopWatcher();
  try { await shutdownPreparation(); }
  finally { server.close(); }
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
