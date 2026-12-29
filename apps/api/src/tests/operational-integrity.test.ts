import test from 'node:test';
import assert from 'node:assert/strict';
import { PaymentStatus, PaymentType } from '@prisma/client';
import { Role } from '@prisma/client';
import { signAccessToken, verifyAccessToken } from '../lib/jwt';
import { getLedgerEffectForTransaction, verifyLedgerMetadata, withLedgerMetadata } from '../services/payment-ledger.service';
import { nextOptimizerAttempt } from '../services/optimizer-work-queue';

test('ledger metadata detects corruption and respects unapplied entries', () => {
    const notes = withLedgerMetadata({}, {
        bucket: 'WALLET', effectAmount: 12, applied: false, event: 'pending',
        extra: { balance_bucket: 'AD_CREDIT' },
    });
    assert.equal(notes.balance_bucket, 'WALLET');
    assert.equal(verifyLedgerMetadata(notes), 'valid');
    assert.equal(verifyLedgerMetadata({ ...notes, ledger_effect_amount: 13 }), 'invalid');
    assert.equal(verifyLedgerMetadata({}), 'legacy');
    const effect = getLedgerEffectForTransaction({
        id: 'test', type: PaymentType.DEPOSIT, status: PaymentStatus.SUCCESS,
        amount: 12, provider: 'razorpay', notes, created_at: new Date(),
    });
    assert.equal(effect.applied, false);
    assert.equal(effect.walletDelta, 0);
});

test('optimizer retries are bounded and malformed messages are quarantined', () => {
    assert.equal(nextOptimizerAttempt('invalid').outcome, 'dead');
    const first = nextOptimizerAttempt('{"campaignId":"c"}');
    assert.equal(first.outcome, 'retry');
    const second = nextOptimizerAttempt(first.payload);
    assert.equal(nextOptimizerAttempt(second.payload).outcome, 'dead');
});

test('refreshed tokens retain the original sign-in time and expire absolutely', async () => {
    const now = Math.floor(Date.now() / 1000);
    const identity = { id: 'test-user', email: 'test@example.com', role: Role.PUBLISHER };
    const token = await signAccessToken({ ...identity, auth_time: now - 60 });
    assert.equal((await verifyAccessToken(token))?.auth_time, now - 60);
    const expired = await signAccessToken({ ...identity, auth_time: now - 91 * 86400 });
    assert.equal(await verifyAccessToken(expired), null);
});
