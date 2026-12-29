import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetPacingMultiplier, campaignLifecycleProgress, describeCampaignPacing } from '../utils/campaign-pacing';

const start = '2026-01-01T00:00:00.000Z';
const end = '2026-01-11T00:00:00.000Z';
const midpoint = new Date('2026-01-06T00:00:00.000Z');
const campaign = { budget: 1000, spent: 800, start_date: start, end_date: end, status: 'ACTIVE' };

test('diagnostics use the live auction pacing calculation and linear schedule', () => {
    const snapshot = describeCampaignPacing(campaign, midpoint);
    assert.equal(snapshot.lifecycle_progress, 0.5);
    assert.equal(snapshot.remaining_budget, 200);
    assert.equal(snapshot.auction_pacing_multiplier, budgetPacingMultiplier(campaign, midpoint));
    assert.deepEqual(snapshot.signals, ['AHEAD_OF_LINEAR_PACE']);
    assert.equal(snapshot.pace_gap, 0.8 - 0.5);
});

test('open-ended and inactive campaigns expose only applicable signals', () => {
    const snapshot = describeCampaignPacing({ ...campaign, spent: 1000, end_date: null, status: 'PAUSED' }, midpoint);
    assert.equal(snapshot.lifecycle_progress, null);
    assert.equal(snapshot.pace_gap, null);
    assert.deepEqual(snapshot.signals, ['DELIVERY_INACTIVE', 'BUDGET_EXHAUSTED']);
    assert.equal(campaignLifecycleProgress({ ...campaign, end_date: start }, midpoint), null);
});

test('schedule boundaries and low remaining budget are surfaced', () => {
    const before = describeCampaignPacing({ ...campaign, spent: 950 }, new Date('2025-12-31T00:00:00Z'));
    assert.ok(before.signals.includes('BEFORE_START'));
    assert.ok(before.signals.includes('LOW_REMAINING_BUDGET'));
    const after = describeCampaignPacing(campaign, new Date(end));
    assert.ok(after.signals.includes('AFTER_END'));
    assert.ok(after.signals.includes('BEHIND_LINEAR_PACE'));
});
