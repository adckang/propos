/**
 * s167 — 기기 점검 목록 자체의 규칙 (docs/device_maintenance.md 7절, 11.2 TC-DEV-CHECK-CATALOG).
 * 할 일이 없는 점검은 만들지 않는다(ISA-18.2). 모든 점검에 할 일 문장·알림 길·측정 불가 처리가 있고,
 * 번호가 겹치지 않으며, 문서 7절 표와 코드 목록이 같은 점검을 가리킨다.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CHECK_EVALUATORS, DEVICE_CHECKS, DEVICE_GRADES, HANDOFF_ROUTES, VERDICT, VERDICT_LABEL, runDeviceCheck,
} from '../../src/domain/deviceHealthDomain.js';
import { DEVICE_CAUSES } from '../../src/domain/deviceCauseDomain.js';

const DOC = readFileSync(new URL('../../docs/device_maintenance.md', import.meta.url), 'utf8');
const SCOPES = new Set([...Object.keys(DEVICE_GRADES), 'BATTERY', 'REGISTRY', 'SAFETY', 'HUMAN']);
const CADENCES = new Set(['on_change', 'hourly', 'daily', 'window', 'command', 'server', 'scheduled']);

describe('점검 목록 — 빠짐없이', () => {
  test('번호는 DM-01부터 DM-23까지 겹치지 않고 이어진다', () => {
    const ids = DEVICE_CHECKS.map(c => c.id);
    assert.deepEqual(ids, Array.from({ length: 23 }, (_, i) => `DM-${String(i + 1).padStart(2, '0')}`));
  });

  test('모든 점검에 할 일 문장·알림 길·측정 불가 처리·판정 기준이 있다', () => {
    for (const c of DEVICE_CHECKS) {
      assert.ok(c.todo?.trim(), `${c.id} 할 일`);
      assert.ok(c.whenUnmeasurable?.trim(), `${c.id} 측정 불가 처리`);
      assert.ok(c.warn?.trim() && c.action?.trim(), `${c.id} 판정 기준`);
      assert.ok(c.warn !== '—' || c.action !== '—', `${c.id} 주의·조치 필요 중 하나는 있어야 한다`);
      assert.ok(c.routes.length && c.routes.every(r => Object.hasOwn(HANDOFF_ROUTES, r)), `${c.id} 알림 길`);
      assert.ok(c.routes.includes('list'), `${c.id} 모든 점검 결과는 정비 목록에 남는다`);
    }
  });

  test('적용 범위와 실행 시점은 정해진 값만', () => {
    for (const c of DEVICE_CHECKS) {
      assert.ok(c.appliesTo.length && c.appliesTo.every(s => SCOPES.has(s)), `${c.id} 적용 범위`);
      assert.ok(c.cadence.length && c.cadence.every(s => CADENCES.has(s)), `${c.id} 실행 시점`);
    }
  });

  test('"지금 바로 1회" 길은 감시 멈춤(DM-17·18·23)과 안전 기기에 걸리는 점검(연결·배터리·떼어짐)에만', () => {
    const immediate = DEVICE_CHECKS.filter(c => c.routes.includes('immediate')).map(c => c.id);
    assert.deepEqual(immediate, ['DM-01', 'DM-04', 'DM-09', 'DM-17', 'DM-18', 'DM-23']);
  });

  test('점검마다 판정 함수가 하나씩 있다', () => {
    assert.deepEqual(Object.keys(CHECK_EVALUATORS).sort(), DEVICE_CHECKS.map(c => c.id));
  });

  test('입력이 비어도 예외 없이 다섯 판정 중 하나를 낸다 — 판정을 못 하면 숨기지 않고 측정 불가 또는 조치 필요', () => {
    for (const c of DEVICE_CHECKS) {
      const r = runDeviceCheck(c.id, { now: new Date('2026-12-05T00:00:00+09:00') });
      assert.ok(Object.hasOwn(VERDICT_LABEL, r.verdict), `${c.id} → ${r.verdict}`);
      assert.notEqual(r.verdict, VERDICT.EXCLUDED);
      assert.equal(r.checkId, c.id);
      assert.ok(r.reason?.trim(), `${c.id} 이유 문장`);
    }
  });
});

describe('문서와 코드가 같은 목록', () => {
  const docRows = id => DOC.split('\n').filter(line => line.startsWith(`| ${id} |`));

  test('문서 7절 표의 DM 번호와 코드 목록이 같다(각 번호는 표에 한 번)', () => {
    const inDoc = [...new Set([...DOC.matchAll(/^\| (DM-\d{2}) \|/gm)].map(m => m[1]))];
    assert.deepEqual(inDoc, DEVICE_CHECKS.map(c => c.id));
    for (const c of DEVICE_CHECKS) assert.equal(docRows(c.id).length, 1, c.id);
  });

  test('문서 7절 표의 제목이 코드 제목으로 시작한다', () => {
    for (const c of DEVICE_CHECKS) {
      const cell = docRows(c.id)[0].split('|')[2].trim();
      assert.ok(cell.replace(/\*\*/g, '').startsWith(c.title), `${c.id}: "${cell}" vs "${c.title}"`);
    }
  });

  test('문서 8절 원인표의 DMC 번호와 순서가 코드와 같다', () => {
    const inDoc = [...DOC.matchAll(/^\| (DMC-\d{2}) \|/gm)].map(m => m[1]);
    assert.deepEqual(inDoc, DEVICE_CAUSES.map(c => c.id));
  });
});
