/**
 * 기기 관리 화면 — docs/device_maintenance.md 10.5 ②(4단계).
 *
 * 점진적 공개: 숙소마다 ① 안심 줄 한 줄(문제가 없으면 여기서 끝) → ② 펼치면 정비 목록(급한 순, 증상·추정 원인·할 일·날짜,
 * 예정·조치함·보류) → ③ 기기 목록(등급, 연결, 배터리 막대, 최근 원인) → ④ 월간 기기 점검(10.5 ③, 지난달·이번 달 일곱 줄).
 * 값은 서버가 계산한다(deviceMaintenanceScreenDomain). 이 화면은 그리기와 누른 일 보내기만 한다.
 * 기기를 켜고 끄는 일은 없다 — 정비 기록만 바꾼다. Home Assistant 를 부르지 않는다.
 */
import { useCallback, useEffect, useState } from 'react';
import Toast from '../../utils/toast';
import { CLOSE_CAUSES } from '../../domain/deviceMaintenanceItemDomain.js';
import { OPERATOR_ACTIONS, OPERATOR_ACTION_LIMITS, dateInputBounds } from '../../domain/deviceMaintenanceScreenDomain.js';
import { kstMonthOf, previousKstMonth } from '../../domain/deviceMonthlyReportDomain.js';

const API = '/api/events/device-maintenance';

const TONE = {
  ok: { dot: '#059669', text: '#065f46', bg: '#ecfdf5', border: '#a7f3d0' },
  stopped: { dot: '#dc2626', text: '#991b1b', bg: '#fef2f2', border: '#fecaca' },
  none: { dot: '#94a3b8', text: '#475569', bg: '#f8fafc', border: '#e2e8f0' },
};
const VERDICT_COLOR = { action: '#dc2626', warn: '#d97706' };
const BATTERY_COLOR = { danger: '#dc2626', warn: '#d97706', ok: '#059669', unknown: '#94a3b8' };
const CONNECTION = {
  connected: { label: '연결됨', color: '#059669', live: true },
  disconnected: { label: '끊김', color: '#dc2626', live: true },
  unknown: { label: '기록 없음', color: '#94a3b8', live: false },
};
const ACTION_BUTTON = {
  schedule: { bg: '#eff6ff', border: '#93c5fd', color: '#1d4ed8' },
  act: { bg: '#ecfdf5', border: '#6ee7b7', color: '#047857' },
  defer: { bg: '#f8fafc', border: '#cbd5e1', color: '#475569' },
};

async function apiFetch(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = r.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(body?.error ?? (typeof body === 'string' && body ? body : r.statusText));
  return body;
}

const button = ({ bg, border, color }, extra = {}) => ({
  background: bg, border: `1.5px solid ${border}`, color, borderRadius: 8, padding: '6px 12px',
  fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', ...extra,
});
const PLAIN = { bg: '#fff', border: '#e2e8f0', color: '#4a5568' };
const PRIMARY = { bg: '#2563eb', border: '#2563eb', color: '#fff' };
const inputStyle = { border: '1.5px solid #e2e8f0', borderRadius: 8, padding: '7px 10px', fontSize: 13, fontFamily: 'inherit', width: '100%', boxSizing: 'border-box' };
const labelStyle = { fontSize: 12, color: '#64748b', marginBottom: 4 };

function LiveDot({ color, live }) {
  return <span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0, animation: live ? 'pulse 2s ease infinite' : 'none' }} />;
}

/** 누른 일 하나의 입력 칸 — 예정(날짜), 조치함(원인·메모), 보류(이유·날짜). */
function ActionForm({ item, action, onCancel, onDone }) {
  const bounds = dateInputBounds(Date.now());
  const [date, setDate] = useState(bounds?.min ?? '');
  const [cause, setCause] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const input = action === 'schedule' ? { date } : action === 'act' ? { cause: item.periodic ? 'unknown' : cause, note } : { reason, date };
    setBusy(true);
    try {
      await apiFetch(`${API}/${encodeURIComponent(item.id)}`, { method: 'POST', body: JSON.stringify({ action, input }) });
      Toast.show(`${OPERATOR_ACTIONS[action]} — 저장했어요`, 's');
      onDone();
    } catch (e) {
      Toast.show(e.message || '저장하지 못했어요', 'e');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="device-action-form" style={{ marginTop: 10, padding: 12, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, display: 'grid', gap: 10 }}>
      {action === 'act' && (item.periodic ? (
        <div style={{ fontSize: 13, color: '#475569' }}>사람 점검을 마친 것으로 남겨요.</div>
      ) : (
        <div>
          <div style={labelStyle}>무엇을 했나요</div>
          <select aria-label="원인" value={cause} onChange={e => setCause(e.target.value)} style={inputStyle}>
            <option value="">골라 주세요</option>
            {Object.entries(CLOSE_CAUSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
      ))}
      {action === 'act' && (
        <div>
          <div style={labelStyle}>메모(선택)</div>
          <textarea aria-label="메모" value={note} maxLength={OPERATOR_ACTION_LIMITS.noteMax} onChange={e => setNote(e.target.value)} rows={2} style={inputStyle} />
        </div>
      )}
      {action === 'defer' && (
        <div>
          <div style={labelStyle}>보류하는 이유</div>
          <input aria-label="보류 이유" type="text" value={reason} maxLength={OPERATOR_ACTION_LIMITS.deferReasonMax} onChange={e => setReason(e.target.value)} style={inputStyle} />
        </div>
      )}
      {(action === 'schedule' || action === 'defer') && (
        <div>
          <div style={labelStyle}>{action === 'schedule' ? '언제 할까요' : '언제까지 보류할까요'}</div>
          <input aria-label="날짜" type="date" value={date} min={bounds?.min} max={bounds?.max} onChange={e => setDate(e.target.value)} style={inputStyle} />
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" onClick={onCancel} disabled={busy} style={button(PLAIN)}>취소</button>
        <button type="button" onClick={submit} disabled={busy} style={button(PRIMARY, { opacity: busy ? 0.6 : 1 })}>
          {busy ? '저장 중…' : `${OPERATOR_ACTIONS[action]} 저장`}
        </button>
      </div>
    </div>
  );
}

function ItemRow({ item, onChanged }) {
  const [form, setForm] = useState(null);
  const color = VERDICT_COLOR[item.verdict] ?? '#94a3b8';
  const line = item.causeLine ?? `${item.targetName} ${item.reason}${item.todo ? ` · 할 일: ${item.todo}` : ''}`;
  return (
    <div data-testid="device-item" style={{ padding: '12px 14px', background: '#fff', borderRadius: 8, border: '1px solid #e2e8f0', borderLeft: `4px solid ${color}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color }}>{item.verdict === 'action' ? '조치 필요' : '정비'}</span>
        <span style={{ fontSize: 12, color: '#64748b' }}>{item.checkTitle}</span>
        <span data-testid="device-item-status" style={{ marginLeft: 'auto', fontSize: 11, padding: '2px 8px', borderRadius: 999, background: '#f1f5f9', border: '1px solid #e2e8f0', color: '#475569' }}>{item.statusLabel}</span>
      </div>
      <div style={{ fontSize: 14, color: '#1a202c', lineHeight: 1.5 }}>{line}</div>
      {item.dateNote && <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>{item.dateNote}</div>}
      {item.actions.length > 0 && !form && (
        <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
          {item.actions.map(action => (
            <button key={action} type="button" onClick={() => setForm(action)} style={button(ACTION_BUTTON[action])}>{OPERATOR_ACTIONS[action]}</button>
          ))}
        </div>
      )}
      {form && <ActionForm item={item} action={form} onCancel={() => setForm(null)} onDone={() => { setForm(null); onChanged(); }} />}
    </div>
  );
}

function DeviceRow({ device }) {
  const conn = CONNECTION[device.connection] ?? CONNECTION.unknown;
  const level = device.battery?.level;
  const batteryColor = BATTERY_COLOR[device.battery?.tone ?? 'unknown'];
  return (
    <div data-testid="device-row" style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6, padding: '10px 12px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <span style={{ fontSize: 11, fontWeight: 700, padding: '1px 6px', borderRadius: 6, background: '#f1f5f9', border: '1px solid #e2e8f0', color: '#334155' }}>{device.grade}</span>
        <span style={{ fontSize: 14, color: '#1a202c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{device.name}</span>
        {device.safety && <span style={{ fontSize: 11, color: '#b91c1c' }}>안전</span>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: conn.color }}>
        <LiveDot color={conn.color} live={conn.live} />{conn.label}
      </div>
      {device.battery && (
        <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8 }}>
          <div role="meter" aria-label={`${device.name} 배터리`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Number.isFinite(level) ? level : undefined}
            style={{ flex: 1, height: 6, background: '#e2e8f0', borderRadius: 3, overflow: 'hidden' }}>
            <div style={{ width: `${Number.isFinite(level) ? Math.max(2, Math.min(100, level)) : 0}%`, height: '100%', background: batteryColor, transition: 'width 0.6s ease' }} />
          </div>
          <span style={{ fontSize: 12, color: batteryColor, minWidth: 64, textAlign: 'right' }}>
            {Number.isFinite(level) ? `${level}%` : '배터리 값 없음'}{device.battery.spec ? ` · ${device.battery.spec}` : ''}
          </span>
        </div>
      )}
      {(device.problem || device.recentCause) && (
        <div style={{ gridColumn: '1 / -1', fontSize: 12, color: '#64748b' }}>
          {device.problem && <span style={{ color: VERDICT_COLOR[device.problem.verdict] ?? '#64748b' }}>{device.problem.reason} ({device.problem.statusLabel})</span>}
          {device.problem && device.recentCause && ' · '}
          {device.recentCause && <span>최근 조치: {device.recentCause.label}</span>}
        </div>
      )}
    </div>
  );
}

/** 월간 기기 점검 — 지난달·이번 달 일곱 줄. 처음 펼칠 때 읽는다(숙소 전체를 한 번에). */
function MonthlySection({ propertyId, monthly, onLoad }) {
  const months = [['지난달', previousKstMonth(Date.now())], ['이번 달', kstMonthOf(Date.now())]];
  const lines = monthly.byProperty?.[propertyId] ?? null;
  return (
    <div data-testid="device-monthly" style={{ display: 'grid', gap: 8, padding: 12, border: '1px solid #e2e8f0', borderRadius: 10, background: '#f8fafc' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        {months.map(([label, month]) => {
          const active = monthly.month === month;
          return (
            <button key={month} type="button" onClick={() => onLoad(month)} aria-pressed={active}
              style={button(active ? PRIMARY : PLAIN, { padding: '4px 12px', fontSize: 12 })}>{label}</button>
          );
        })}
        <span style={{ fontSize: 12, color: '#64748b' }}>{monthly.month ? `${Number(monthly.month.slice(5))}월` : ''}</span>
      </div>
      {monthly.loading && <div style={{ fontSize: 13, color: '#64748b' }}>읽는 중…</div>}
      {!monthly.loading && monthly.error && <div style={{ fontSize: 13, color: '#b91c1c' }}>{monthly.error}</div>}
      {!monthly.loading && !monthly.error && lines && lines.map(line => (
        <div key={line.key} data-testid="device-monthly-line" style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 8, fontSize: 13 }}>
          <span style={{ color: '#64748b' }}>{line.label}</span>
          <span style={{ color: '#1a202c' }}>{line.text}</span>
        </div>
      ))}
      {!monthly.loading && !monthly.error && monthly.month && !lines && <div style={{ fontSize: 13, color: '#64748b' }}>이 달 기록이 없어요</div>}
    </div>
  );
}

function PropertyCard({ view, onChanged, monthly, onLoadMonthly }) {
  const [showItems, setShowItems] = useState(false);
  const [showDevices, setShowDevices] = useState(false);
  const [showMonthly, setShowMonthly] = useState(false);
  const tone = TONE[view.reassurance.tone] ?? TONE.none;
  const { action, warn, acted, deferred } = view.counts;
  const summary = [action && `조치 ${action}`, warn && `정비 ${warn}`, acted && `조치함 ${acted}`, deferred && `보류 ${deferred}`].filter(Boolean).join(' · ');
  return (
    <section data-testid="device-property" style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16, display: 'grid', gap: 12 }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: '#1a202c' }}>{view.propertyId}</div>
      <div data-testid="device-reassurance" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderRadius: 10, background: tone.bg, border: `1px solid ${tone.border}`, color: tone.text, fontSize: 13 }}>
        <LiveDot color={tone.dot} live={view.reassurance.tone === 'ok'} />
        <span>{view.reassurance.text}</span>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {view.items.length > 0 ? (
          <button type="button" onClick={() => setShowItems(v => !v)} style={button(action ? { bg: '#fef2f2', border: '#fca5a5', color: '#b91c1c' } : { bg: '#fffbeb', border: '#fcd34d', color: '#92400e' })}>
            정비 목록 {showItems ? '접기' : '보기'} · {summary}
          </button>
        ) : (
          <span style={{ fontSize: 13, color: '#059669' }}>정비할 항목 없음</span>
        )}
        <button type="button" onClick={() => setShowDevices(v => !v)} style={button(PLAIN)}>
          기기 {view.devices.length}개 {showDevices ? '접기' : '보기'}
        </button>
        <button type="button" onClick={() => { if (!showMonthly && !monthly.month) onLoadMonthly(previousKstMonth(Date.now())); setShowMonthly(v => !v); }} style={button(PLAIN)}>
          월간 기기 점검 {showMonthly ? '접기' : '보기'}
        </button>
      </div>
      {showItems && (
        <div style={{ display: 'grid', gap: 8 }}>
          {view.items.map(item => <ItemRow key={item.id} item={item} onChanged={onChanged} />)}
        </div>
      )}
      {showDevices && (
        <div style={{ display: 'grid', gap: 6 }}>
          {view.devices.length ? view.devices.map(d => <DeviceRow key={d.entityId} device={d} />)
            : <div style={{ fontSize: 13, color: '#64748b' }}>기기 대장에 관리 기기가 없어요</div>}
        </div>
      )}
      {showMonthly && <MonthlySection propertyId={view.propertyId} monthly={monthly} onLoad={onLoadMonthly} />}
    </section>
  );
}

export default function DeviceMaintenanceView({ onBack, demo = false }) {
  const [state, setState] = useState({ loading: !demo, error: null, properties: [] });

  const load = useCallback(async () => {
    if (demo) return;
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      const body = await apiFetch(API);
      setState({ loading: false, error: null, properties: Array.isArray(body?.properties) ? body.properties : [] });
    } catch (e) {
      setState({ loading: false, error: e.message || '기기 기록을 읽지 못했어요', properties: [] });
    }
  }, [demo]);

  useEffect(() => { load(); }, [load]);

  // 월간 기기 점검 — 숙소 전체를 한 번에 읽는다. 마지막으로 고른 달의 응답만 쓴다(빠르게 바꿔 눌러도 섞이지 않게).
  const [monthly, setMonthly] = useState({ month: null, loading: false, error: null, byProperty: {} });
  const loadMonthly = useCallback(async month => {
    setMonthly({ month, loading: true, error: null, byProperty: {} });
    try {
      const body = await apiFetch(`${API}?view=monthly&month=${encodeURIComponent(month)}`);
      const byProperty = Object.fromEntries((Array.isArray(body?.properties) ? body.properties : []).map(p => [p.propertyId, p.lines]));
      setMonthly(m => (m.month === month ? { month, loading: false, error: null, byProperty } : m));
    } catch (e) {
      setMonthly(m => (m.month === month ? { month, loading: false, error: e.message || '월간 기기 점검을 읽지 못했어요', byProperty: {} } : m));
    }
  }, []);

  let body;
  if (demo) body = <Notice title="데모에서는 이 화면을 쓸 수 없어요" detail="실제 숙소의 기기 점검 기록이 있어야 볼 수 있어요" />;
  else if (state.loading && !state.properties.length) body = <Notice title="기기 점검 기록을 읽는 중…" />;
  else if (state.error) body = <Notice tone="error" title="기기 점검 기록을 읽지 못했어요" detail={state.error} />;
  else if (!state.properties.length) body = <Notice title="기기 대장에 관리 기기가 있는 숙소가 없어요" detail="숙소에 기기를 등록하면 여기에서 점검 결과를 볼 수 있어요" />;
  else body = <div style={{ display: 'grid', gap: 14 }}>{state.properties.map(p => <PropertyCard key={p.propertyId} view={p} onChanged={load} monthly={monthly} onLoadMonthly={loadMonthly} />)}</div>;

  return (
    <div style={{ minHeight: '100vh', background: '#f8fafc', fontFamily: "'DM Sans', sans-serif" }}>
      <div style={{
        background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '14px 20px', display: 'flex', alignItems: 'center', gap: 12,
        position: 'sticky', top: 0, zIndex: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
      }}>
        <button type="button" onClick={onBack} style={button(PLAIN, { fontWeight: 400 })}>← 뒤로</button>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#1a202c', flex: 1 }}>기기 관리</div>
        {!demo && <button type="button" onClick={load} title="다시 읽기" style={button(PLAIN, { fontWeight: 400 })}>↺</button>}
      </div>
      <div style={{ padding: '24px 20px', maxWidth: 800, margin: '0 auto' }}>{body}</div>
    </div>
  );
}

function Notice({ title, detail = null, tone = 'info' }) {
  const error = tone === 'error';
  return (
    <div style={{ padding: 16, borderRadius: 12, background: error ? '#fef2f2' : '#fff', border: `1px solid ${error ? '#fecaca' : '#e2e8f0'}` }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: error ? '#991b1b' : '#1a202c' }}>{title}</div>
      {detail && <div style={{ fontSize: 13, color: '#64748b', marginTop: 4 }}>{detail}</div>}
    </div>
  );
}
