import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { forecastCampaign } from '../services/campaign-forecast.service';

test('CPM forecast respects budget and daily delivery cap', () => {
    const result = forecastCampaign({ budget: 100, bid: 30, billingModel: 'CPM', ctrPercent: 2, days: 3, dailyImpressionCap: 1000 });
    assert.equal(result.estimatedImpressions, 3000);
    assert.equal(result.estimatedClicks, 60);
    assert.equal(result.estimatedSpend, 90);
    assert.equal(result.limitingFactor, 'DAILY_CAP');
});

test('CPC forecast accounts for expected clicks and budget', () => {
    const result = forecastCampaign({ budget: 100, bid: 100, billingModel: 'CPC', ctrPercent: 5, days: 7 });
    assert.equal(result.estimatedImpressions, 4000);
    assert.equal(result.estimatedClicks, 200);
    assert.equal(result.estimatedSpend, 100);
});

test('zero CTR without a cap has no finite CPC delivery estimate', () => {
    const result = forecastCampaign({ budget: 100, bid: 2, billingModel: 'CPC', ctrPercent: 0, days: 1 });
    assert.equal(result.estimatedImpressions, null);
    assert.equal(result.limitingFactor, 'INSUFFICIENT_DELIVERY_ASSUMPTIONS');
});

test('invalid forecast inputs are rejected', () => {
    assert.throws(() => forecastCampaign({ budget: NaN, bid: 2, billingModel: 'CPM', ctrPercent: 5, days: 1 }), RangeError);
});
