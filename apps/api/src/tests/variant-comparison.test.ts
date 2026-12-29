import test from 'node:test';
import assert from 'node:assert/strict';
import { variantComparisonCsv, variantIdentity, wilsonInterval } from '../lib/variant-comparison';

test('validates variant identities and rejects malformed metadata', () => {
    const payload = { variant_group_id: 'ab_123', variant_origin_campaign_id: 'campaign1', variant_slot: 'B' };
    assert.deepEqual(variantIdentity(payload), { group: 'ab_123', origin: 'campaign1', slot: 'B' });
    for (const value of [null, [], {}, { ...payload, variant_slot: 'D' }, { ...payload, variant_slot: ['A'] },
        { ...payload, variant_group_id: '../x' }]) {
        assert.equal(variantIdentity(value), null);
    }
});

test('Wilson intervals handle zero, full and invalid samples', () => {
    assert.equal(wilsonInterval(0, 0), null);
    assert.equal(wilsonInterval(2, 1), null);
    const zero = wilsonInterval(0, 10)!;
    const full = wilsonInterval(10, 10)!;
    assert.equal(zero.rate, 0);
    assert.ok(zero.lower < 0.00001 && zero.upper > 0 && zero.upper < 40);
    assert.equal(full.rate, 100);
    assert.ok(full.lower > 60 && full.upper <= 100);
    const narrow = wilsonInterval(50, 100)!;
    assert.ok(narrow.lower < 50 && narrow.upper > 50);
});

test('CSV escapes quotes and neutralizes spreadsheet formulas', () => {
    const csv = variantComparisonCsv([{ id: 'x', title: '=HYPERLINK("x")', slot: 'A', status: 'ACTIVE',
        impressions: 10, clicks: 2, conversions: 1, convertedClicks: 1, spendMinor: 20, valueMinor: 100,
        ctrPercent: 20, conversionRate: wilsonInterval(1, 2) }]);
    assert.ok(csv.includes('"' + "'=HYPERLINK(" + '""x""' + ')"'));
});
