import fs from 'node:fs';
import path from 'node:path';
import {
    App,
    ServiceAccount,
    applicationDefault,
    cert,
    deleteApp,
    getApps,
    initializeApp,
} from 'firebase-admin/app';
import { Auth, getAuth } from 'firebase-admin/auth';
import { Database, getDatabase } from 'firebase-admin/database';

type FirebaseRuntime = {
    app: App;
    auth: Auth;
    database: Database | null;
};

export type VerifiedFirebaseIdentity = {
    uid: string;
    auth_time?: number;
    email?: string;
    name?: string;
    email_verified?: boolean;
};

let runtime: FirebaseRuntime | null = null;

function parsePrivateKey(value: string | undefined): string | undefined {
    if (!value) {
        return undefined;
    }

    return value.replace(/\\n/g, '\n');
}

function parseServiceAccountJson(json: string): ServiceAccount | null {
    try {
        return JSON.parse(json) as ServiceAccount;
    } catch {
        return null;
    }
}

function readServiceAccountFile(filePath: string): ServiceAccount | null {
    const resolved = path.resolve(process.cwd(), filePath);
    if (!fs.existsSync(resolved)) {
        return null;
    }

    const file = fs.readFileSync(resolved, 'utf8');
    return parseServiceAccountJson(file);
}

function resolveServiceAccountFromEnv(): ServiceAccount | null {
    const inlineJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    if (inlineJson) {
        const parsed = parseServiceAccountJson(inlineJson);
        if (parsed) {
            return parsed;
        }
    }

    const filePath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
    if (filePath) {
        const parsed = readServiceAccountFile(filePath);
        if (parsed) {
            return parsed;
        }
    }

    const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
    const privateKey = parsePrivateKey(process.env.FIREBASE_PRIVATE_KEY);

    if (projectId && clientEmail && privateKey) {
        return {
            projectId,
            clientEmail,
            privateKey,
        };
    }

    return null;
}

function isFirebaseEnabled(): boolean {
    const enabled = String(process.env.FIREBASE_ENABLED || '').toLowerCase() === 'true';
    const authEnabled = String(process.env.FIREBASE_AUTH_ENABLED || '').toLowerCase() === 'true';
    return enabled || authEnabled;
}

function getDatabaseUrl(): string | undefined {
    return (
        process.env.FIREBASE_DATABASE_URL?.trim() || process.env.FIREBASE_WEB_DATABASE_URL?.trim()
    );
}

function getFirebaseWebApiKey(): string | undefined {
    return (
        process.env.FIREBASE_WEB_API_KEY?.trim() ||
        process.env.PUBLIC_FIREBASE_API_KEY?.trim() ||
        undefined
    );
}

function isFirebaseAuthOnlyMode(): boolean {
    return String(process.env.FIREBASE_AUTH_ONLY || '').toLowerCase().trim() === 'true';
}

function isFirebaseConnectivityError(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err || '');
    const normalized = message.toLowerCase();

    return (
        normalized.includes('timed out') ||
        normalized.includes('timeout') ||
        normalized.includes('enotfound') ||
        normalized.includes('eai_again') ||
        normalized.includes('network') ||
        normalized.includes('socket hang up') ||
        normalized.includes('fetch failed') ||
        normalized.includes('www.googleapis.com')
    );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<T>((_, reject) => {
                timer = setTimeout(() => reject(new Error(message)), timeoutMs);
            }),
        ]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

function isCredentialConfigurationError(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err || '');
    const normalized = message.toLowerCase();

    return (
        normalized.includes('firebase auth is not configured') ||
        normalized.includes('firebase services are not enabled') ||
        normalized.includes('project id is required') ||
        normalized.includes('failed to determine project id') ||
        normalized.includes('could not load the default credentials') ||
        normalized.includes('credential implementation') ||
        normalized.includes('invalid credential') ||
        normalized.includes('service account') ||
        normalized.includes('google_application_credentials')
    );
}

function mapIdentityToolkitError(payload: unknown): string {
    const message =
        typeof payload === 'object' &&
        payload &&
        'error' in payload &&
        typeof payload.error === 'object' &&
        payload.error &&
        'message' in payload.error
            ? String(payload.error.message || '').toUpperCase()
            : '';

    if (!message) {
        return 'Unable to verify Firebase token.';
    }

    if (
        message.includes('INVALID_ID_TOKEN') ||
        message.includes('TOKEN_EXPIRED') ||
        message.includes('USER_NOT_FOUND')
    ) {
        return 'Invalid Firebase ID token.';
    }

    return `Firebase token verification failed (${message.replace(/_/g, ' ')})`;
}

function decodeVerifiedFirebaseAuthTime(token: string): number | undefined {
    try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { auth_time?: unknown };
        return typeof payload.auth_time === 'number' && Number.isSafeInteger(payload.auth_time) ? payload.auth_time : undefined;
    } catch {
        return undefined;
    }
}

async function verifyFirebaseIdTokenViaWebApi(idToken: string): Promise<VerifiedFirebaseIdentity> {
    const apiKey = getFirebaseWebApiKey();
    if (!apiKey) {
        throw new Error(
            'Firebase login is not configured. Set FIREBASE_WEB_API_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON).'
        );
    }

    const endpoint = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
    });

    const payload = (await response.json().catch(() => null)) as
        | {
              users?: Array<{
                  localId?: string;
                  email?: string;
                  displayName?: string;
                  emailVerified?: boolean;
              }>;
              error?: { message?: string };
          }
        | null;

    if (!response.ok || !payload || !Array.isArray(payload.users) || payload.users.length === 0) {
        throw new Error(mapIdentityToolkitError(payload));
    }

    const user = payload.users[0];
    const uid = String(user.localId || '').trim();
    if (!uid) {
        throw new Error('Unable to verify Firebase token.');
    }

    return {
        uid,
        // The token has already been accepted by Identity Toolkit above.
        auth_time: decodeVerifiedFirebaseAuthTime(idToken),
        email: String(user.email || '').trim() || undefined,
        name: String(user.displayName || '').trim() || undefined,
        email_verified: Boolean(user.emailVerified),
    };
}

export function initializeFirebaseAdmin(): FirebaseRuntime | null {
    if (runtime) {
        return runtime;
    }

    if (!isFirebaseEnabled()) {
        return null;
    }

    const databaseURL = getDatabaseUrl();

    const existingApp = getApps()[0];
    const serviceAccount = resolveServiceAccountFromEnv();

    const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || serviceAccount?.projectId;
    const storageBucket = process.env.FIREBASE_STORAGE_BUCKET?.trim() || undefined;
    const hasGoogleApplicationCredentials = Boolean(
        process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
    );

    const app =
        existingApp ??
        initializeApp({
            ...(serviceAccount
                ? { credential: cert(serviceAccount) }
                : hasGoogleApplicationCredentials
                  ? { credential: applicationDefault() }
                  : {}),
            ...(databaseURL ? { databaseURL } : {}),
            ...(projectId ? { projectId } : {}),
            ...(storageBucket ? { storageBucket } : {}),
        });

    runtime = {
        app,
        auth: getAuth(app),
        database: databaseURL ? getDatabase(app) : null,
    };

    return runtime;
}

export function getFirebaseDatabase(): Database {
    const active = initializeFirebaseAdmin();
    if (!active) {
        throw new Error(
            'Firebase services are not enabled. Set FIREBASE_ENABLED=true and Firebase credentials.'
        );
    }

    if (!active.database) {
        throw new Error(
            'Firebase Realtime Database is not configured. Set FIREBASE_DATABASE_URL (or FIREBASE_WEB_DATABASE_URL).'
        );
    }

    return active.database;
}

export function getFirebaseAuth(): Auth {
    const active = initializeFirebaseAdmin();
    if (!active) {
        throw new Error(
            'Firebase Auth is not configured. Set FIREBASE_ENABLED=true and Firebase credentials.'
        );
    }

    return active.auth;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseIdentity> {
    const token = String(idToken || '').trim();
    if (!token) {
        throw new Error('Firebase ID token is required.');
    }

    try {
        const auth = getFirebaseAuth();
        const decoded = await auth.verifyIdToken(token);
        return {
            uid: decoded.uid,
            auth_time: decoded.auth_time,
            email: decoded.email,
            name: decoded.name,
            email_verified: decoded.email_verified,
        };
    } catch (err) {
        if (!isCredentialConfigurationError(err)) {
            throw err;
        }

        return verifyFirebaseIdTokenViaWebApi(token);
    }
}

export function isFirebaseDatabaseConfigured(): boolean {
    return Boolean(getDatabaseUrl());
}

export async function verifyFirebaseConnection(): Promise<boolean> {
    const active = initializeFirebaseAdmin();
    if (!active) {
        return false;
    }

    const timeoutMs = Math.max(
        Number.parseInt(process.env.FIREBASE_HEALTHCHECK_TIMEOUT_MS || '8000', 10) || 8000,
        1000
    );

    try {
        // Validate Auth first because Firebase login depends on it even when RTDB
        // is optional. If RTDB is configured, hit a normal path token instead of
        // client-only ".info/*" paths that firebase-admin rejects.
        await withTimeout(
            active.auth.listUsers(1),
            timeoutMs,
            'Firebase Auth verification timed out'
        );
    } catch (err) {
        if (
            isFirebaseAuthOnlyMode() &&
            getFirebaseWebApiKey() &&
            (isCredentialConfigurationError(err) || isFirebaseConnectivityError(err))
        ) {
            return true;
        }
        throw err;
    }

    if (active.database && !isFirebaseAuthOnlyMode()) {
        await withTimeout(
            active.database.ref('__zynclick_healthcheck__').get(),
            timeoutMs,
            'Firebase Realtime Database verification timed out'
        );
    }

    return true;
}

export async function closeFirebaseAdmin(): Promise<void> {
    if (!runtime) {
        return;
    }

    await deleteApp(runtime.app);
    runtime = null;
}
