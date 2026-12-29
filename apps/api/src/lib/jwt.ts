import { randomBytes } from 'crypto';
import { Role } from '@prisma/client';
import { jwtVerify, SignJWT } from 'jose';

export interface AccessTokenPayload {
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

const JWT_SECRET = String(process.env.JWT_SECRET || '').trim();
const JWT_EXPIRES_IN = String(process.env.JWT_EXPIRES_IN || '7d').trim();
const JWT_ISSUER = String(process.env.JWT_ISSUER || 'zynclick-api').trim();
const JWT_AUDIENCE = String(process.env.JWT_AUDIENCE || 'zynclick-app').trim();
const configuredSessionAge = Number(process.env.SESSION_MAX_AGE_SECONDS);
const SESSION_MAX_AGE_SECONDS = Number.isSafeInteger(configuredSessionAge) && configuredSessionAge >= 3600 && configuredSessionAge <= 7776000
    ? configuredSessionAge : 2592000;

export function isValidSessionAuthTime(value: unknown): value is number {
    const now = Math.floor(Date.now() / 1000);
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 &&
        value <= now + 60 && now - value < SESSION_MAX_AGE_SECONDS;
}
const NODE_ENV = String(process.env.NODE_ENV || 'development').trim();
const DEV_JWT_FALLBACK_SECRET = randomBytes(64).toString('hex');
const ACTIVE_SECRET = JWT_SECRET || DEV_JWT_FALLBACK_SECRET;
const ENCODED_SECRET = new TextEncoder().encode(ACTIVE_SECRET);

function normalizeRole(role: unknown): Role | null {
    if (role === Role.ADMIN || role === Role.ADVERTISER || role === Role.PUBLISHER) {
        return role;
    }

    return null;
}

export function isJwtSecretConfigured(): boolean {
    return Boolean(JWT_SECRET);
}

export function usesDevelopmentJwtFallback(): boolean {
    return NODE_ENV !== 'production' && !isJwtSecretConfigured();
}

export function jwtRuntimeSettings() {
    return {
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn: JWT_EXPIRES_IN,
        algorithm: 'HS256' as const,
    };
}

export async function signAccessToken(payload: {
    id: string;
    email: string;
    role: Role;
    token_version?: number;
    auth_time?: number;
}): Promise<string> {
    const tokenVersion =
        typeof payload.token_version === 'number' && Number.isFinite(payload.token_version)
            ? payload.token_version
            : 0;
    const now = Math.floor(Date.now() / 1000);
    const authTime = Number.isSafeInteger(payload.auth_time) && payload.auth_time! <= now
        ? payload.auth_time! : now;

    return new SignJWT({
        id: payload.id,
        email: payload.email,
        role: payload.role,
        token_version: tokenVersion,
        auth_time: authTime,
    })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setSubject(payload.id)
        .setIssuedAt()
        .setExpirationTime(JWT_EXPIRES_IN)
        .sign(ENCODED_SECRET);
}

export async function verifyAccessToken(token: string): Promise<AccessTokenPayload | null> {
    try {
        const verified = await jwtVerify(token, ENCODED_SECRET, {
            algorithms: ['HS256'],
            issuer: JWT_ISSUER,
            audience: JWT_AUDIENCE,
        });
        const payload = verified.payload;

        const id = typeof payload.id === 'string' ? payload.id.trim() : '';
        const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
        const role = normalizeRole(payload.role);
        // Preserve the original sign-in time across refreshes. Legacy tokens use iat.
        const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : payload.iat;
        if (!isValidSessionAuthTime(authTime)) return null;
        const tokenVersionRaw = payload.token_version;
        const tokenVersion =
            typeof tokenVersionRaw === 'number' && Number.isFinite(tokenVersionRaw)
                ? tokenVersionRaw
                : 0;

        if (!id || !email || !role) {
            return null;
        }

        return {
            id,
            email,
            role,
            token_version: tokenVersion,
            auth_time: authTime,
            exp: typeof payload.exp === 'number' ? payload.exp : undefined,
            iat: typeof payload.iat === 'number' ? payload.iat : undefined,
            iss: typeof payload.iss === 'string' ? payload.iss : undefined,
            aud: Array.isArray(payload.aud)
                ? payload.aud.filter((value): value is string => typeof value === 'string')
                : typeof payload.aud === 'string'
                  ? payload.aud
                  : undefined,
            sub: typeof payload.sub === 'string' ? payload.sub : undefined,
        };
    } catch {
        return null;
    }
}

/** RTB credentials have a distinct audience and cannot authenticate workspace APIs. */
export async function signRtbToken(user: { id: string; token_version: number }) {
    return new SignJWT({ purpose: 'rtb:bid', token_version: user.token_version })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE + ':rtb')
        .setSubject(user.id)
        .setIssuedAt()
        .setExpirationTime('30d')
        .sign(ENCODED_SECRET);
}

export async function verifyRtbToken(token: string): Promise<{ id: string; token_version: number } | null> {
    try {
        const { payload } = await jwtVerify(token, ENCODED_SECRET, {
            algorithms: ['HS256'], issuer: JWT_ISSUER, audience: JWT_AUDIENCE + ':rtb',
            requiredClaims: ['sub', 'exp', 'iat'],
        });
        if (payload.purpose !== 'rtb:bid' || typeof payload.sub !== 'string' || !payload.sub ||
            typeof payload.token_version !== 'number' || !Number.isSafeInteger(payload.token_version)) return null;
        return { id: payload.sub, token_version: payload.token_version };
    } catch { return null; }
}
