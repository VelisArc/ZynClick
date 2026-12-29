import test from 'node:test';
import assert from 'node:assert/strict';
import { canTransitionReview, REVIEW_STATUSES } from '../services/traffic-review.service';

test('traffic review transitions require explicit reopening of terminal decisions', () => {
    assert.equal(canTransitionReview('OPEN', 'IN_REVIEW'), true);
    assert.equal(canTransitionReview('OPEN', 'RESOLVED'), false);
    assert.equal(canTransitionReview('IN_REVIEW', 'RESOLVED'), true);
    assert.equal(canTransitionReview('RESOLVED', 'IN_REVIEW'), true);
    assert.equal(canTransitionReview('DISMISSED', 'OPEN'), false);
    for (const status of REVIEW_STATUSES) assert.equal(canTransitionReview(status, status), false);
});
