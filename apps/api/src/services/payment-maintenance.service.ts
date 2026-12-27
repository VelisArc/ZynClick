import { PaymentStatus, PaymentType } from '@prisma/client';
import prisma from '../lib/prisma';
import { buildRetentionUntil, withLedgerMetadata } from './payment-ledger.service';

const PAYMENT_ORDER_EXPIRY_MINUTES = Math.max(
    Number.parseInt(process.env.PAYMENT_ORDER_EXPIRY_MINUTES || '20', 10) || 20,
    5
);
const PAYMENT_ORDER_EXPIRY_MS = PAYMENT_ORDER_EXPIRY_MINUTES * 60 * 1000;
const MAX_EXPIRY_SWEEP_BATCH = 250;

type ExpirableDeposit = {
    id: string;
    amount: number;
    created_at: Date;
    expires_at: Date | null;
    notes: unknown;
    provider_order_id: string | null;
};

function toObject(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function toDate(value: unknown): Date | null {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return value;
    }

    if (typeof value === 'string' || typeof value === 'number') {
        const parsed = new Date(value);
        if (!Number.isNaN(parsed.getTime())) {
            return parsed;
        }
    }

    return null;
}

function resolveRetentionUntil(notes: Record<string, unknown>, fallback: Date): Date {
    const existing = toDate(notes.retention_until);
    if (existing) {
        return existing;
    }
    return fallback;
}

export function getPaymentOrderExpiryMinutes(): number {
    return PAYMENT_ORDER_EXPIRY_MINUTES;
}

export function buildPendingDepositExpiryAt(baseline?: Date | string | null): Date {
    const baselineDate = toDate(baseline) || new Date();
    return new Date(baselineDate.getTime() + PAYMENT_ORDER_EXPIRY_MS);
}

export function resolvePendingDepositExpiryAt(input: {
    created_at: Date | string;
    expires_at?: Date | string | null;
    notes?: unknown;
}): Date {
    const directExpiry = toDate(input.expires_at);
    if (directExpiry) {
        return directExpiry;
    }

    const notes = toObject(input.notes);
    const notedExpiry = toDate(notes.order_expires_at);
    if (notedExpiry) {
        return notedExpiry;
    }

    return buildPendingDepositExpiryAt(input.created_at);
}

export async function expireStalePendingDepositOrders(params?: {
    userId?: string;
    now?: Date;
    limit?: number;
}) {
    const now = params?.now || new Date();
    const cutoff = new Date(now.getTime() - PAYMENT_ORDER_EXPIRY_MS);
    const limit = Math.max(1, Math.min(params?.limit || 100, MAX_EXPIRY_SWEEP_BATCH));

    const candidates = await prisma.paymentTransaction.findMany({
        where: {
            type: PaymentType.DEPOSIT,
            status: PaymentStatus.PENDING,
            provider: 'razorpay',
            ...(params?.userId ? { user_id: params.userId } : {}),
            OR: [{ expires_at: { lte: now } }, { expires_at: null, created_at: { lte: cutoff } }],
        },
        orderBy: { created_at: 'asc' },
        take: limit,
        select: {
            id: true,
            amount: true,
            created_at: true,
            expires_at: true,
            notes: true,
            provider_order_id: true,
        },
    });

    let expired = 0;
    for (const transaction of candidates as ExpirableDeposit[]) {
        const existingNotes = toObject(transaction.notes);
        const expiresAt = resolvePendingDepositExpiryAt(transaction);
        if (expiresAt.getTime() > now.getTime()) {
            continue;
        }

        const retentionUntil = resolveRetentionUntil(
            existingNotes,
            buildRetentionUntil({
                baseline: expiresAt,
                minimumDays: 365,
            })
        );

        const updateResult = await prisma.paymentTransaction.updateMany({
            where: {
                id: transaction.id,
                status: PaymentStatus.PENDING,
            },
            data: {
                status: PaymentStatus.EXPIRED,
                expires_at: expiresAt,
                notes: withLedgerMetadata(existingNotes, {
                    bucket: 'WALLET',
                    effectAmount: Number(transaction.amount || 0),
                    applied: false,
                    event: 'deposit_order_expired',
                    referenceType: 'razorpay_order',
                    referenceId: transaction.provider_order_id || transaction.id,
                    retentionUntil,
                    extra: {
                        order_expires_at: expiresAt.toISOString(),
                        expired_at: now.toISOString(),
                        expired_reason: 'payment_window_elapsed',
                        payment_window_minutes: PAYMENT_ORDER_EXPIRY_MINUTES,
                    },
                }),
            },
        });

        expired += updateResult.count;
    }

    return {
        checked: candidates.length,
        expired,
        expiry_minutes: PAYMENT_ORDER_EXPIRY_MINUTES,
        as_of: now.toISOString(),
    };
}
