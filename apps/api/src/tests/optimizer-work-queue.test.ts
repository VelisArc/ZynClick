import assert from 'node:assert/strict';
import test from 'node:test';
import { nextOptimizerAttempt, unwrapOptimizerPayload } from '../services/optimizer-work-queue';

test('optimizer retries preserve the original signal and eventually dead-letter it', () => {
    const raw = JSON.stringify({ campaignId: 'c1', interests: [], metadata: { values: [] } });
    const first = nextOptimizerAttempt(raw);
    assert.equal(first.outcome, 'retry');
    assert.equal(unwrapOptimizerPayload(first.payload), raw);
    const second = nextOptimizerAttempt(first.payload);
    assert.equal(second.outcome, 'retry');
    assert.equal(unwrapOptimizerPayload(second.payload), raw);
    const third = nextOptimizerAttempt(second.payload);
    assert.equal(third.outcome, 'dead');
    assert.equal(unwrapOptimizerPayload(third.payload), raw);
    assert.equal(nextOptimizerAttempt('invalid json').outcome, 'dead');
});
