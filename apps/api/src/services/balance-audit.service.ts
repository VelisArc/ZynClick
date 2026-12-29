import { PaymentStatus, PaymentType } from '@prisma/client';
import prisma from '../lib/prisma';
import { getLedgerEffectForTransaction, verifyLedgerMetadata } from './payment-ledger.service';
export { verifyLedgerMetadata };

const PAGE_SIZE = 500;
const DEFAULT_LIMIT = 20000;

async function accountSnapshot(userId: string) {
    const [account, ledger] = await Promise.all([
        prisma.user.findUnique({
            where: { id: userId },
            select: { wallet_balance: true, ad_credit_balance: true, updated_at: true },
        }),
        prisma.paymentTransaction.aggregate({
            where: { user_id: userId },
            _count: { _all: true },
            _max: { updated_at: true },
        }),
    ]);
    if (!account) return null;
    return { ...account, entries: ledger._count._all, latest: ledger._max.updated_at };
}

function sameSnapshot(a: NonNullable<Awaited<ReturnType<typeof accountSnapshot>>>,
    b: NonNullable<Awaited<ReturnType<typeof accountSnapshot>>>) {
    return a.wallet_balance === b.wallet_balance && a.ad_credit_balance === b.ad_credit_balance &&
        a.updated_at.getTime() === b.updated_at.getTime() && a.entries === b.entries &&
        (a.latest?.getTime() ?? null) === (b.latest?.getTime() ?? null);
}

/** Read-only, bounded ledger inspection. A moving account cannot be declared matched. */
export async function auditAccountBalance(userId: string, maxEntries = DEFAULT_LIMIT) {
    const limit = Math.max(1, Math.min(100000, Math.floor(maxEntries)));
    const before = await accountSnapshot(userId);
    if (!before) return null;

    let scanned = 0;
    let lastId: string | undefined;
    let walletCents = 0;
    let creditCents = 0;
    let invalidHashes = 0;
    let legacyEntries = 0;
    while (scanned < limit) {
        const rows = await prisma.paymentTransaction.findMany({
            where: { user_id: userId, ...(lastId ? { id: { gt: lastId } } : {}) },
            orderBy: { id: 'asc' },
            take: Math.min(PAGE_SIZE, limit - scanned),
            select: {
                id: true, type: true, status: true, amount: true, provider: true,
                notes: true, created_at: true,
            },
        });
        if (!rows.length) break;
        for (const row of rows) {
            const effect = getLedgerEffectForTransaction(row);
            walletCents += Math.round(effect.walletDelta * 100);
            creditCents += Math.round(effect.adCreditDelta * 100);
            if (!Number.isSafeInteger(walletCents) || !Number.isSafeInteger(creditCents)) {
                throw new Error('Ledger total exceeds safe integer range');
            }
            const verification = verifyLedgerMetadata(row.notes);
            if (verification === 'invalid') invalidHashes++;
            if (verification === 'legacy') legacyEntries++;
        }
        scanned += rows.length;
        lastId = rows[rows.length - 1].id;
        if (rows.length < Math.min(PAGE_SIZE, limit - scanned + rows.length)) break;
    }
    const after = await accountSnapshot(userId);
    const stable = Boolean(after && sameSnapshot(before, after) && scanned === before.entries);
    const walletActual = Math.round(Number(before.wallet_balance || 0) * 100);
    const creditActual = Math.round(Number(before.ad_credit_balance || 0) * 100);
    const walletDelta = walletActual - walletCents;
    const creditDelta = creditActual - creditCents;
    const status = !after || !sameSnapshot(before, after) ? 'changed_during_scan'
        : scanned < before.entries ? 'incomplete'
        : !stable ? 'changed_during_scan'
        : invalidHashes || walletDelta || creditDelta ? 'review' : 'matched';
    return {
        user_id: userId, status, scanned, total_entries: before.entries,
        invalid_hashes: invalidHashes, legacy_entries: legacyEntries,
        actual_balances: {
            wallet: Math.round(Number((after || before).wallet_balance || 0) * 100) / 100,
            ad_credit: Math.round(Number((after || before).ad_credit_balance || 0) * 100) / 100,
        },
        // Partial or unstable totals are not suitable for reconciliation.
        balances: stable ? {
            wallet: { actual: walletActual / 100, expected: walletCents / 100, delta: walletDelta / 100 },
            ad_credit: { actual: creditActual / 100, expected: creditCents / 100, delta: creditDelta / 100 },
        } : null,
    };
}

/** Bounded publisher-facing summary. Unstable or partial scans never report a match. */
export async function getBalanceSummary(userId: string) {
    const [audit, pendingDeposits, expiredDeposits, pendingWithdrawals] = await Promise.all([
        auditAccountBalance(userId, 5000),
        prisma.paymentTransaction.count({ where: { user_id: userId, type: PaymentType.DEPOSIT, status: PaymentStatus.PENDING } }),
        prisma.paymentTransaction.count({ where: { user_id: userId, type: PaymentType.DEPOSIT, status: PaymentStatus.EXPIRED } }),
        prisma.paymentTransaction.count({ where: { user_id: userId, type: PaymentType.WITHDRAWAL, status: PaymentStatus.PENDING } }),
    ]);
    if (!audit) throw new Error('Account not found');
    const bucket = (name: 'wallet' | 'ad_credit') => {
        const balance = audit.balances?.[name];
        return {
            actual: audit.actual_balances[name],
            expected: balance?.expected ?? null,
            delta: balance?.delta ?? null,
            matches: Boolean(balance && balance.delta === 0),
        };
    };
    return {
        wallet: bucket('wallet'), ad_credit: bucket('ad_credit'),
        pending_deposits: pendingDeposits, expired_deposits: expiredDeposits,
        pending_withdrawals: pendingWithdrawals, ledger_entries: audit.total_entries,
        invalid_integrity_hashes: audit.invalid_hashes, status: audit.status,
        requires_manual_review: audit.status !== 'matched',
    };
}

/** Keyset pagination keeps platform-wide reviews bounded and resumable. */
export async function auditBalancePage(after?: string, limit = 10) {
    const size = Math.max(1, Math.min(20, Math.floor(limit)));
    const users = await prisma.user.findMany({
        where: after ? { id: { gt: after } } : {},
        select: { id: true },
        orderBy: { id: 'asc' },
        take: size + 1,
    });
    const results = [];
    for (const user of users.slice(0, size)) {
        results.push(await auditAccountBalance(user.id, 5000));
    }
    return {
        results,
        next_cursor: users.length > size ? users[size - 1].id : null,
    };
}
