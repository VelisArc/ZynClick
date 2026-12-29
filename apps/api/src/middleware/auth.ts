import { Role } from '@prisma/client';
import { FastifyReply, FastifyRequest } from 'fastify';
import { verifyAccessToken } from '../lib/jwt';
import prisma from '../lib/prisma';

export interface JWTPayload {
    id: string;
    email: string;
    role: Role;
    token_version?: number;
    auth_time?: number;
    exp?: number;
    iat?: number;
    iss?: string;
    aud?: string | string[];
    sub?: string;
}

declare module 'fastify' {
    interface FastifyRequest {
        user: JWTPayload;
    }
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const getPublicWorkspaceUrl = (path: string) => {
        const configuredBase = String(
            process.env.PUBLIC_SITE_URL ||
                process.env.PUBLIC_BASE_URL ||
                process.env.FRONTEND_BASE_URL ||
                ''
        ).trim();
        const fallbackOrigin =
            request.headers.origin ||
            `${request.protocol || 'https'}://${String(request.headers.host || '').trim()}`;
        const base = configuredBase || String(fallbackOrigin || '').trim();

        try {
            return new URL(path, base.endsWith('/') ? base : `${base}/`).toString();
        } catch {
            return path;
        }
    };
    const acceptsHtmlNavigation = () => {
        const acceptHeader = Array.isArray(request.headers.accept)
            ? request.headers.accept.join(',')
            : String(request.headers.accept || '');
        const fetchMode = String(request.headers['sec-fetch-mode'] || '').toLowerCase();
        const fetchDest = String(request.headers['sec-fetch-dest'] || '').toLowerCase();
        return (
            acceptHeader.includes('text/html') &&
            (fetchMode === 'navigate' ||
                fetchDest === 'document' ||
                fetchDest === 'iframe' ||
                (!fetchMode && !fetchDest))
        );
    };
    const sendBrowserAuthPage = (
        statusCode: number,
        title: string,
        message: string,
        actionHref: string,
        actionLabel: string
    ) => {
        reply
            .status(statusCode)
            .type('text/html; charset=utf-8')
            .send(`<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <style>
        :root { color-scheme: light; }
        body {
            margin: 0;
            min-height: 100vh;
            display: grid;
            place-items: center;
            padding: 24px;
            background: linear-gradient(180deg, #eff6ff 0%, #ffffff 56%);
            font-family: "Segoe UI", system-ui, sans-serif;
            color: #10233f;
        }
        .card {
            width: min(520px, 100%);
            background: #ffffff;
            border: 1px solid #d7e1ee;
            box-shadow: 0 20px 40px rgba(16, 35, 63, 0.12);
            border-radius: 18px;
            padding: 28px;
        }
        .eyebrow {
            margin: 0 0 10px;
            font-size: 12px;
            font-weight: 700;
            letter-spacing: 0.16em;
            text-transform: uppercase;
            color: #2563eb;
        }
        h1 {
            margin: 0 0 10px;
            font-size: 28px;
            line-height: 1.15;
        }
        p {
            margin: 0 0 18px;
            color: #51627b;
            line-height: 1.6;
        }
        .actions {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
        }
        a {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-height: 44px;
            padding: 0 18px;
            border-radius: 12px;
            font-weight: 700;
            text-decoration: none;
        }
        .primary {
            background: #0f172a;
            color: #ffffff;
        }
        .secondary {
            border: 1px solid #d7e1ee;
            color: #10233f;
            background: #ffffff;
        }
    </style>
</head>
<body>
    <main class="card">
        <p class="eyebrow">ZynClick Secure Access</p>
        <h1>${title}</h1>
        <p>${message}</p>
        <div class="actions">
            <a class="primary" href="${actionHref}">${actionLabel}</a>
            <a class="secondary" href="${getPublicWorkspaceUrl('/publisher-dashboard.html')}">Open Workspace</a>
        </div>
    </main>
</body>
</html>`);
    };
    const sendUnauthorized = (
        message = 'Unauthorized: Invalid or expired token',
        reason: 'login_required' | 'session_expired' = 'session_expired'
    ) => {
        if (acceptsHtmlNavigation()) {
            sendBrowserAuthPage(
                401,
                reason === 'login_required' ? 'Login required' : 'Session expired',
                reason === 'login_required'
                    ? 'Open this endpoint from the signed-in workspace so your secure bearer token is attached automatically.'
                    : 'Your secure session is no longer valid. Sign in again to continue inside the workspace.',
                getPublicWorkspaceUrl(`/login.html?reason=${reason}`),
                'Go to login'
            );
            return;
        }
        reply.status(401).send({
            success: false,
            message,
        });
    };
    const sendAuthServiceUnavailable = () => {
        if (acceptsHtmlNavigation()) {
            sendBrowserAuthPage(
                503,
                'Authentication unavailable',
                'The authentication service is temporarily unavailable. Retry from the secure workspace in a moment.',
                getPublicWorkspaceUrl('/login.html?reason=auth_unavailable'),
                'Return to login'
            );
            return;
        }
        reply.status(503).send({
            success: false,
            message: 'Authentication service unavailable. Please retry.',
        });
    };

    const authHeader = request.headers.authorization;
    const bearer = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    const headerToken = typeof bearer === 'string' && /^Bearer\s+\S+$/i.test(bearer.trim())
        ? bearer.trim().replace(/^Bearer\s+/i, '')
        : '';
    const cookieToken = request.cookies?.zynclick_token;
    const token = cookieToken || headerToken;

    if (!token) {
        sendUnauthorized('Unauthorized: Missing secure token. Login required.', 'login_required');
        return;
    }

    const verifiedPayload = await verifyAccessToken(token);
    if (!verifiedPayload) {
        sendUnauthorized();
        return;
    }

    request.user = verifiedPayload;

    try {
        const account = await prisma.user.findUnique({
            where: { id: verifiedPayload.id },
            select: { is_active: true, role: true, token_version: true },
        });

        if (!account || !account.is_active) {
            sendUnauthorized();
            return;
        }

        const tokenVersion =
            typeof verifiedPayload.token_version === 'number' ? verifiedPayload.token_version : 0;
        if (account.role !== verifiedPayload.role || account.token_version !== tokenVersion) {
            sendUnauthorized();
            return;
        }

        request.user = {
            ...verifiedPayload,
            role: account.role,
            token_version: account.token_version,
        };
    } catch {
        sendAuthServiceUnavailable();
        return;
    }
}

export function requireRole(...roles: Role[]) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
        await authenticate(request, reply);
        if (reply.sent) {
            return;
        }

        const user = request.user as JWTPayload;
        if (!roles.includes(user.role)) {
            reply.status(403).send({
                success: false,
                message: `Forbidden: Requires ${roles.join(' or ')} role`,
            });
            return;
        }
    };
}

export const requireAdmin = requireRole(Role.ADMIN);
export const requireAdvertiser = requireRole(Role.ADVERTISER, Role.PUBLISHER);
export const requirePublisher = requireRole(Role.PUBLISHER, Role.ADVERTISER, Role.ADMIN);
export const requireAdminOrAdvertiser = requireRole(Role.ADMIN, Role.ADVERTISER, Role.PUBLISHER);
