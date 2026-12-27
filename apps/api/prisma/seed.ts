import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import prisma from '../src/lib/prisma';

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

function readConfiguredEnv(name: string): string | null {
    const value = String(process.env[name] || '').trim();
    if (!value || PLACEHOLDER_VALUES.has(value.toLowerCase())) {
        return null;
    }
    return value;
}

async function upsertAdmin() {
    const isProduction = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
    const adminEmail = (readConfiguredEnv('ADMIN_EMAIL') || 'admin@zynclick.local').toLowerCase();
    const adminPassword = readConfiguredEnv('ADMIN_PASSWORD') || 'ChangeMeNow!123';
    const adminName = readConfiguredEnv('ADMIN_NAME') || 'ZynClick Admin';

    if (isProduction && (!readConfiguredEnv('ADMIN_EMAIL') || !readConfiguredEnv('ADMIN_PASSWORD'))) {
        throw new Error(
            'Production seed requires ADMIN_EMAIL and ADMIN_PASSWORD (non-placeholder values).'
        );
    }

    if (adminPassword.length < 12) {
        throw new Error('ADMIN_PASSWORD must be at least 12 characters');
    }

    const password_hash = await bcrypt.hash(adminPassword, SALT_ROUNDS);

    const admin = await prisma.user.upsert({
        where: { email: adminEmail },
        update: {
            name: adminName,
            role: Role.ADMIN,
            is_active: true,
            password_hash,
        },
        create: {
            email: adminEmail,
            password_hash,
            name: adminName,
            role: Role.ADMIN,
            is_active: true,
        },
        select: {
            id: true,
            email: true,
            role: true,
        },
    });

    return admin;
}

async function main() {
    const admin = await upsertAdmin();
    console.log('Seed complete. Admin user ready:', admin.email);
}

main()
    .catch((error) => {
        console.error('Seed failed:', error);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
