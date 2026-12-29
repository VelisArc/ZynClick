import 'dotenv/config';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { registerRequestTracing } from './lib/request-tracing';
import rawBody from 'fastify-raw-body';
import adRoutes from './routes/ad.routes';
import aiInternalRoutes from './routes/ai-internal.routes';
import adminRoutes from './routes/admin.routes';
import analyticsRoutes from './routes/analytics.routes';
import authRoutes from './routes/auth.routes';
import campaignRoutes from './routes/campaign.routes';
import campaignAlertRoutes from './routes/campaign-alerts.routes';
import bulkDeliveryScheduleRoutes from './routes/bulk-delivery-schedule.routes';
import conversionRoutes from './routes/conversion.routes';
import conversionWebhookRoutes from './routes/conversion-webhook.routes';
import trafficReviewRoutes from './routes/traffic-review.routes';
import feedbackRoutes from './routes/feedback.routes';
import i18nRoutes from './routes/i18n.routes';
import paymentRoutes from './routes/payment.routes';
import publisherRoutes from './routes/publisher.routes';
import publisherInventoryRoutes from './routes/publisher-inventory.routes';
import supportRoutes from './routes/support.routes';
import supportKnowledgeRoutes from './routes/support-knowledge.routes';
import uploadRoutes from './routes/upload.routes';
import rtbRoutes from './routes/rtb.routes';
import { ensureAdminAccountFromEnv } from './services/bootstrap.service';
import { triggerOptimizerCalibrationMaintenance } from './services/optimizer-maintenance.service';
import { triggerOfflineRetrainingWorker } from './services/optimizer-retraining-worker.service';
import {
    drainPlatformMaintenance,
    getPlatformMaintenanceDiagnostics as getPlatformMaintenanceStatus,
    getPlatformMaintenanceTickMs,
    triggerPlatformLifecycleMaintenance,
} from './services/platform-maintenance.service';
import { getReadiness } from './services/readiness.service';
import { rescanApprovedPublishersDue } from './services/publisher.service';
import { closeKafkaProducer, initKafkaProducer } from './services/events.service';
import {
    closeFirebaseAdmin,
    isFirebaseDatabaseConfigured,
    initializeFirebaseAdmin,
    verifyFirebaseConnection,
} from './lib/firebase';
import { usesDevelopmentJwtFallback } from './lib/jwt';
import prisma, {
    connectPrismaWithFallback,
    getActiveDatabaseTarget,
    getDatabaseCandidatesPreview,
} from './lib/prisma';
import { redis } from './lib/redis';
import { registerHttpMetrics } from './lib/http-metrics';
import { rateLimit } from './middleware/rateLimit';

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const JWT_SECRET = process.env.JWT_SECRET;
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';
const REQUIRE_DB_ON_STARTUP =
    String(
        process.env.REQUIRE_DB_ON_STARTUP || (IS_PRODUCTION ? 'true' : 'false')
    ).toLowerCase() === 'true';
const REQUIRE_FIREBASE_ON_STARTUP =
    String(process.env.REQUIRE_FIREBASE_ON_STARTUP || 'false').toLowerCase() === 'true';
const REQUIRE_ADMIN_BOOTSTRAP =
    String(process.env.REQUIRE_ADMIN_BOOTSTRAP || 'false').toLowerCase() === 'true';
const REDIS_STARTUP_TIMEOUT_MS = Math.max(
    Number.parseInt(process.env.REDIS_STARTUP_TIMEOUT_MS || '10000', 10) || 10000,
    1000
);
const API_SUCCESS_LOG_SAMPLE_RATE = Math.min(
    Math.max(
        (() => {
            const configured = Number.parseFloat(process.env.API_SUCCESS_LOG_SAMPLE_RATE || '');
            return Number.isFinite(configured) ? configured : IS_PRODUCTION ? 0.05 : 1;
        })(),
        0
    ),
    1
);
const HTTP_REQUEST_TIMEOUT_MS = Math.max(
    Number.parseInt(process.env.HTTP_REQUEST_TIMEOUT_MS || '30000', 10) || 30000,
    1000
);
const HTTP_CONNECTION_TIMEOUT_MS = Math.max(
    Number.parseInt(process.env.HTTP_CONNECTION_TIMEOUT_MS || '10000', 10) || 10000,
    1000
);
const HTTP_KEEP_ALIVE_TIMEOUT_MS = Math.max(
    Number.parseInt(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS || '72000', 10) || 72000,
    1000
);
const HTTP_BODY_LIMIT_BYTES = Math.max(
    Number.parseInt(process.env.HTTP_BODY_LIMIT_BYTES || `${10 * 1024 * 1024}`, 10) ||
        10 * 1024 * 1024,
    1024 * 1024
);
const SHUTDOWN_FORCE_EXIT_MS = Math.max(
    Number.parseInt(process.env.SHUTDOWN_FORCE_EXIT_MS || '20000', 10) || 20000,
    5000
);
const WEBSITE_COMPLIANCE_MONITOR_ENABLED =
    String(process.env.WEBSITE_COMPLIANCE_MONITOR_ENABLED || 'true').toLowerCase() === 'true';
const WEBSITE_COMPLIANCE_MONITOR_INTERVAL_MINUTES = Math.max(
    Number.parseInt(process.env.WEBSITE_COMPLIANCE_MONITOR_INTERVAL_MINUTES || '30', 10) || 30,
    5
);
const WEBSITE_COMPLIANCE_MONITOR_BATCH_SIZE = Math.max(
    Number.parseInt(process.env.WEBSITE_COMPLIANCE_MONITOR_BATCH_SIZE || '10', 10) || 10,
    1
);
const OPTIMIZER_CALIBRATION_ENABLED =
    String(process.env.OPTIMIZER_CALIBRATION_ENABLED || 'true').toLowerCase() === 'true';
const OPTIMIZER_CALIBRATION_INTERVAL_MINUTES = Math.max(
    Number.parseInt(process.env.OPTIMIZER_CALIBRATION_INTERVAL_MINUTES || '30', 10) || 30,
    10
);
const OPTIMIZER_OFFLINE_RETRAIN_ENABLED =
    String(process.env.OPTIMIZER_OFFLINE_RETRAIN_ENABLED || 'true').toLowerCase() === 'true';
const OPTIMIZER_OFFLINE_RETRAIN_INTERVAL_MINUTES = Math.max(
    Number.parseInt(process.env.OPTIMIZER_OFFLINE_RETRAIN_INTERVAL_MINUTES || '25', 10) || 25,
    10
);

function parseCorsOrigins(value: string | undefined): string[] {
    if (!value) {
        return [];
    }

    return value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);
}

function toCanonicalOrigin(value: string | undefined): string | null {
    const raw = String(value || '').trim();
    if (!raw) {
        return null;
    }

    try {
        const parsed = new URL(raw);
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return null;
    }
}

const PROJECT_FALLBACK_CORS_ORIGINS: string[] = [];

function collectDefaultCorsOrigins(): string[] {
    const envOrigins = [
        process.env.APP_BASE_URL,
        process.env.PUBLIC_API_URL,
        process.env.PUBLIC_BASE_URL,
        process.env.FRONTEND_BASE_URL,
    ]
        .map(toCanonicalOrigin)
        .filter((value): value is string => Boolean(value));

    const fallbackOrigins = PROJECT_FALLBACK_CORS_ORIGINS.map(toCanonicalOrigin).filter(
        (value): value is string => Boolean(value)
    );

    return [...envOrigins, ...fallbackOrigins];
}

const ALLOWED_CORS_ORIGINS = Array.from(
    new Set([...parseCorsOrigins(process.env.CORS_ORIGINS), ...collectDefaultCorsOrigins()])
);

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function isLocalhostOrigin(origin: string): boolean {
    try {
        const parsed = new URL(origin);
        return ['localhost', '127.0.0.1'].includes(parsed.hostname);
    } catch {
        return false;
    }
}

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWildcardOriginMatch(origin: string): boolean {
    for (const pattern of ALLOWED_CORS_ORIGINS) {
        if (!pattern.includes('*') || pattern === '*') {
            continue;
        }

        const regex = new RegExp(`^${escapeRegex(pattern).replace(/\\\*/g, '.*')}$`);
        if (regex.test(origin)) {
            return true;
        }
    }

    return false;
}

function isOriginAllowed(origin: string): boolean {
    if (ALLOWED_CORS_ORIGINS.includes('*')) {
        return true;
    }

    if (ALLOWED_CORS_ORIGINS.includes(origin)) {
        return true;
    }

    if (isWildcardOriginMatch(origin)) {
        return true;
    }

    // Localhost origins are no longer permitted via automatic fallback.
    // They must be explicitly allowed via CORS_ORIGINS environment variable.

    return false;
}

if (process.env.NODE_ENV === 'production' && !JWT_SECRET) {
    throw new Error(
        'JWT_SECRET is required in production. Set JWT_SECRET in your deploy environment variables.'
    );
}

const app = Fastify({
    logger: {
        level: NODE_ENV === 'development' ? 'info' : 'warn',
        redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie'],
    },
    trustProxy: process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal',
    bodyLimit: HTTP_BODY_LIMIT_BYTES,
    requestTimeout: HTTP_REQUEST_TIMEOUT_MS,
    connectionTimeout: HTTP_CONNECTION_TIMEOUT_MS,
    keepAliveTimeout: HTTP_KEEP_ALIVE_TIMEOUT_MS,
    routerOptions: {
        maxParamLength: 2048,
    },
});

const getPublicFrontendBaseUrl = () =>
    String(
        process.env.PUBLIC_SITE_URL || process.env.PUBLIC_BASE_URL || process.env.FRONTEND_BASE_URL || ''
    ).trim();

let dbConnected = false;
let redisConnected = false;
let firebaseConnected = false;
let shuttingDown = false;
let complianceMonitorTimer: NodeJS.Timeout | null = null;
let complianceMonitorRunning = false;
let optimizerCalibrationTimer: NodeJS.Timeout | null = null;
let optimizerRetrainingTimer: NodeJS.Timeout | null = null;
let platformMaintenanceTimer: NodeJS.Timeout | null = null;

function startPlatformMaintenanceMonitor() {
    if (platformMaintenanceTimer) return;
    platformMaintenanceTimer = setInterval(() => {
        if (!shuttingDown) {
            void triggerPlatformLifecycleMaintenance({
                onError: error => app.log.warn({ err: error }, 'Scheduled platform maintenance failed'),
            });
        }
    }, getPlatformMaintenanceTickMs());
    platformMaintenanceTimer.unref();
}

app.get('/login.html', async (request, reply) => {
    const publicBase = getPublicFrontendBaseUrl();
    const query = new URLSearchParams((request.query as Record<string, string>) || {}).toString();
    const targetPath = `/login${query ? `?${query}` : ''}`;

    if (!publicBase) {
        reply.code(404).send({ error: 'Login page is not configured' });
        return;
    }

    try {
        const target = new URL(targetPath, publicBase.endsWith('/') ? publicBase : `${publicBase}/`);
        reply.redirect(target.toString());
    } catch {
        reply.code(503).send({ error: 'Login page configuration is invalid' });
    }
});

type TimedRequest = {
    __startAt?: number;
    user?: { id?: string };
};

function isRedisReady() {
    return redis.status === 'ready';
}

function shouldSample(rate: number): boolean {
    if (rate >= 1) {
        return true;
    }
    if (rate <= 0) {
        return false;
    }
    return Math.random() < rate;
}

async function registerPlugins() {
    registerRequestTracing(app);
    registerHttpMetrics(app);
    if (IS_PRODUCTION && ALLOWED_CORS_ORIGINS.length === 0) {
        app.log.warn('CORS_ORIGINS is empty in production. Browser origins will be blocked.');
    }

    if (usesDevelopmentJwtFallback()) {
        app.log.warn(
            'JWT_SECRET is not set. Using ephemeral development secret; active sessions will reset on restart.'
        );
    }
    
    await app.register(cookie, {
        secret: process.env.COOKIE_SECRET || 'zynclick-development-cookie-secret-do-not-use-in-prod',
        parseOptions: {}
    });

    const corsMethods = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'];
    const corsAllowedHeaders = ['Content-Type', 'Authorization', 'X-Requested-With', 'Idempotency-Key'];
    const corsExposedHeaders = [
        'X-Request-ID',
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
        'X-RateLimit-Reset',
    ];
    const adPublicRoutes = new Set([
        '/ad.js',
        '/delivery.js',
        '/ads-sdk.js',
        '/serve-ad',
        '/ad-feed',
        '/impression',
        '/click',
    ]);

    await app.register(cors, {
        delegator: (req, cb) => {
            const requestPath = String(req.url || '').split('?')[0];
            if (adPublicRoutes.has(requestPath)) {
                cb(null, {
                    origin: '*',
                    methods: ['GET', 'OPTIONS'],
                    allowedHeaders: corsAllowedHeaders,
                    exposedHeaders: corsExposedHeaders,
                    credentials: false,
                    maxAge: 86400,
                });
                return;
            }

            cb(null, {
                origin: (origin, callback) => {
                    if (!origin) {
                        callback(null, true);
                        return;
                    }

                    if (isOriginAllowed(origin)) {
                        callback(null, true);
                        return;
                    }

                    callback(null, false);
                },
                methods: corsMethods,
                allowedHeaders: corsAllowedHeaders,
                exposedHeaders: corsExposedHeaders,
                credentials: true,
                maxAge: 86400,
            });
        },
    });

    await app.register(multipart, {
        limits: {
            files: 1,
            fileSize: 5 * 1024 * 1024,
            fields: 10,
        },
    });

    await app.register(rawBody, {
        field: 'rawBody',
        global: false,
        encoding: 'utf8',
        runFirst: true,
    });

    app.addHook('onSend', async (request, reply, payload) => {
        const requestPath = String(request.url || '').split('?')[0];
        const isApiRequest = requestPath.startsWith('/api/');
        const isAdScriptRequest =
            requestPath === '/ad.js' ||
            requestPath === '/delivery.js' ||
            requestPath === '/ads-sdk.js';
        const isUploadAssetRequest = requestPath.startsWith('/uploads/');
        const isCrossOriginResourceRequest = isAdScriptRequest || isUploadAssetRequest;
        reply.header('X-Request-ID', request.id);
        reply.header('X-Content-Type-Options', 'nosniff');
        reply.header('X-Frame-Options', 'DENY');
        reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
        reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
        reply.header('Cross-Origin-Opener-Policy', 'same-origin');
        reply.header(
            'Cross-Origin-Resource-Policy',
            isCrossOriginResourceRequest ? 'cross-origin' : 'same-origin'
        );
        reply.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
        if (isApiRequest) {
            reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
            reply.header('Pragma', 'no-cache');
            reply.header('Expires', '0');
        }
        if (IS_PRODUCTION) {
            reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
        }
        return payload;
    });

    app.addHook('onRequest', async (request) => {
        if (shuttingDown) {
            request.log.warn({ url: request.url, method: request.method }, 'Rejecting request during shutdown');
            const error = new Error('Server is restarting, try again shortly') as Error & {
                statusCode?: number;
            };
            error.statusCode = 503;
            throw error;
        }
        (request as TimedRequest).__startAt = Date.now();
    });

    app.addHook('preHandler', async (request, reply) => {
        if (!request.url.startsWith('/api/')) {
            return;
        }

        if (
            request.url.startsWith('/api/payments/webhook') ||
            request.url.startsWith('/api/payments/cashfree/webhook')
        ) {
            return;
        }

        await rateLimit(request, reply);
    });

    app.addHook('onResponse', async (request, reply) => {
        const timed = request as TimedRequest;
        const startAt = timed.__startAt || Date.now();
        const durationMs = Date.now() - startAt;

        if (request.url.startsWith('/api/')) {
            const statusCode = Number(reply.statusCode || 0);
            const isServerError = statusCode >= 500;
            const isClientError = statusCode >= 400 && statusCode < 500;
            const sampleRate = isServerError ? 1 : isClientError ? 0.25 : API_SUCCESS_LOG_SAMPLE_RATE;
            if (!shouldSample(sampleRate)) {
                return;
            }

            const logPayload = {
                requestId: request.id,
                method: request.method,
                url: request.url,
                statusCode,
                durationMs,
                userId: timed.user?.id || null,
            };

            if (isServerError) {
                app.log.warn(logPayload, 'API request completed with server error');
                return;
            }

            app.log.info(
                {
                    ...logPayload,
                    sampled: sampleRate < 1,
                },
                'Request completed'
            );
        }
    });
}

async function registerRoutes() {
    await app.register(aiInternalRoutes);
    await app.register(feedbackRoutes);
    await app.register(i18nRoutes);
    await app.register(authRoutes);
    await app.register(campaignRoutes);
    await app.register(campaignAlertRoutes);
    await app.register(bulkDeliveryScheduleRoutes);
    await app.register(conversionRoutes);
    await app.register(conversionWebhookRoutes);
    await app.register(trafficReviewRoutes);
    await app.register(publisherRoutes);
    await app.register(publisherInventoryRoutes);
    await app.register(paymentRoutes);
    await app.register(supportRoutes);
    await app.register(supportKnowledgeRoutes);
    await app.register(uploadRoutes);
    await app.register(rtbRoutes);
    await app.register(adRoutes);
    await app.register(adminRoutes);
    await app.register(analyticsRoutes);
}

async function runComplianceMonitor(trigger: 'startup' | 'interval') {
    if (
        !WEBSITE_COMPLIANCE_MONITOR_ENABLED ||
        !dbConnected ||
        shuttingDown ||
        complianceMonitorRunning
    ) {
        return;
    }

    complianceMonitorRunning = true;
    try {
        const summary = await rescanApprovedPublishersDue(WEBSITE_COMPLIANCE_MONITOR_BATCH_SIZE);
        if (summary.scanned > 0) {
            app.log.info(
                {
                    trigger,
                    scanned: summary.scanned,
                    results: summary.results,
                },
                'Website compliance monitor completed'
            );
        }
    } catch (error) {
        app.log.warn({ err: error, trigger }, 'Website compliance monitor failed');
    } finally {
        complianceMonitorRunning = false;
    }
}

function startComplianceMonitor() {
    if (!WEBSITE_COMPLIANCE_MONITOR_ENABLED || complianceMonitorTimer) {
        return;
    }

    complianceMonitorTimer = setInterval(() => {
        void runComplianceMonitor('interval');
    }, WEBSITE_COMPLIANCE_MONITOR_INTERVAL_MINUTES * 60 * 1000);
    complianceMonitorTimer.unref();
    void runComplianceMonitor('startup');
}

function startOptimizerCalibrationMonitor() {
    if (!OPTIMIZER_CALIBRATION_ENABLED || optimizerCalibrationTimer) {
        return;
    }

    optimizerCalibrationTimer = setInterval(() => {
        void triggerOptimizerCalibrationMaintenance({
            source: 'interval',
            onError: (error) => {
                app.log.warn({ err: error }, 'Optimizer calibration monitor failed');
            },
        });
    }, OPTIMIZER_CALIBRATION_INTERVAL_MINUTES * 60 * 1000);
    optimizerCalibrationTimer.unref();

    void triggerOptimizerCalibrationMaintenance({
        force: true,
        source: 'startup',
        onError: (error) => {
            app.log.warn({ err: error }, 'Initial optimizer calibration failed');
        },
    });
}

function startOptimizerOfflineRetrainingMonitor() {
    if (!OPTIMIZER_OFFLINE_RETRAIN_ENABLED || optimizerRetrainingTimer) {
        return;
    }

    optimizerRetrainingTimer = setInterval(() => {
        void triggerOfflineRetrainingWorker('interval').catch((error) => {
            app.log.warn({ err: error }, 'Optimizer offline retraining monitor failed');
        });
    }, OPTIMIZER_OFFLINE_RETRAIN_INTERVAL_MINUTES * 60 * 1000);
    optimizerRetrainingTimer.unref();

    void triggerOfflineRetrainingWorker('startup').catch((error) => {
        app.log.warn({ err: error }, 'Initial optimizer offline retraining failed');
    });
}

async function waitForRedisReady(timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error('Redis connection timeout'));
        }, timeoutMs);

        const onReady = () => {
            cleanup();
            resolve();
        };

        const onError = (err: Error) => {
            cleanup();
            reject(err);
        };

        const cleanup = () => {
            clearTimeout(timeout);
            redis.off('ready', onReady);
            redis.off('error', onError);
        };

        redis.on('ready', onReady);
        redis.on('error', onError);
    });
}

async function connectRedisWithTimeout(timeoutMs: number) {
    if (isRedisReady()) {
        redisConnected = true;
        return;
    }

    if (redis.status === 'connecting') {
        await waitForRedisReady(timeoutMs);
        redisConnected = isRedisReady();
        return;
    }

    await Promise.race([
        redis.connect(),
        new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Redis connection timeout')), timeoutMs);
        }),
    ]);

    if (!isRedisReady()) {
        await waitForRedisReady(timeoutMs);
    }

    redisConnected = isRedisReady();
    if (!redisConnected) {
        throw new Error(`Redis did not reach ready state (status=${redis.status})`);
    }
}

app.get('/health', async () => {
    const redisReady = isRedisReady();
    redisConnected = redisReady;
    return {
        status: 'ok',
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
        service: 'ZynClick Network API',
        version: '1.2.0',
        revision: /^[a-f0-9]{40,64}$/i.test(process.env.RELEASE_REVISION || '')
            ? process.env.RELEASE_REVISION : null,
        database: dbConnected ? 'connected' : 'disconnected',
        redis: redisReady ? 'connected' : 'disconnected',
        redis_status: redis.status,
        firebase: firebaseConnected ? 'connected' : 'disconnected',
    };
});

// Liveness remains available during dependency outages. Readiness controls traffic admission.
app.get('/ready', async (_request, reply) => {
    if (shuttingDown) return reply.code(503).send({ ready: false });
    const result = await getReadiness(dbConnected);
    return reply.code(result.ready ? 200 : 503).send({
        ...result,
        maintenance: getPlatformMaintenanceStatus(),
    });
});

app.get('/', async () => {
    return {
        name: 'ZynClick Network API',
        version: '1.2.0',
        description: 'Programmatic Ad Server - enterprise-grade infrastructure',
        docs: 'Use the /health endpoint to verify runtime availability.',
    };
});

app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({
        success: false,
        message: `Route ${request.method} ${request.url} not found`,
    });
});

app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const statusCode = error.statusCode || 500;
    const message = statusCode === 500 ? 'Internal Server Error' : error.message;

    app.log.error({
        statusCode,
        message: error.message,
        url: request.url,
        method: request.method,
    });

    reply.status(statusCode).send({
        success: false,
        message,
        ...(NODE_ENV === 'development' && { stack: error.stack }),
    });
});

async function start() {
    try {
        await registerPlugins();
        await registerRoutes();

        redis.on('ready', () => {
            redisConnected = true;
        });
        redis.on('close', () => {
            redisConnected = false;
        });
        redis.on('end', () => {
            redisConnected = false;
        });
        redis.on('reconnecting', () => {
            redisConnected = false;
        });
        redis.on('error', () => {
            if (!isRedisReady()) {
                redisConnected = false;
            }
        });

        try {
            await connectRedisWithTimeout(REDIS_STARTUP_TIMEOUT_MS);
            app.log.info('Redis connected');
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Unknown Redis error';
            app.log.warn({ message }, 'Redis unavailable - continuing without cache');
            redisConnected = false;
            redis.disconnect();
        }

        try {
            const firebase = initializeFirebaseAdmin();
            if (!firebase) {
                if (REQUIRE_FIREBASE_ON_STARTUP) {
                    throw new Error('Firebase is required but is not configured');
                }
                app.log.info(
                    { requireFirebaseOnStartup: REQUIRE_FIREBASE_ON_STARTUP },
                    'Firebase services disabled or not configured'
                );
            } else {
                const hasRealtimeDatabase = isFirebaseDatabaseConfigured();
                if (hasRealtimeDatabase) {
                    await verifyFirebaseConnection();
                    app.log.info('Firebase Auth and Realtime Database connected');
                } else {
                    app.log.info('Firebase Auth configured (Realtime Database disabled)');
                }
                firebaseConnected = true;
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Unknown Firebase error';
            app.log.error(
                { message, requireFirebaseOnStartup: REQUIRE_FIREBASE_ON_STARTUP },
                'Firebase services unavailable'
            );

            if (REQUIRE_FIREBASE_ON_STARTUP) {
                throw err;
            }
        }

        try {
            const mode = await connectPrismaWithFallback();
            dbConnected = true;
            if (mode === 'fallback') {
                app.log.warn(
                    { target: getActiveDatabaseTarget() },
                    'Database connected using fallback URL'
                );
            } else if (mode === 'alternate') {
                app.log.warn(
                    { target: getActiveDatabaseTarget() },
                    'Database connected using alternate auto-detected URL'
                );
            } else {
                app.log.info({ target: getActiveDatabaseTarget() }, 'Database connected');
            }
        } catch (err) {
            app.log.error(
                {
                    err,
                    candidates: getDatabaseCandidatesPreview(),
                    requireDbOnStartup: REQUIRE_DB_ON_STARTUP,
                },
                'Database unavailable'
            );
            if (REQUIRE_DB_ON_STARTUP) {
                throw err;
            }
        }

        if (!dbConnected && REQUIRE_ADMIN_BOOTSTRAP) {
            throw new Error('Admin bootstrap requires a database connection');
        }

        if (dbConnected) {
            try {
                const adminBootstrap = await ensureAdminAccountFromEnv();
                if (adminBootstrap.status !== 'skipped') {
                    app.log.info(
                        {
                            email: adminBootstrap.email,
                            userId: adminBootstrap.user_id,
                        },
                        'Admin bootstrap ready'
                    );
                } else {
                    app.log.warn(
                        {
                            reason: adminBootstrap.reason,
                        },
                        'Admin bootstrap skipped'
                    );

                    if (REQUIRE_ADMIN_BOOTSTRAP) {
                        throw new Error(
                            `Admin bootstrap required but skipped: ${adminBootstrap.reason}`
                        );
                    }
                }
            } catch (err) {
                app.log.error({ err }, 'Admin bootstrap failed');
                if (REQUIRE_ADMIN_BOOTSTRAP) {
                    throw err;
                }
            }

            try {
                void triggerPlatformLifecycleMaintenance({
                    force: true,
                    onError: (error) => {
                        app.log.warn({ err: error }, 'Initial platform lifecycle maintenance failed');
                    },
                });
            } catch (err) {
                app.log.warn({ err }, 'Initial platform lifecycle maintenance failed');
            }

            startComplianceMonitor();
            startPlatformMaintenanceMonitor();
            startOptimizerCalibrationMonitor();
            startOptimizerOfflineRetrainingMonitor();
        }

        // Initialize Enterprise Kafka Ingestion Pipeline
        await initKafkaProducer();

        await app.listen({ port: PORT, host: HOST });

        app.log.info(`ZynClick API listening at http://${HOST}:${PORT}`);
    } catch (err) {
        app.log.error({ err }, 'Server startup failed');
        process.exit(1);
    }
}

async function shutdown(signal: NodeJS.Signals) {
    if (shuttingDown) return;
    app.log.info({ signal }, 'Shutdown signal received');
    shuttingDown = true;
    const forceExitTimer = setTimeout(() => {
        app.log.error({ signal }, 'Forced shutdown timeout reached');
        process.exit(1);
    }, SHUTDOWN_FORCE_EXIT_MS);
    forceExitTimer.unref();

    try {
        if (complianceMonitorTimer) {
            clearInterval(complianceMonitorTimer);
            complianceMonitorTimer = null;
        }
        if (platformMaintenanceTimer) {
            clearInterval(platformMaintenanceTimer);
            platformMaintenanceTimer = null;
        }
        if (optimizerCalibrationTimer) {
            clearInterval(optimizerCalibrationTimer);
            optimizerCalibrationTimer = null;
        }
        if (optimizerRetrainingTimer) {
            clearInterval(optimizerRetrainingTimer);
            optimizerRetrainingTimer = null;
        }
        if (typeof app.server.closeIdleConnections === 'function') {
            app.server.closeIdleConnections();
        }
        await app.close();
        await drainPlatformMaintenance();

        try {
            await closeKafkaProducer();
        } catch (err) {
            app.log.warn({ err }, 'Kafka producer disconnect failed');
        }

        if (dbConnected) {
            await prisma.$disconnect();
        }

        if (redis.status !== 'end') {
            try {
                await redis.quit();
            } catch {
                redis.disconnect();
            }
        }

        await closeFirebaseAdmin();
        clearTimeout(forceExitTimer);

        process.exit(0);
    } catch (err) {
        clearTimeout(forceExitTimer);
        app.log.error({ err }, 'Error during shutdown');
        process.exit(1);
    }
}

const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
for (const signal of signals) {
    process.on(signal, () => {
        void shutdown(signal);
    });
}

process.on('unhandledRejection', (reason) => {
    app.log.error({ reason }, 'Unhandled rejection');
});

process.on('uncaughtException', (error) => {
    app.log.error({ err: error }, 'Uncaught exception');
});

void start();
