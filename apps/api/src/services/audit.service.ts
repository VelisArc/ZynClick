import { Prisma, Role } from '@prisma/client';
import prisma from '../lib/prisma';

export interface AuditActor {
    id?: string | null;
    role?: Role | null;
}

export interface AuditLogInput {
    actor?: AuditActor;
    action: string;
    entityType?: string;
    entityId?: string | null;
    ip?: string | null;
    userAgent?: string | string[] | null;
    metadata?: Prisma.InputJsonValue;
}

function normalizeUserAgent(userAgent?: string | string[] | null): string | null {
    if (!userAgent) {
        return null;
    }

    if (Array.isArray(userAgent)) {
        return userAgent.filter(Boolean).join(', ').slice(0, 512) || null;
    }

    return userAgent.slice(0, 512) || null;
}

export async function writeAuditLog(input: AuditLogInput, options?: { required?: boolean }): Promise<void> {
    try {
        await prisma.auditLog.create({
            data: {
                actor_user_id: input.actor?.id || null,
                actor_role: input.actor?.role || null,
                action: input.action,
                entity_type: input.entityType || null,
                entity_id: input.entityId || null,
                ip: input.ip || null,
                user_agent: normalizeUserAgent(input.userAgent),
                metadata: input.metadata || undefined,
            },
        });
    } catch (error) {
        if (options?.required) throw error;
        // Best-effort audit logging must not break existing business flows.
    }
}
