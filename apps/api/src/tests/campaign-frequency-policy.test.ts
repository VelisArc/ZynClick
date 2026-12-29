import test from 'node:test';
import assert from 'node:assert/strict';
import { campaignFrequencyPolicySchema, frequencyReservationKey, parseCampaignFrequencyPolicy } from '../lib/campaign-frequency-policy';

const policy = { limit: 3, windowSeconds: 3600, identity: 'VISITOR', scope: 'CAMPAIGN' } as const;
test('frequency policies validate bounds and reject corrupt storage', () => {
    assert.equal(campaignFrequencyPolicySchema.safeParse(policy).success, true);
    for (const change of [{ limit: 0 }, { limit: 1001 }, { windowSeconds: 59 },
        { windowSeconds: 2592001 }, { identity: 'IP' }, { scope: 'SITE' }]) {
        assert.equal(campaignFrequencyPolicySchema.safeParse({ ...policy, ...change }).success, false);
    }
    assert.equal(parseCampaignFrequencyPolicy(null), null);
    assert.throws(() => parseCampaignFrequencyPolicy('{bad'));
});

test('reservation keys require consent and isolate campaign, identity, scope and window', () => {
    const visitor = 'visitor_123456789';
    const key = frequencyReservationKey(policy, 'campaign', 'unit', true, visitor, null)!;
    assert.ok(key);
    assert.ok(!key.includes(visitor));
    assert.equal(frequencyReservationKey(policy, 'campaign', 'other', true, visitor, null), key);
    assert.equal(frequencyReservationKey(policy, 'campaign', 'unit', false, visitor, null), null);
    assert.equal(frequencyReservationKey(policy, 'campaign', 'unit', true, null, null), null);
    assert.notEqual(frequencyReservationKey({ ...policy, scope: 'AD_UNIT' }, 'campaign', 'unit', true, visitor, null), key);
    assert.notEqual(frequencyReservationKey({ ...policy, windowSeconds: 60 }, 'campaign', 'unit', true, visitor, null), key);
    assert.equal(frequencyReservationKey({ ...policy, identity: 'NETWORK' }, 'campaign', 'unit', true, visitor, null), null);
});
