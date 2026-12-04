import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { getStatsForPeriod, getDrilldownForMetric, getMonthlyCalendarData } from '../../src/application/reportingService.js';
import { computeMeasurableMetrics } from '../../src/domain/operationalMetricsDomain.js';
import { detectPreStayOptimizationFailures } from '../../src/domain/metricDrilldownDomain.js';

const period = 'last_month';
const now = new Date('2026-12-04T00:00:00Z');
const from = new Date('2026-10-31T15:00:00Z');
const to = new Date('2026-11-30T14:59:59.999Z');
const at = hours => new Date(from.getTime() + hours * 3_600_000);
const prep = (hours, property_id = 'property-A') => ({ property_id, type: 'checkin_prep_time_reached', device_time: at(hours) });
const done = (hours, property_id = 'property-A') => ({ property_id, type: 'optimization_finished', device_time: at(hours) });

async function reports(events, { context = [] } = {}) {
  const calls = [];
  const db = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('MIN(device_time)')) return { rows: context };
    if (sql.includes('FROM events')) return { rows: events };
    if (sql.includes('FROM cleaning_jobs')) return { rows: [{ created: 0, assigned: 0 }] };
    throw new Error('Unexpected query');
  } };
  const stats = await getStatsForPeriod(period, { db, now });
  const metric = computeMeasurableMetrics(stats.stats).find(row => row.key === 'pre_stay_optimization');
  const detail = await getDrilldownForMetric('pre_stay_optimization', period, { db, now });
  return { metric, detail, db, calls };
}

describe('Pre-stay consistency — actual KPI and drilldown services', () => {
  // Approved policy A: one preparation round ends at the next preparation or
  // check-in. Its first completion belongs to that round, across date/period edges.
  test('same property, two preparation rounds and one completion: both report one failure', async () => {
    const { metric, detail } = await reports([prep(14), done(14.5), prep(62)]);
    assert.equal(metric.failCount, 1);
    assert.equal(detail.failCount, metric.failCount);
    assert.equal(detail.items.length, metric.failCount);
    assert.equal(new Date(detail.items[0].occurred_at).getTime(), at(62).getTime());
  });

  test('completion without a preparation on another property cannot hide a failure', async () => {
    const { metric, detail } = await reports([prep(14), done(14.5, 'property-B')]);
    assert.equal(detail.failCount, 1);
    assert.equal(metric.failCount, detail.failCount);
    assert.deepEqual(detail.items, [{ property_id: 'property-A', occurred_at: at(14), detail: {} }]);
  });

  test('preparation and completion can cross KST midnight within a reporting period', async () => {
    const { metric, detail } = await reports([prep(23.75), done(24.25)]);
    assert.equal(metric.failCount, 0);
    assert.equal(detail.failCount, 0);
    assert.deepEqual(detail.items, []);
  });

  test('missing completions remain visible for every preparation on the same property', async () => {
    const { metric, detail } = await reports([prep(14), prep(62), prep(110)]);
    assert.equal(metric.failCount, 3);
    assert.equal(detail.failCount, 3);
    assert.deepEqual(detail.items.map(item => [item.property_id, item.occurred_at]), [
      ['property-A', at(14)], ['property-A', at(62)], ['property-A', at(110)],
    ]);
  });

  test('no preparation or completion produces no measurable KPI and an empty list', async () => {
    const { metric, detail } = await reports([]);
    assert.equal(metric, undefined);
    assert.equal(detail.failCount, 0);
    assert.deepEqual(detail.items, []);
  });

  for (const [label, events, failureHours, expectedAttempts] of [
    ['completion before preparation', [done(13), prep(14)], [14], 1],
    ['next preparation closes the earlier unfinished round', [prep(14), prep(38), done(38.5)], [14], 2],
    ['completion after check-in', [prep(14), { ...done(15), type: 'check_in_detected' }, done(16)], [14], 1],
    ['completion exactly at check-in', [prep(14), done(15), { ...done(15), type: 'check_in_detected' }], [14], 1],
    ['completion at preparation timestamp', [done(14), prep(14)], [], 1],
    ['duplicate semantic event keys', [prep(14), prep(14), done(14.5), done(14.5)], [], 1],
    ['extra completion cannot complete the next round', [prep(14), done(14.5), done(15), prep(38)], [38], 2],
    ['reverse arrival order', [prep(62), done(14.5), prep(14)], [62], 2],
  ]) test(label, async () => {
    const before = structuredClone(events);
    const { metric, detail } = await reports(events);
    const expectedFailures = failureHours.length;
    assert.equal(metric.denominator, expectedAttempts);
    assert.equal(metric.numerator, expectedAttempts - expectedFailures);
    assert.equal(metric.failCount, expectedFailures);
    assert.equal(detail.failCount, expectedFailures);
    assert.deepEqual(detail.items, failureHours.map(hour => ({ property_id: 'property-A', occurred_at: at(hour), detail: {} })));
    assert.deepEqual(events, before, 'Report calculation must not mutate event input');
  });

  test('source_ref values are provenance, not the preparation matching key', async () => {
    const { metric, detail } = await reports([
      { ...prep(14), source_ref: 'ingest:event:start-1' },
      { ...done(14.5), source_ref: 'ha:context:finished-1' },
      { ...prep(38), source_ref: 'ha:context:finished-1' },
    ]);
    assert.equal(metric.failCount, 1);
    assert.equal(detail.failCount, 1);
    assert.equal(new Date(detail.items[0].occurred_at).getTime(), at(38).getTime());
  });

  test('completion after report end belongs to the preparation period', async () => {
    const start = { ...prep(0), device_time: new Date(to.getTime() - 10 * 60_000) };
    const finish = { ...done(0), device_time: new Date(to.getTime() + 20 * 60_000) };
    const { metric, detail, db, calls } = await reports([start], { context: [finish] });
    assert.equal(metric.numerator, 1);
    assert.equal(metric.denominator, 1);
    assert.equal(detail.failCount, 0);
    const contextQueries = calls.filter(call => call.sql.includes('MIN(device_time)'));
    assert.equal(contextQueries.length, 2);
    for (const { params: [ids, types, after, through] } of contextQueries) {
      assert.deepEqual(ids, ['property-A']);
      assert.deepEqual(types, [
        'checkin_prep_time_reached', 'check_in_detected', 'scheduled_checkin_reached',
        'optimization_finished', 'optimization_failed', 'optimization_cancelled', 'optimization_skipped',
      ]);
      assert.deepEqual([after, through], [to, now]);
    }
    const calendar = await getMonthlyCalendarData(period, { db, now });
    assert.ok(!calendar.items.some(item => item.type === 'pre_stay_optimization_failed'));
  });

  test('next preparation or check-in after report end blocks a later completion', async () => {
    const start = { ...prep(0), device_time: new Date(to.getTime() - 10 * 60_000) };
    const finish = { ...done(0), device_time: new Date(to.getTime() + 20 * 60_000) };
    for (const type of ['checkin_prep_time_reached', 'check_in_detected']) {
      const boundary = { ...prep(0), type, device_time: new Date(to.getTime() + 10 * 60_000) };
      const { metric, detail } = await reports([start], { context: [boundary] });
      assert.equal(metric.failCount, 1);
      assert.equal(detail.failCount, 1);
      const expected = [{ property_id: 'property-A', occurred_at: start.device_time, detail: {} }];
      assert.deepEqual(detail.items, expected);
      assert.deepEqual(detectPreStayOptimizationFailures([start], [boundary, finish]), expected);
    }
  });
});
