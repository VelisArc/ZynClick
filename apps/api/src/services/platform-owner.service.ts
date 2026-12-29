import { createHash } from 'node:crypto';
import { Role } from '@prisma/client';
import prisma from '../lib/prisma';

// Only a verified Firebase identity can activate this owner assignment.
// The digest keeps the owner's address out of public source and logs.
const OWNER_EMAIL_SHA256 = '9176a089bff6a90ee15bf4c40eec70ca0f783c46a36d4560acdf9c3c669f9903';

export function isPlatformOwnerEmail(email: string): boolean {
    return createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex') === OWNER_EMAIL_SHA256;
}

export async function promoteVerifiedPlatformOwner(
    user: { id: string; email: string },
    identity: { uid: string; email?: string; email_verified?: boolean }
) {
    if (!isPlatformOwnerEmail(user.email) || !identity.email_verified ||
        String(identity.email || '').trim().toLowerCase() !== user.email.toLowerCase() || !identity.uid) {
        throw new Error('A verified owner identity is required.');
    }
    return prisma.$transaction(async tx => {
        await tx.user.updateMany({
            where: { id: user.id, email: user.email, firebase_uid: identity.uid, is_active: true, role: { not: Role.ADMIN } },
            data: { role: Role.ADMIN, token_version: { increment: 1 } }
        });
        const owner = await tx.user.findUnique({
            where: { id: user.id },
            select: { id: true, email: true, name: true, role: true, token_version: true, firebase_uid: true, is_active: true }
        });
        if (!owner || !owner.is_active || owner.firebase_uid !== identity.uid || owner.role !== Role.ADMIN) {
            throw new Error('Owner identity could not be linked.');
        }
        return { id: owner.id, email: owner.email, name: owner.name, role: owner.role, token_version: owner.token_version };
    });
}
