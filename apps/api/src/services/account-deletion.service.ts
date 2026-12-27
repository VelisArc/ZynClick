import {
    AccountDeletionRequestStatus,
    CampaignStatus,
    PaymentMethodType,
    PaymentStatus,
    PaymentType,
    Prisma,
    PublisherStatus,
    Role,
} from '@prisma/client';
import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';
import { buildRetentionUntil, withLedgerMetadata } from './payment-ledger.service';
import { settleCampaign } from './campaign.service';

const CASHFREE_PAYOUT_CLIENT_ID = process.env.CASHFREE_PAYOUT_CLIENT_ID;
const CASHFREE_PAYOUT_CLIENT_SECRET = process.env.CASHFREE_PAYOUT_CLIENT_SECRET;
const CASHFREE_PAYOUT_BASE_URL = (process.env.CASHFREE_PAYOUT_BASE_URL || '').replace(/\/+$/, '');
const CASHFREE_PAYOUT_API_VERSION = process.env.CASHFREE_PAYOUT_API_VERSION || '2024-01-01';

type TxClient = Prisma.TransactionClient;
type CashfreeTransferState = 'PENDING' | 'SUCCESS' | 'FAILED';
type DeletionRequestListStatus =
    | AccountDeletionRequestStatus
    | 'OPEN'
    | 'CLOSED'
    | undefined;

function roundMoney(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }

    return Number.parseFloat(value.toFixed(2));
}

function normalizeIdentifier(value: string): string {
    return String(value || '')
        .trim()
        .toLowerCase();
}

function toObject(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
}

function buildDeletedEmail(userId: string): string {
    const suffix = userId.slice(-8) || 'user';
    return `deleted+${Date.now()}-${suffix}@deleted.zynclick.local`;
}

function buildDeletedName(userId: string): string {
    return `Deleted User ${userId.slice(-6).toUpperCase()}`;
}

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

async function ensureCashfreeBeneficiary(method: {
    id: string;
    type: PaymentMethodType;
    account_holder: string;
    upi_id: string | null;
    contact_phone: string | null;
    cashfree_beneficiary_id: string | null;
    user_id: string;
    user: {
        email: string;
        name: string | null;
    };
}) {
    if (method.cashfree_beneficiary_id) {
        return method.cashfree_beneficiary_id;
    }

    if (method.type !== PaymentMethodType.UPI || !method.upi_id || !method.contact_phone) {
        return null;
    }

    const beneficiaryId = `vls_${method.user_id.slice(-6)}_${Date.now().toString(36)}`;
    const phone = normalizePhoneForCashfree(method.contact_phone);
    const payload = await cashfreeRequest<Record<string, unknown>>({
        path: '/beneficiary',
        method: 'POST',
        extraHeaders: {
            'x-request-id': beneficiaryId,
        },
        body: {
            beneficiary_id: beneficiaryId,
            beneficiary_name: method.account_holder || method.user.name || method.user.email,
            beneficiary_instrument_details: {
                vpa: method.upi_id,
            },
            beneficiary_contact_details: {
                beneficiary_email: method.user.email,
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

    await prisma.paymentMethod.update({
        where: { id: method.id },
        data: {
            cashfree_beneficiary_id: resolvedId,
        },
    });

    return resolvedId;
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
            remarks: `ZynClick account deletion refund for ${params.userId}`,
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

function mapRequest<T extends Record<string, unknown>>(request: T | null) {
    if (!request) {
        return null;
    }

    const payoutMethod = toObject(request.payout_method);
    const user = toObject(request.user);

    return {
        ...request,
        payout_method: request.payout_method
            ? {
                  id: payoutMethod.id || null,
                  type: payoutMethod.type || null,
                  account_holder: payoutMethod.account_holder || null,
                  upi_id: payoutMethod.upi_id || null,
                  contact_phone: payoutMethod.contact_phone || null,
                  cashfree_beneficiary_id: payoutMethod.cashfree_beneficiary_id || null,
              }
            : null,
        user: request.user
            ? {
                  id: user.id || null,
                  email: user.email || null,
                  name: user.name || null,
                  role: user.role || null,
                  wallet_balance: user.wallet_balance ?? 0,
                  ad_credit_balance: user.ad_credit_balance ?? 0,
                  is_active: user.is_active ?? true,
              }
            : null,
    };
}

export async function getCurrentAccountDeletionRequest(userId: string) {
    const request = await prisma.accountDeletionRequest.findFirst({
        where: {
            user_id: userId,
        },
        orderBy: [{ created_at: 'desc' }],
        include: {
            payout_method: {
                select: {
                    id: true,
                    type: true,
                    account_holder: true,
                    upi_id: true,
                    contact_phone: true,
                    cashfree_beneficiary_id: true,
                },
            },
        },
    });

    return mapRequest(request as unknown as Record<string, unknown> | null);
}

export async function createAccountDeletionRequest(params: {
    userId: string;
    accountIdentifier: string;
    password: string;
}) {
    const normalizedIdentifier = normalizeIdentifier(params.accountIdentifier);
    const user = await prisma.user.findUnique({
        where: { id: params.userId },
        select: {
            id: true,
            email: true,
            is_active: true,
            password_hash: true,
            wallet_balance: true,
            ad_credit_balance: true,
        },
    });

    if (!user) {
        throw new Error('User not found');
    }

    if (!user.is_active) {
        throw new Error('Deactivated accounts cannot request deletion');
    }

    const activeRequest = await prisma.accountDeletionRequest.findFirst({
        where: {
            user_id: params.userId,
            status: {
                in: [AccountDeletionRequestStatus.PENDING, AccountDeletionRequestStatus.PROCESSING],
            },
        },
        orderBy: [{ created_at: 'desc' }],
        select: {
            status: true,
        },
    });

    if (activeRequest) {
        throw new Error(
            activeRequest.status === AccountDeletionRequestStatus.PROCESSING
                ? 'Deletion payout is already processing for this account'
                : 'An account deletion request is already pending admin review'
        );
    }

    if (
        normalizedIdentifier !== normalizeIdentifier(user.id) &&
        normalizedIdentifier !== normalizeIdentifier(user.email)
    ) {
        throw new Error('Entered account ID/email does not match the current account');
    }

    const passwordMatches = await bcrypt.compare(String(params.password || ''), user.password_hash);
    if (!passwordMatches) {
        throw new Error('Invalid password');
    }

    const payoutMethod = await prisma.paymentMethod.findFirst({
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
        },
    });

    const created = await prisma.accountDeletionRequest.create({
        data: {
            user_id: user.id,
            payout_method_id: payoutMethod?.id || null,
            requested_identifier: normalizedIdentifier,
            wallet_balance_snapshot: roundMoney(Number(user.wallet_balance || 0)),
            ad_credit_balance_snapshot: roundMoney(Number(user.ad_credit_balance || 0)),
            refund_amount: roundMoney(Number(user.wallet_balance || 0)),
            refund_currency: 'INR',
            payout_method_snapshot: payoutMethod ? toJsonValue(payoutMethod) : Prisma.JsonNull,
        },
        include: {
            payout_method: {
                select: {
                    id: true,
                    type: true,
                    account_holder: true,
                    upi_id: true,
                    contact_phone: true,
                    cashfree_beneficiary_id: true,
                },
            },
        },
    });

    return mapRequest(created as unknown as Record<string, unknown>);
}

export async function cancelAccountDeletionRequest(userId: string) {
    const request = await prisma.accountDeletionRequest.findFirst({
        where: {
            user_id: userId,
            status: AccountDeletionRequestStatus.PENDING,
        },
        orderBy: [{ created_at: 'desc' }],
        select: {
            id: true,
        },
    });

    if (!request) {
        throw new Error('No pending deletion request found');
    }

    return prisma.accountDeletionRequest.update({
        where: { id: request.id },
        data: {
            status: AccountDeletionRequestStatus.CANCELLED,
            cancelled_at: new Date(),
        },
    });
}

export async function getAccountDeletionRequests(params?: {
    page?: number;
    limit?: number;
    status?: DeletionRequestListStatus;
    search?: string;
}) {
    const page = Math.max(1, Number(params?.page || 1));
    const limit = Math.max(1, Math.min(100, Number(params?.limit || 20)));
    const search = String(params?.search || '').trim();
    const skip = (page - 1) * limit;
    const where: Prisma.AccountDeletionRequestWhereInput = {};

    if (params?.status === 'OPEN') {
        where.status = {
            in: [AccountDeletionRequestStatus.PENDING, AccountDeletionRequestStatus.PROCESSING],
        };
    } else if (params?.status === 'CLOSED') {
        where.status = {
            in: [
                AccountDeletionRequestStatus.APPROVED,
                AccountDeletionRequestStatus.REJECTED,
                AccountDeletionRequestStatus.CANCELLED,
            ],
        };
    } else if (params?.status) {
        where.status = params.status;
    }

    if (search) {
        where.OR = [
            { requested_identifier: { contains: search, mode: 'insensitive' } },
            { user: { email: { contains: search, mode: 'insensitive' } } },
            { user: { name: { contains: search, mode: 'insensitive' } } },
            { user: { id: { contains: search, mode: 'insensitive' } } },
        ];
    }

    const [items, total] = await Promise.all([
        prisma.accountDeletionRequest.findMany({
            where,
            skip,
            take: limit,
            orderBy: [{ created_at: 'desc' }],
            include: {
                user: {
                    select: {
                        id: true,
                        email: true,
                        name: true,
                        role: true,
                        wallet_balance: true,
                        ad_credit_balance: true,
                        is_active: true,
                    },
                },
                payout_method: {
                    select: {
                        id: true,
                        type: true,
                        account_holder: true,
                        upi_id: true,
                        contact_phone: true,
                        cashfree_beneficiary_id: true,
                    },
                },
            },
        }),
        prisma.accountDeletionRequest.count({ where }),
    ]);

    return {
        requests: items.map((item) => mapRequest(item as unknown as Record<string, unknown>)),
        total,
        page,
        limit,
    };
}

export async function rejectAccountDeletionRequest(params: {
    requestId: string;
    adminUserId: string;
    note?: string;
}) {
    const request = await prisma.accountDeletionRequest.findUnique({
        where: { id: params.requestId },
        select: {
            id: true,
            status: true,
        },
    });

    if (!request) {
        throw new Error('Deletion request not found');
    }

    if (request.status !== AccountDeletionRequestStatus.PENDING) {
        throw new Error('Only pending deletion requests can be rejected');
    }

    return prisma.accountDeletionRequest.update({
        where: { id: request.id },
        data: {
            status: AccountDeletionRequestStatus.REJECTED,
            admin_user_id: params.adminUserId,
            rejected_at: new Date(),
            admin_note:
                String(params.note || '').trim() || 'Rejected by admin review. Account remains active.',
        },
    });
}

export async function deleteAccountDeletionRequestByAdmin(requestId: string) {
    const request = await prisma.accountDeletionRequest.findUnique({
        where: { id: requestId },
        select: {
            id: true,
            status: true,
        },
    });

    if (!request) {
        throw new Error('Deletion request not found');
    }

    const isClosedRequest =
        request.status === AccountDeletionRequestStatus.APPROVED ||
        request.status === AccountDeletionRequestStatus.REJECTED ||
        request.status === AccountDeletionRequestStatus.CANCELLED;

    if (!isClosedRequest) {
        throw new Error('Only closed deletion requests can be removed');
    }

    await prisma.accountDeletionRequest.delete({
        where: { id: request.id },
    });

    return {
        deleted: true,
        id: request.id,
    };
}

async function archiveUserInventory(tx: TxClient, userId: string, now: Date) {
    const retentionUntil = buildRetentionUntil({
        baseline: now,
        minimumDays: 365,
    });
    const publishers = await tx.publisher.findMany({
        where: {
            user_id: userId,
            is_archived: false,
        },
        select: {
            id: true,
        },
    });
    const publisherIds = publishers.map((item) => item.id);

    if (publisherIds.length === 0) {
        return;
    }

    await tx.publisher.updateMany({
        where: {
            id: { in: publisherIds },
            is_archived: false,
        },
        data: {
            is_archived: true,
            archived_at: now,
            archive_reason: 'account_deletion_approved',
            retention_until: retentionUntil,
            status: PublisherStatus.REJECTED,
            verified_at: null,
        },
    });

    await tx.adUnit.updateMany({
        where: {
            publisher_id: { in: publisherIds },
            is_archived: false,
        },
        data: {
            is_active: false,
            is_archived: true,
            archived_at: now,
            archive_reason: 'account_deletion_approved',
            retention_until: retentionUntil,
        },
    });
}

async function finalizeDeletion(
    tx: TxClient,
    params: {
        requestId: string;
        userId: string;
        refundAmount: number;
        refundTransactionId?: string | null;
        refundReferenceId?: string | null;
        refundProvider?: string | null;
        refundStatus?: string | null;
        adminUserId?: string | null;
    }
) {
    const now = new Date();
    await archiveUserInventory(tx, params.userId, now);
    await tx.user.update({
        where: { id: params.userId },
        data: {
            email: buildDeletedEmail(params.userId),
            name: buildDeletedName(params.userId),
            is_active: false,
            firebase_uid: null,
            recovery_key_hash: null,
            recovery_key_last4: null,
            recovery_key_created_at: null,
            api_key_2fa_enabled: false,
            api_key_2fa_updated_at: now,
            ad_credit_balance: 0,
            token_version: { increment: 1 },
        },
    });
    await tx.accountDeletionRequest.update({
        where: { id: params.requestId },
        data: {
            status: AccountDeletionRequestStatus.APPROVED,
            admin_user_id: params.adminUserId || undefined,
            processing_started_at: null,
            approved_at: now,
            refund_amount: params.refundAmount,
            refund_transaction_id: params.refundTransactionId || undefined,
            refund_reference_id: params.refundReferenceId || undefined,
            refund_provider: params.refundProvider || undefined,
            refund_status: params.refundStatus || 'SUCCESS',
            admin_note:
                params.refundAmount > 0
                    ? 'Account deleted after payout settlement.'
                    : 'Account deleted without pending wallet refund.',
        },
    });
}

export async function approveAccountDeletionRequest(params: {
    requestId: string;
    adminUserId: string;
}) {
    const request = await prisma.accountDeletionRequest.findUnique({
        where: { id: params.requestId },
        include: {
            user: {
                select: {
                    id: true,
                    email: true,
                    name: true,
                    role: true,
                    is_active: true,
                    wallet_balance: true,
                    ad_credit_balance: true,
                },
            },
            payout_method: {
                select: {
                    id: true,
                    user_id: true,
                    type: true,
                    account_holder: true,
                    upi_id: true,
                    contact_phone: true,
                    cashfree_beneficiary_id: true,
                    user: {
                        select: {
                            email: true,
                            name: true,
                        },
                    },
                },
            },
        },
    });

    if (!request) {
        throw new Error('Deletion request not found');
    }

    if (request.status !== AccountDeletionRequestStatus.PENDING) {
        throw new Error('Only pending deletion requests can be approved');
    }

    if (request.user_id === params.adminUserId && request.user.role === Role.ADMIN) {
        throw new Error('Admin cannot approve their own admin deletion request');
    }

    const unsettledCampaigns = await prisma.campaign.findMany({
        where: {
            advertiser_id: request.user_id,
            status: {
                notIn: [CampaignStatus.COMPLETED, CampaignStatus.REJECTED],
            },
        },
        select: { id: true },
        orderBy: [{ created_at: 'desc' }],
        take: 200,
    });

    for (const campaign of unsettledCampaigns) {
        await settleCampaign(campaign.id).catch(() => null);
    }

    const currentUser = await prisma.user.findUnique({
        where: { id: request.user_id },
        select: {
            id: true,
            is_active: true,
            wallet_balance: true,
            ad_credit_balance: true,
        },
    });

    if (!currentUser || !currentUser.is_active) {
        throw new Error('User account is already inactive');
    }

    const refundAmount = roundMoney(Number(currentUser.wallet_balance || 0));
    if (refundAmount <= 0) {
        const approved = await prisma.$transaction(async (tx) => {
            const latest = await tx.accountDeletionRequest.findUnique({
                where: { id: request.id },
                select: {
                    id: true,
                    status: true,
                    user_id: true,
                },
            });

            if (!latest || latest.status !== AccountDeletionRequestStatus.PENDING) {
                throw new Error('Deletion request is no longer pending');
            }

            await finalizeDeletion(tx, {
                requestId: latest.id,
                userId: latest.user_id,
                refundAmount: 0,
                adminUserId: params.adminUserId,
                refundStatus: 'NOT_REQUIRED',
            });

            return tx.accountDeletionRequest.findUnique({
                where: { id: latest.id },
                include: {
                    user: {
                        select: {
                            id: true,
                            email: true,
                            name: true,
                            role: true,
                            wallet_balance: true,
                            ad_credit_balance: true,
                            is_active: true,
                        },
                    },
                    payout_method: {
                        select: {
                            id: true,
                            type: true,
                            account_holder: true,
                            upi_id: true,
                            contact_phone: true,
                            cashfree_beneficiary_id: true,
                        },
                    },
                },
            });
        });

        return {
            request: mapRequest(approved as unknown as Record<string, unknown>),
            payout_state: 'NOT_REQUIRED',
            payout_status: 'NOT_REQUIRED',
            deactivated: true,
            refund_amount: 0,
        };
    }

    let payoutMethod =
        request.payout_method ||
        (await prisma.paymentMethod.findFirst({
            where: {
                user_id: request.user_id,
                is_default: true,
            },
            select: {
                id: true,
                user_id: true,
                type: true,
                account_holder: true,
                upi_id: true,
                contact_phone: true,
                cashfree_beneficiary_id: true,
                user: {
                    select: {
                        email: true,
                        name: true,
                    },
                },
            },
        }));

    if (!payoutMethod) {
        throw new Error(
            'Default payout method is missing. Add a valid Cashfree-ready payout method before approval.'
        );
    }

    const beneficiaryId = await ensureCashfreeBeneficiary(payoutMethod);
    if (!beneficiaryId) {
        throw new Error(
            payoutMethod.type === PaymentMethodType.BANK
                ? 'Selected bank payout method is not Cashfree-linked. Re-add it from Payments before approval.'
                : 'Selected payout method is incomplete. Add a valid UPI method before approval.'
        );
    }

    const updated = await prisma.accountDeletionRequest.updateMany({
        where: {
            id: request.id,
            status: AccountDeletionRequestStatus.PENDING,
        },
        data: {
            status: AccountDeletionRequestStatus.PROCESSING,
            admin_user_id: params.adminUserId,
            processing_started_at: new Date(),
            wallet_balance_snapshot: refundAmount,
            ad_credit_balance_snapshot: roundMoney(Number(currentUser.ad_credit_balance || 0)),
            refund_amount: refundAmount,
            payout_method_id: payoutMethod.id,
            payout_method_snapshot: toJsonValue({
                id: payoutMethod.id,
                type: payoutMethod.type,
                account_holder: payoutMethod.account_holder,
                upi_id: payoutMethod.upi_id,
                contact_phone: payoutMethod.contact_phone,
                cashfree_beneficiary_id: beneficiaryId,
            }),
            admin_note: 'Refund transfer initiated for account deletion.',
        },
    });

    if (updated.count === 0) {
        throw new Error('Deletion request is no longer pending');
    }

    const transferId = `acd_${Date.now()}_${request.user_id.slice(-6)}`;
    const transfer = await createCashfreeTransfer({
        transferId,
        amount: refundAmount,
        beneficiaryId,
        methodType: payoutMethod.type,
        userId: request.user_id,
    });
    const transactionStatus =
        transfer.state === 'SUCCESS'
            ? PaymentStatus.SUCCESS
            : transfer.state === 'FAILED'
              ? PaymentStatus.FAILED
              : PaymentStatus.PENDING;
    const walletDebited = transactionStatus !== PaymentStatus.FAILED;

    const result = await prisma.$transaction(async (tx) => {
        const latestRequest = await tx.accountDeletionRequest.findUnique({
            where: { id: request.id },
            select: {
                id: true,
                status: true,
                user_id: true,
            },
        });

        if (!latestRequest || latestRequest.status !== AccountDeletionRequestStatus.PROCESSING) {
            throw new Error('Deletion request is not in processing state');
        }

        const latestUser = await tx.user.findUnique({
            where: { id: latestRequest.user_id },
            select: {
                wallet_balance: true,
            },
        });

        if (!latestUser) {
            throw new Error('User account not found');
        }

        const effectiveRefundAmount = Math.min(
            refundAmount,
            roundMoney(Number(latestUser.wallet_balance || 0))
        );

        const transaction = await tx.paymentTransaction.create({
            data: {
                user_id: latestRequest.user_id,
                type: PaymentType.WITHDRAWAL,
                status: transactionStatus,
                amount: effectiveRefundAmount,
                currency: 'INR',
                provider: 'cashfree_payout',
                provider_order_id: transferId,
                notes: withLedgerMetadata(
                    {
                        source: 'account_deletion_wallet_refund',
                        account_deletion_request_id: latestRequest.id,
                        requested_amount: effectiveRefundAmount,
                        transfer_amount: effectiveRefundAmount,
                        method_id: payoutMethod.id,
                        method_type: payoutMethod.type,
                        beneficiary_id: beneficiaryId,
                        provider_status: transfer.providerStatus || null,
                        provider_status_code: transfer.providerStatusCode || null,
                        wallet_debited: walletDebited,
                        provider_payload: toJsonValue(transfer.providerPayload),
                    },
                    {
                        bucket: 'WALLET',
                        effectAmount: walletDebited ? -effectiveRefundAmount : 0,
                        applied: walletDebited,
                        event: 'account_deletion_wallet_refund',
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
                status: true,
            },
        });

        if (walletDebited && effectiveRefundAmount > 0) {
            await tx.user.update({
                where: { id: latestRequest.user_id },
                data: {
                    wallet_balance: {
                        decrement: effectiveRefundAmount,
                    },
                },
            });
        }

        if (transactionStatus === PaymentStatus.SUCCESS) {
            await finalizeDeletion(tx, {
                requestId: latestRequest.id,
                userId: latestRequest.user_id,
                refundAmount: effectiveRefundAmount,
                refundTransactionId: transaction.id,
                refundReferenceId: transferId,
                refundProvider: 'cashfree_payout',
                refundStatus: 'SUCCESS',
                adminUserId: params.adminUserId,
            });
        } else {
            await tx.accountDeletionRequest.update({
                where: { id: latestRequest.id },
                data: {
                    status:
                        transactionStatus === PaymentStatus.FAILED
                            ? AccountDeletionRequestStatus.PENDING
                            : AccountDeletionRequestStatus.PROCESSING,
                    processing_started_at:
                        transactionStatus === PaymentStatus.FAILED ? null : new Date(),
                    refund_amount: effectiveRefundAmount,
                    refund_provider: 'cashfree_payout',
                    refund_reference_id: transferId,
                    refund_status: transactionStatus,
                    refund_transaction_id: transaction.id,
                    admin_note:
                        transactionStatus === PaymentStatus.FAILED
                            ? 'Refund transfer failed. Check payout method and retry approval.'
                            : 'Refund transfer is pending provider confirmation.',
                },
            });
        }

        const refreshed = await tx.accountDeletionRequest.findUnique({
            where: { id: latestRequest.id },
            include: {
                user: {
                    select: {
                        id: true,
                        email: true,
                        name: true,
                        role: true,
                        wallet_balance: true,
                        ad_credit_balance: true,
                        is_active: true,
                    },
                },
                payout_method: {
                    select: {
                        id: true,
                        type: true,
                        account_holder: true,
                        upi_id: true,
                        contact_phone: true,
                        cashfree_beneficiary_id: true,
                    },
                },
            },
        });

        return {
            request: refreshed,
            refund_amount: effectiveRefundAmount,
            deactivated: transactionStatus === PaymentStatus.SUCCESS,
        };
    });

    return {
        request: mapRequest(result.request as unknown as Record<string, unknown>),
        payout_state: transfer.state,
        payout_status: transfer.providerStatus || transactionStatus,
        payout_status_code: transfer.providerStatusCode || null,
        deactivated: result.deactivated,
        refund_amount: result.refund_amount,
    };
}

export async function handleAccountDeletionPayoutUpdate(params: {
    transferId: string;
    payoutState: CashfreeTransferState;
}) {
    const request = await prisma.accountDeletionRequest.findFirst({
        where: {
            refund_reference_id: params.transferId,
        },
        select: {
            id: true,
            status: true,
        },
    });

    if (!request || request.status === AccountDeletionRequestStatus.APPROVED) {
        return null;
    }

    if (params.payoutState === 'SUCCESS') {
        await prisma.$transaction(async (tx) => {
            const latest = await tx.accountDeletionRequest.findUnique({
                where: { id: request.id },
                select: {
                    id: true,
                    status: true,
                    user_id: true,
                    refund_amount: true,
                    refund_transaction_id: true,
                    refund_reference_id: true,
                    admin_user_id: true,
                },
            });

            if (!latest || latest.status === AccountDeletionRequestStatus.APPROVED) {
                return;
            }

            await finalizeDeletion(tx, {
                requestId: latest.id,
                userId: latest.user_id,
                refundAmount: roundMoney(Number(latest.refund_amount || 0)),
                refundTransactionId: latest.refund_transaction_id || null,
                refundReferenceId: latest.refund_reference_id || params.transferId,
                refundProvider: 'cashfree_payout',
                refundStatus: 'SUCCESS',
                adminUserId: latest.admin_user_id || null,
            });
        });
    } else if (params.payoutState === 'FAILED') {
        await prisma.accountDeletionRequest.update({
            where: { id: request.id },
            data: {
                status: AccountDeletionRequestStatus.PENDING,
                processing_started_at: null,
                refund_status: 'FAILED',
                admin_note:
                    'Refund transfer failed and wallet was restored. Retry approval after payout-method review.',
            },
        });
    }

    return {
        handled: true,
        final_status:
            params.payoutState === 'SUCCESS'
                ? AccountDeletionRequestStatus.APPROVED
                : params.payoutState === 'FAILED'
                  ? AccountDeletionRequestStatus.PENDING
                  : AccountDeletionRequestStatus.PROCESSING,
    };
}
