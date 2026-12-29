import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeReport, ctrInterval } from '../services/report-insights.service';

const now = new Date('2026-12-29T12:00:00Z');
const days = [21, 22, 23, 24].map((day, index) => ({
    date: `2026-12-${day}`, impressions: index < 2 ? 1000 : 2000,
    clicks: index < 2 ? 10 : 100, revenue: index < 2 ? 10 : 30,
}));

test('compares equal complete UTC periods and reports supported changes', () => {
    const result = analyzeReport([...days].reverse(), now);
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.insights.map(item => item.metric), ['traffic', 'value', 'ctr']);
    assert.equal(result.window_days, 2);
});

test('ignores incomplete days and rejects gaps and invalid values', () => {
    assert.equal(analyzeReport([...days.slice(0, 3), { ...days[3], date: '2026-12-29' }], now).status, 'insufficient_data');
    assert.equal(analyzeReport(days.map((day, index) => index === 2 ? { ...day, date: '2026-12-26' } : day), now).status, 'insufficient_data');
    assert.equal(analyzeReport(days.map((day, index) => index === 2 ? { ...day, revenue: NaN } : day), now).status, 'insufficient_data');
    assert.equal(ctrInterval(2, 1), null);
    assert.equal(ctrInterval(0, 0), null);
});

test('does not claim CTR change for identical rates or empty baselines', () => {
    const flat = days.map(day => ({ ...day, impressions: 10, clicks: 1, revenue: 0 }));
    const result = analyzeReport(flat, now);
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.insights, []);
});
