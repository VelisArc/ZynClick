import crypto from 'crypto';
import { PaymentMethodType, PaymentStatus, PaymentType, Prisma } from '@prisma/client';
import { FastifyInstance, FastifyRequest } from 'fastify';
import Razorpay from 'razorpay';
import { z } from 'zod';
import {
    DEFAULT_PAYOUT_THRESHOLD,
    PLATFORM_FEE_RATE,
    PUBLISHER_REVENUE_RATE,
    WITHDRAWAL_MAINTENANCE_RATE,
    calculateWithdrawalBreakdown,
} from '../constants/monetization';
import prisma from '../lib/prisma';
import { JWTPayload, requirePublisher } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { writeAuditLog } from '../services/audit.service';
import { handleAccountDeletionPayoutUpdate } from '../services/account-deletion.service';
import {
    buildRetentionUntil,
    withLedgerMetadata,
} from '../services/payment-ledger.service';
import { getBalanceSummary } from '../services/balance-audit.service';
import {
    buildPendingDepositExpiryAt,
    expireStalePendingDepositOrders,
    getPaymentOrderExpiryMinutes,
    resolvePendingDepositExpiryAt,
} from '../services/payment-maintenance.service';
import { apiResponse, getClientIP, getPagination } from '../utils/helpers';

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID;
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET;
const CASHFREE_PAYOUT_CLIENT_ID = process.env.CASHFREE_PAYOUT_CLIENT_ID;
const CASHFREE_PAYOUT_CLIENT_SECRET = process.env.CASHFREE_PAYOUT_CLIENT_SECRET;
const CASHFREE_PAYOUT_BASE_URL = (process.env.CASHFREE_PAYOUT_BASE_URL || '').replace(/\/+$/, '');
const CASHFREE_PAYOUT_API_VERSION = process.env.CASHFREE_PAYOUT_API_VERSION || '2024-01-01';
const CASHFREE_PAYOUT_WEBHOOK_SECRET =
    process.env.CASHFREE_PAYOUT_WEBHOOK_SECRET || CASHFREE_PAYOUT_CLIENT_SECRET;
const CASHFREE_WEBHOOK_MAX_SKEW_SECONDS = Math.max(
    Number.parseInt(process.env.CASHFREE_WEBHOOK_MAX_SKEW_SECONDS || '300', 10) || 300,
    30
);
const razorpay =
    RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET
        ? new Razorpay({
              key_id: RAZORPAY_KEY_ID,
              key_secret: RAZORPAY_KEY_SECRET,
          })
        : null;

type RazorpayOrderPayload = {
    amount: number;
    currency: string;
    receipt: string;
};

type RazorpayOrderResult = {
    id: string;
    amount: number;
    currency: string;
    receipt?: string;
};

async function createRazorpayOrderViaHttp(
    payload: RazorpayOrderPayload
): Promise<RazorpayOrderResult> {
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
        throw new Error('Missing Razorpay credentials.');
    }

    const auth = Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64');
    const response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });

    const raw = await response.text();
    const parsed = raw ? JSON.parse(raw) : {};

    if (!response.ok) {
        const providerMessage =
            typeof parsed?.error?.description === 'string'
                ? parsed.error.description
                : typeof parsed?.error?.reason === 'string'
                  ? parsed.error.reason
                  : typeof parsed?.message === 'string'
                    ? parsed.message
                    : 'Razorpay order creation failed';
        throw new Error(providerMessage);
    }

    return {
        id: String(parsed.id || ''),
        amount: Number(parsed.amount || payload.amount),
        currency: String(parsed.currency || payload.currency),
        receipt: String(parsed.receipt || payload.receipt),
    };
}

async function createRazorpayOrderWithFallback(
    payload: RazorpayOrderPayload
): Promise<RazorpayOrderResult> {
    if (!razorpay) {
        return createRazorpayOrderViaHttp(payload);
    }

    try {
        const order = await razorpay.orders.create(payload);
        return {
            id: String(order.id),
            amount: Number(order.amount),
            currency: String(order.currency),
            receipt: String(order.receipt || payload.receipt),
        };
    } catch (sdkError) {
        try {
            return await createRazorpayOrderViaHttp(payload);
        } catch (httpError) {
            if (httpError instanceof Error) {
                throw httpError;
            }

            if (sdkError instanceof Error) {
                throw sdkError;
            }

            throw new Error('Failed to create payment order', {
                cause: httpError,
            });
        }
    }
}

const createOrderSchema = z.object({
    amount: z.coerce.number().min(100, 'Amount must be at least 100 INR').max(1_000_000),
    currency: z.literal('INR').default('INR'),
});

const withdrawSchema = z.object({
    amount: z.coerce
        .number()
        .int('Withdrawal amount must be a whole INR number like 101, 102, or 103')
        .min(
            DEFAULT_PAYOUT_THRESHOLD,
            `Withdrawal amount must be at least INR ${DEFAULT_PAYOUT_THRESHOLD}`
        )
        .max(1_000_000),
    method_id: z.string().trim().min(1).optional(),
});

const verifyPaymentSchema = z.object({
    razorpay_order_id: z.string().min(1),
    razorpay_payment_id: z.string().min(1),
    razorpay_signature: z.string().min(1),
});

const paymentListQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
});

const paymentMethodIdParamSchema = z.object({
    id: z.string().min(1, 'Payment method ID is required'),
});

type RawBodyRequest = FastifyRequest & {
    rawBody?: string | Buffer;
};

const createPaymentMethodSchema = z
    .object({
        type: z.enum(['BANK', 'UPI']).default('BANK'),
        account_holder: z.string().trim().min(2).max(120),
        phone: z
            .string()
            .trim()
            .regex(/^\+?[1-9]\d{9,14}$/, 'Phone must be in E.164 format, e.g. +919876543210'),
        account_number: z.string().trim().min(6).max(32).optional(),
        ifsc: z.string().trim().toUpperCase().min(4).max(20).optional(),
        upi_id: z.string().trim().min(3).max(120).optional(),
        is_default: z.coerce.boolean().optional().default(false),
    })
    .superRefine((data, ctx) => {
        if (data.type === 'BANK') {
            if (!data.account_number) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['account_number'],
                    message: 'Account number is required for bank method',
                });
            }

            if (!data.ifsc) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['ifsc'],
                    message: 'IFSC is required for bank method',
                });
            }
        }

        if (data.type === 'UPI' && !data.upi_id) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['upi_id'],
                message: 'UPI ID is required for UPI method',
            });
        }
    });

function toLast4(accountNumber: string | undefined) {
    if (!accountNumber) {
        return null;
    }

    const compact = accountNumber.replace(/\s+/g, '');
    return compact.slice(-4) || null;
}

function verifySignature(payload: string | Buffer, secret: string, signature: string): boolean {
    const generated = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const expectedBuffer = Buffer.from(generated);
    const signatureBuffer = Buffer.from(signature);

    if (expectedBuffer.length !== signatureBuffer.length) {
        return false;
    }

    return crypto.timingSafeEqual(expectedBuffer, signatureBuffer);
}

function timingSafeStringEqual(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    if (leftBuffer.length !== rightBuffer.length) {
        return false;
    }
    return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function isHexString(value: string): boolean {
    return /^[0-9a-fA-F]+$/.test(value);
}

function signaturesMatch(provided: string, expected: string): boolean {
    if (timingSafeStringEqual(provided, expected)) {
        return true;
    }

    if (isHexString(provided) && isHexString(expected)) {
        return timingSafeStringEqual(provided.toLowerCase(), expected.toLowerCase());
    }

    return false;
}

function parseWebhookTimestampMs(raw?: string): number | null {
    if (!raw) {
        return null;
    }

    const numeric = Number.parseInt(raw, 10);
    if (!Number.isFinite(numeric) || numeric <= 0) {
        return null;
    }

    // Many providers send UNIX seconds; accept ms if already present.
    return numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
}

type PaymentMethodPayload = z.infer<typeof createPaymentMethodSchema>;
type CashfreeTransferState = 'PENDING' | 'SUCCESS' | 'FAILED';

function hasConfiguredSecret(value: string | undefined): boolean {
    const normalized = String(value || '').trim();
    if (!normalized) {
        return false;
    }

    const marker = normalized.toUpperCase();
    const placeholders = new Set([
        'PENDING',
        'PENDING_REPLACE_ME',
        'REPLACE_ME',
        'CHANGE_ME',
        'CHANGEME',
        'DUMMY',
        'NONE',
        'NA',
        'N/A',
        'NOT_SET',
        'NOTSET',
    ]);

    if (placeholders.has(marker)) {
        return false;
    }

    // Render/UI placeholders like "your_key_here", "replace-with-secret"
    if (marker.includes('YOUR_') || marker.includes('REPLACE') || marker.includes('PLACEHOLDER')) {
        return false;
    }

    return true;
}

function isCashfreeConfigured(): boolean {
    return Boolean(
        hasConfiguredSecret(CASHFREE_PAYOUT_CLIENT_ID) &&
        hasConfiguredSecret(CASHFREE_PAYOUT_CLIENT_SECRET) &&
        hasConfiguredSecret(CASHFREE_PAYOUT_BASE_URL)
    );
}

function isRazorpayConfigured(): boolean {
    return Boolean(hasConfiguredSecret(RAZORPAY_KEY_ID) && hasConfiguredSecret(RAZORPAY_KEY_SECRET));
}

function getRazorpayMode(): 'live' | 'test' | 'unconfigured' {
    if (!isRazorpayConfigured()) {
        return 'unconfigured';
    }

    return String(RAZORPAY_KEY_ID || '')
        .trim()
        .toLowerCase()
        .startsWith('rzp_test_')
        ? 'test'
        : 'live';
}

function getCashfreeMode(): 'live' | 'test' | 'unconfigured' {
    if (!isCashfreeConfigured()) {
        return 'unconfigured';
    }

    return CASHFREE_PAYOUT_BASE_URL.toLowerCase().includes('sandbox') ? 'test' : 'live';
}

function buildPaymentProviderDiagnostics() {
    const razorpayMode = getRazorpayMode();
    const cashfreeMode = getCashfreeMode();
    return {
        razorpay: {
            configured: isRazorpayConfigured(),
            mode: razorpayMode,
            webhook_ready: hasConfiguredSecret(RAZORPAY_WEBHOOK_SECRET),
            ready: razorpayMode !== 'unconfigured',
        },
        cashfree: {
            configured: isCashfreeConfigured(),
            mode: cashfreeMode,
            webhook_ready: hasConfiguredSecret(CASHFREE_PAYOUT_WEBHOOK_SECRET),
            ready: cashfreeMode !== 'unconfigured',
            api_version: CASHFREE_PAYOUT_API_VERSION,
            base_url_host: CASHFREE_PAYOUT_BASE_URL
                ? (() => {
                      try {
                          return new URL(CASHFREE_PAYOUT_BASE_URL).host;
                      } catch {
                          return null;
                      }
                  })()
                : null,
        },
    };
}

function normalizePhoneForCashfree(rawPhone: string): { countryCode: string; phone: string } {
    const digits = rawPhone.replace(/\D+/g, '');
    if (digits.length < 10) {
        throw new Error('Invalid phone number for payout beneficiary');
    }

    if (digits.length === 10) {
        return { countryCode: '+91', phone: digits };
    }

    const phone = digits.slice(-10);
    const countryCodePart = digits.slice(0, -10) || '91';
    return { countryCode: `+${countryCodePart}`, phone };
}

function toObject(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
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

function resolveRetentionUntilFromNotes(notes: Record<string, unknown>, fallback: Date): Date {
    const existing = toDate(notes.retention_until);
    if (existing) {
        return existing;
    }
    return fallback;
}

function getCashfreeTransferState(params: {
    status?: unknown;
    statusCode?: unknown;
    eventType?: unknown;
}): CashfreeTransferState {
    const status = String(params.status || '')
        .trim()
        .toUpperCase();
    const statusCode = String(params.statusCode || '')
        .trim()
        .toUpperCase();
    const eventType = String(params.eventType || '')
        .trim()
        .toUpperCase();

    if (
        (status === 'SUCCESS' && statusCode === 'COMPLETED') ||
        eventType === 'TRANSFER_SUCCESS' ||
        eventType === 'TRANSFER_ACKNOWLEDGED'
    ) {
        return 'SUCCESS';
    }

    if (
        ['FAILED', 'FAILURE', 'REVERSED', 'REJECTED', 'CANCELLED'].includes(status) ||
        ['FAILED', 'FAILURE', 'REVERSED', 'REJECTED', 'CANCELLED'].some((token) =>
            statusCode.includes(token)
        ) ||
        ['TRANSFER_FAILED', 'TRANSFER_REVERSED', 'TRANSFER_REJECTED'].includes(eventType)
    ) {
        return 'FAILED';
    }

    return 'PENDING';
}

function verifyCashfreeWebhookSignature(params: {
    rawBody: string | Buffer;
    signature: string;
    timestamp?: string;
}): boolean {
    if (!CASHFREE_PAYOUT_WEBHOOK_SECRET) {
        return false;
    }

    const body =
        typeof params.rawBody === 'string' ? params.rawBody : params.rawBody.toString('utf8');
    const rawSig = params.signature.trim();
    if (!rawSig) {
        return false;
    }

    const providedSignature = rawSig.replace(/^sha256=/i, '').trim();
    if (!providedSignature) {
        return false;
    }

    const timestampMs = parseWebhookTimestampMs(params.timestamp);
    if (params.timestamp && timestampMs !== null) {
        const maxSkewMs = CASHFREE_WEBHOOK_MAX_SKEW_SECONDS * 1000;
        if (Math.abs(Date.now() - timestampMs) > maxSkewMs) {
            return false;
        }
    }

    const encodings: Array<'hex' | 'base64'> = ['hex', 'base64'];
    const payloadVariants = [body];
    if (params.timestamp) {
        payloadVariants.push(`${params.timestamp}${body}`);
        payloadVariants.push(`${body}${params.timestamp}`);
    }

    const expected: string[] = [];
    for (const payload of payloadVariants) {
        for (const encoding of encodings) {
            expected.push(
                crypto
                    .createHmac('sha256', CASHFREE_PAYOUT_WEBHOOK_SECRET)
                    .update(payload)
                    .digest(encoding)
            );
        }
    }

    return expected.some((candidate) => signaturesMatch(providedSignature, candidate));
}

async function cashfreeRequest<T = Record<string, unknown>>(params: {
    path: string;
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
}) {
    if (!isCashfreeConfigured()) {
        throw new Error('Cashfree payout is not configured');
    }

    const url = params.path.startsWith('http')
        ? params.path
        : `${CASHFREE_PAYOUT_BASE_URL}${params.path}`;

    const response = await fetch(url, {
        method: params.method,
        headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            'x-client-id': String(CASHFREE_PAYOUT_CLIENT_ID),
            'x-client-secret': String(CASHFREE_PAYOUT_CLIENT_SECRET),
            'x-api-version': CASHFREE_PAYOUT_API_VERSION,
            ...(params.extraHeaders || {}),
        },
        body: params.body ? JSON.stringify(params.body) : undefined,
    });

    const raw = await response.text();
    const payload: Record<string, unknown> = (() => {
        try {
            return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    })();

    if (!response.ok) {
        const providerMessage =
            typeof payload.message === 'string'
                ? payload.message
                : typeof payload.error === 'string'
                  ? payload.error
                  : `Cashfree API request failed (${response.status})`;
        throw new Error(`Cashfree API request failed (${response.status}): ${providerMessage}`);
    }

    return payload as T;
}

async function createCashfreeBeneficiary(params: {
    user: JWTPayload;
    method: PaymentMethodPayload;
}) {
    if (!isCashfreeConfigured()) {
        return null;
    }

    const beneficiaryId = `vls_${params.user.id.slice(-6)}_${Date.now().toString(36)}`;
    const phone = normalizePhoneForCashfree(params.method.phone);
    const instrumentDetails =
        params.method.type === 'BANK'
            ? {
                  bank_account_number: params.method.account_number,
                  bank_ifsc: params.method.ifsc,
              }
            : {
                  vpa: params.method.upi_id,
              };

    const payload = await cashfreeRequest<Record<string, unknown>>({
        path: '/beneficiary',
        method: 'POST',
        extraHeaders: {
            'x-request-id': beneficiaryId,
        },
        body: {
            beneficiary_id: beneficiaryId,
            beneficiary_name: params.method.account_holder,
            beneficiary_instrument_details: instrumentDetails,
            beneficiary_contact_details: {
                beneficiary_email: params.user.email,
                beneficiary_phone: phone.phone,
                beneficiary_country_code: phone.countryCode,
            },
        },
    });

    const data = toObject(payload.data);
    const resolvedId =
        (typeof data.beneficiary_id === 'string' && data.beneficiary_id) ||
        (typeof payload.beneficiary_id === 'string' && payload.beneficiary_id) ||
        beneficiaryId;
    return {
        beneficiaryId: resolvedId,
        providerPayload: payload,
    };
}

async function createCashfreeTransfer(params: {
    transferId: string;
    amount: number;
    beneficiaryId: string;
    methodType: PaymentMethodType;
    userId: string;
}) {
    const payload = await cashfreeRequest<Record<string, unknown>>({
        path: '/transfers',
        method: 'POST',
        extraHeaders: {
            'x-request-id': params.transferId,
        },
        body: {
            transfer_id: params.transferId,
            transfer_amount: Number(params.amount.toFixed(2)),
            transfer_currency: 'INR',
            transfer_mode: params.methodType === PaymentMethodType.UPI ? 'upi' : 'banktransfer',
            beneficiary_details: {
                beneficiary_id: params.beneficiaryId,
            },
            remarks: `ZynClick withdrawal for ${params.userId}`,
        },
    });

    const data = toObject(payload.data);
    const status =
        typeof data.status === 'string'
            ? data.status
            : typeof payload.status === 'string'
              ? payload.status
              : null;
    const statusCode =
        typeof data.status_code === 'string'
            ? data.status_code
            : typeof payload.status_code === 'string'
              ? payload.status_code
              : null;
    return {
        providerPayload: payload,
        state: getCashfreeTransferState({ status, statusCode }),
        providerStatus: status,
        providerStatusCode: statusCode,
    };
}

function amountFromMinorUnit(amount: unknown): number | null {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
        return null;
    }

    return Number.parseFloat((amount / 100).toFixed(2));
}

async function settleDepositFromProviderEvent(params: {
    orderId: string;
    paymentId?: string | null;
    signature?: string | null;
    status: 'SUCCESS' | 'FAILED';
    eventName: string;
    providerPayload?: unknown;
}) {
    return prisma.$transaction(async (tx) => {
        const transaction = await tx.paymentTransaction.findFirst({
            where: {
                provider_order_id: params.orderId,
                type: PaymentType.DEPOSIT,
            },
        });

        if (!transaction) {
            return { type: 'NOT_FOUND' as const };
        }

        if (params.status === 'FAILED') {
            if (transaction.status === PaymentStatus.SUCCESS) {
                return { type: 'ALREADY_SETTLED' as const, transaction };
            }

            const existingNotes = toObject(transaction.notes);
            const expiresAt = resolvePendingDepositExpiryAt(transaction);
            const retentionUntil = resolveRetentionUntilFromNotes(
                existingNotes,
                buildRetentionUntil({
                    baseline: expiresAt,
                    minimumDays: 365,
                })
            );
            const nextStatus =
                transaction.status === PaymentStatus.EXPIRED
                    ? PaymentStatus.EXPIRED
                    : PaymentStatus.FAILED;
            await tx.paymentTransaction.update({
                where: { id: transaction.id },
                data: {
                    status: nextStatus,
                    expires_at: expiresAt,
                    provider_payment_id: params.paymentId || transaction.provider_payment_id,
                    provider_signature: params.signature || transaction.provider_signature,
                    notes: withLedgerMetadata(existingNotes, {
                        bucket: 'WALLET',
                        effectAmount: transaction.amount,
                        applied: false,
                        event:
                            nextStatus === PaymentStatus.EXPIRED
                                ? 'deposit_order_expired'
                                : 'deposit_failed',
                        referenceType: 'razorpay_order',
                        referenceId: transaction.provider_order_id || transaction.id,
                        retentionUntil,
                        extra: {
                            event: params.eventName,
                            order_expires_at: expiresAt.toISOString(),
                            provider_payload: params.providerPayload || null,
                            failure_recorded_at: new Date().toISOString(),
                        },
                    }),
                },
            });

            return { type: 'FAILED_UPDATED' as const, transaction };
        }

        if (transaction.status === PaymentStatus.SUCCESS) {
            return { type: 'ALREADY_SETTLED' as const, transaction };
        }

        const existingNotes = toObject(transaction.notes);
        const expiresAt = resolvePendingDepositExpiryAt(transaction);
        const retentionUntil = resolveRetentionUntilFromNotes(
            existingNotes,
            buildRetentionUntil({
                baseline: expiresAt,
                minimumDays: 365,
            })
        );
        const updateResult = await tx.paymentTransaction.updateMany({
            where: {
                id: transaction.id,
                status: { not: PaymentStatus.SUCCESS },
            },
            data: {
                status: PaymentStatus.SUCCESS,
                expires_at: expiresAt,
                provider_payment_id: params.paymentId || transaction.provider_payment_id,
                provider_signature: params.signature || transaction.provider_signature,
                notes: withLedgerMetadata(existingNotes, {
                    bucket: 'WALLET',
                    effectAmount: transaction.amount,
                    applied: true,
                    event: 'deposit_settled',
                    referenceType: 'razorpay_order',
                    referenceId: transaction.provider_order_id || transaction.id,
                    retentionUntil,
                    extra: {
                        event: params.eventName,
                        order_expires_at: expiresAt.toISOString(),
                        provider_payload: params.providerPayload || null,
                        settled_after_expiry_window:
                            transaction.status === PaymentStatus.EXPIRED,
                        previous_status: transaction.status,
                        settled_at: new Date().toISOString(),
                    },
                }),
            },
        });

        if (updateResult.count === 0) {
            return { type: 'ALREADY_SETTLED' as const, transaction };
        }

        await tx.user.update({
            where: { id: transaction.user_id },
            data: {
                wallet_balance: { increment: transaction.amount },
            },
        });

        return { type: 'SETTLED' as const, transaction, bonus_credited: 0 };
    });
}

type ReconcileSummary = {
    checked: number;
    settled: number;
    already_settled: number;
    failed_marked: number;
    expired: number;
    pending: number;
    errors: number;
};

function parseRazorpayOrderPayments(
    payload: unknown
): Array<{ id: string | null; status: string; amountMinor: number | null }> {
    const root = toObject(payload);
    const items = Array.isArray(root.items) ? root.items : [];

    return items.map((item) => {
        const entity = toObject(item);
        const id = typeof entity.id === 'string' ? entity.id : null;
        const status = String(entity.status || 'unknown')
            .trim()
            .toLowerCase();
        const amountMinor =
            typeof entity.amount === 'number' && Number.isFinite(entity.amount)
                ? entity.amount
                : null;
        return { id, status, amountMinor };
    });
}

async function reconcilePendingRazorpayDeposits(userId: string): Promise<ReconcileSummary> {
    if (!razorpay) {
        throw new Error('Razorpay is not configured');
    }

    const expirySummary = await expireStalePendingDepositOrders({
        userId,
        limit: 250,
    });
    const pendingTransactions = await prisma.paymentTransaction.findMany({
        where: {
            user_id: userId,
            type: PaymentType.DEPOSIT,
            status: PaymentStatus.PENDING,
            provider: 'razorpay',
            provider_order_id: { not: null },
        },
        orderBy: { created_at: 'desc' },
        take: 25,
        select: {
            id: true,
            provider_order_id: true,
        },
    });

    const summary: ReconcileSummary = {
        checked: pendingTransactions.length + Number(expirySummary.checked || 0),
        settled: 0,
        already_settled: 0,
        failed_marked: 0,
        expired: Number(expirySummary.expired || 0),
        pending: 0,
        errors: 0,
    };

    for (const tx of pendingTransactions) {
        const orderId = String(tx.provider_order_id || '').trim();
        if (!orderId) {
            summary.pending += 1;
            continue;
        }

        try {
            const orderPayments = await (razorpay.orders.fetchPayments(
                orderId
            ) as Promise<unknown>);
            const payments = parseRazorpayOrderPayments(orderPayments);
            if (payments.length === 0) {
                summary.pending += 1;
                continue;
            }

            const captured = payments.find((payment) => payment.status === 'captured');
            if (captured) {
                const result = await settleDepositFromProviderEvent({
                    orderId,
                    paymentId: captured.id,
                    status: 'SUCCESS',
                    eventName: 'payment.reconcile',
                    providerPayload: {
                        source: 'payments.reconcile_api',
                        order_payments: payments,
                    },
                });
                if (result.type === 'SETTLED') {
                    summary.settled += 1;
                } else if (result.type === 'ALREADY_SETTLED') {
                    summary.already_settled += 1;
                }
                continue;
            }

            const hasInProgress = payments.some((payment) =>
                ['created', 'authorized', 'pending', 'processing'].includes(payment.status)
            );
            if (hasInProgress) {
                summary.pending += 1;
                continue;
            }

            const failed = payments.find((payment) =>
                ['failed', 'cancelled', 'refunded'].includes(payment.status)
            );
            if (failed) {
                const result = await settleDepositFromProviderEvent({
                    orderId,
                    paymentId: failed.id,
                    status: 'FAILED',
                    eventName: 'payment.reconcile_failed',
                    providerPayload: {
                        source: 'payments.reconcile_api',
                        order_payments: payments,
                    },
                });
                if (result.type === 'FAILED_UPDATED') {
                    summary.failed_marked += 1;
                } else if (result.type === 'ALREADY_SETTLED') {
                    summary.already_settled += 1;
                }
                continue;
            }

            summary.pending += 1;
        } catch {
            summary.errors += 1;
        }
    }

    return summary;
}

export default async function paymentRoutes(fastify: FastifyInstance) {
    fastify.post(
        '/api/payments/webhook',
        {
            config: {
                rawBody: true,
            },
        },
        async (request, reply) => {
            const signatureHeader = request.headers['x-razorpay-signature'];
            const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;

            if (!RAZORPAY_WEBHOOK_SECRET) {
                reply.status(503).send({
                    success: false,
                    message: 'Webhook secret is not configured',
                });
                return;
            }

            if (!signature) {
                reply.status(400).send({
                    success: false,
                    message: 'Missing webhook signature',
                });
                return;
            }

            const rawBody = (request as RawBodyRequest).rawBody;
            if (!rawBody) {
                reply.status(400).send({
                    success: false,
                    message: 'Missing webhook payload',
                });
                return;
            }

            const isValid = verifySignature(rawBody, RAZORPAY_WEBHOOK_SECRET, signature);
            if (!isValid) {
                reply.status(401).send({
                    success: false,
                    message: 'Invalid webhook signature',
                });
                return;
            }

            try {
                const eventPayload =
                    typeof request.body === 'object' && request.body !== null
                        ? (request.body as Record<string, unknown>)
                        : (JSON.parse(String(rawBody)) as Record<string, unknown>);
                const eventName =
                    typeof eventPayload.event === 'string' ? eventPayload.event : 'unknown_event';

                if (eventName === 'payment.captured' || eventName === 'order.paid') {
                    const payload =
                        eventPayload.payload && typeof eventPayload.payload === 'object'
                            ? (eventPayload.payload as Record<string, unknown>)
                            : {};
                    const paymentWrapper =
                        payload.payment && typeof payload.payment === 'object'
                            ? (payload.payment as Record<string, unknown>)
                            : {};
                    const paymentEntity =
                        paymentWrapper.entity && typeof paymentWrapper.entity === 'object'
                            ? (paymentWrapper.entity as Record<string, unknown>)
                            : {};
                    const orderWrapper =
                        payload.order && typeof payload.order === 'object'
                            ? (payload.order as Record<string, unknown>)
                            : {};
                    const orderEntity =
                        orderWrapper.entity && typeof orderWrapper.entity === 'object'
                            ? (orderWrapper.entity as Record<string, unknown>)
                            : {};

                    const orderId =
                        typeof paymentEntity.order_id === 'string'
                            ? paymentEntity.order_id
                            : typeof orderEntity.id === 'string'
                              ? orderEntity.id
                              : '';
                    const paymentId =
                        typeof paymentEntity.id === 'string' ? paymentEntity.id : null;
                    const paidAmount = amountFromMinorUnit(paymentEntity.amount);

                    if (orderId) {
                        const result = await settleDepositFromProviderEvent({
                            orderId,
                            paymentId,
                            signature,
                            status: 'SUCCESS',
                            eventName,
                            providerPayload: eventPayload,
                        });

                        if (result.type === 'SETTLED' || result.type === 'ALREADY_SETTLED') {
                            await writeAuditLog({
                                actor: {
                                    id: result.transaction.user_id,
                                },
                                action:
                                    result.type === 'SETTLED'
                                        ? 'payments.webhook_settled'
                                        : 'payments.webhook_duplicate',
                                entityType: 'payment_transaction',
                                entityId: result.transaction.id,
                                ip: getClientIP(request),
                                userAgent: request.headers['user-agent'],
                                metadata: {
                                    order_id: orderId,
                                    payment_id: paymentId,
                                    amount: paidAmount,
                                    event: eventName,
                                },
                            });
                        }
                    }
                }

                if (eventName === 'payment.failed') {
                    const payload =
                        eventPayload.payload && typeof eventPayload.payload === 'object'
                            ? (eventPayload.payload as Record<string, unknown>)
                            : {};
                    const paymentWrapper =
                        payload.payment && typeof payload.payment === 'object'
                            ? (payload.payment as Record<string, unknown>)
                            : {};
                    const paymentEntity =
                        paymentWrapper.entity && typeof paymentWrapper.entity === 'object'
                            ? (paymentWrapper.entity as Record<string, unknown>)
                            : {};
                    const orderId =
                        typeof paymentEntity.order_id === 'string' ? paymentEntity.order_id : '';
                    const paymentId =
                        typeof paymentEntity.id === 'string' ? paymentEntity.id : null;
                    const failedAmount = amountFromMinorUnit(paymentEntity.amount);

                    if (orderId) {
                        const result = await settleDepositFromProviderEvent({
                            orderId,
                            paymentId,
                            signature,
                            status: 'FAILED',
                            eventName,
                            providerPayload: eventPayload,
                        });

                        if (result.type === 'FAILED_UPDATED') {
                            await writeAuditLog({
                                actor: {
                                    id: result.transaction.user_id,
                                },
                                action: 'payments.webhook_failed',
                                entityType: 'payment_transaction',
                                entityId: result.transaction.id,
                                ip: getClientIP(request),
                                userAgent: request.headers['user-agent'],
                                metadata: {
                                    order_id: orderId,
                                    payment_id: paymentId,
                                    amount: failedAmount,
                                    event: eventName,
                                },
                            });
                        }
                    }
                }

                reply.send({ success: true, received: true });
            } catch (error) {
                request.log.error(error);
                reply.status(500).send({
                    success: false,
                    message: 'Failed to process webhook event',
                });
            }
        }
    );

    fastify.post(
        '/api/payments/cashfree/webhook',
        {
            config: {
                rawBody: true,
            },
        },
        async (request, reply) => {
            if (!CASHFREE_PAYOUT_WEBHOOK_SECRET) {
                reply.status(503).send({
                    success: false,
                    message: 'Cashfree webhook secret is not configured',
                });
                return;
            }

            const signatureHeader = request.headers['x-webhook-signature'];
            const timestampHeader = request.headers['x-webhook-timestamp'];
            const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
            const timestamp = Array.isArray(timestampHeader) ? timestampHeader[0] : timestampHeader;

            if (!signature) {
                reply.status(400).send({
                    success: false,
                    message: 'Missing Cashfree webhook signature',
                });
                return;
            }

            const rawBody = (request as RawBodyRequest).rawBody;
            if (!rawBody) {
                reply.status(400).send({
                    success: false,
                    message: 'Missing webhook payload',
                });
                return;
            }

            if (!verifyCashfreeWebhookSignature({ rawBody, signature, timestamp })) {
                reply.status(401).send({
                    success: false,
                    message: 'Invalid Cashfree webhook signature',
                });
                return;
            }

            try {
                const eventPayload =
                    typeof request.body === 'object' && request.body !== null
                        ? (request.body as Record<string, unknown>)
                        : (JSON.parse(String(rawBody)) as Record<string, unknown>);
                const data = toObject(eventPayload.data);
                const eventType = eventPayload.type;
                const transferId =
                    (typeof data.transfer_id === 'string' && data.transfer_id) ||
                    (typeof data.reference_id === 'string' && data.reference_id) ||
                    '';

                if (!transferId) {
                    reply.send({ success: true, received: true, ignored: true });
                    return;
                }

                const state = getCashfreeTransferState({
                    status: data.status,
                    statusCode: data.status_code,
                    eventType,
                });
                const providerEvent = typeof eventType === 'string' ? eventType : null;
                const providerStatus = typeof data.status === 'string' ? data.status : null;
                const providerStatusCode =
                    typeof data.status_code === 'string' ? data.status_code : null;
                const payoutRef =
                    (typeof data.transfer_utr === 'string' && data.transfer_utr) ||
                    (typeof data.utr === 'string' && data.utr) ||
                    null;

                const result = await prisma.$transaction(async (tx) => {
                    const transaction = await tx.paymentTransaction.findFirst({
                        where: {
                            provider: 'cashfree_payout',
                            provider_order_id: transferId,
                            type: PaymentType.WITHDRAWAL,
                        },
                    });

                    if (!transaction) {
                        return null;
                    }

                    const existingNotes = toObject(transaction.notes);
                    const walletDebited = Boolean(existingNotes.wallet_debited);
                    const requestedAmount =
                        Number(existingNotes.requested_amount ?? transaction.amount ?? 0) || 0;
                    const nowIso = new Date().toISOString();

                    let nextStatus = transaction.status;
                    if (state === 'SUCCESS') {
                        nextStatus = PaymentStatus.SUCCESS;
                    } else if (state === 'FAILED' && transaction.status !== PaymentStatus.SUCCESS) {
                        nextStatus = PaymentStatus.FAILED;
                    }

                    const shouldRefund =
                        nextStatus === PaymentStatus.FAILED &&
                        transaction.status !== PaymentStatus.FAILED &&
                        transaction.status !== PaymentStatus.SUCCESS &&
                        walletDebited &&
                        requestedAmount > 0;

                    if (shouldRefund) {
                        await tx.user.update({
                            where: { id: transaction.user_id },
                            data: {
                                wallet_balance: {
                                    increment: requestedAmount,
                                },
                            },
                        });
                        await tx.paymentTransaction.create({
                            data: {
                                user_id: transaction.user_id,
                                type: PaymentType.ADJUSTMENT,
                                status: PaymentStatus.SUCCESS,
                                amount: requestedAmount,
                                currency: transaction.currency,
                                provider: 'withdrawal_reversal_wallet',
                                notes: withLedgerMetadata(
                                    {
                                        source: 'cashfree_webhook_failure_refund',
                                        transfer_id: transferId,
                                        original_withdrawal_id: transaction.id,
                                        provider_event: providerEvent,
                                        provider_status: providerStatus,
                                        provider_status_code: providerStatusCode,
                                    },
                                    {
                                        bucket: 'WALLET',
                                        effectAmount: requestedAmount,
                                        event: 'withdrawal_reversal_wallet',
                                        referenceType: 'payment_transaction',
                                        referenceId: transaction.id,
                                        retentionUntil: buildRetentionUntil({
                                            baseline: transaction.created_at,
                                            minimumDays: 365,
                                        }),
                                    }
                                ),
                            },
                        });
                    }

                    const updated = await tx.paymentTransaction.update({
                        where: { id: transaction.id },
                        data: {
                            status: nextStatus,
                            provider_payment_id: payoutRef || transaction.provider_payment_id,
                            notes: {
                                ...existingNotes,
                                provider_event: providerEvent,
                                provider_status: providerStatus,
                                provider_status_code: providerStatusCode,
                                webhook_received_at: nowIso,
                                wallet_debited: walletDebited,
                                refunded_after_failure: shouldRefund,
                                webhook_payload: toJsonValue(eventPayload),
                            },
                        },
                    });

                    return {
                        transaction: updated,
                        refunded: shouldRefund,
                        requestedAmount,
                    };
                });

                if (result) {
                    await writeAuditLog({
                        actor: {
                            id: result.transaction.user_id,
                        },
                        action: 'payments.cashfree_webhook_processed',
                        entityType: 'payment_transaction',
                        entityId: result.transaction.id,
                        ip: getClientIP(request),
                        userAgent: request.headers['user-agent'],
                        metadata: {
                            transfer_id: transferId,
                            status: result.transaction.status,
                            refunded: result.refunded,
                            refunded_amount: result.refunded ? result.requestedAmount : 0,
                        },
                    });
                }

                await handleAccountDeletionPayoutUpdate({
                    transferId,
                    payoutState: state,
                }).catch(() => null);

                reply.send({ success: true, received: true });
            } catch (error) {
                request.log.error(error);
                reply.status(500).send({
                    success: false,
                    message: 'Failed to process Cashfree webhook event',
                });
            }
        }
    );

    fastify.get(
        '/api/payments/methods',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            const user = request.user as JWTPayload;

            try {
                const methods = await prisma.paymentMethod.findMany({
                    where: { user_id: user.id },
                    orderBy: [{ is_default: 'desc' }, { created_at: 'desc' }],
                    select: {
                        id: true,
                        type: true,
                        account_holder: true,
                        account_number_last4: true,
                        ifsc: true,
                        upi_id: true,
                        contact_phone: true,
                        cashfree_beneficiary_id: true,
                        is_default: true,
                        created_at: true,
                    },
                });

                reply.send(apiResponse(methods));
            } catch (error) {
                request.log.error(error);
                reply
                    .status(500)
                    .send({ success: false, message: 'Failed to load payment methods' });
            }
        }
    );

    fastify.post(
        '/api/payments/methods',
        { preHandler: [requirePublisher, validateBody(createPaymentMethodSchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const payload = request.body as z.infer<typeof createPaymentMethodSchema>;
            const ip = getClientIP(request);

            try {
                let beneficiaryRegistration: {
                    beneficiaryId: string;
                    providerPayload: Record<string, unknown>;
                } | null = null;
                if (isCashfreeConfigured()) {
                    beneficiaryRegistration = await createCashfreeBeneficiary({
                        user,
                        method: payload,
                    });
                }

                const method = await prisma.$transaction(async (tx) => {
                    const existingCount = await tx.paymentMethod.count({
                        where: { user_id: user.id },
                    });
                    const makeDefault = payload.is_default || existingCount === 0;

                    if (makeDefault) {
                        await tx.paymentMethod.updateMany({
                            where: { user_id: user.id, is_default: true },
                            data: { is_default: false },
                        });
                    }

                    return tx.paymentMethod.create({
                        data: {
                            user_id: user.id,
                            type: payload.type as PaymentMethodType,
                            account_holder: payload.account_holder,
                            account_number_last4:
                                payload.type === 'BANK' ? toLast4(payload.account_number) : null,
                            ifsc: payload.type === 'BANK' ? payload.ifsc || null : null,
                            upi_id: payload.type === 'UPI' ? payload.upi_id || null : null,
                            contact_phone: payload.phone,
                            cashfree_beneficiary_id: beneficiaryRegistration?.beneficiaryId || null,
                            is_default: makeDefault,
                        },
                        select: {
                            id: true,
                            type: true,
                            account_holder: true,
                            account_number_last4: true,
                            ifsc: true,
                            upi_id: true,
                            contact_phone: true,
                            cashfree_beneficiary_id: true,
                            is_default: true,
                            created_at: true,
                        },
                    });
                });

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'payments.method_created',
                    entityType: 'payment_method',
                    entityId: method.id,
                    ip,
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        type: method.type,
                        is_default: method.is_default,
                        cashfree_beneficiary_id: method.cashfree_beneficiary_id,
                    },
                });

                const message = isCashfreeConfigured()
                    ? 'Payment method added and linked with Cashfree payout beneficiary'
                    : 'Payment method added (Cashfree payout is not configured yet)';
                reply.status(201).send(
                    apiResponse(
                        {
                            ...method,
                            automation_ready: Boolean(method.cashfree_beneficiary_id),
                        },
                        message
                    )
                );
            } catch (error) {
                request.log.error(error);
                const message =
                    error instanceof Error ? error.message : 'Failed to add payment method';
                const statusCode =
                    message.includes('Phone') ||
                    message.includes('Invalid') ||
                    message.includes('beneficiary')
                        ? 400
                        : message.includes('Cashfree')
                          ? 502
                          : 500;
                reply.status(statusCode).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/payments/methods/:id/default',
        { preHandler: [requirePublisher, validateParams(paymentMethodIdParamSchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { id } = request.params as z.infer<typeof paymentMethodIdParamSchema>;
            const ip = getClientIP(request);

            try {
                const result = await prisma.$transaction(async (tx) => {
                    const method = await tx.paymentMethod.findFirst({
                        where: { id, user_id: user.id },
                    });

                    if (!method) {
                        return null;
                    }

                    await tx.paymentMethod.updateMany({
                        where: { user_id: user.id, is_default: true },
                        data: { is_default: false },
                    });

                    return tx.paymentMethod.update({
                        where: { id: method.id },
                        data: { is_default: true },
                        select: {
                            id: true,
                            type: true,
                            account_holder: true,
                            account_number_last4: true,
                            ifsc: true,
                            upi_id: true,
                            contact_phone: true,
                            cashfree_beneficiary_id: true,
                            is_default: true,
                            created_at: true,
                        },
                    });
                });

                if (!result) {
                    reply.status(404).send({ success: false, message: 'Payment method not found' });
                    return;
                }

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'payments.method_set_default',
                    entityType: 'payment_method',
                    entityId: result.id,
                    ip,
                    userAgent: request.headers['user-agent'],
                });

                reply.send(apiResponse(result, 'Default payment method updated'));
            } catch (error) {
                request.log.error(error);
                reply
                    .status(500)
                    .send({ success: false, message: 'Failed to update default method' });
            }
        }
    );

    fastify.delete(
        '/api/payments/methods/:id',
        { preHandler: [requirePublisher, validateParams(paymentMethodIdParamSchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { id } = request.params as z.infer<typeof paymentMethodIdParamSchema>;
            const ip = getClientIP(request);

            try {
                const deleted = await prisma.$transaction(async (tx) => {
                    const method = await tx.paymentMethod.findFirst({
                        where: { id, user_id: user.id },
                    });

                    if (!method) {
                        return null;
                    }

                    await tx.paymentMethod.delete({
                        where: { id: method.id },
                    });

                    if (method.is_default) {
                        const fallback = await tx.paymentMethod.findFirst({
                            where: { user_id: user.id },
                            orderBy: { created_at: 'desc' },
                            select: { id: true },
                        });

                        if (fallback) {
                            await tx.paymentMethod.update({
                                where: { id: fallback.id },
                                data: { is_default: true },
                            });
                        }
                    }

                    return { deleted: true };
                });

                if (!deleted) {
                    reply.status(404).send({ success: false, message: 'Payment method not found' });
                    return;
                }

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'payments.method_deleted',
                    entityType: 'payment_method',
                    entityId: id,
                    ip,
                    userAgent: request.headers['user-agent'],
                });

                reply.send(apiResponse(deleted, 'Payment method removed'));
            } catch (error) {
                request.log.error(error);
                reply
                    .status(500)
                    .send({ success: false, message: 'Failed to delete payment method' });
            }
        }
    );

    fastify.post(
        '/api/payments/withdraw',
        { preHandler: [requirePublisher, validateBody(withdrawSchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { amount, method_id } = request.body as z.infer<typeof withdrawSchema>;
            const ip = getClientIP(request);

            const withdrawal = calculateWithdrawalBreakdown(amount);
            if (withdrawal.net_payout <= 0) {
                reply.status(400).send({
                    success: false,
                    message: 'Withdrawal amount is too low after payout validation',
                });
                return;
            }

            if (!isCashfreeConfigured()) {
                reply.status(503).send({
                    success: false,
                    message:
                        'Withdrawals are temporarily unavailable. Configure Cashfree payout credentials.',
                });
                return;
            }

            try {
                const account = await prisma.user.findUnique({
                    where: { id: user.id },
                    select: {
                        wallet_balance: true,
                    },
                });

                if (!account) {
                    throw new Error('User account not found');
                }

                if (account.wallet_balance < withdrawal.requested_amount) {
                    throw new Error(
                        'Insufficient withdrawable balance. Ad credit cannot be withdrawn.'
                    );
                }

                let method = method_id
                    ? await prisma.paymentMethod.findFirst({
                          where: {
                              id: method_id,
                              user_id: user.id,
                          },
                          select: {
                              id: true,
                              type: true,
                              account_holder: true,
                              upi_id: true,
                              contact_phone: true,
                              cashfree_beneficiary_id: true,
                              is_default: true,
                          },
                      })
                    : await prisma.paymentMethod.findFirst({
                          where: {
                              user_id: user.id,
                              is_default: true,
                          },
                          select: {
                              id: true,
                              type: true,
                              account_holder: true,
                              upi_id: true,
                              contact_phone: true,
                              cashfree_beneficiary_id: true,
                              is_default: true,
                          },
                      });

                if (!method) {
                    throw new Error(
                        method_id
                            ? 'Selected payment method not found'
                            : 'Please set a default payment method before withdrawal'
                    );
                }

                if (!method.cashfree_beneficiary_id && method.type === PaymentMethodType.UPI) {
                    if (!method.upi_id || !method.contact_phone) {
                        throw new Error(
                            'UPI method is incomplete. Add a valid UPI ID and phone number.'
                        );
                    }

                    const created = await createCashfreeBeneficiary({
                        user,
                        method: {
                            type: 'UPI',
                            account_holder: method.account_holder,
                            phone: method.contact_phone,
                            upi_id: method.upi_id,
                            is_default: method.is_default,
                        },
                    });

                    if (created?.beneficiaryId) {
                        await prisma.paymentMethod.update({
                            where: { id: method.id },
                            data: {
                                cashfree_beneficiary_id: created.beneficiaryId,
                            },
                        });

                        method = {
                            ...method,
                            cashfree_beneficiary_id: created.beneficiaryId,
                        };
                    }
                }

                if (!method.cashfree_beneficiary_id) {
                    throw new Error(
                        'This payout method is not linked to Cashfree beneficiary. Re-add the method to enable automated withdrawal.'
                    );
                }

                const transferId = `wd_${Date.now()}_${user.id.slice(-6)}`;
                const transfer = await createCashfreeTransfer({
                    transferId,
                    amount: withdrawal.net_payout,
                    beneficiaryId: method.cashfree_beneficiary_id,
                    methodType: method.type,
                    userId: user.id,
                });
                const transactionStatus =
                    transfer.state === 'SUCCESS'
                        ? PaymentStatus.SUCCESS
                        : transfer.state === 'FAILED'
                          ? PaymentStatus.FAILED
                          : PaymentStatus.PENDING;
                const walletDebited = transactionStatus !== PaymentStatus.FAILED;

                const result = await prisma.$transaction(async (tx) => {
                    const latestBalance = await tx.user.findUnique({
                        where: { id: user.id },
                        select: { wallet_balance: true },
                    });

                    if (!latestBalance) {
                        throw new Error('User account not found');
                    }
                    if (latestBalance.wallet_balance < withdrawal.requested_amount) {
                        throw new Error(
                            'Insufficient withdrawable balance. Ad credit cannot be withdrawn.'
                        );
                    }

                    const transaction = await tx.paymentTransaction.create({
                        data: {
                            user_id: user.id,
                            type: PaymentType.WITHDRAWAL,
                            status: transactionStatus,
                            amount: withdrawal.requested_amount,
                            currency: 'INR',
                            provider: 'cashfree_payout',
                            provider_order_id: transferId,
                            notes: withLedgerMetadata(
                                {
                                    requested_amount: withdrawal.requested_amount,
                                    maintenance_fee: withdrawal.maintenance_fee,
                                    maintenance_fee_rate: WITHDRAWAL_MAINTENANCE_RATE,
                                    net_payout: withdrawal.net_payout,
                                    transfer_amount: withdrawal.net_payout,
                                    method_id: method.id,
                                    method_type: method.type,
                                    beneficiary_id: method.cashfree_beneficiary_id,
                                    provider_status: transfer.providerStatus || null,
                                    provider_status_code: transfer.providerStatusCode || null,
                                    wallet_debited: walletDebited,
                                    provider_payload: toJsonValue(transfer.providerPayload),
                                },
                                {
                                    bucket: 'WALLET',
                                    effectAmount: walletDebited ? -withdrawal.requested_amount : 0,
                                    applied: walletDebited,
                                    event: 'withdrawal_request',
                                    referenceType: 'cashfree_transfer',
                                    referenceId: transferId,
                                    retentionUntil: buildRetentionUntil({
                                        minimumDays: 365,
                                    }),
                                }
                            ),
                        },
                        select: {
                            id: true,
                            amount: true,
                            currency: true,
                            type: true,
                            status: true,
                            provider_order_id: true,
                            created_at: true,
                            notes: true,
                        },
                    });

                    let remainingBalance = latestBalance.wallet_balance;
                    if (walletDebited) {
                        const updatedAccount = await tx.user.update({
                            where: { id: user.id },
                            data: {
                                wallet_balance: {
                                    decrement: withdrawal.requested_amount,
                                },
                            },
                            select: {
                                wallet_balance: true,
                            },
                        });
                        remainingBalance = updatedAccount.wallet_balance;
                    }

                    return {
                        transaction,
                        method,
                        remaining_balance: remainingBalance,
                        payout_state: transfer.state,
                        payout_status: transfer.providerStatus,
                        payout_status_code: transfer.providerStatusCode,
                    };
                });

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action:
                        result.payout_state === 'SUCCESS'
                            ? 'payments.withdrawal_success'
                            : result.payout_state === 'FAILED'
                              ? 'payments.withdrawal_failed'
                              : 'payments.withdrawal_initiated',
                    entityType: 'payment_transaction',
                    entityId: result.transaction.id,
                    ip,
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        requested_amount: withdrawal.requested_amount,
                        maintenance_fee: withdrawal.maintenance_fee,
                        maintenance_fee_rate: WITHDRAWAL_MAINTENANCE_RATE,
                        net_payout: withdrawal.net_payout,
                        method_id: result.method.id,
                        method_type: result.method.type,
                        provider_order_id: result.transaction.provider_order_id,
                        payout_state: result.payout_state,
                        payout_status: result.payout_status,
                        payout_status_code: result.payout_status_code,
                    },
                });

                reply.status(201).send(
                    apiResponse(
                        {
                            transaction: result.transaction,
                            requested_amount: withdrawal.requested_amount,
                            maintenance_fee: withdrawal.maintenance_fee,
                            net_payout: withdrawal.net_payout,
                            maintenance_fee_rate: WITHDRAWAL_MAINTENANCE_RATE,
                            remaining_balance: result.remaining_balance,
                            method: result.method,
                            payout_state: result.payout_state,
                            payout_status: result.payout_status || 'PENDING',
                            payout_status_code: result.payout_status_code || null,
                        },
                        result.payout_state === 'SUCCESS'
                            ? 'Withdrawal processed via Cashfree'
                            : result.payout_state === 'FAILED'
                              ? 'Withdrawal failed at provider'
                              : 'Withdrawal initiated via Cashfree'
                    )
                );
            } catch (error) {
                request.log.error(error);
                const message = error instanceof Error ? error.message : 'Withdrawal failed';
                const statusCode =
                    message.includes('Insufficient wallet balance') ||
                    message.includes('Insufficient withdrawable balance') ||
                    message.includes('payment method') ||
                    message.includes('beneficiary') ||
                    message.includes('not found')
                        ? 400
                        : message.includes('Cashfree')
                          ? 502
                          : 500;
                reply.status(statusCode).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/payments/reconcile',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            const user = request.user as JWTPayload;

            if (!razorpay) {
                reply.status(503).send({
                    success: false,
                    message: 'Razorpay is not configured for reconciliation',
                });
                return;
            }

            try {
                const summary = await reconcilePendingRazorpayDeposits(user.id);

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'payments.reconcile_run',
                    entityType: 'payment_transaction',
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: summary,
                });

                reply.send(
                    apiResponse(
                        summary,
                        summary.settled > 0
                            ? 'Pending deposits reconciled successfully'
                            : 'Reconciliation completed'
                    )
                );
            } catch (error) {
                request.log.error(error);
                reply.status(500).send({
                    success: false,
                    message: 'Failed to reconcile pending deposits',
                });
            }
        }
    );

    fastify.get(
        '/api/payments/provider-diagnostics',
        { preHandler: [requirePublisher] },
        async (_request, reply) => {
            reply.send(apiResponse(buildPaymentProviderDiagnostics(), 'Live payment provider diagnostics loaded'));
        }
    );

    fastify.get(
        '/api/payments/summary',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            const user = request.user as JWTPayload;

            try {
                await expireStalePendingDepositOrders({
                    userId: user.id,
                    limit: 250,
                });
                const [integrity, lastTransaction, defaultMethod] = await Promise.all([
                    getBalanceSummary(user.id),
                    prisma.paymentTransaction.findFirst({
                        where: {
                            user_id: user.id,
                            status: PaymentStatus.SUCCESS,
                        },
                        orderBy: { created_at: 'desc' },
                        select: {
                            amount: true,
                            currency: true,
                            created_at: true,
                            type: true,
                            notes: true,
                        },
                    }),
                    prisma.paymentMethod.findFirst({
                        where: {
                            user_id: user.id,
                            is_default: true,
                        },
                        select: {
                            id: true,
                            type: true,
                            account_holder: true,
                            contact_phone: true,
                            cashfree_beneficiary_id: true,
                        },
                    }),
                ]);

                const withdrawableBalance = Number(integrity.wallet.actual ?? 0);
                const adCreditBalance = Number(integrity.ad_credit.actual ?? 0);
                const spendableBalance = Number(
                    (withdrawableBalance + adCreditBalance).toFixed(2)
                );

                reply.send(
                    apiResponse({
                        current_balance: spendableBalance,
                        withdrawable_balance: withdrawableBalance,
                        ad_credit_balance: adCreditBalance,
                        spendable_balance: spendableBalance,
                        payout_threshold: DEFAULT_PAYOUT_THRESHOLD,
                        platform_fee_rate: PLATFORM_FEE_RATE,
                        publisher_share_rate: PUBLISHER_REVENUE_RATE,
                        withdrawal_maintenance_rate: WITHDRAWAL_MAINTENANCE_RATE,
                        pending_order_expiry_minutes: getPaymentOrderExpiryMinutes(),
                        integrity,
                        default_method: defaultMethod || null,
                        last_transaction: lastTransaction || null,
                    })
                );
            } catch (error) {
                request.log.error(error);
                reply
                    .status(500)
                    .send({ success: false, message: 'Failed to load payment summary' });
            }
        }
    );

    fastify.get(
        '/api/payments/transactions',
        { preHandler: [requirePublisher, validateQuery(paymentListQuerySchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { page, limit } = request.query as z.infer<typeof paymentListQuerySchema>;
            const { skip, take } = getPagination(page, limit);

            try {
                await expireStalePendingDepositOrders({
                    userId: user.id,
                    limit: 250,
                });
                const [transactions, total] = await Promise.all([
                    prisma.paymentTransaction.findMany({
                        where: { user_id: user.id },
                        orderBy: { created_at: 'desc' },
                        skip,
                        take,
                        select: {
                            id: true,
                            type: true,
                            status: true,
                            amount: true,
                            currency: true,
                            provider: true,
                            provider_order_id: true,
                            provider_payment_id: true,
                            expires_at: true,
                            notes: true,
                            created_at: true,
                        },
                    }),
                    prisma.paymentTransaction.count({ where: { user_id: user.id } }),
                ]);

                reply.send(apiResponse({ transactions, total, page, limit }));
            } catch (error) {
                request.log.error(error);
                reply.status(500).send({ success: false, message: 'Failed to load transactions' });
            }
        }
    );

    fastify.post(
        '/api/payments/create-order',
        { preHandler: [requirePublisher, validateBody(createOrderSchema)] },
        async (request, reply) => {
            const { amount, currency } = request.body as z.infer<typeof createOrderSchema>;
            const user = request.user as JWTPayload;
            const ip = getClientIP(request);

            if (!razorpay || !isRazorpayConfigured()) {
                reply.status(503).send({
                    success: false,
                    message: 'Payments are temporarily unavailable. Missing Razorpay credentials.',
                });
                return;
            }

            const amountInMinorUnit = Math.round(amount * 100);
            const receipt = `vls_${Date.now()}_${user.id.slice(-8)}`;

            try {
                await expireStalePendingDepositOrders({
                    userId: user.id,
                    limit: 250,
                });
                const order = await createRazorpayOrderWithFallback({
                    amount: amountInMinorUnit,
                    currency,
                    receipt,
                });
                const expiresAt = buildPendingDepositExpiryAt();

                const transaction = await prisma.paymentTransaction.create({
                    data: {
                        user_id: user.id,
                        type: PaymentType.DEPOSIT,
                        status: PaymentStatus.PENDING,
                        amount,
                        currency,
                        provider: 'razorpay',
                        provider_order_id: order.id,
                        expires_at: expiresAt,
                        notes: withLedgerMetadata(
                            {
                                receipt: order.receipt,
                                order_expires_at: expiresAt.toISOString(),
                                payment_window_minutes: getPaymentOrderExpiryMinutes(),
                            },
                            {
                                bucket: 'WALLET',
                                effectAmount: amount,
                                applied: false,
                                event: 'deposit_order_created',
                                referenceType: 'razorpay_order',
                                referenceId: order.id,
                                retentionUntil: buildRetentionUntil({
                                    minimumDays: 365,
                                }),
                            }
                        ),
                    },
                });

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'payments.order_created',
                    entityType: 'payment_transaction',
                    entityId: transaction.id,
                    ip,
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        amount,
                        currency,
                        provider_order_id: order.id,
                    },
                });

                reply.send(
                    apiResponse(
                        {
                            order_id: order.id,
                            amount: order.amount,
                            currency: order.currency,
                            key_id: RAZORPAY_KEY_ID,
                            expires_at: expiresAt.toISOString(),
                            expires_in_minutes: getPaymentOrderExpiryMinutes(),
                        },
                        'Payment order created'
                    )
                );
            } catch (error) {
                request.log.error(error);
                reply
                    .status(500)
                    .send({ success: false, message: 'Failed to create payment order' });
            }
        }
    );

    fastify.post(
        '/api/payments/verify',
        { preHandler: [requirePublisher, validateBody(verifyPaymentSchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { razorpay_order_id, razorpay_payment_id, razorpay_signature } =
                request.body as z.infer<typeof verifyPaymentSchema>;

            if (!RAZORPAY_KEY_SECRET) {
                reply.status(503).send({
                    success: false,
                    message: 'Payments are temporarily unavailable. Missing Razorpay credentials.',
                });
                return;
            }

            try {
                const ip = getClientIP(request);
                await expireStalePendingDepositOrders({
                    userId: user.id,
                    limit: 250,
                });
                const payment = await prisma.paymentTransaction.findFirst({
                    where: {
                        user_id: user.id,
                        provider_order_id: razorpay_order_id,
                        type: PaymentType.DEPOSIT,
                    },
                });

                if (!payment) {
                    reply.status(404).send({ success: false, message: 'Payment order not found' });
                    return;
                }

                if (payment.status === PaymentStatus.SUCCESS) {
                    await writeAuditLog({
                        actor: {
                            id: user.id,
                            role: user.role,
                        },
                        action: 'payments.verify_duplicate',
                        entityType: 'payment_transaction',
                        entityId: payment.id,
                        ip,
                        userAgent: request.headers['user-agent'],
                        metadata: {
                            order_id: razorpay_order_id,
                            payment_id: razorpay_payment_id,
                        },
                    });
                    reply.send(apiResponse({ already_verified: true }, 'Payment already verified'));
                    return;
                }

                const expiresAt = resolvePendingDepositExpiryAt(payment);
                const now = new Date();
                const orderHasExpired =
                    payment.status === PaymentStatus.EXPIRED ||
                    expiresAt.getTime() <= now.getTime();
                const providedSignature = String(razorpay_signature || '').trim();

                if (
                    !verifySignature(
                        `${razorpay_order_id}|${razorpay_payment_id}`,
                        RAZORPAY_KEY_SECRET,
                        providedSignature
                    )
                ) {
                    let fallbackStatus: string | null = null;
                    let fallbackAmount: number | null = null;
                    let fallbackOrderId: string | null = null;

                    if (razorpay) {
                        try {
                            const gatewayPayment = (await razorpay.payments.fetch(
                                razorpay_payment_id
                            )) as unknown;
                            const gatewayPaymentObj = toObject(gatewayPayment);
                            fallbackStatus = String(gatewayPaymentObj.status || '').toLowerCase();
                            fallbackOrderId =
                                typeof gatewayPaymentObj.order_id === 'string'
                                    ? gatewayPaymentObj.order_id
                                    : null;
                            fallbackAmount = amountFromMinorUnit(gatewayPaymentObj.amount);

                            const paymentAmount = Number(payment.amount || 0);
                            const fallbackAmountMatches =
                                fallbackAmount !== null &&
                                Math.abs(fallbackAmount - paymentAmount) < 0.01;
                            const isCaptured = fallbackStatus === 'captured';

                            if (
                                fallbackOrderId === razorpay_order_id &&
                                fallbackAmountMatches &&
                                isCaptured
                            ) {
                                const fallbackResult = await settleDepositFromProviderEvent({
                                    orderId: razorpay_order_id,
                                    paymentId: razorpay_payment_id,
                                    signature: providedSignature || null,
                                    status: 'SUCCESS',
                                    eventName: 'payment.verify_gateway_fallback',
                                    providerPayload: {
                                        source: 'publisher_verify_api_fallback',
                                        gateway_payment: gatewayPaymentObj,
                                    },
                                });

                                if (
                                    fallbackResult.type === 'SETTLED' ||
                                    fallbackResult.type === 'ALREADY_SETTLED'
                                ) {
                                    await writeAuditLog({
                                        actor: {
                                            id: user.id,
                                            role: user.role,
                                        },
                                        action: 'payments.verify_fallback_success',
                                        entityType: 'payment_transaction',
                                        entityId: payment.id,
                                        ip,
                                        userAgent: request.headers['user-agent'],
                                        metadata: {
                                            order_id: razorpay_order_id,
                                            payment_id: razorpay_payment_id,
                                            fallback_status: fallbackStatus,
                                            fallback_amount: fallbackAmount,
                                        },
                                    });

                                    reply.send(
                                        apiResponse(
                                            {
                                                verified: true,
                                                fallback_verified: true,
                                                credited_amount:
                                                    fallbackResult.type === 'SETTLED'
                                                        ? fallbackResult.transaction.amount
                                                        : payment.amount,
                                                bonus_credited:
                                                    fallbackResult.type === 'SETTLED'
                                                        ? Number(fallbackResult.bonus_credited || 0)
                                                        : 0,
                                            },
                                            'Payment verified through gateway reconciliation'
                                        )
                                    );
                                    return;
                                }
                            }
                        } catch (fallbackError) {
                            request.log.warn(fallbackError, 'Gateway fallback verification failed');
                        }
                    }

                    const existingNotes = toObject(payment.notes);
                    const retentionUntil = resolveRetentionUntilFromNotes(
                        existingNotes,
                        buildRetentionUntil({
                            baseline: expiresAt,
                            minimumDays: 365,
                        })
                    );
                    const nextStatus =
                        payment.status === PaymentStatus.FAILED ||
                        payment.status === PaymentStatus.CANCELLED
                            ? payment.status
                            : orderHasExpired
                              ? PaymentStatus.EXPIRED
                              : PaymentStatus.PENDING;
                    await prisma.paymentTransaction.update({
                        where: { id: payment.id },
                        data: {
                            status: nextStatus,
                            expires_at: expiresAt,
                            provider_payment_id: razorpay_payment_id,
                            provider_signature: providedSignature,
                            notes: withLedgerMetadata(existingNotes, {
                                bucket: 'WALLET',
                                effectAmount: payment.amount,
                                applied: false,
                                event:
                                    nextStatus === PaymentStatus.EXPIRED
                                        ? 'deposit_order_expired'
                                        : 'payment_verify_pending_confirmation',
                                referenceType: 'razorpay_order',
                                referenceId: razorpay_order_id,
                                retentionUntil,
                                extra: {
                                    fallback_status: fallbackStatus,
                                    fallback_order_id: fallbackOrderId,
                                    fallback_amount: fallbackAmount,
                                    order_expires_at: expiresAt.toISOString(),
                                    expired_at:
                                        nextStatus === PaymentStatus.EXPIRED
                                            ? now.toISOString()
                                            : null,
                                    verification_event:
                                        nextStatus === PaymentStatus.EXPIRED
                                            ? 'payment.verify_signature_mismatch_expired'
                                            : 'payment.verify_signature_mismatch_pending',
                                },
                            }),
                        },
                    });

                    await writeAuditLog({
                        actor: {
                            id: user.id,
                            role: user.role,
                        },
                        action:
                            nextStatus === PaymentStatus.EXPIRED
                                ? 'payments.verify_signature_mismatch_expired'
                                : 'payments.verify_signature_mismatch_pending',
                        entityType: 'payment_transaction',
                        entityId: payment.id,
                        ip,
                        userAgent: request.headers['user-agent'],
                        metadata: {
                            order_id: razorpay_order_id,
                            payment_id: razorpay_payment_id,
                            fallback_status: fallbackStatus,
                            fallback_order_id: fallbackOrderId,
                            fallback_amount: fallbackAmount,
                        },
                    });

                    if (nextStatus === PaymentStatus.EXPIRED) {
                        reply.status(410).send(
                            apiResponse(
                                {
                                    expired: true,
                                    expires_at: expiresAt.toISOString(),
                                    pending_confirmation: false,
                                },
                                'Payment order expired before successful capture. Create a new add-funds request.'
                            )
                        );
                        return;
                    }

                    if (
                        nextStatus === PaymentStatus.FAILED ||
                        nextStatus === PaymentStatus.CANCELLED
                    ) {
                        reply.status(409).send(
                            apiResponse(
                                {
                                    closed: true,
                                    status: nextStatus,
                                    expires_at: expiresAt.toISOString(),
                                },
                                'Payment order is already closed. Create a new add-funds request.'
                            )
                        );
                        return;
                    }

                    reply.status(202).send(
                        apiResponse(
                            {
                                pending_confirmation: true,
                                expires_at: expiresAt.toISOString(),
                            },
                            'Payment signature mismatch. Final confirmation is pending via gateway reconciliation.'
                        )
                    );
                    return;
                }

                const result = await settleDepositFromProviderEvent({
                    orderId: razorpay_order_id,
                    paymentId: razorpay_payment_id,
                    signature: razorpay_signature,
                    status: 'SUCCESS',
                    eventName: 'payment.verify',
                    providerPayload: {
                        source: 'publisher_verify_api',
                    },
                });

                if (result.type === 'ALREADY_SETTLED') {
                    reply.send(apiResponse({ already_verified: true }, 'Payment already verified'));
                    return;
                }

                if (result.type !== 'SETTLED') {
                    reply
                        .status(500)
                        .send({ success: false, message: 'Payment verification failed' });
                    return;
                }

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'payments.verify_success',
                    entityType: 'payment_transaction',
                    entityId: result.transaction.id,
                    ip,
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        order_id: razorpay_order_id,
                        payment_id: razorpay_payment_id,
                        credited_amount: result.transaction.amount,
                        bonus_credited: Number(result.bonus_credited || 0),
                    },
                });

                reply.send(
                    apiResponse(
                        {
                            verified: true,
                            credited_amount: result.transaction.amount,
                            bonus_credited: Number(result.bonus_credited || 0),
                            expires_at: expiresAt.toISOString(),
                        },
                        'Payment verified successfully'
                    )
                );
            } catch (error) {
                request.log.error(error);
                reply.status(500).send({ success: false, message: 'Payment verification failed' });
            }
        }
    );
}
