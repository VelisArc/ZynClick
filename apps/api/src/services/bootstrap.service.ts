import { Prisma, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';

const SALT_ROUNDS = 12;
const PLACEHOLDER_VALUES = new Set([
    '', 'value', 'values', 'changeme', 'change-me', 'replace', 'replace-me',
    'replace_with_value', 'replace-with-value', 'replace_with_secret',
    'replace-with-secret', 'your_value_here', 'your-value-here', 'null', 'none', 'undefined',
]);

function readConfiguredEnv(name: string): string | null {
    const value = String(process.env[name] || '').trim();
    return value && !PLACEHOLDER_VALUES.has(value.toLowerCase()) ? value : null;
}

export type AdminBootstrapResult =
    | { status: 'created' | 'existing'; user_id: string; email: string }
    | { status: 'skipped'; reason: string };

export async function ensureAdminAccountFromEnv(): Promise<AdminBootstrapResult> {
    const email = readConfiguredEnv('ADMIN_EMAIL')?.toLowerCase();
    const password = readConfiguredEnv('ADMIN_PASSWORD');
    const name = readConfiguredEnv('ADMIN_NAME') || 'ZynClick Admin';

    if (!email || !password) {
        return { status: 'skipped', reason: 'ADMIN_EMAIL or ADMIN_PASSWORD missing' };
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('ADMIN_EMAIL must be a valid email address');
    }
    if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
        throw new Error('ADMIN_PASSWORD must be at least 12 characters and at most 72 UTF-8 bytes');
    }

    const select = { id: true, email: true, role: true, is_active: true } as const;
    const existingResult = (user: { id: string; email: string; role: Role; is_active: boolean }): AdminBootstrapResult => {
        if (user.role !== Role.ADMIN || !user.is_active) {
            throw new Error('ADMIN_EMAIL belongs to an existing non-admin or inactive account; resolve it through account administration');
        }
        return { status: 'existing', user_id: user.id, email: user.email };
    };
    const existing = await prisma.user.findUnique({ where: { email }, select });
    if (existing) return existingResult(existing);

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    try {
        const user = await prisma.user.create({
            data: {
                email, name, role: Role.ADMIN, is_active: true, password_hash: passwordHash,
                terms_accepted: true, privacy_accepted: true, cookie_policy_accepted: true,
                policy_version: '2026.02-global', policies_accepted_at: new Date(),
            },
            select,
        });
        return { status: 'created', user_id: user.id, email: user.email };
    } catch (error) {
        // Another instance may have created the account during password hashing.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            const raced = await prisma.user.findUnique({ where: { email }, select });
            if (raced) return existingResult(raced);
        }
        throw error;
    }
}
