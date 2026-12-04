/**
 * s59 — PropertyDetailView 세로 타임라인에도 ListView(s58/D-022)와 같은 레포트 기간 하이라이트
 *
 * 사용자 요청 (2026-09-24): "디테일뷰에서도. 똑같이 레포트에 해당하는 기간을 타임라인에
 * 박스쳐줘. 리스트뷰에서 한거랑 똑같이" — ListView는 가로 타임라인 + 퍼센트 좌표
 * (periodToWindowHighlight, D-022)였지만, DetailView는 세로 타임라인 + 픽셀 좌표(hourPx)라
 * 좌표 계산 방식 자체는 다르다. 대신 "그 기간이 정확히 어느 날짜/시각인지"는 같은 도메인 함수
 * (periodToDateRange)를 재사용하고, 시제 색(TENSE_STYLE)과 오버레이 방식(테두리+옅은 배경+
 * pointerEvents:none+최상단)은 동일하게 맞춘다.
 *
 * 부가: DetailView는 일 모드(오늘/전날/내일) 외에 시 모드(−1h/지금/+1h)도 있는데, 기존
 * periodToDateRange가 'next_hour'는 처리하면서 'last_hour'는 처리하지 않아 "−1h" 하이라이트가
 * 비어 있었다. 이번에 'last_hour'도 추가해 대칭을 맞췄다.
 *
 * 레이어: L1 = 실제 함수 import(periodToDateRange) / L2 = 상세 화면 렌더링.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderComponent } from '../helpers/renderComponent.js';
import { PROPERTIES } from '../../src/data/roomStateMockData.js';
import { periodToDateRange, describePeriod } from '../../src/domain/periodDomain.js';

const HOUR = 3_600_000;

// ══════════════════════════════════════════════════════════════════════════
// A. periodToDateRange('last_hour') — 새로 추가한 대칭 케이스 (L1)
// ══════════════════════════════════════════════════════════════════════════
describe('periodToDateRange — last_hour (next_hour과 대칭)', () => {
  const now = new Date('2026-09-24T12:00:00Z').getTime();

  test('last_hour = [지금-1시간, 지금)', () => {
    const range = periodToDateRange('last_hour', now);
    assert.ok(range);
    assert.equal(range.from.getTime(), now - HOUR);
    assert.equal(range.to.getTime(), now);
  });

  test('next_hour = [지금+1분, 지금+1시간+1분) — 기존 동작 그대로 유지', () => {
    const range = periodToDateRange('next_hour', now);
    assert.ok(range);
    assert.equal(range.from.getTime(), now + 60_000);
    assert.equal(range.to.getTime(), now + HOUR + 60_000);
  });

  test("'now'는 여전히 null — 순간이라 구간이 없고, ReportPanel도 이 기간엔 아무것도 안 보여준다", () => {
    assert.equal(periodToDateRange('now', now), null);
  });

  test('describePeriod(last_hour).tense === past (색상 매핑에 씀)', () => {
    assert.equal(describePeriod('last_hour').tense, 'past');
  });
});

// ══════════════════════════════════════════════════════════════════════════
// B. PropertyDetailView 하이라이트 (L2)
// ══════════════════════════════════════════════════════════════════════════
describe('PropertyDetailView — 레포트 기간 하이라이트 박스 배선', () => {
  test('periodToDateRange로 기간의 날짜 범위를 구하고, 레포트 패널과 같은 시제 색을 쓴다', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-24T01:00:00Z') });
    const { html } = await renderComponent('src/components/v2/PropertyDetailView.jsx', {
      property: PROPERTIES[0], initialDayOffset: -1, onBack() {},
    }, {
      replace: {
        'src/hooks/useMonthlyCalendar.js': { useMonthlyCalendar: () => ({ data: null, loading: false, error: null }) },
        'src/hooks/useReportingStats.js': { useReportingStats: () => ({ stats: null, summary: '', insights: [], loading: false }) },
      },
    });
    const matches = [...html.matchAll(/<div style="([^"]*;z-index:40;pointer-events:none)"\s*><\/div>/g)];
    assert.equal(matches.length, 1);
    const overlayStyles = matches[0][1].split(';');
    // 한국 시간 오전 10시의 7일 전부터 어제 자정까지는 134시간이고, 시간당 38px이다.
    for (const expected of ['top:5092px', 'height:912px', 'left:0', 'right:0', 'border:2px solid #475569', 'background:#4755690d']) {
      assert.ok(overlayStyles.includes(expected), matches[0][0]);
    }
  });
});
