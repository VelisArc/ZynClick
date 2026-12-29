import assert from 'node:assert/strict';
import test from 'node:test';
import { CampaignStatus as S } from '@prisma/client';
import { assertCampaignStatusTransition, requiresCampaignReview } from '../services/campaign.service';

test('advertisers can pause and resume eligible campaigns', () => {
    assert.doesNotThrow(() => assertCampaignStatusTransition(S.ACTIVE, S.PAUSED, null));
    assert.doesNotThrow(() => assertCampaignStatusTransition(S.PAUSED, S.ACTIVE, null));
});

test('review and draft states cannot bypass approval through pause or resume', () => {
    for (const status of [S.PENDING, S.REJECTED, S.DRAFT, S.COMPLETED]) {
        assert.throws(() => assertCampaignStatusTransition(status, S.PAUSED, null));
        assert.throws(() => assertCampaignStatusTransition(status, S.ACTIVE, null));
    }
});

test('expired campaigns cannot resume', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    assert.throws(() => assertCampaignStatusTransition(S.PAUSED, S.ACTIVE, now, now));
    assert.doesNotThrow(() => assertCampaignStatusTransition(S.PAUSED, S.ACTIVE, new Date(now.getTime() + 1), now));
});

test('only drafts and rejected campaigns can be submitted for review', () => {
    for (const status of [S.DRAFT, S.REJECTED]) {
        assert.doesNotThrow(() => assertCampaignStatusTransition(status, S.PENDING, null));
    }
    for (const status of [S.ACTIVE, S.PAUSED, S.PENDING, S.COMPLETED]) {
        assert.throws(() => assertCampaignStatusTransition(status, S.PENDING, null));
    }
});

test('material edits and explicit submissions require review', () => {
    for (const status of [S.ACTIVE, S.PAUSED, S.PENDING, S.REJECTED, S.DRAFT]) {
        assert.equal(requiresCampaignReview(status, undefined, true), true);
    }
    assert.equal(requiresCampaignReview(S.DRAFT, S.PENDING, false), true);
    assert.equal(requiresCampaignReview(S.ACTIVE, S.PAUSED, false), false);
    assert.equal(requiresCampaignReview(S.ACTIVE, S.DRAFT, true), false);
    assert.equal(requiresCampaignReview(S.COMPLETED, undefined, true), false);
});
