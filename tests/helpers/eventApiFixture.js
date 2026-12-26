import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { parse } from '@babel/parser';
import * as validation from '../../src/domain/eventValidation.js';
import { insertEvent } from '../../src/infrastructure/eventRepository.js';
import { DATA_PROFILE } from '../../src/config/dataProfile.js';
import {
  DEVICE_OFFLINE_ANOMALY_EVENT_TYPES,
  GUEST_COMPLAINT_SENSOR_EVENT_TYPES,
  NOISE_ANOMALY_EVENT_TYPES,
  OPERATOR_ALERT_EVENT_TYPES,
  VACANT_ENERGY_ANOMALY_EVENT_TYPES,
} from '../../src/config/eventTypes.js';
import { hasWatcherSecret } from '../../server/watcherAuth.js';
import { sendInternalError } from '../../server/observability/httpBoundary.js';
import { pgConnectionString } from '../../server/db/pgConnectionString.js';
import { takeRequestId } from './errorEnvelope.js';

const source = readFileSync(new URL('../../api/events/[...slug].js', import.meta.url), 'utf8');
const declarations = parse(source, { sourceType: 'module' }).program.body.map(node => node.declaration ?? node);
function actual(name, dependencies = {}) {
  const node = declarations.find(node => node.type === 'FunctionDeclaration' && node.id?.name === name);
  assert.ok(node, `Actual API function ${name} must exist`);
  return new Function(...Object.keys(dependencies), `return (${source.slice(node.start, node.end)});`)(...Object.values(dependencies));
}

export const event = {
  id: '123e4567-e89b-42d3-a456-426614174000', property_id: 'fixture-ingestion-property',
  type: 'check_in_detected', device_time: '2026-11-09T03:00:00.000Z',
};
export async function request(action, body, { duplicate = false, secret = 'fixture-key', serverSecret = 'fixture-key', demo = false, raw, notifyFails = false,
  noiseResult = null, vacantEnergyResult = null, deviceOfflineResult = null, guestComplaintResult = null, checkoutPushFails = false } = {}) {
  const calls = [], notices = [], cache = [], noiseSignals = [], vacantEnergySignals = [], deviceOfflineSignals = [], guestComplaintSignals = [];
  const checkoutPushes = []; // 퇴실 기록을 받은 뒤 워처에 다음 예약을 보낸 호출(PREP-07) — 실제 전달 함수는 s125·s193 이 따로 본다
  let allocations = 0;
  const db = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('INSERT INTO events')) return { rows: !duplicate ? [{ id: params[0] }] : [] };
      if (sql.includes('SELECT id FROM events WHERE property_id=')) {
        return { rows: [{ id: '15300000-0000-4000-8000-000000000001' }] };
      }
      return { rows: [] };
    },
    async end() { this.ended = true; },
  };
  const handler = actual('handler', {
    Pool: class { constructor() { allocations++; return db; } }, pgConnectionString,
    process: { env: serverSecret == null ? {} : { PROPOS_PI_SECRET: serverSecret } }, DATA_PROFILE,
    resolveServerDataProfile: () => demo ? DATA_PROFILE.DEMO : DATA_PROFILE.HYBRID,
    readBody: actual('readBody'), sendJson: actual('sendJson'), ensureTable: actual('ensureTable'), sendInternalError,
    randomUUID, ...validation, insertEvent, hasWatcherSecret, OPERATOR_ALERT_EVENT_TYPES,
    kv: { async set(...args) { cache.push(args); }, async del(...args) { cache.push(args); } },
    NOISE_ANOMALY_EVENT_TYPES, VACANT_ENERGY_ANOMALY_EVENT_TYPES, DEVICE_OFFLINE_ANOMALY_EVENT_TYPES, GUEST_COMPLAINT_SENSOR_EVENT_TYPES,
    reconcileNoiseSignal: async (...args) => {
      noiseSignals.push(args);
      if (!noiseResult) throw new Error('Unexpected noise anomaly signal');
      if (noiseResult instanceof Error) throw noiseResult; // 실제 이상 처리 함수가 던진 오류를 그대로 — API 가 어떻게 답하는지 본다
      return noiseResult;
    },
    reconcileVacantEnergySignal: async (...args) => {
      vacantEnergySignals.push(args);
      if (!vacantEnergyResult) throw new Error('Unexpected vacant energy anomaly signal');
      if (vacantEnergyResult instanceof Error) throw vacantEnergyResult; // 실제 이상 처리 함수가 던진 오류를 그대로 — API 가 어떻게 답하는지 본다
      return vacantEnergyResult;
    },
    reconcileDeviceOfflineSignal: async (...args) => {
      deviceOfflineSignals.push(args);
      if (!deviceOfflineResult) throw new Error('Unexpected device offline anomaly signal');
      if (deviceOfflineResult instanceof Error) throw deviceOfflineResult; // 실제 이상 처리 함수가 던진 오류를 그대로 — API 가 어떻게 답하는지 본다
      return deviceOfflineResult;
    },
    reconcileGuestComplaintSensorSignal: async (...args) => {
      guestComplaintSignals.push(args);
      if (!guestComplaintResult) throw new Error('Unexpected guest complaint sensor signal');
      if (guestComplaintResult instanceof Error) throw guestComplaintResult; // 실제 이상 처리 함수가 던진 오류를 그대로 — API 가 어떻게 답하는지 본다
      return guestComplaintResult;
    },
    notifyEvent: async (...args) => { notices.push(args); if (notifyFails) throw new Error('fixture Slack down'); return { sent: true }; },
    pushReservationAfterCheckout: async (...args) => {
      checkoutPushes.push({ args, afterInsert: calls.some(call => call.sql.includes('INSERT INTO events')) });
      if (checkoutPushFails) throw new Error('fixture watcher push crashed');
      return [];
    },
    requireScope: () => { throw new Error('Pi writes cannot depend on a browser session'); },
    console: { error() {} },
  });
  const req = Readable.from([Buffer.from(raw ?? JSON.stringify(body))]);
  Object.assign(req, { method: 'POST', url: `/api/events${action ? `/${action}` : ''}`, query: {}, headers: secret == null ? {} : { 'x-pi-secret': secret } });
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
  await handler(req, res);
  res.body = takeRequestId(res.body);
  if (allocations) assert.equal(db.ended, true);
  return { res, calls, notices, cache, noiseSignals, vacantEnergySignals, deviceOfflineSignals, guestComplaintSignals, allocations, checkoutPushes };
}

