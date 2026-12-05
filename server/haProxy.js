import CFG from "../src/config/privateConfig.js";

const HA_BASE = CFG.ha.baseUrl;
const HA_TOKEN = CFG.ha.token;

export function getHaBaseUrl() {
  return HA_BASE;
}

export function getHaWsUrl() {
  if (CFG.ha.wsUrl) return CFG.ha.wsUrl;
  return HA_BASE.replace(/^https/, 'wss').replace(/^http/, 'ws') + '/api/websocket';
}

export function getHaToken() {
  return HA_TOKEN;
}

function getHeaders() {
  return {
    Authorization: `Bearer ${HA_TOKEN}`,
    "Content-Type": "application/json",
  };
}

async function parseJsonSafe(response) {
  return response.json().catch(() => null);
}

async function parseTextSafe(response) {
  return response.text().catch(() => "");
}

export async function callHaService(domain, service, data = {}, options = {}) {
  if (!domain) throw new Error("domain is required");
  if (!service) throw new Error("service is required");

  const response = await fetch(`${HA_BASE}/api/services/${domain}/${service}`, {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify(data),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!response.ok) {
    const text = await parseTextSafe(response);
    throw new Error(`HA ${response.status}: ${text}`);
  }

  return (await parseJsonSafe(response)) ?? {};
}

export async function getHaState(entityId, options = {}) {
  if (!entityId) throw new Error("entityId is required");

  const response = await fetch(`${HA_BASE}/api/states/${entityId}`, {
    headers: {
      Authorization: `Bearer ${HA_TOKEN}`,
    },
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!response.ok) {
    return null;
  }

  return await parseJsonSafe(response);
}

export async function renderHaTemplate(template, { signal } = {}) {
  if (!template) throw new Error("template is required");
  const response = await fetch(`${HA_BASE}/api/template`, {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify({ template }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const text = await parseTextSafe(response);
    throw new Error(`HA template ${response.status}: ${text}`);
  }
  return response.text();
}

export async function getHaHistory(entityId, startIso) {
  const path = `/api/history/period/${encodeURIComponent(startIso)}?filter_entity_id=${encodeURIComponent(entityId)}&minimal_response=true&no_attributes=true`;
  const response = await fetch(`${HA_BASE}${path}`, { headers: getHeaders() });
  if (!response.ok) return [];
  const data = await parseJsonSafe(response);
  return Array.isArray(data) && Array.isArray(data[0]) ? data[0] : [];
}

// 히스토리 재처리용 — 속성(device_class, friendly_name 등) 포함
export async function getHaHistoryFull(entityId, startIso) {
  const path = `/api/history/period/${encodeURIComponent(startIso)}?filter_entity_id=${encodeURIComponent(entityId)}`;
  const response = await fetch(`${HA_BASE}${path}`, { headers: getHeaders() });
  if (!response.ok) return [];
  const data = await parseJsonSafe(response);
  return Array.isArray(data) && Array.isArray(data[0]) ? data[0] : [];
}

export async function getHaAllStates() {
  const response = await fetch(`${HA_BASE}/api/states`, { headers: getHeaders() });
  if (!response.ok) return [];
  const data = await parseJsonSafe(response);
  return Array.isArray(data) ? data : [];
}

export async function getHaServices(options = {}) {
  const response = await fetch(`${HA_BASE}/api/services`, { headers: getHeaders(), ...options });
  if (!response.ok) throw new Error('HA service registry unavailable');
  const data = await parseJsonSafe(response);
  return Array.isArray(data) ? data : [];
}

export async function getHaStates(entityIds, options = {}) {
  if (!Array.isArray(entityIds)) {
    throw new Error("entityIds must be an array");
  }

  const uniqueIds = [...new Set(entityIds.filter(Boolean))];
  const entries = await Promise.all(
    uniqueIds.map(async entityId => [entityId, await getHaState(entityId, options)])
  );

  return Object.fromEntries(entries);
}

// 기기 점검(docs/device_maintenance.md 11.3) — 여러 기기의 최근 상태 변화(값·시각만). 실패하면 예외를 던져 "측정 불가"로 남긴다.
export async function getHaHistoryMinimal(entityIds, startIso, options = {}) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean))];
  if (!ids.length) return {};
  const path = `/api/history/period/${encodeURIComponent(startIso)}?filter_entity_id=${encodeURIComponent(ids.join(','))}&minimal_response=true&no_attributes=true`;
  const response = await fetch(`${HA_BASE}${path}`, { headers: getHeaders(), ...(options.signal ? { signal: options.signal } : {}) });
  if (!response.ok) throw new Error(`HA history ${response.status}`);
  const data = await parseJsonSafe(response);
  if (!Array.isArray(data)) throw new Error('HA history 형식 오류');
  const byEntity = {};
  for (const series of data) {
    const entityId = Array.isArray(series) ? series[0]?.entity_id : null; // minimal_response: 첫 줄에만 entity_id 가 있다
    if (entityId) byEntity[entityId] = series.map(s => ({ state: s.state, last_changed: s.last_changed }));
  }
  return byEntity;
}

// 기기 점검 — HA 장기 통계(숫자 센서). 배터리 % 의 하루값처럼 10일이 지나도 남는 값. WebSocket 한 번 열고 닫는다.
export function getHaStatistics(statisticIds, { startTime, period = 'day', types = ['mean'], timeoutMs = 15_000 } = {}) {
  const ids = [...new Set((statisticIds ?? []).filter(Boolean))];
  if (!ids.length) return Promise.resolve({});
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(getHaWsUrl());
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('HA 통계 응답 시간 초과')), timeoutMs);
    ws.addEventListener('message', event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: HA_TOKEN }));
      else if (msg.type === 'auth_invalid') finish(new Error('HA 토큰 인증 실패'));
      else if (msg.type === 'auth_ok') {
        ws.send(JSON.stringify({ id: 1, type: 'recorder/statistics_during_period', start_time: startTime, statistic_ids: ids, period, types }));
      } else if (msg.type === 'result' && msg.id === 1) {
        if (msg.success && msg.result && typeof msg.result === 'object') finish(null, msg.result);
        else finish(new Error('HA 통계 요청 실패'));
      }
    });
    ws.addEventListener('error', () => finish(new Error('HA 통계 연결 오류')));
    ws.addEventListener('close', () => finish(new Error('HA 통계 연결이 닫혔어요')));
  });
}
