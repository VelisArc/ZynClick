import { PaymentStatus, PaymentType } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import prisma from '../lib/prisma';
import { redis } from '../lib/redis';
import { buildRetentionUntil, withLedgerMetadata } from './payment-ledger.service';

export type PayoutState = 'PENDING' | 'SUCCESS' | 'FAILED';
const object = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

export function cashfreeState(status: unknown, code?: unknown, event?: unknown): PayoutState {
    const s = String(status || '').toUpperCase().trim();
    const c = String(code || '').toUpperCase().trim();
    const e = String(event || '').toUpperCase().trim();
    if (['FAILED', 'FAILURE', 'REVERSED', 'REJECTED', 'CANCELLED'].includes(s) ||
        ['FAILED', 'FAILURE', 'REVERSED', 'REJECTED', 'CANCELLED'].some(v => c.includes(v)) ||
        ['TRANSFER_FAILED', 'TRANSFER_REVERSED', 'TRANSFER_REJECTED'].includes(e)) return 'FAILED';
    if ((s === 'SUCCESS' && c === 'COMPLETED') || e === 'TRANSFER_SUCCESS') return 'SUCCESS';
    return 'PENDING';
}

export function isCashfreePayoutConfigured() {
    const values = [process.env.CASHFREE_PAYOUT_CLIENT_ID, process.env.CASHFREE_PAYOUT_CLIENT_SECRET,
        process.env.CASHFREE_PAYOUT_BASE_URL];
    if (values.some(v => !v?.trim() || /YOUR_|REPLACE|PLACEHOLDER/i.test(v))) return false;
    try {
        const url = new URL(values[2]!);
        return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
    } catch { return false; }
}

async function requestTransfer(path: string, body?: Record<string, unknown>) {
    if (!isCashfreePayoutConfigured()) throw new Error('Cashfree is not configured');
    const base = (process.env.CASHFREE_PAYOUT_BASE_URL || '').replace(/\/+$/, '');
    const response = await fetch(base + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {
            'content-type': 'application/json', accept: 'application/json',
            'x-client-id': process.env.CASHFREE_PAYOUT_CLIENT_ID!,
            'x-client-secret': process.env.CASHFREE_PAYOUT_CLIENT_SECRET!,
            'x-api-version': process.env.CASHFREE_PAYOUT_API_VERSION || '2024-01-01',
            ...(body ? { 'x-request-id': String(body.transfer_id) } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
        if (!body && response.status === 404) return null;
        throw new Error(`Cashfree transfer request failed (${response.status})`);
    }
    const payload = object(await response.json());
    const data = Object.keys(object(payload.data)).length ? object(payload.data) : payload;
    return { state: cashfreeState(data.status, data.status_code),
        status: typeof data.status === 'string' ? data.status : null,
        code: typeof data.status_code === 'string' ? data.status_code : null,
        transferId: typeof data.transfer_id === 'string' ? data.transfer_id : null,
        utr: typeof data.transfer_utr === 'string' ? data.transfer_utr : null };
}

export async function submitCashfreePayout(input: {
    transferId: string; amount: number; beneficiaryId: string; methodType: string; userId: string;
}) {
    const result = await requestTransfer('/transfers', {
        transfer_id: input.transferId, transfer_amount: Number(input.amount.toFixed(2)),
        transfer_currency: 'INR', transfer_mode: input.methodType === 'UPI' ? 'upi' : 'banktransfer',
        beneficiary_details: { beneficiary_id: input.beneficiaryId },
        remarks: `ZynClick withdrawal for ${input.userId}`,
    });
    if (!result || (result.transferId && result.transferId !== input.transferId))
        throw new Error('Cashfree transfer identity mismatch');
    return result;
}

/** Apply terminal states once, including an explicitly confirmed reversal after success. */
export async function applyCashfreePayout(input: {
    transferId: string; state: PayoutState; status?: string | null; code?: string | null;
    utr?: string | null; reversal?: boolean; source: string;
}) {
    return prisma.$transaction(async tx => {
        const row = await tx.paymentTransaction.findFirst({ where: {
            provider: 'cashfree_payout', provider_order_id: input.transferId, type: PaymentType.WITHDRAWAL,
        } });
        if (!row) return null;
        const notes = object(row.notes);
        const eligible = row.status === PaymentStatus.PENDING ||
            (row.status === PaymentStatus.SUCCESS && input.state === 'FAILED' && input.reversal);
        if (!eligible || input.state === 'PENDING') return { transaction: row, refunded: false, requestedAmount: row.amount };
        const refund = input.state === 'FAILED' && notes.wallet_debited === true;
        const amount = Number(notes.requested_amount ?? row.amount);
        if (refund && (!Number.isFinite(amount) || amount <= 0 || amount !== row.amount))
            throw new Error('Invalid withdrawal refund amount');
        const updated = await tx.paymentTransaction.updateMany({
            where: { id: row.id, status: row.status },
            data: { status: input.state === 'SUCCESS' ? PaymentStatus.SUCCESS : PaymentStatus.FAILED,
                provider_payment_id: input.utr || row.provider_payment_id,
                notes: { ...notes, provider_status: input.status || null, provider_status_code: input.code || null,
                    payout_update_source: input.source, payout_updated_at: new Date().toISOString(),
                    refunded_after_failure: refund } as never },
        });
        if (!updated.count) return { transaction: row, refunded: false, requestedAmount: row.amount };
        if (refund) {
            await tx.user.update({ where: { id: row.user_id }, data: { wallet_balance: { increment: amount } } });
            await tx.paymentTransaction.create({ data: {
                user_id: row.user_id, type: PaymentType.ADJUSTMENT, status: PaymentStatus.SUCCESS,
                amount, currency: row.currency, provider: 'withdrawal_reversal_wallet',
                notes: withLedgerMetadata({ source: input.source, transfer_id: input.transferId,
                    original_withdrawal_id: row.id }, {
                    bucket: 'WALLET', effectAmount: amount, event: 'withdrawal_reversal_wallet',
                    referenceType: 'payment_transaction', referenceId: row.id,
                    retentionUntil: buildRetentionUntil({ baseline: row.created_at, minimumDays: 365 }),
                }),
            } });
        }
        const transaction = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: row.id } });
        return { transaction, refunded: refund, requestedAmount: amount };
    });
}

/** Recover reserved transfers after crashes or ambiguous provider responses. */
export async function reconcileCashfreePayouts() {
    if (!isCashfreePayoutConfigured()) return { checked: 0, errors: 0 };
    const rows = await prisma.paymentTransaction.findMany({ where: {
        provider: 'cashfree_payout', type: PaymentType.WITHDRAWAL, status: PaymentStatus.PENDING,
        provider_order_id: { not: null }, created_at: { lte: new Date(Date.now() - 120000) },
    }, orderBy: { updated_at: 'asc' }, take: 10 });
    let errors = 0;
    for (const row of rows) {
        const id = row.provider_order_id!;
        const lock = `cashfree:reconcile:${id}`;
        const token = randomUUID();
        try {
            if (await redis.set(lock, token, 'PX', 60000, 'NX') !== 'OK') continue;
            try {
                const notes = object(row.notes);
                let result = await requestTransfer('/transfers?transfer_id=' + encodeURIComponent(id));
                if (!result) {
                    // Only durable, already-debited intents contain the complete retry payload.
                    if (notes.payout_intent_version !== 1 || notes.wallet_debited !== true || typeof notes.beneficiary_id !== 'string' ||
                        typeof notes.method_type !== 'string' || !Number.isFinite(Number(notes.net_payout))) continue;
                    result = await submitCashfreePayout({ transferId: id, amount: Number(notes.net_payout),
                        beneficiaryId: notes.beneficiary_id, methodType: notes.method_type, userId: row.user_id });
                }
                if (result.transferId && result.transferId !== id) throw new Error('Transfer identity mismatch');
                await applyCashfreePayout({ transferId: id, state: result.state, status: result.status,
                    code: result.code, utr: result.utr, source: 'scheduled_reconciliation' });
            } finally {
                await redis.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
                    1, lock, token).catch(() => {});
            }
        } catch { errors++; }
        finally {
            // Rotate unresolved rows so a failing provider record cannot starve the queue.
            await prisma.paymentTransaction.updateMany({ where: { id: row.id, status: PaymentStatus.PENDING },
                data: { updated_at: new Date() } }).catch(() => {});
        }
    }
    return { checked: rows.length, errors };
}

export async function getCashfreePayoutDiagnostics() {
    const where = { provider: 'cashfree_payout', type: PaymentType.WITHDRAWAL, status: PaymentStatus.PENDING };
    const [pending, oldest] = await Promise.all([
        prisma.paymentTransaction.count({ where }),
        prisma.paymentTransaction.findFirst({ where, orderBy: { created_at: 'asc' },
            select: { id: true, created_at: true } }),
    ]);
    return { configured: isCashfreePayoutConfigured(), pending, oldest: oldest || null };
}
