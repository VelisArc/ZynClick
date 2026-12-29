import crypto from 'crypto';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';

const SALT_ROUNDS = 12;
const NODE_ENV = process.env.NODE_ENV || 'development';

function getRecoveryKeySecret(): string {
    const configured =
        process.env.RECOVERY_API_KEY_SECRET || process.env.RECOVERY_API_KEY_SECRET || process.env.JWT_SECRET;
    if (configured && configured.trim()) {
        return configured.trim();
    }

    if (NODE_ENV === 'production') {
        throw new Error(
            'RECOVERY_API_KEY_SECRET (or JWT_SECRET) is required in production for recovery key hashing'
        );
    }

    // Keep development recovery keys valid across process restarts.
    return 'zynclick-development-recovery-key-secret';
}

const RECOVERY_KEY_SECRET = getRecoveryKeySecret();

function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}

function normalizeName(name: string | undefined, fallbackEmail: string): string {
    const trimmed = String(name || '').trim();
    if (trimmed) {
        return trimmed.slice(0, 80);
    }

    const localPart = normalizeEmail(fallbackEmail).split('@')[0] || 'Publisher';
    return localPart.slice(0, 80);
}

function normalizeFirebaseRole(role: Role): Role {
    return role === Role.ADVERTISER ? Role.ADVERTISER : Role.PUBLISHER;
}

function toSessionUser(user: {
    id: string;
    email: string;
    name: string | null;
    role: Role;
    token_version: number;
}) {
    return {
        id: user.id,
        email: user.email,
        name: normalizeName(user.name || undefined, user.email),
        role: user.role,
        token_version: user.token_version,
    };
}

function generateRecoveryApiKey() {
    return `vrk_${crypto.randomBytes(24).toString('base64url')}`;
}

function hashRecoveryApiKey(key: string) {
    return crypto.createHmac('sha256', RECOVERY_KEY_SECRET).update(key.trim()).digest('hex');
}

function getLast4(value: string) {
    const cleaned = value.trim();
    return cleaned.slice(-4);
}

function assertLoginApiKeyState(
    user: {
        api_key_2fa_enabled: boolean;
        recovery_key_hash: string | null;
    },
    apiKey?: string
) {
    if (!user.api_key_2fa_enabled) {
        return;
    }

    const providedKey = String(apiKey || '').trim();
    if (!providedKey) {
        throw new Error('Login API key required for this account');
    }

    const recoveryKeyHash = hashRecoveryApiKey(providedKey);
    if (!user.recovery_key_hash || user.recovery_key_hash !== recoveryKeyHash) {
        throw new Error('Invalid login API key');
    }
}

export async function registerUser(
    email: string,
    password: string,
    name: string,
    role: Role,
    options?: {
        policy_version?: string;
        cookie_personalization_opt_in?: boolean;
        gdpr_consent?: boolean;
        ccpa_do_not_sell?: boolean;
    }
) {
    const normalizedEmail = normalizeEmail(email);

    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
        throw new Error('User with this email already exists');
    }

    const password_hash = await bcrypt.hash(password, SALT_ROUNDS);
    const recoveryApiKey = generateRecoveryApiKey();
    const recoveryKeyHash = hashRecoveryApiKey(recoveryApiKey);

    const user = await prisma.$transaction(async (tx) => {
        const createdUser = await tx.user.create({
            data: {
                email: normalizedEmail,
                password_hash,
                recovery_key_hash: recoveryKeyHash,
                recovery_key_last4: getLast4(recoveryApiKey),
                recovery_key_created_at: new Date(),
                name: name.trim(),
                role,
                terms_accepted: true,
                privacy_accepted: true,
                cookie_policy_accepted: true,
                policy_version: options?.policy_version || '2026.02-global',
                policies_accepted_at: new Date(),
                cookie_personalization_opt_in: options?.cookie_personalization_opt_in ?? false,
                gdpr_consent: options?.gdpr_consent ?? false,
                ccpa_do_not_sell: options?.ccpa_do_not_sell ?? false,
                ad_credit_balance: 0,
            },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                token_version: true,
                terms_accepted: true,
                privacy_accepted: true,
                cookie_policy_accepted: true,
                policy_version: true,
                policies_accepted_at: true,
                cookie_personalization_opt_in: true,
                gdpr_consent: true,
                ccpa_do_not_sell: true,
                created_at: true,
            },
        });

        return createdUser;
    });

    return {
        user,
        recovery_api_key: recoveryApiKey,
    };
}

export async function bootstrapFirstAdmin(
    email: string,
    password: string,
    name?: string
): Promise<{
    user: ReturnType<typeof toSessionUser>;
    recovery_api_key: string;
}> {
    const normalizedEmail = normalizeEmail(email);
    const normalizedName = normalizeName(name, normalizedEmail);
    if (Buffer.byteLength(password, 'utf8') > 72) {
        throw new Error('Admin password exceeds the supported length');
    }
    const password_hash = await bcrypt.hash(password, SALT_ROUNDS);
    const recoveryApiKey = generateRecoveryApiKey();
    const recoveryKeyHash = hashRecoveryApiKey(recoveryApiKey);

    // The bootstrap endpoint can only create the first administrator. Existing
    // accounts must never be promoted or have their credentials overwritten here.
    const user = await prisma.$transaction(async (tx) => {
        const admins = await tx.user.count({ where: { role: Role.ADMIN } });
        if (admins > 0) {
            throw new Error('Admin bootstrap is already complete');
        }
        const existing = await tx.user.findUnique({ where: { email: normalizedEmail }, select: { id: true } });
        if (existing) {
            throw new Error('Admin bootstrap requires an unused email address');
        }
        return tx.user.create({
            data: {
                email: normalizedEmail,
                name: normalizedName,
                role: Role.ADMIN,
                is_active: true,
                password_hash,
                recovery_key_hash: recoveryKeyHash,
                recovery_key_last4: getLast4(recoveryApiKey),
                recovery_key_created_at: new Date(),
                terms_accepted: true,
                privacy_accepted: true,
                cookie_policy_accepted: true,
                policy_version: '2026.02-global',
                policies_accepted_at: new Date(),
            },
            select: { id: true, email: true, name: true, role: true, token_version: true },
        });
    }, { isolationLevel: 'Serializable' });

    return { user: toSessionUser(user), recovery_api_key: recoveryApiKey };
}

export async function loginUser(
    email: string,
    password: string,
    options?: {
        api_key?: string;
    }
) {
    const normalizedEmail = normalizeEmail(email);

    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!user) {
        throw new Error('Invalid email or password');
    }

    if (!user.is_active) {
        throw new Error('Account is deactivated');
    }

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
        throw new Error('Invalid email or password');
    }

    assertLoginApiKeyState(user, options?.api_key);

    return {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        token_version: user.token_version,
    };
}

export async function loginWithRecoveryApiKey(recoveryApiKey: string) {
    const normalizedKey = recoveryApiKey.trim();
    if (normalizedKey.length < 20) {
        throw new Error('Invalid recovery API key');
    }

    const recoveryKeyHash = hashRecoveryApiKey(normalizedKey);
    const user = await prisma.user.findUnique({
        where: {
            recovery_key_hash: recoveryKeyHash,
        },
    });

    if (!user) {
        throw new Error('Invalid recovery API key');
    }

    if (!user.is_active) {
        throw new Error('Account is deactivated');
    }

    return {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        token_version: user.token_version,
        recovery_key_last4: user.recovery_key_last4,
    };
}

export async function loginOrCreateFirebaseUser(
    email: string,
    name: string | undefined,
    role: Role,
    firebaseUid: string,
    options?: {
        allowCreate?: boolean;
    }
) {
    const normalizedEmail = normalizeEmail(email);
    const safeRole = normalizeFirebaseRole(role);
    const normalizedUid = String(firebaseUid || '').trim();
    const allowCreate = options?.allowCreate === true;

    if (!normalizedUid) {
        throw new Error('Firebase UID is required');
    }

    const existingByUid = await prisma.user.findUnique({
        where: { firebase_uid: normalizedUid },
    });
    if (existingByUid) {
        if (!existingByUid.is_active) {
            throw new Error('Account is deactivated');
        }

        if (existingByUid.email !== normalizedEmail) {
            throw new Error('Firebase identity mismatch. Contact support.');
        }

        return {
            user: toSessionUser(existingByUid),
            is_new_user: false,
            recovery_api_key: undefined as string | undefined,
        };
    }

    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
        if (!existing.is_active) {
            throw new Error('Account is deactivated');
        }

        if (existing.firebase_uid && existing.firebase_uid !== normalizedUid) {
            throw new Error('Email is already linked with a different Firebase account.');
        }

        const linked =
            existing.firebase_uid === normalizedUid
                ? existing
                : await prisma.user.update({
                      where: { id: existing.id },
                      data: {
                          firebase_uid: normalizedUid,
                          name: existing.name || normalizeName(name, normalizedEmail),
                      },
                  });

        return {
            user: toSessionUser(linked),
            is_new_user: false,
            recovery_api_key: undefined as string | undefined,
        };
    }

    if (!allowCreate) {
        throw new Error('No account found for this email. Use Sign Up to create your workspace first.');
    }

    const generatedPassword = `fb_${crypto.randomBytes(36).toString('base64url')}`;
    let created: Awaited<ReturnType<typeof registerUser>>;
    try {
        created = await registerUser(
            normalizedEmail,
            generatedPassword,
            normalizeName(name, normalizedEmail),
            safeRole
        );
    } catch (err) {
        const normalizedError =
            err instanceof Error ? String(err.message || '').trim().toLowerCase() : '';
        const isDuplicateEmail =
            normalizedError.includes('already exists') ||
            normalizedError.includes('unique constraint');

        if (!isDuplicateEmail) {
            throw err;
        }

        const existingAfterRace = await prisma.user.findUnique({ where: { email: normalizedEmail } });
        if (!existingAfterRace) {
            throw err;
        }

        if (!existingAfterRace.is_active) {
            throw new Error('Account is deactivated', { cause: err });
        }

        if (existingAfterRace.firebase_uid && existingAfterRace.firebase_uid !== normalizedUid) {
            throw new Error('Email is already linked with a different Firebase account.', {
                cause: err,
            });
        }

        const linkedAfterRace =
            existingAfterRace.firebase_uid === normalizedUid
                ? existingAfterRace
                : await prisma.user.update({
                      where: { id: existingAfterRace.id },
                      data: { firebase_uid: normalizedUid },
                  });

        return {
            user: toSessionUser(linkedAfterRace),
            is_new_user: false,
            recovery_api_key: undefined as string | undefined,
        };
    }

    const linkedCreated = await prisma.user.update({
        where: { id: created.user.id },
        data: { firebase_uid: normalizedUid },
    });

    return {
        user: toSessionUser(linkedCreated),
        is_new_user: true,
        recovery_api_key: created.recovery_api_key,
    };
}

export async function rotateRecoveryApiKey(userId: string) {
    const recoveryApiKey = generateRecoveryApiKey();
    const recoveryKeyHash = hashRecoveryApiKey(recoveryApiKey);

    const updated = await prisma.user.update({
        where: { id: userId },
        data: {
            recovery_key_hash: recoveryKeyHash,
            recovery_key_last4: getLast4(recoveryApiKey),
            recovery_key_created_at: new Date(),
            token_version: { increment: 1 },
        },
        select: {
            id: true,
            recovery_key_last4: true,
            token_version: true,
        },
    });

    return {
        ...updated,
        recovery_api_key: recoveryApiKey,
    };
}

export async function setApiKeyTwoStep(userId: string, enabled: boolean) {
    const loginApiKey = enabled ? generateRecoveryApiKey() : null;
    const loginApiKeyHash = loginApiKey ? hashRecoveryApiKey(loginApiKey) : null;
    const updated = await prisma.user.update({
        where: { id: userId },
        data: {
            api_key_2fa_enabled: enabled,
            api_key_2fa_updated_at: new Date(),
            recovery_key_hash: loginApiKeyHash || undefined,
            recovery_key_last4: loginApiKey ? getLast4(loginApiKey) : undefined,
            recovery_key_created_at: loginApiKey ? new Date() : undefined,
            token_version: { increment: 1 },
        },
        select: {
            id: true,
            email: true,
            role: true,
            api_key_2fa_enabled: true,
            api_key_2fa_updated_at: true,
            recovery_key_last4: true,
            recovery_key_created_at: true,
            token_version: true,
        },
    });

    return {
        ...updated,
        login_api_key: loginApiKey,
        login_api_key_last4: updated.recovery_key_last4,
        login_api_key_created_at: updated.recovery_key_created_at,
    };
}

export async function rotateLoginApiKey(userId: string) {
    const loginApiKey = generateRecoveryApiKey();
    const loginApiKeyHash = hashRecoveryApiKey(loginApiKey);

    const updated = await prisma.user.update({
        where: { id: userId },
        data: {
            recovery_key_hash: loginApiKeyHash,
            recovery_key_last4: getLast4(loginApiKey),
            recovery_key_created_at: new Date(),
            api_key_2fa_enabled: true,
            api_key_2fa_updated_at: new Date(),
            token_version: { increment: 1 },
        },
        select: {
            id: true,
            email: true,
            role: true,
            api_key_2fa_enabled: true,
            api_key_2fa_updated_at: true,
            recovery_key_last4: true,
            recovery_key_created_at: true,
            token_version: true,
        },
    });

    return {
        ...updated,
        login_api_key: loginApiKey,
        login_api_key_last4: updated.recovery_key_last4,
        login_api_key_created_at: updated.recovery_key_created_at,
    };
}

export async function assertLoginApiKeyForUserId(userId: string, apiKey?: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            api_key_2fa_enabled: true,
            recovery_key_hash: true,
        },
    });

    if (!user) {
        throw new Error('User not found');
    }

    assertLoginApiKeyState(user, apiKey);
    return true;
}

export async function resetLoginApiKeyWithPassword(email: string, password: string) {
    const normalizedEmail = normalizeEmail(email);
    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            is_active: true,
            password_hash: true,
            api_key_2fa_enabled: true,
            token_version: true,
        },
    });

    if (!user) {
        throw new Error('Invalid email or password');
    }

    if (!user.is_active) {
        throw new Error('Account is deactivated');
    }

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
        throw new Error('Invalid email or password');
    }

    if (!user.api_key_2fa_enabled) {
        throw new Error('Two-step security is not enabled for this account');
    }

    const rotated = await rotateLoginApiKey(user.id);
    return {
        ...rotated,
        user: toSessionUser(user),
    };
}

export async function resetLoginApiKeyWithVerifiedEmail(email: string) {
    const normalizedEmail = normalizeEmail(email);
    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            is_active: true,
            api_key_2fa_enabled: true,
            token_version: true,
        },
    });

    if (!user) {
        throw new Error('User not found');
    }

    if (!user.is_active) {
        throw new Error('Account is deactivated');
    }

    if (!user.api_key_2fa_enabled) {
        throw new Error('Two-step security is not enabled for this account');
    }

    const rotated = await rotateLoginApiKey(user.id);
    return {
        ...rotated,
        user: toSessionUser(user),
    };
}

export async function resetPasswordWithRecoveryApiKey(
    email: string,
    recoveryApiKey: string,
    newPassword: string
) {
    const normalizedEmail = normalizeEmail(email);
    const normalizedKey = String(recoveryApiKey || '').trim();
    if (normalizedKey.length < 20) {
        throw new Error('Invalid recovery API key');
    }

    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            is_active: true,
            recovery_key_hash: true,
        },
    });

    if (!user || !user.recovery_key_hash) {
        throw new Error('Invalid recovery API key');
    }

    if (!user.is_active) {
        throw new Error('Account is deactivated');
    }

    const incomingHash = hashRecoveryApiKey(normalizedKey);
    if (incomingHash !== user.recovery_key_hash) {
        throw new Error('Invalid recovery API key');
    }

    const password_hash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    const newRecoveryApiKey = generateRecoveryApiKey();
    const newRecoveryHash = hashRecoveryApiKey(newRecoveryApiKey);

    const updated = await prisma.user.update({
        where: { id: user.id },
        data: {
            password_hash,
            recovery_key_hash: newRecoveryHash,
            recovery_key_last4: getLast4(newRecoveryApiKey),
            recovery_key_created_at: new Date(),
            token_version: { increment: 1 },
        },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            token_version: true,
            recovery_key_last4: true,
        },
    });

    return {
        user: toSessionUser(updated),
        recovery_api_key: newRecoveryApiKey,
        recovery_key_last4: updated.recovery_key_last4,
        token_version: updated.token_version,
    };
}

export async function getUserProfile(userId: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            is_active: true,
            recovery_key_last4: true,
            recovery_key_created_at: true,
            api_key_2fa_enabled: true,
            api_key_2fa_updated_at: true,
            terms_accepted: true,
            privacy_accepted: true,
            cookie_policy_accepted: true,
            policy_version: true,
            policies_accepted_at: true,
            cookie_personalization_opt_in: true,
            gdpr_consent: true,
            ccpa_do_not_sell: true,
            created_at: true,
            account_deletion_requests: {
                orderBy: { created_at: 'desc' },
                take: 1,
                select: {
                    id: true,
                    status: true,
                    requested_identifier: true,
                    wallet_balance_snapshot: true,
                    ad_credit_balance_snapshot: true,
                    refund_amount: true,
                    refund_currency: true,
                    refund_provider: true,
                    refund_reference_id: true,
                    refund_status: true,
                    admin_note: true,
                    requested_at: true,
                    processing_started_at: true,
                    approved_at: true,
                    rejected_at: true,
                    cancelled_at: true,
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
            },
            publishers: {
                select: {
                    id: true,
                    website_url: true,
                    domain: true,
                    status: true,
                },
                orderBy: { created_at: 'desc' },
                take: 20,
            },
        },
    });

    if (!user) {
        throw new Error('User not found');
    }

    return {
        ...user,
        login_api_key_last4: user.recovery_key_last4,
        login_api_key_created_at: user.recovery_key_created_at,
    };
}

export async function updateUserProfile(userId: string, data: { name?: string }) {
    const payload: { name?: string } = {};

    if (typeof data.name === 'string') {
        payload.name = data.name.trim();
    }

    const updated = await prisma.user.update({
        where: { id: userId },
        data: payload,
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            is_active: true,
            wallet_balance: true,
            recovery_key_last4: true,
            recovery_key_created_at: true,
            api_key_2fa_enabled: true,
            api_key_2fa_updated_at: true,
            terms_accepted: true,
            privacy_accepted: true,
            cookie_policy_accepted: true,
            policy_version: true,
            policies_accepted_at: true,
            cookie_personalization_opt_in: true,
            gdpr_consent: true,
            ccpa_do_not_sell: true,
            created_at: true,
            updated_at: true,
        },
    });

    return updated;
}

export async function changeUserPassword(
    userId: string,
    currentPassword: string,
    newPassword: string
) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { password_hash: true },
    });

    if (!user) {
        throw new Error('User not found');
    }

    const isValid = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isValid) {
        throw new Error('Current password is incorrect');
    }

    const password_hash = await bcrypt.hash(newPassword, SALT_ROUNDS);

    const updated = await prisma.user.update({
        where: { id: userId },
        data: {
            password_hash,
            token_version: { increment: 1 },
        },
        select: {
            token_version: true,
        },
    });

    return { updated: true, token_version: updated.token_version };
}

export async function invalidateUserSessions(userId: string) {
    const updated = await prisma.user.update({
        where: { id: userId },
        data: {
            token_version: { increment: 1 },
        },
        select: {
            token_version: true,
        },
    });

    return { updated: true, token_version: updated.token_version };
}

export async function updateCompliancePreferences(
    userId: string,
    data: {
        cookie_personalization_opt_in?: boolean;
        gdpr_consent?: boolean;
        ccpa_do_not_sell?: boolean;
    }
) {
    const updated = await prisma.user.update({
        where: { id: userId },
        data: {
            cookie_personalization_opt_in:
                typeof data.cookie_personalization_opt_in === 'boolean'
                    ? data.cookie_personalization_opt_in
                    : undefined,
            gdpr_consent: typeof data.gdpr_consent === 'boolean' ? data.gdpr_consent : undefined,
            ccpa_do_not_sell:
                typeof data.ccpa_do_not_sell === 'boolean' ? data.ccpa_do_not_sell : undefined,
        },
        select: {
            id: true,
            email: true,
            cookie_personalization_opt_in: true,
            gdpr_consent: true,
            ccpa_do_not_sell: true,
            policy_version: true,
            updated_at: true,
        },
    });

    return updated;
}
