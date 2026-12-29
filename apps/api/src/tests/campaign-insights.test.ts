import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCampaignPacing } from '../services/campaign-insights.service';

const now = new Date('2026-01-06T00:00:00Z');
const base = {
    budget: 1000, spent: 500, status: 'ACTIVE',
    start: new Date('2026-01-01T00:00:00Z'), end: new Date('2026-01-11T00:00:00Z'),
    recentSpend: 400, recentDays: 5,
};

test('linear pacing uses elapsed schedule and completed-day spend', () => {
    const result = calculateCampaignPacing(base, now);
    assert.equal(result.pacing, 'ON_TRACK');
    assert.equal(result.expectedSpend, 500);
    assert.equal(result.averageDailySpend, 80);
    assert.equal(result.remainingBudget, 500);
    assert.equal(result.estimatedExhaustionAt, '2026-01-12T06:00:00.000Z');
});

test('pacing distinguishes inactive, open-ended, ahead and behind campaigns', () => {
    assert.equal(calculateCampaignPacing({ ...base, status: 'PAUSED' }, now).pacing, 'INACTIVE');
    assert.equal(calculateCampaignPacing({ ...base, end: null }, now).pacing, 'UNSCHEDULED');
    assert.equal(calculateCampaignPacing({ ...base, spent: 800 }, now).pacing, 'AHEAD');
    assert.equal(calculateCampaignPacing({ ...base, spent: 100 }, now).pacing, 'BEHIND');
    assert.equal(calculateCampaignPacing({ ...base, recentSpend: 0 }, now).estimatedExhaustionAt, null);
    assert.equal(calculateCampaignPacing({ ...base, spent: 1000 }, now).remainingBudget, 0);
});
