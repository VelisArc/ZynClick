import assert from 'node:assert/strict';
import test from 'node:test';
import { cashfreeState } from '../services/cashfree-payout.service';

test('Cashfree acknowledgments remain pending until a terminal outcome', () => {
    assert.equal(cashfreeState('RECEIVED', 'RECEIVED', 'TRANSFER_ACKNOWLEDGED'), 'PENDING');
    assert.equal(cashfreeState('SUCCESS', 'COMPLETED'), 'SUCCESS');
    assert.equal(cashfreeState('REVERSED', 'REVERSED'), 'FAILED');
    assert.equal(cashfreeState('FAILED', 'INSUFFICIENT_BALANCE'), 'FAILED');
    assert.equal(cashfreeState(undefined), 'PENDING');
});
