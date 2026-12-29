import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyLedgerMetadata } from '../services/payment-ledger.service';
import { withLedgerMetadata } from '../services/payment-ledger.service';

test('ledger metadata distinguishes legacy, valid and modified entries', () => {
    const notes = withLedgerMetadata({}, {
        bucket: 'WALLET', effectAmount: 123.45, applied: true, event: 'deposit',
        referenceType: 'payment', referenceId: 'ref-1',
        retentionUntil: new Date('2028-01-01T00:00:00.000Z'),
    });
    assert.equal(verifyLedgerMetadata({}), 'legacy');
    assert.equal(verifyLedgerMetadata(notes), 'valid');
    assert.equal(verifyLedgerMetadata({ ...notes, ledger_effect_amount: 123.46 }), 'invalid');
    assert.equal(verifyLedgerMetadata({ ...notes, retention_until: 'invalid' }), 'invalid');
    assert.equal(verifyLedgerMetadata({ ...notes, balance_bucket: 'UNKNOWN' }), 'invalid');
});
