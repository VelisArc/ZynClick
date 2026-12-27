import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';

const SALT_ROUNDS = 12;
const PLACEHOLDER_VALUES = new Set([
    '',
    'value',
    'values',
    'changeme',
    'change-me',
    'replace',
    'replace-me',
    'replace_with_value',
    'replace-with-value',
    'replace_with_secret',
    'replace-with-secret',
    'your_value_here',
    'your-value-here',
    'null',
    'none',
    'undefined',
]);

function normalizeEnvValue(value: string | undefined): string {
    return String(value || '').trim();
}

function isPlaceholderValue(value: string): boolean {
    return PLACEHOLDER_VALUES.has(value.toLowerCase());
}

function readConfiguredEnv(name: string): string | null {
    const value = normalizeEnvValue(process.env[name]);
    if (!value || isPlaceholderValue(value)) {
        return null;
    }
    return value;
}

function normalizeEmail(value: string): string {
    return value.trim().toLowerCase();
}

export type AdminBootstrapResult =
    | {
          status: 'created_or_updated';
          user_id: string;
          email: string;
      }
    | {
          status: 'skipped';
          reason: string;
      };

export async function ensureAdminAccountFromEnv(): Promise<AdminBootstrapResult> {
    const adminEmail = readConfiguredEnv('ADMIN_EMAIL');
    const adminPassword = readConfiguredEnv('ADMIN_PASSWORD');
    const adminName = readConfiguredEnv('ADMIN_NAME') || 'ZynClick Admin';

    if (!adminEmail || !adminPassword) {
        return {
            status: 'skipped',
            reason: 'ADMIN_EMAIL or ADMIN_PASSWORD missing',
        };
    }

    if (!adminEmail.includes('@')) {
        throw new Error('ADMIN_EMAIL must be a valid email address');
    }

    if (adminPassword.length < 12) {
        throw new Error('ADMIN_PASSWORD must be at least 12 characters');
    }

    const passwordHash = await bcrypt.hash(adminPassword, SALT_ROUNDS);
    const user = await prisma.user.upsert({
        where: {
            email: normalizeEmail(adminEmail),
        },
        update: {
            name: adminName,
            role: Role.ADMIN,
            is_active: true,
            password_hash: passwordHash,
        },
        create: {
            email: normalizeEmail(adminEmail),
            name: adminName,
            role: Role.ADMIN,
            is_active: true,
            password_hash: passwordHash,
            terms_accepted: true,
            privacy_accepted: true,
            cookie_policy_accepted: true,
            policy_version: '2026.02-global',
            policies_accepted_at: new Date(),
        },
        select: {
            id: true,
            email: true,
        },
    });

    return {
        status: 'created_or_updated',
        user_id: user.id,
        email: user.email,
    };
}

