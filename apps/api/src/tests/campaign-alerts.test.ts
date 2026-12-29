import test from 'node:test';
import assert from 'node:assert/strict';
import { alertRuleSchema, evaluateCampaignAlert } from '../lib/campaign-alerts';

const base = { threshold: 80, windowDays: 1, minImpressions: 100, enabled: true };
const data = { budget: 100, spent: 80, impressions: 100, clicks: 1, completeWindow: true };
test('alert thresholds use completed windows and minimum sample sizes', () => {
    assert.equal(evaluateCampaignAlert({ ...base, kind: 'BUDGET_PERCENT' }, data)?.observed, 80);
    assert.equal(evaluateCampaignAlert({ ...base, kind: 'BUDGET_PERCENT' }, { ...data, budget: 0 }), null);
    const ctr = { ...base, kind: 'CTR_BELOW' as const, threshold: 2 };
    assert.equal(evaluateCampaignAlert(ctr, data)?.observed, 1);
    assert.equal(evaluateCampaignAlert(ctr, { ...data, impressions: 99 }), null);
    assert.equal(evaluateCampaignAlert(ctr, { ...data, completeWindow: false }), null);
    const noDelivery = { ...base, kind: 'NO_IMPRESSIONS' as const, threshold: null };
    assert.ok(evaluateCampaignAlert(noDelivery, { ...data, impressions: 0 }));
    assert.equal(evaluateCampaignAlert(noDelivery, data), null);
});
test('alert rules reject invalid kind-specific thresholds', () => {
    assert.equal(alertRuleSchema.safeParse({ ...base, kind: 'BUDGET_PERCENT', threshold: 0 }).success, false);
    assert.equal(alertRuleSchema.safeParse({ ...base, kind: 'NO_IMPRESSIONS' }).success, false);
    assert.equal(alertRuleSchema.safeParse({ ...base, kind: 'NO_IMPRESSIONS', threshold: null }).success, true);
});
