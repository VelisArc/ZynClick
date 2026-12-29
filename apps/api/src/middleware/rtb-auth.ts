import { Role } from '@prisma/client';
import { FastifyReply, FastifyRequest } from 'fastify';
import prisma from '../lib/prisma';
import { verifyRtbToken } from '../lib/jwt';
import { requirePublisher } from './auth';

/** Scoped bearer credentials are accepted only on the RTB bid endpoint. */
export async function requireRtbPublisher(request: FastifyRequest, reply: FastifyReply) {
    const header = request.headers.authorization || '';
    const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    const credential = bearer ? await verifyRtbToken(bearer) : null;
    if (!credential) return requirePublisher(request, reply);
    try {
        const user = await prisma.user.findUnique({
            where: { id: credential.id },
            select: { id: true, email: true, role: true, is_active: true, token_version: true },
        });
        if (!user?.is_active || user.token_version !== credential.token_version ||
            ![Role.PUBLISHER, Role.ADVERTISER, Role.ADMIN].includes(user.role)) {
            return reply.code(401).send({ success: false, message: 'RTB credential is no longer valid' });
        }
        request.user = { id: user.id, email: user.email, role: user.role, token_version: user.token_version };
    } catch {
        return reply.code(503).send({ success: false, message: 'RTB authentication unavailable' });
    }
}
