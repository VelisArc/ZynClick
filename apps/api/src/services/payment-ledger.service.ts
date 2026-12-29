import crypto from 'crypto';
import { PaymentStatus, PaymentTransaction, PaymentType } from '@prisma/client';
import prisma from '../lib/prisma';

type BalanceBucket = 'WALLET' | 'AD_CREDIT';

type LedgerMetaInput = {
    bucket: BalanceBucket;
    effectAmount: number;
    applied?: boolean;
    event: string;
    referenceType?: string | null;
    referenceId?: string | null;
    retentionUntil?: Date | null;
    extra?: Record<string, unknown>;
};

type LedgerEffect = {
    walletDelta: number;
    adCreditDelta: number;
    bucket: BalanceBucket | null;
    applied: boolean;
};

type TransactionForIntegrity = Pick<
    PaymentTransaction,
    'id' | 'type' | 'status' | 'amount' | 'provider' | 'notes' | 'created_at'
>;

const AD_CREDIT_PROVIDERS = new Set([
    'signup_ad_credit_bonus',
    'qualified_deposit_bonus',
    'campaign_funding_ad_credit',
    'campaign_refund_ad_credit',
    'campaign_settlement_refund_ad_credit',
]);

const WALLET_ADJUSTMENT_PROVIDERS = new Set([
    'campaign_funding_wallet',
    'campaign_refund_wallet',
    'campaign_settlement_refund_wallet',
    'publisher_impression_revenue',
    'publisher_click_revenue',
    'withdrawal_reversal_wallet',
]);

function roundMoney(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }

    return Number.parseFloat(value.toFixed(2));
}

function toObject(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function createIntegrityHash(input: {
    bucket: BalanceBucket;
    effectAmount: number;
    applied: boolean;
    event: string;
    referenceType?: string | null;
    referenceId?: string | null;
    retentionUntil?: string | null;
}) {
    return crypto
        .createHash('sha256')
        .update(
            JSON.stringify({
                bucket: input.bucket,
                effect_amount: roundMoney(input.effectAmount),
                applied: input.applied,
                event: input.event,
                reference_type: input.referenceType || null,
                reference_id: input.referenceId || null,
                retention_until: input.retentionUntil || null,
            })
        )
        .digest('hex');
}

export function buildRetentionUntil(params?: {
    baseline?: Date | string | null;
    minimumDays?: number;
}): Date {
    const minimumDays = Math.max(1, Number(params?.minimumDays || 365));
    const now = Date.now();
    const minimumMs = minimumDays * 24 * 60 * 60 * 1000;
    const baselineDate =
        params?.baseline instanceof Date
            ? params.baseline
            : params?.baseline
              ? new Date(params.baseline)
              : null;
    const baselineMs =
        baselineDate && !Number.isNaN(baselineDate.getTime()) ? baselineDate.getTime() : 0;
    return new Date(Math.max(now + minimumMs, baselineMs));
}

export function withLedgerMetadata(existingNotes: unknown, meta: LedgerMetaInput) {
    const applied = meta.applied ?? Math.abs(meta.effectAmount) > 0;
    const retentionUntilIso = meta.retentionUntil ? meta.retentionUntil.toISOString() : null;
    return {
        ...toObject(existingNotes),
        // Extensions cannot override the canonical fields covered by the integrity hash.
        ...(meta.extra || {}),
        balance_bucket: meta.bucket,
        ledger_effect_amount: roundMoney(meta.effectAmount),
        ledger_effect_applied: applied,
        ledger_event: meta.event,
        ledger_reference_type: meta.referenceType || null,
        ledger_reference_id: meta.referenceId || null,
        retention_until: retentionUntilIso,
        integrity_hash: createIntegrityHash({
            bucket: meta.bucket,
            effectAmount: meta.effectAmount,
            applied,
            event: meta.event,
            referenceType: meta.referenceType,
            referenceId: meta.referenceId,
            retentionUntil: retentionUntilIso,
        }),
    };
}

/** Verify metadata written by withLedgerMetadata. Older entries may have no hash. */
export function verifyLedgerMetadata(notes: unknown): 'legacy' | 'valid' | 'invalid' {
    const record = toObject(notes);
    if (record.integrity_hash == null) return 'legacy';
    const bucket = record.balance_bucket;
    const amount = record.ledger_effect_amount;
    if ((bucket !== 'WALLET' && bucket !== 'AD_CREDIT') || typeof amount !== 'number' || !Number.isFinite(amount) ||
        typeof record.ledger_effect_applied !== 'boolean' || typeof record.ledger_event !== 'string' ||
        (record.ledger_reference_type != null && typeof record.ledger_reference_type !== 'string') ||
        (record.ledger_reference_id != null && typeof record.ledger_reference_id !== 'string') ||
        (record.retention_until != null && typeof record.retention_until !== 'string')) {
        return 'invalid';
    }
    const expected = createIntegrityHash({
        bucket, effectAmount: amount, applied: record.ledger_effect_applied, event: record.ledger_event,
        referenceType: typeof record.ledger_reference_type === 'string' ? record.ledger_reference_type : null,
        referenceId: typeof record.ledger_reference_id === 'string' ? record.ledger_reference_id : null,
        retentionUntil: typeof record.retention_until === 'string' ? record.retention_until : null,
    });
    return record.integrity_hash === expected ? 'valid' : 'invalid';
}

export function getLedgerEffectForTransaction(
    transaction: TransactionForIntegrity | null | undefined
): LedgerEffect {
    if (!transaction) {
        return {
            walletDelta: 0,
            adCreditDelta: 0,
            bucket: null,
            applied: false,
        };
    }

    const notes = toObject(transaction.notes);
    const explicitBucket =
        notes.balance_bucket === 'WALLET' || notes.balance_bucket === 'AD_CREDIT'
            ? (notes.balance_bucket as BalanceBucket)
            : null;
    const explicitApplied =
        typeof notes.ledger_effect_applied === 'boolean'
            ? notes.ledger_effect_applied
            : undefined;
    const explicitAmount = Number(notes.ledger_effect_amount);

    // An explicit unapplied entry must never be inferred as a successful balance change.
    if (explicitBucket && explicitApplied === false) {
        return { walletDelta: 0, adCreditDelta: 0, bucket: explicitBucket, applied: false };
    }

    if (
        explicitBucket &&
        explicitApplied === true &&
        Number.isFinite(explicitAmount) &&
        explicitAmount !== 0
    ) {
        return {
            walletDelta: explicitBucket === 'WALLET' ? roundMoney(explicitAmount) : 0,
            adCreditDelta: explicitBucket === 'AD_CREDIT' ? roundMoney(explicitAmount) : 0,
            bucket: explicitBucket,
            applied: true,
        };
    }

    const provider = String(transaction.provider || '').trim().toLowerCase();
    const amount = roundMoney(Number(transaction.amount || 0));
    const status = String(transaction.status || '').toUpperCase();
    const type = String(transaction.type || '').toUpperCase();

    if (type === PaymentType.DEPOSIT && status === PaymentStatus.SUCCESS) {
        return {
            walletDelta: amount,
            adCreditDelta: 0,
            bucket: 'WALLET',
            applied: true,
        };
    }

    if (type === PaymentType.WITHDRAWAL) {
        const requestedAmount = roundMoney(
            Number(notes.requested_amount ?? transaction.amount ?? 0) || 0
        );
        const walletDebited =
            typeof notes.wallet_debited === 'boolean'
                ? notes.wallet_debited
                : status !== PaymentStatus.FAILED;
        const applied = walletDebited && requestedAmount > 0;
        return {
            walletDelta: applied ? roundMoney(-requestedAmount) : 0,
            adCreditDelta: 0,
            bucket: 'WALLET',
            applied,
        };
    }

    if (type === PaymentType.ADJUSTMENT && status === PaymentStatus.SUCCESS) {
        if (AD_CREDIT_PROVIDERS.has(provider)) {
            return {
                walletDelta: 0,
                adCreditDelta: amount,
                bucket: 'AD_CREDIT',
                applied: true,
            };
        }

        if (WALLET_ADJUSTMENT_PROVIDERS.has(provider) || !provider) {
            return {
                walletDelta: amount,
                adCreditDelta: 0,
                bucket: 'WALLET',
                applied: true,
            };
        }

        return {
            walletDelta: amount,
            adCreditDelta: 0,
            bucket: 'WALLET',
            applied: true,
        };
    }

    return {
        walletDelta: 0,
        adCreditDelta: 0,
        bucket: explicitBucket,
        applied: false,
    };
}

export async function calculateUserBalanceIntegrity(userId: string) {
    const [account, transactions] = await Promise.all([
        prisma.user.findUnique({
            where: { id: userId },
            select: {
                wallet_balance: true,
                ad_credit_balance: true,
            },
        }),
        prisma.paymentTransaction.findMany({
            where: { user_id: userId },
            orderBy: { created_at: 'asc' },
            select: {
                id: true,
                type: true,
                status: true,
                amount: true,
                provider: true,
                notes: true,
                created_at: true,
            },
        }),
    ]);

    const walletActual = roundMoney(Number(account?.wallet_balance ?? 0));
    const adCreditActual = roundMoney(Number(account?.ad_credit_balance ?? 0));
    const totals = transactions.reduce(
        (acc, transaction) => {
            const effect = getLedgerEffectForTransaction(transaction);
            if (verifyLedgerMetadata(transaction.notes) === 'invalid') acc.invalidIntegrityHashes += 1;
            acc.walletExpected = roundMoney(acc.walletExpected + effect.walletDelta);
            acc.adCreditExpected = roundMoney(acc.adCreditExpected + effect.adCreditDelta);
            if (transaction.type === PaymentType.DEPOSIT && transaction.status === PaymentStatus.PENDING) {
                acc.pendingDeposits += 1;
            }
            if (transaction.type === PaymentType.DEPOSIT && transaction.status === PaymentStatus.EXPIRED) {
                acc.expiredDeposits += 1;
            }
            if (
                transaction.type === PaymentType.WITHDRAWAL &&
                transaction.status === PaymentStatus.PENDING
            ) {
                acc.pendingWithdrawals += 1;
            }
            return acc;
        },
        {
            walletExpected: 0,
            adCreditExpected: 0,
            pendingDeposits: 0,
            expiredDeposits: 0,
            pendingWithdrawals: 0,
            invalidIntegrityHashes: 0,
        }
    );

    const walletDelta = roundMoney(walletActual - totals.walletExpected);
    const adCreditDelta = roundMoney(adCreditActual - totals.adCreditExpected);

    return {
        wallet: {
            actual: walletActual,
            expected: totals.walletExpected,
            delta: walletDelta,
            matches: Math.abs(walletDelta) < 0.01,
        },
        ad_credit: {
            actual: adCreditActual,
            expected: totals.adCreditExpected,
            delta: adCreditDelta,
            matches: Math.abs(adCreditDelta) < 0.01,
        },
        pending_deposits: totals.pendingDeposits,
        expired_deposits: totals.expiredDeposits,
        pending_withdrawals: totals.pendingWithdrawals,
        invalid_integrity_hashes: totals.invalidIntegrityHashes,
        requires_manual_review:
            totals.invalidIntegrityHashes > 0 || Math.abs(walletDelta) >= 0.01 || Math.abs(adCreditDelta) >= 0.01,
        ledger_entries: transactions.length,
    };
}
