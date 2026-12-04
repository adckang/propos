/**
 * s53 — 레포트 상세 목록의 숙소 이름 표시
 *
 * 사용자 요청 (2026-09-21): 레포트 패널에서 건수를 누르면 하단에 뜨는 "문제 있었던 숙소" 목록이
 * 숙소 이름 대신 P012 같은 ID를 보여준다 → 리스트 화면(ListView)에 표시되는 이름과 같게.
 *
 * 화면 팝업과 레포트의 숙소 이름 우선순위는 s40 브라우저 시험(E2E-005·008)이 검증한다.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { resolvePropertyName } from '../../src/domain/propertyNameDomain.js';
import { PROPERTIES } from '../../src/data/roomStateMockData.js';

// ══════════════════════════════════════════════════════════════════════════
// A. resolvePropertyName — 리스트 화면 이름 우선
// ══════════════════════════════════════════════════════════════════════════
describe('resolvePropertyName', () => {
  const LIST = [{ id: 'P012', name: '개포 L호' }, { id: 'P013', name: '수서 M호' }];

  test('숙소 목록에 있으면 리스트 화면의 이름 (P012 → 개포 L호)', () => {
    assert.equal(resolvePropertyName(LIST, 'P012'), '개포 L호');
    assert.equal(resolvePropertyName(LIST, 'P013'), '수서 M호');
  });

  test('목록의 이름이 서버가 준 이름보다 우선한다', () => {
    assert.equal(resolvePropertyName(LIST, 'P012', 'DB에 저장된 이름'), '개포 L호');
  });

  test('목록에 없으면 서버가 준 이름, 그것도 없으면 ID', () => {
    assert.equal(resolvePropertyName(LIST, 'P999', '서버 이름'), '서버 이름');
    assert.equal(resolvePropertyName(LIST, 'P999'), 'P999');
    assert.equal(resolvePropertyName(LIST, 'P999', null), 'P999');
  });

  test('이름이 비어 있는 숙소는 서버 이름/ID 로 대체 (빈 글자를 보여주지 않는다)', () => {
    assert.equal(resolvePropertyName([{ id: 'P1', name: '' }], 'P1', '서버'), '서버');
    assert.equal(resolvePropertyName([{ id: 'P1' }], 'P1'), 'P1');
    assert.equal(resolvePropertyName([null, { id: 'P1', name: '목록 이름' }], 'P1'), '목록 이름');
  });

  test('목록이 없거나 비어 있어도 안전 (ID 그대로)', () => {
    assert.equal(resolvePropertyName(undefined, 'P012'), 'P012');
    assert.equal(resolvePropertyName(null, 'P012'), 'P012');
    assert.equal(resolvePropertyName([], 'P012'), 'P012');
    assert.equal(resolvePropertyName([], 'P012', '서버 이름'), '서버 이름');
  });

  test('실제 목업 숙소 전부: ID → 리스트에 표시되는 이름', () => {
    for (const p of PROPERTIES) assert.equal(resolvePropertyName(PROPERTIES, p.id), p.name, p.id);
    assert.equal(resolvePropertyName(PROPERTIES, 'P012'), '개포 L호');
  });
});
