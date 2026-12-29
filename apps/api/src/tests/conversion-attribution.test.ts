import test from 'node:test';
import assert from 'node:assert/strict';
import { attachConversionClickId, conversionInputSchema } from '../lib/conversion-attribution';
import { createConversionCredential, conversionCredentialId, matchesConversionCredential } from '../lib/conversion-key';
import { attributionWindow, summarizeAttribution } from '../lib/attribution-report';

test('attribution windows cover completed UTC days and reject invalid lengths', () => {
    const window = attributionWindow(2, new Date('2026-12-29T18:25:00Z'));
    assert.deepEqual(window.dates, ['2026-12-27', '2026-12-28']);
    assert.equal(window.end.toISOString(), '2026-12-29T00:00:00.000Z');
    for (const days of [0, 91, 1.5, NaN]) assert.throws(() => attributionWindow(days), RangeError);
});

test('attribution totals combine billed event types and preserve unavailable ratios', () => {
    const dates = ['2026-12-27', '2026-12-28'];
    const report = summarizeAttribution(dates, [
        { day: dates[0], kind: 'impression', count: 10, amount: 20 },
        { day: dates[1], kind: 'click', count: 2, amount: 5 },
        { day: dates[1], kind: 'conversion', count: 1, amount: 12500 },
        { day: 'outside', kind: 'conversion', count: 1, amount: 99999 },
    ]);
    assert.deepEqual(report.totals, { impressions: 10, clicks: 2, conversions: 1, spend: 25,
        valueMinor: 12500, roas: 5, costPerConversion: 25 });
    assert.equal(report.daily[0].conversions, 0);
    const empty = summarizeAttribution(dates, []);
    assert.equal(empty.totals.roas, null);
    assert.equal(empty.totals.costPerConversion, null);
});

test('click IDs are attached only to valid web destinations', () => {
    const target = 'https://example.com/shop?source=ad#offer';
    assert.equal(attachConversionClickId(target, null), target);
    const url = new URL(attachConversionClickId(target, 'click-123')!);
    assert.equal(url.searchParams.get('zyn_click_id'), 'click-123');
    assert.equal(url.searchParams.get('source'), 'ad');
    assert.equal(url.hash, '#offer');
    assert.equal(attachConversionClickId('javascript:alert(1)', 'click'), 'javascript:alert(1)');
    assert.equal(attachConversionClickId(null, 'click'), null);
});

test('conversion input rejects invalid amounts, IDs and unexpected properties', () => {
    const valid = { campaignId: 'campaign', clickId: 'click', externalId: 'order:123', valueMinor: 0 };
    assert.equal(conversionInputSchema.safeParse(valid).success, true);
    for (const change of [{ valueMinor: -1 }, { valueMinor: 1.5 }, { valueMinor: 2147483648 },
        { externalId: 'a b' }, { clickId: '' }, { currency: 'USD' }]) {
        assert.equal(conversionInputSchema.safeParse({ ...valid, ...change }).success, false);
    }
});

test('conversion credentials expose a lookup ID and verify only the matching secret', () => {
    const first = createConversionCredential();
    const second = createConversionCredential();
    assert.equal(conversionCredentialId(first.token), first.id);
    assert.notEqual(first.id, second.id);
    assert.equal(matchesConversionCredential(first.token, first.hash), true);
    assert.equal(matchesConversionCredential(second.token, first.hash), false);
    assert.equal(matchesConversionCredential(first.token, 'invalid'), false);
    assert.equal(conversionCredentialId('zcv_bad'), null);
});
