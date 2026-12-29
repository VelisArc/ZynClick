import { Prisma, Role } from '@prisma/client';
import crypto from 'crypto';
import { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { getFirebaseAuth, verifyFirebaseIdToken } from '../lib/firebase';
import { isValidSessionAuthTime, signAccessToken } from '../lib/jwt';
import prisma from '../lib/prisma';
import { redis } from '../lib/redis';
import { authenticate } from '../middleware/auth';
import { ACCOUNT_EXPORT_SECTIONS, exportAccountSection } from '../services/account-export.service';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { writeAuditLog } from '../services/audit.service';
import { getSecurityActivity } from '../services/security-activity.service';
import {
    cancelAccountDeletionRequest,
    createAccountDeletionRequest,
    getCurrentAccountDeletionRequest,
} from '../services/account-deletion.service';
import {
    assertLoginApiKeyForUserId,
    changeUserPassword,
    getUserProfile,
    invalidateUserSessions,
    loginUser,
    loginOrCreateFirebaseUser,
    resetLoginApiKeyWithPassword,
    resetLoginApiKeyWithVerifiedEmail,
    registerUser,
    rotateLoginApiKey,
    setApiKeyTwoStep,
    bootstrapFirstAdmin,
    updateCompliancePreferences,
    updateUserProfile,
} from '../services/auth.service';
import { apiResponse, getClientIP } from '../utils/helpers';
import { isPlatformOwnerEmail, promoteVerifiedPlatformOwner } from '../services/platform-owner.service';

const registerSchema = z.object({
    email: z.string().email('Invalid email format'),
    password: z.string().min(8, 'Password must be at least 8 characters'),
    name: z.string().min(2, 'Name must be at least 2 characters').max(80),
    accept_terms: z.literal(true),
    accept_privacy: z.literal(true),
    accept_cookie_policy: z.literal(true),
    policy_version: z.string().trim().min(1).default('2026.02-global'),
    cookie_personalization_opt_in: z.boolean().optional().default(false),
    gdpr_consent: z.boolean().optional().default(false),
    ccpa_do_not_sell: z.boolean().optional().default(false),
});

const loginSchema = z.object({
    email: z.string().email('Invalid email format'),
    password: z.string().min(1, 'Password is required'),
    api_key: z.string().trim().min(20).optional(),
    two_step_code: z.string().trim().min(20).optional(),
});

const loginApiKeyResetSchema = z.object({
    email: z.string().email('Invalid email format'),
    password: z.string().min(1, 'Password is required'),
});

const authDiscoverySchema = z.object({
    email: z.string().email('Invalid email format'),
});

const firebaseLoginSchema = z.object({
    id_token: z.string().trim().min(20, 'Firebase ID token is required'),
    role: z.enum(['PUBLISHER', 'ADVERTISER']).optional().default('PUBLISHER'),
    api_key: z.string().trim().min(20).optional(),
    allow_account_creation: z.boolean().optional().default(false),
});

const loginApiKeyFirebaseResetSchema = z.object({
    id_token: z.string().trim().min(20, 'Firebase ID token is required'),
});

const adminBootstrapSchema = z.object({
    bootstrap_key: z.string().trim().min(20, 'Bootstrap key is required'),
    email: z.string().email('Invalid email format'),
    password: z.string().min(12, 'Password must be at least 12 characters'),
    name: z.string().trim().min(2).max(80).optional(),
});

const notificationQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
});

const NOTIFICATION_CLEAR_KEY_PREFIX = 'notifications:cleared-at:';
const NOTIFICATION_CLEAR_KEY_TTL_SECONDS = 60 * 60 * 24 * 365;
const notificationClearedAtFallback = new Map<string, number>();

const updateProfileSchema = z.object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
});

const changePasswordSchema = z
    .object({
        current_password: z.string().min(1, 'Current password is required'),
        new_password: z.string().min(8, 'New password must be at least 8 characters'),
    })
    .refine((data) => data.current_password !== data.new_password, {
        path: ['new_password'],
        message: 'New password must be different from current password',
    });

const compliancePreferenceSchema = z.object({
    cookie_personalization_opt_in: z.boolean().optional(),
    gdpr_consent: z.boolean().optional(),
    ccpa_do_not_sell: z.boolean().optional(),
});

const securityPreferenceSchema = z.object({
    api_key_2fa_enabled: z.boolean(),
});

const accountDeletionRequestSchema = z.object({
    account_identifier: z.string().trim().min(1, 'Account ID or email is required'),
    password: z.string().min(1, 'Password is required'),
});


const LOGIN_ATTEMPT_MAX = Number.parseInt(process.env.AUTH_LOGIN_MAX_ATTEMPTS || '8', 10);
const LOGIN_ATTEMPT_WINDOW_SECONDS = Number.parseInt(
    process.env.AUTH_LOGIN_WINDOW_SECONDS || '900',
    10
);
const FIREBASE_AUTH_ENABLED =
    String(process.env.FIREBASE_AUTH_ENABLED || process.env.FIREBASE_ENABLED || 'false')
        .toLowerCase()
        .trim() === 'true';
const FIREBASE_REQUIRE_EMAIL_VERIFIED =
    String(process.env.FIREBASE_REQUIRE_EMAIL_VERIFIED || 'false').toLowerCase().trim() === 'true';
const FIREBASE_AUTH_ONLY_RAW = String(process.env.FIREBASE_AUTH_ONLY || '').toLowerCase().trim();
const ADMIN_BOOTSTRAP_KEY = String(process.env.ADMIN_BOOTSTRAP_KEY || '').trim();
const ADMIN_LOCKED_EMAILS = Array.from(
    new Set(
        [process.env.ADMIN_EMAIL, process.env.ADMIN_LOCKED_EMAILS]
            .map((value) => String(value || ''))
            .flatMap((value) => value.split(','))
            .map((value) => normalizeEmail(value))
            .filter(Boolean)
    )
);
const PASSWORD_AUTH_DISABLED =
    FIREBASE_AUTH_ONLY_RAW === 'true' ||
    (FIREBASE_AUTH_ENABLED && FIREBASE_AUTH_ONLY_RAW !== 'false');

function isPasswordAuthBlockedForRole(role: Role): boolean {
    if (!PASSWORD_AUTH_DISABLED) {
        return false;
    }

    return role !== Role.ADMIN;
}

function safePositiveInteger(value: number, fallback: number) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

function normalizeEmail(email: string) {
    return email.trim().toLowerCase();
}

function sanitizeAuthErrorMessage(err: unknown, fallback: string) {
    if (!(err instanceof Error)) {
        return fallback;
    }

    const message = err.message || fallback;
    const normalized = message.toLowerCase();
    const allowed = [
        'invalid email or password',
        'invalid 2-step verification code',
        '2-step verification required',
        'invalid login api key',
        'login api key required',
        'two-step security is not enabled',
        'account is deactivated',
        'user with this email already exists',
        'no account found for this email',
        'current password is incorrect',
        'user not found',
        'email is already linked with a different firebase account',
        'firebase identity mismatch',
        'invalid admin bootstrap key',
    ];

    if (allowed.some((item) => normalized.includes(item))) {
        return message;
    }

    if (
        normalized.includes('prisma') ||
        normalized.includes('database') ||
        normalized.includes('p1001') ||
        normalized.includes("can't reach database server")
    ) {
        return 'Service temporarily unavailable. Please try again.';
    }

    return fallback;
}

function isValidBootstrapKey(candidate: string): boolean {
    if (!ADMIN_BOOTSTRAP_KEY) {
        return false;
    }

    const configured = Buffer.from(ADMIN_BOOTSTRAP_KEY);
    const incoming = Buffer.from(String(candidate || '').trim());
    if (configured.length === 0 || configured.length !== incoming.length) {
        return false;
    }

    return crypto.timingSafeEqual(configured, incoming);
}

function isLockedAdminEmail(email: string): boolean {
    return ADMIN_LOCKED_EMAILS.includes(normalizeEmail(email));
}

type SessionUser = {
    id: string;
    email: string;
    name: string | null;
    role: Role;
    token_version: number;
};

async function enforceLockedEmailAdminRole(user: SessionUser): Promise<SessionUser> {
    if (!isLockedAdminEmail(user.email) || user.role === Role.ADMIN) {
        return user;
    }

    const upgraded = await prisma.user.update({
        where: { id: user.id },
        data: {
            role: Role.ADMIN,
            is_active: true,
            token_version: { increment: 1 },
        },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            token_version: true,
        },
    });

    return upgraded;
}

function actionToNotificationTitle(action: string): string {
    const normalized = String(action || '').trim().toLowerCase();
    const cleaned = normalized.includes('.') ? normalized.split('.').slice(-1)[0] : normalized;
    const words = cleaned
        .replace(/_/g, ' ')
        .split(' ')
        .map((word) => word.trim())
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
    return words.join(' ') || 'Activity Update';
}

function actionToSeverity(action: string): 'info' | 'success' | 'warning' | 'error' {
    const normalized = String(action || '').toLowerCase();
    if (
        normalized.includes('failed') ||
        normalized.includes('error') ||
        normalized.includes('rejected') ||
        normalized.includes('banned')
    ) {
        return 'error';
    }

    if (normalized.includes('pending') || normalized.includes('blocked')) {
        return 'warning';
    }

    if (
        normalized.includes('success') ||
        normalized.includes('approved') ||
        normalized.includes('verified') ||
        normalized.includes('created')
    ) {
        return 'success';
    }

    return 'info';
}

function metadataToNotificationMessage(metadata: unknown, fallbackAction: string): string {
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        const record = metadata as Record<string, unknown>;
        const preferredKeys = [
            'message',
            'reason',
            'status',
            'email',
            'domain',
            'provider_status',
            'notes',
        ];
        for (const key of preferredKeys) {
            const value = record[key];
            if (typeof value === 'string' && value.trim()) {
                return value.trim().slice(0, 220);
            }
        }
    }

    return `Action recorded: ${actionToNotificationTitle(fallbackAction)}`;
}

type NotificationOrFilter = Prisma.AuditLogWhereInput;

function notificationClearKey(userId: string): string {
    return `${NOTIFICATION_CLEAR_KEY_PREFIX}${userId}`;
}

async function getNotificationClearedAt(userId: string): Promise<Date | null> {
    try {
        const raw = await redis.get(notificationClearKey(userId));
        const value = Number.parseInt(String(raw || '0'), 10);
        if (!Number.isFinite(value) || value <= 0) {
            const fallbackValue = notificationClearedAtFallback.get(userId);
            if (!Number.isFinite(fallbackValue) || !fallbackValue || fallbackValue <= 0) {
                return null;
            }
            return new Date(fallbackValue);
        }

        return new Date(value);
    } catch {
        const fallbackValue = notificationClearedAtFallback.get(userId);
        if (!Number.isFinite(fallbackValue) || !fallbackValue || fallbackValue <= 0) {
            return null;
        }
        return new Date(fallbackValue);
    }
}

async function setNotificationClearedAt(userId: string, value: Date): Promise<void> {
    const epoch = value.getTime();
    if (Number.isFinite(epoch) && epoch > 0) {
        notificationClearedAtFallback.set(userId, epoch);
    }
    try {
        const epochMs = String(epoch);
        await redis.set(
            notificationClearKey(userId),
            epochMs,
            'EX',
            NOTIFICATION_CLEAR_KEY_TTL_SECONDS
        );
    } catch {
        // Keep in-memory fallback for local/dev when redis is unavailable.
    }
}

async function buildNotificationOrFilters(userId: string, role: Role): Promise<NotificationOrFilter[]> {
    const maxEntityLinks = 40;
    const filters: NotificationOrFilter[] = [
        { actor_user_id: userId },
        { entity_type: 'user', entity_id: userId },
    ];

    if (role === Role.ADMIN) {
        filters.push(
            { action: { startsWith: 'publisher.' } },
            { action: { startsWith: 'campaign.' } },
            { action: { startsWith: 'admin.' } },
            { action: { startsWith: 'payment.' } },
            { action: { startsWith: 'auth.' } },
            { action: { startsWith: 'media.' } },
            { action: { startsWith: 'support.' } }
        );
        return filters;
    }

    const publishers = await prisma.publisher.findMany({
        where: { user_id: userId },
        select: { id: true },
        take: maxEntityLinks,
        orderBy: { created_at: 'desc' },
    });
    const publisherIds = publishers.map((row) => row.id);
    publisherIds.forEach((publisherId) => {
        filters.push({ entity_type: 'publisher', entity_id: publisherId });
    });

    if (publisherIds.length > 0) {
        const adUnits = await prisma.adUnit.findMany({
            where: { publisher_id: { in: publisherIds } },
            select: { id: true },
            take: maxEntityLinks,
            orderBy: { created_at: 'desc' },
        });
        adUnits.forEach((row) => {
            filters.push({ entity_type: 'ad_unit', entity_id: row.id });
        });
    }

    const [campaigns, transactions, methods, supportTickets] = await Promise.all([
        prisma.campaign.findMany({
            where: { advertiser_id: userId },
            select: { id: true },
            take: maxEntityLinks,
            orderBy: { created_at: 'desc' },
        }),
        prisma.paymentTransaction.findMany({
            where: { user_id: userId },
            select: { id: true },
            take: maxEntityLinks,
            orderBy: { created_at: 'desc' },
        }),
        prisma.paymentMethod.findMany({
            where: { user_id: userId },
            select: { id: true },
            take: maxEntityLinks,
            orderBy: { created_at: 'desc' },
        }),
        prisma.supportTicket.findMany({
            where: { user_id: userId },
            select: { id: true },
            take: maxEntityLinks,
            orderBy: { created_at: 'desc' },
        }),
    ]);

    campaigns.forEach((row) => {
        filters.push({ entity_type: 'campaign', entity_id: row.id });
    });
    transactions.forEach((row) => {
        filters.push({ entity_type: 'payment_transaction', entity_id: row.id });
    });
    methods.forEach((row) => {
        filters.push({ entity_type: 'payment_method', entity_id: row.id });
    });
    supportTickets.forEach((row) => {
        filters.push({ entity_type: 'support_ticket', entity_id: row.id });
    });

    return filters;
}

function buildNotificationWhereInput(
    orFilters: NotificationOrFilter[],
    clearedAt: Date | null
): Prisma.AuditLogWhereInput {
    const where: Prisma.AuditLogWhereInput = { OR: orFilters };
    if (clearedAt) {
        where.created_at = { gt: clearedAt };
    }
    return where;
}

function loginIpKey(ip: string) {
    return `auth:login:ip:${ip}`;
}

function loginEmailKey(ip: string, email: string) {
    return `auth:login:email:${ip}:${email}`;
}

type AttemptBucket = {
    count: number;
    resetAt: number;
};

type AttemptState = {
    count: number;
    retryAfterSeconds: number;
};

const memoryLoginAttemptBuckets = new Map<string, AttemptBucket>();
const MAX_MEMORY_ATTEMPT_BUCKETS = 10000;

function readMemoryAttemptState(key: string): AttemptState {
    const now = Date.now();
    const current = memoryLoginAttemptBuckets.get(key);
    if (!current) {
        return {
            count: 0,
            retryAfterSeconds: 0,
        };
    }

    if (current.resetAt <= now) {
        memoryLoginAttemptBuckets.delete(key);
        return {
            count: 0,
            retryAfterSeconds: 0,
        };
    }

    return {
        count: current.count,
        retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
}

function incrementMemoryAttemptCount(key: string, windowSeconds: number): void {
    const now = Date.now();
    const current = memoryLoginAttemptBuckets.get(key);
    if (!current || current.resetAt <= now) {
        memoryLoginAttemptBuckets.set(key, {
            count: 1,
            resetAt: now + windowSeconds * 1000,
        });
    } else {
        current.count += 1;
        memoryLoginAttemptBuckets.set(key, current);
    }

    if (memoryLoginAttemptBuckets.size > MAX_MEMORY_ATTEMPT_BUCKETS) {
        for (const [bucketKey, bucketValue] of memoryLoginAttemptBuckets) {
            if (bucketValue.resetAt <= now) {
                memoryLoginAttemptBuckets.delete(bucketKey);
            }

            if (memoryLoginAttemptBuckets.size <= MAX_MEMORY_ATTEMPT_BUCKETS) {
                break;
            }
        }
    }
}

function clearMemoryAttemptCount(key: string): void {
    memoryLoginAttemptBuckets.delete(key);
}

function normalizeAttemptHint(value: string): string {
    return String(value || '').trim().toLowerCase();
}

function mergeAttemptState(a: AttemptState, b: AttemptState): AttemptState {
    return {
        count: Math.max(a.count, b.count),
        retryAfterSeconds: Math.max(a.retryAfterSeconds, b.retryAfterSeconds),
    };
}

function fallbackRetryAfterSeconds(state: AttemptState): number {
    if (state.retryAfterSeconds > 0) {
        return state.retryAfterSeconds;
    }

    if (state.count <= 0) {
        return 0;
    }

    return safePositiveInteger(LOGIN_ATTEMPT_WINDOW_SECONDS, 900);
}

function sendLoginThrottleResponse(
    reply: FastifyReply,
    message: string,
    state: AttemptState
): void {
    const retryAfterSeconds = Math.max(1, fallbackRetryAfterSeconds(state));
    reply.header('Retry-After', String(retryAfterSeconds)).status(429).send({
        success: false,
        message,
        retry_after_seconds: retryAfterSeconds,
    });
}

async function getLoginAttemptState(ip: string, email: string): Promise<AttemptState> {
    const ipKey = loginIpKey(ip);
    const emailKey = loginEmailKey(ip, normalizeAttemptHint(email));
    const memoryState = mergeAttemptState(readMemoryAttemptState(ipKey), readMemoryAttemptState(emailKey));
    const maxWindow = safePositiveInteger(LOGIN_ATTEMPT_WINDOW_SECONDS, 900);

    try {
        const [ipCountRaw, emailCountRaw, ipTtlRaw, emailTtlRaw] = await Promise.all([
            redis.get(ipKey),
            redis.get(emailKey),
            redis.ttl(ipKey),
            redis.ttl(emailKey),
        ]);

        const ipCount = Math.max(0, Number.parseInt(ipCountRaw || '0', 10) || 0);
        const emailCount = Math.max(0, Number.parseInt(emailCountRaw || '0', 10) || 0);
        const ipTtl = Number.parseInt(String(ipTtlRaw), 10);
        const emailTtl = Number.parseInt(String(emailTtlRaw), 10);

        const ipRetryAfterSeconds = ipTtl > 0 ? ipTtl : ipCount > 0 ? maxWindow : 0;
        const emailRetryAfterSeconds = emailTtl > 0 ? emailTtl : emailCount > 0 ? maxWindow : 0;

        const redisState: AttemptState = {
            count: Math.max(ipCount, emailCount),
            retryAfterSeconds: Math.max(ipRetryAfterSeconds, emailRetryAfterSeconds),
        };

        return mergeAttemptState(redisState, memoryState);
    } catch {
        return memoryState;
    }
}

async function clearLoginAttemptsForHints(ip: string, hints: string[]): Promise<void> {
    const normalizedHints = Array.from(
        new Set(hints.map((value) => normalizeAttemptHint(value)).filter(Boolean))
    );
    const keys = [loginIpKey(ip), ...normalizedHints.map((hint) => loginEmailKey(ip, hint))];

    try {
        await redis.del(...keys);
    } catch {
        keys.forEach((key) => clearMemoryAttemptCount(key));
        return;
    }

    keys.forEach((key) => clearMemoryAttemptCount(key));
}

async function incrementLoginAttempt(ip: string, email: string): Promise<void> {
    const maxWindow = safePositiveInteger(LOGIN_ATTEMPT_WINDOW_SECONDS, 900);
    const keys = [loginIpKey(ip), loginEmailKey(ip, normalizeAttemptHint(email))];

    try {
        await Promise.all(
            keys.map(async (key) => {
                const current = await redis.incr(key);
                const ttl = await redis.ttl(key);
                if (current === 1 || ttl < 0) {
                    await redis.expire(key, maxWindow);
                }
            })
        );
    } catch {
        keys.forEach((key) => incrementMemoryAttemptCount(key, maxWindow));
    }
}

async function clearLoginAttempts(ip: string, email: string): Promise<void> {
    await clearLoginAttemptsForHints(ip, [email]);
}

export default async function authRoutes(fastify: FastifyInstance) {
    const securityActivityQuery = z.object({
        limit: z.coerce.number().int().min(1).max(100).default(25),
        cursor: z.string().min(1).max(512).optional(),
    });
    fastify.get('/api/auth/security-activity', {
        preHandler: [authenticate, validateQuery(securityActivityQuery)],
    }, async (request, reply) => {
        const { limit, cursor } = request.query as z.infer<typeof securityActivityQuery>;
        try {
            return reply.send(apiResponse(await getSecurityActivity(request.user.id, limit, cursor)));
        } catch (error) {
            if (error instanceof Error && error.message === 'Invalid audit cursor') {
                return reply.code(400).send({ success: false, message: error.message });
            }
            throw error;
        }
    });
    fastify.post('/api/auth/logout', async (_request, reply) => {
        reply.clearCookie('zynclick_token', { path: '/' });
        return reply.send({ success: true });
    });

    fastify.post(
        '/api/auth/admin/bootstrap',
        { preHandler: [validateBody(adminBootstrapSchema)] },
        async (request, reply) => {
            const ip = getClientIP(request);
            const userAgent = request.headers['user-agent'];

            if (!ADMIN_BOOTSTRAP_KEY) {
                reply.status(503).send({
                    success: false,
                    message: 'Admin bootstrap is disabled. Configure ADMIN_BOOTSTRAP_KEY first.',
                });
                return;
            }

            try {
                const { bootstrap_key, email, password, name } = request.body as z.infer<
                    typeof adminBootstrapSchema
                >;

                if (!isValidBootstrapKey(bootstrap_key)) {
                    await writeAuditLog({
                        action: 'auth.admin_bootstrap_invalid_key',
                        entityType: 'user',
                        ip,
                        userAgent,
                        metadata: {
                            email: normalizeEmail(email),
                        },
                    });
                    reply.status(403).send({
                        success: false,
                        message: 'Invalid admin bootstrap key',
                    });
                    return;
                }

                const { user, recovery_api_key } = await bootstrapFirstAdmin(email, password, name);
                const token = await signAccessToken({
                    id: user.id,
                    email: user.email,
                    role: user.role,
                    token_version: user.token_version ?? 0,
                });

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'auth.admin_bootstrap_success',
                    entityType: 'user',
                    entityId: user.id,
                    ip,
                    userAgent,
                    metadata: {
                        email: user.email,
                    },
                });

                reply.setCookie('zynclick_token', token, { path: '/', httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: 86400 }).status(201).send(
                    apiResponse(
                        {
                            user,
                            token,
                            recovery_api_key,
                        },
                        'Admin account ready'
                    )
                );
            } catch (err) {
                const message = sanitizeAuthErrorMessage(err, 'Admin bootstrap failed');
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/register',
        { preHandler: [validateBody(registerSchema)] },
        async (request, reply) => {
            if (PASSWORD_AUTH_DISABLED) {
                reply.status(403).send({
                    success: false,
                    message: 'Password signup is disabled. Use Firebase signup and Firebase login.',
                });
                return;
            }

            try {
                const {
                    email,
                    password,
                    name,
                    policy_version,
                    cookie_personalization_opt_in,
                    gdpr_consent,
                    ccpa_do_not_sell,
                } = request.body as z.infer<typeof registerSchema>;
                const normalizedEmail = normalizeEmail(email);
                if (isLockedAdminEmail(normalizedEmail) || isPlatformOwnerEmail(normalizedEmail)) {
                    reply.status(403).send({
                        success: false,
                        message: 'This email is restricted from signup. Use secure login.',
                    });
                    return;
                }

                const { user } = await registerUser(
                    normalizedEmail,
                    password,
                    name,
                    Role.PUBLISHER,
                    {
                        policy_version,
                        cookie_personalization_opt_in,
                        gdpr_consent,
                        ccpa_do_not_sell,
                    }
                );
                const token = await signAccessToken({
                    id: user.id,
                    email: user.email,
                    role: user.role,
                    token_version: user.token_version ?? 0,
                });

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'auth.register_success',
                    entityType: 'user',
                    entityId: user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        email: user.email,
                        policy_version: user.policy_version,
                        terms_accepted: user.terms_accepted,
                        privacy_accepted: user.privacy_accepted,
                        cookie_policy_accepted: user.cookie_policy_accepted,
                    },
                });

                reply
                    .setCookie('zynclick_token', token, { path: '/', httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: 86400 })
                    .status(201)
                    .send(
                        apiResponse({ user, token }, 'Registration successful')
                    );
            } catch (err) {
                const message = sanitizeAuthErrorMessage(err, 'Registration failed');
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/discover',
        { preHandler: [validateBody(authDiscoverySchema)] },
        async (request, reply) => {
            const { email } = request.body as z.infer<typeof authDiscoverySchema>;
            const normalizedEmail = normalizeEmail(email);

            const localUser = await prisma.user.findUnique({
                where: { email: normalizedEmail },
                select: {
                    role: true,
                    is_active: true,
                    firebase_uid: true,
                },
            });

            let preferred_method: 'password' | 'firebase' | 'signup' = 'signup';

            if (localUser?.is_active) {
                if (localUser.firebase_uid) {
                    preferred_method = 'firebase';
                } else if (!isPasswordAuthBlockedForRole(localUser.role)) {
                    preferred_method = 'password';
                }
            }

            if (preferred_method === 'signup' && FIREBASE_AUTH_ENABLED && localUser?.is_active) {
                try {
                    const firebaseUser = await getFirebaseAuth().getUserByEmail(normalizedEmail);
                    if (firebaseUser?.uid) {
                        preferred_method = 'firebase';
                    }
                } catch (err) {
                    const code =
                        err &&
                        typeof err === 'object' &&
                        'code' in err &&
                        typeof err.code === 'string'
                            ? err.code
                            : '';

                    if (code !== 'auth/user-not-found') {
                        request.log.warn(
                            { email: normalizedEmail, code },
                            'Firebase discovery check skipped'
                        );
                    }
                }
            }

            if (isPlatformOwnerEmail(normalizedEmail) && FIREBASE_AUTH_ENABLED) {
                preferred_method = 'firebase';
            }

            reply.send(
                apiResponse(
                    {
                        preferred_method,
                    },
                    'Auth discovery complete'
                )
            );
        }
    );

    fastify.post(
        '/api/auth/login',
        { preHandler: [validateBody(loginSchema)] },
        async (request, reply) => {
            try {
                const { email, password, api_key, two_step_code } = request.body as z.infer<
                    typeof loginSchema
                >;
                const normalizedEmail = normalizeEmail(email);
                const ip = getClientIP(request);

                const attemptState = await getLoginAttemptState(ip, normalizedEmail);
                if (attemptState.count >= safePositiveInteger(LOGIN_ATTEMPT_MAX, 8)) {
                    await writeAuditLog({
                        action: 'auth.login_blocked',
                        entityType: 'user',
                        ip,
                        userAgent: request.headers['user-agent'],
                        metadata: { email: normalizedEmail, attempts: attemptState.count },
                    });
                    sendLoginThrottleResponse(
                        reply,
                        'Too many login attempts. Please try again later.',
                        attemptState
                    );
                    return;
                }

                if (isPlatformOwnerEmail(normalizedEmail)) {
                    reply.status(403).send({ success: false, message: 'Owner access requires verified Firebase sign-in.' });
                    return;
                }
                const baseUser = await loginUser(email, password, {
                    api_key:
                        String(api_key || '').trim() || String(two_step_code || '').trim() || undefined,
                });
                if (baseUser.role === Role.ADMIN || isLockedAdminEmail(normalizedEmail)) {
                    reply.status(403).send({ success: false, message: 'Admin access requires verified Firebase sign-in.' });
                    return;
                }
                const user = await enforceLockedEmailAdminRole(baseUser);
                if (isPasswordAuthBlockedForRole(user.role)) {
                    await writeAuditLog({
                        actor: {
                            id: user.id,
                            role: user.role,
                        },
                        action: 'auth.login_blocked_password_mode',
                        entityType: 'user',
                        entityId: user.id,
                        ip,
                        userAgent: request.headers['user-agent'],
                        metadata: {
                            email: user.email,
                            role: user.role,
                            firebase_auth_only: PASSWORD_AUTH_DISABLED,
                        },
                    });
                    reply.status(403).send({
                        success: false,
                        message: 'Password login is disabled. Use Firebase login.',
                    });
                    return;
                }
                const token = await signAccessToken({
                    id: user.id,
                    email: user.email,
                    role: user.role,
                    token_version: user.token_version ?? 0,
                });

                await clearLoginAttempts(ip, normalizedEmail);

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'auth.login_success',
                    entityType: 'user',
                    entityId: user.id,
                    ip,
                    userAgent: request.headers['user-agent'],
                });

                reply.setCookie('zynclick_token', token, { path: '/', httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: 86400 }).send(apiResponse({ user, token }, 'Login successful'));
            } catch (err) {
                const { email } = request.body as z.infer<typeof loginSchema>;
                const normalizedEmail = normalizeEmail(email);
                const ip = getClientIP(request);
                await incrementLoginAttempt(ip, normalizedEmail);
                await writeAuditLog({
                    action: 'auth.login_failed',
                    entityType: 'user',
                    ip,
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        email: normalizedEmail,
                    },
                });
                const message = sanitizeAuthErrorMessage(err, 'Login failed');
                reply.status(401).send({ success: false, message });
            }
        }
    );

    fastify.post('/api/auth/recovery-reset', async (_request, reply) => {
        reply.status(410).send({
            success: false,
            message:
                'Recovery API key flow has been retired. Use email/password login and Firebase reset link.',
        });
    });

    fastify.post(
        '/api/auth/login-api-key/reset',
        { preHandler: [validateBody(loginApiKeyResetSchema)] },
        async (request, reply) => {
            try {
                const { email, password } = request.body as z.infer<typeof loginApiKeyResetSchema>;
                const result = await resetLoginApiKeyWithPassword(email, password);

                await writeAuditLog({
                    actor: {
                        id: result.user.id,
                        role: result.user.role,
                    },
                    action: 'auth.login_api_key_reset',
                    entityType: 'user',
                    entityId: result.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        login_api_key_last4: result.login_api_key_last4,
                    },
                });

                reply.send(
                    apiResponse(
                        {
                            login_api_key: result.login_api_key,
                            login_api_key_last4: result.login_api_key_last4,
                            login_api_key_created_at: result.login_api_key_created_at,
                        },
                        'Login API key rotated. Save it before leaving this screen.'
                    )
                );
            } catch (err) {
                const message = sanitizeAuthErrorMessage(err, 'Login API key reset failed');
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/firebase-login',
        { preHandler: [validateBody(firebaseLoginSchema)] },
        async (request, reply) => {
            const ip = getClientIP(request);
            let attemptKeyHint = 'firebase';

            try {
                const attemptState = await getLoginAttemptState(ip, attemptKeyHint);
                if (attemptState.count >= safePositiveInteger(LOGIN_ATTEMPT_MAX, 8)) {
                    await writeAuditLog({
                        action: 'auth.firebase_login_blocked',
                        entityType: 'user',
                        ip,
                        userAgent: request.headers['user-agent'],
                        metadata: { attempts: attemptState.count },
                    });
                    sendLoginThrottleResponse(
                        reply,
                        'Too many Firebase login attempts. Please try again later.',
                        attemptState
                    );
                    return;
                }

                const { id_token, role, api_key, allow_account_creation } = request.body as z.infer<
                    typeof firebaseLoginSchema
                >;
                const decoded = await verifyFirebaseIdToken(id_token);
                if (!isValidSessionAuthTime(decoded.auth_time)) {
                    reply.status(401).send({ success: false, message: 'Please sign in again to continue.' });
                    return;
                }
                const email = normalizeEmail(String(decoded.email || ''));
                if (!email) {
                    reply.status(400).send({
                        success: false,
                        message: 'Firebase account email is required for login.',
                    });
                    return;
                }

                attemptKeyHint = `firebase:${email}`;
                const scopedAttemptState = await getLoginAttemptState(ip, attemptKeyHint);
                if (scopedAttemptState.count >= safePositiveInteger(LOGIN_ATTEMPT_MAX, 8)) {
                    await writeAuditLog({
                        action: 'auth.firebase_login_blocked',
                        entityType: 'user',
                        ip,
                        userAgent: request.headers['user-agent'],
                        metadata: { email, attempts: scopedAttemptState.count },
                    });
                    sendLoginThrottleResponse(
                        reply,
                        'Too many Firebase login attempts. Please try again later.',
                        scopedAttemptState
                    );
                    return;
                }

                // Never link or elevate an unverified identity to an administrative account.
                const existingPrivilege = !decoded.email_verified
                    ? await prisma.user.findUnique({ where: { email }, select: { role: true } })
                    : null;
                const requiresVerifiedEmail = FIREBASE_REQUIRE_EMAIL_VERIFIED ||
                    isPlatformOwnerEmail(email) || isLockedAdminEmail(email) || existingPrivilege?.role === Role.ADMIN;
                if (requiresVerifiedEmail && !decoded.email_verified) {
                    reply.status(403).send({
                        success: false,
                        message: 'Email verification is required in Firebase before login.',
                    });
                    return;
                }

                const preferredName = String(decoded.name || '').trim() || email.split('@')[0];
                const mappedRole = role === 'ADVERTISER' ? Role.ADVERTISER : Role.PUBLISHER;
                if (!isPlatformOwnerEmail(email) && isLockedAdminEmail(email)) {
                    const lockedUser = await prisma.user.findUnique({
                        where: { email },
                        select: {
                            id: true,
                            email: true,
                            name: true,
                            role: true,
                            token_version: true,
                        },
                    });

                    if (!lockedUser) {
                        reply.status(403).send({
                            success: false,
                            message: 'This email must use secure login.',
                        });
                        return;
                    }

                    if (lockedUser.role !== Role.ADMIN) {
                        await enforceLockedEmailAdminRole(lockedUser);
                    }
                }
                const result = await loginOrCreateFirebaseUser(
                    email,
                    preferredName,
                    mappedRole,
                    decoded.uid,
                    {
                        allowCreate: allow_account_creation,
                    }
                );
                await assertLoginApiKeyForUserId(result.user.id, String(api_key || '').trim() || undefined);
                const user = isPlatformOwnerEmail(email)
                    ? await promoteVerifiedPlatformOwner(result.user, decoded)
                    : await enforceLockedEmailAdminRole(result.user);

                const token = await signAccessToken({
                    id: user.id,
                    email: user.email,
                    role: user.role,
                    auth_time: decoded.auth_time,
                    token_version: user.token_version ?? 0,
                });

                await clearLoginAttemptsForHints(ip, [attemptKeyHint, email, 'firebase']);

                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: result.is_new_user
                        ? 'auth.firebase_login_created_user'
                        : 'auth.firebase_login_success',
                    entityType: 'user',
                    entityId: user.id,
                    ip,
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        email: user.email,
                        firebase_uid: decoded.uid,
                        is_new_user: result.is_new_user,
                    },
                });

                reply.setCookie('zynclick_token', token, { path: '/', httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: 86400 }).send(
                    apiResponse(
                        {
                            user,
                            token,
                            firebase_uid: decoded.uid,
                            is_new_user: result.is_new_user,
                        },
                        result.is_new_user
                            ? 'Firebase login successful. New workspace created.'
                            : 'Firebase login successful'
                    )
                );
            } catch (err) {
                const rawMessage = err instanceof Error ? err.message : 'Firebase login failed';
                const normalized = rawMessage.toLowerCase();
                const isIdentityConflict =
                    normalized.includes('linked with a different firebase account') ||
                    normalized.includes('identity mismatch');
                const isConfigurationError =
                    normalized.includes('configured') ||
                    normalized.includes('credential') ||
                    normalized.includes('project');

                const statusCode = isIdentityConflict ? 409 : isConfigurationError ? 503 : 401;

                const message =
                    statusCode === 503
                        ? 'Firebase login is not configured on server. Fill Firebase backend env keys.'
                        : sanitizeAuthErrorMessage(err, 'Firebase login failed');

                await incrementLoginAttempt(ip, attemptKeyHint);

                reply.status(statusCode).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/login-api-key/reset-firebase',
        { preHandler: [validateBody(loginApiKeyFirebaseResetSchema)] },
        async (request, reply) => {
            try {
                const { id_token } = request.body as z.infer<typeof loginApiKeyFirebaseResetSchema>;
                const decoded = await verifyFirebaseIdToken(id_token);
                if (!isValidSessionAuthTime(decoded.auth_time)) {
                    reply.status(401).send({ success: false, message: 'Please sign in again to continue.' });
                    return;
                }
                const email = normalizeEmail(String(decoded.email || ''));
                if (!email) {
                    reply.status(400).send({
                        success: false,
                        message: 'Firebase account email is required for login API key reset.',
                    });
                    return;
                }

                if (isPlatformOwnerEmail(email)) {
                    const linkedOwner = decoded.email_verified && await prisma.user.findFirst({
                        where: { email, firebase_uid: decoded.uid, is_active: true },
                        select: { id: true }
                    });
                    if (!linkedOwner) {
                        reply.status(403).send({ success: false, message: 'Verified owner identity required.' });
                        return;
                    }
                }
                const result = await resetLoginApiKeyWithVerifiedEmail(email);
                await writeAuditLog({
                    actor: {
                        id: result.user.id,
                        role: result.user.role,
                    },
                    action: 'auth.login_api_key_reset_firebase',
                    entityType: 'user',
                    entityId: result.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        login_api_key_last4: result.login_api_key_last4,
                        firebase_uid: decoded.uid,
                    },
                });

                reply.send(
                    apiResponse(
                        {
                            login_api_key: result.login_api_key,
                            login_api_key_last4: result.login_api_key_last4,
                            login_api_key_created_at: result.login_api_key_created_at,
                        },
                        'Login API key rotated. Save it before leaving this screen.'
                    )
                );
            } catch (err) {
                const message = sanitizeAuthErrorMessage(
                    err,
                    'Firebase login API key reset failed'
                );
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post('/api/auth/recovery-login', async (_request, reply) => {
        reply.status(410).send({
            success: false,
            message:
                'Recovery API key flow has been retired. Use email/password login and Firebase reset link.',
        });
    });

    fastify.get('/api/auth/data-export/:section', {
        preHandler: [authenticate, validateParams(z.object({ section: z.enum(ACCOUNT_EXPORT_SECTIONS) })),
            validateQuery(z.object({ limit: z.coerce.number().int().min(1).max(100).default(100),
                after: z.string().min(1).max(128).optional() }).strict())],
    }, async (request, reply) => {
        const { section } = request.params as { section: typeof ACCOUNT_EXPORT_SECTIONS[number] };
        const { limit, after } = request.query as { limit: number; after?: string };
        const result = await exportAccountSection(request.user.id, section, limit, after);
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
    });

    fastify.get('/api/auth/me', { preHandler: [authenticate] }, async (request, reply) => {
        try {
            const profile = await getUserProfile(request.user.id);
            reply.send(apiResponse(profile));
        } catch (err) {
            const message = err instanceof Error ? err.message : 'User not found';
            reply.status(404).send({ success: false, message });
        }
    });

    fastify.get(
        '/api/auth/account-deletion-request',
        { preHandler: [authenticate] },
        async (request, reply) => {
            try {
                const current = await getCurrentAccountDeletionRequest(request.user.id);
                reply.send(apiResponse(current));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load account deletion request';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/account-deletion-request',
        { preHandler: [authenticate, validateBody(accountDeletionRequestSchema)] },
        async (request, reply) => {
            try {
                const { account_identifier, password } = request.body as z.infer<
                    typeof accountDeletionRequestSchema
                >;
                const created = await createAccountDeletionRequest({
                    userId: request.user.id,
                    accountIdentifier: account_identifier,
                    password,
                });
                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'auth.account_deletion_requested',
                    entityType: 'user',
                    entityId: request.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        request_id: created?.id || null,
                        refund_amount: created?.refund_amount || 0,
                        status: created?.status || 'PENDING',
                    },
                });
                reply.status(201).send(
                    apiResponse(
                        created,
                        'Account deletion request submitted for admin approval'
                    )
                );
            } catch (err) {
                const message =
                    err instanceof Error
                        ? err.message
                        : 'Failed to submit account deletion request';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/account-deletion-request/cancel',
        { preHandler: [authenticate] },
        async (request, reply) => {
            try {
                const cancelled = await cancelAccountDeletionRequest(request.user.id);
                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'auth.account_deletion_cancelled',
                    entityType: 'user',
                    entityId: request.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        request_id: cancelled.id,
                        status: cancelled.status,
                    },
                });
                reply.send(apiResponse(cancelled, 'Account deletion request cancelled'));
            } catch (err) {
                const message =
                    err instanceof Error
                        ? err.message
                        : 'Failed to cancel account deletion request';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post('/api/auth/refresh', { preHandler: [authenticate] }, async (request, reply) => {
        try {
            const profile = await getUserProfile(request.user.id);
            const token = await signAccessToken({
                id: profile.id,
                email: profile.email,
                role: profile.role,
                auth_time: request.user.auth_time,
                token_version:
                    typeof request.user.token_version === 'number'
                        ? request.user.token_version
                        : 0,
            });

            await writeAuditLog({
                actor: {
                    id: request.user.id,
                    role: request.user.role,
                },
                action: 'auth.session_refreshed',
                entityType: 'user',
                entityId: request.user.id,
                ip: getClientIP(request),
                userAgent: request.headers['user-agent'],
            });

            reply.setCookie('zynclick_token', token, { path: '/', httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: 86400 }).send(
                apiResponse(
                    {
                        token,
                        user: {
                            id: profile.id,
                            email: profile.email,
                            name: profile.name,
                            role: profile.role,
                        },
                    },
                    'Session refreshed'
                )
            );
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Session refresh failed';
            reply.status(401).send({ success: false, message });
        }
    });

    fastify.patch(
        '/api/auth/me',
        { preHandler: [authenticate, validateBody(updateProfileSchema)] },
        async (request, reply) => {
            try {
                const { name } = request.body as z.infer<typeof updateProfileSchema>;
                const updated = await updateUserProfile(request.user.id, { name });
                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'auth.profile_updated',
                    entityType: 'user',
                    entityId: request.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: { name: updated.name },
                });
                reply.send(apiResponse(updated, 'Profile updated'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Profile update failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/change-password',
        { preHandler: [authenticate, validateBody(changePasswordSchema)] },
        async (request, reply) => {
            if (isPasswordAuthBlockedForRole(request.user.role)) {
                reply.status(403).send({
                    success: false,
                    message:
                        'Password change is disabled. Use Firebase reset link from login or settings page.',
                });
                return;
            }

            try {
                const { current_password, new_password } = request.body as z.infer<
                    typeof changePasswordSchema
                >;
                const result = await changeUserPassword(
                    request.user.id,
                    current_password,
                    new_password
                );
                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'auth.password_changed',
                    entityType: 'user',
                    entityId: request.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        token_version: result.token_version,
                    },
                });
                reply.send(
                    apiResponse(
                        { updated: true, sessions_invalidated: true },
                        'Password updated. Please login again.'
                    )
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Password update failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/auth/recovery-key/rotate',
        { preHandler: [authenticate] },
        async (_request, reply) => {
            reply.status(410).send({
                success: false,
                message:
                    'Recovery API key flow has been retired. Use email/password login and Firebase reset link.',
            });
        }
    );

    fastify.post(
        '/api/auth/login-api-key/rotate',
        { preHandler: [authenticate] },
        async (request, reply) => {
            try {
                const result = await rotateLoginApiKey(request.user.id);
                const token = await signAccessToken({
                    id: request.user.id,
                    email: request.user.email,
                    role: request.user.role,
                    auth_time: request.user.auth_time,
                    token_version: result.token_version ?? 0,
                });

                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'auth.login_api_key_rotated',
                    entityType: 'user',
                    entityId: request.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        login_api_key_last4: result.login_api_key_last4,
                    },
                });

                reply.send(
                    apiResponse(
                        {
                            api_key_2fa_enabled: result.api_key_2fa_enabled,
                            api_key_2fa_updated_at: result.api_key_2fa_updated_at,
                            login_api_key: result.login_api_key,
                            login_api_key_last4: result.login_api_key_last4,
                            login_api_key_created_at: result.login_api_key_created_at,
                            token,
                        },
                        'Login API key rotated. Save it before leaving this screen.'
                    )
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Login API key rotation failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post('/api/auth/logout-all', { preHandler: [authenticate] }, async (request, reply) => {
        try {
            const result = await invalidateUserSessions(request.user.id);
            await writeAuditLog({
                actor: {
                    id: request.user.id,
                    role: request.user.role,
                },
                action: 'auth.logout_all',
                entityType: 'user',
                entityId: request.user.id,
                ip: getClientIP(request),
                userAgent: request.headers['user-agent'],
                metadata: {
                    token_version: result.token_version,
                },
            });
            reply.send(apiResponse({ success: true }, 'All sessions logged out'));
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Logout-all failed';
            reply.status(400).send({ success: false, message });
        }
    });

    fastify.patch(
        '/api/auth/compliance',
        { preHandler: [authenticate, validateBody(compliancePreferenceSchema)] },
        async (request, reply) => {
            try {
                const payload = request.body as z.infer<typeof compliancePreferenceSchema>;
                const updated = await updateCompliancePreferences(request.user.id, payload);
                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'auth.compliance_preferences_updated',
                    entityType: 'user',
                    entityId: request.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        cookie_personalization_opt_in: updated.cookie_personalization_opt_in,
                        gdpr_consent: updated.gdpr_consent,
                        ccpa_do_not_sell: updated.ccpa_do_not_sell,
                    },
                });
                reply.send(apiResponse(updated, 'Compliance preferences updated'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Compliance preferences update failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/auth/security',
        { preHandler: [authenticate, validateBody(securityPreferenceSchema)] },
        async (request, reply) => {
            try {
                const { api_key_2fa_enabled } = request.body as z.infer<typeof securityPreferenceSchema>;
                const updated = await setApiKeyTwoStep(request.user.id, api_key_2fa_enabled);
                const token = await signAccessToken({
                    id: request.user.id,
                    email: request.user.email,
                    role: request.user.role,
                    auth_time: request.user.auth_time,
                    token_version: updated.token_version ?? 0,
                });

                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'auth.security_two_step_updated',
                    entityType: 'user',
                    entityId: request.user.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        api_key_2fa_enabled: updated.api_key_2fa_enabled,
                    },
                });

                reply.send(
                    apiResponse(
                        {
                            api_key_2fa_enabled: updated.api_key_2fa_enabled,
                            api_key_2fa_updated_at: updated.api_key_2fa_updated_at,
                            login_api_key: updated.login_api_key || null,
                            login_api_key_last4: updated.login_api_key_last4 || null,
                            login_api_key_created_at: updated.login_api_key_created_at || null,
                            token,
                        },
                        updated.api_key_2fa_enabled
                            ? 'Two-step security enabled. Save the new login API key before closing this page.'
                            : 'Two-step security disabled.'
                    )
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Security update failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post('/api/auth/notifications/clear', { preHandler: [authenticate] }, async (request, reply) => {
        try {
            const userId = request.user.id;
            const now = new Date();
            const [orFilters, clearedAt] = await Promise.all([
                buildNotificationOrFilters(userId, request.user.role),
                getNotificationClearedAt(userId),
            ]);

            const where = buildNotificationWhereInput(orFilters, clearedAt);
            where.created_at = clearedAt ? { gt: clearedAt, lte: now } : { lte: now };

            const clearedCount = await prisma.auditLog.count({ where });
            await setNotificationClearedAt(userId, now);

            reply.send(
                apiResponse(
                    {
                        cleared_count: clearedCount,
                        cleared_at: now.toISOString(),
                    },
                    'Notifications cleared'
                )
            );
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to clear notifications';
            reply.status(500).send({ success: false, message });
        }
    });

    fastify.get(
        '/api/auth/notifications',
        { preHandler: [authenticate, validateQuery(notificationQuerySchema)] },
        async (request, reply) => {
            try {
                const { limit } = request.query as z.infer<typeof notificationQuerySchema>;
                const userId = request.user.id;
                const [orFilters, clearedAt] = await Promise.all([
                    buildNotificationOrFilters(userId, request.user.role),
                    getNotificationClearedAt(userId),
                ]);

                const logs = await prisma.auditLog.findMany({
                    where: buildNotificationWhereInput(orFilters, clearedAt),
                    orderBy: { created_at: 'desc' },
                    take: limit,
                    select: {
                        id: true,
                        action: true,
                        entity_type: true,
                        entity_id: true,
                        metadata: true,
                        created_at: true,
                    },
                });

                const items = logs.map((log) => ({
                    id: log.id,
                    action: log.action,
                    title: actionToNotificationTitle(log.action),
                    message: metadataToNotificationMessage(log.metadata, log.action),
                    severity: actionToSeverity(log.action),
                    entity_type: log.entity_type,
                    entity_id: log.entity_id,
                    created_at: log.created_at,
                }));

                reply.send(
                    apiResponse({
                        items,
                        fetched_at: new Date().toISOString(),
                        cleared_at: clearedAt ? clearedAt.toISOString() : null,
                    })
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load notifications';
                reply.status(500).send({ success: false, message });
            }
        }
    );
}
