import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

export type TraceContext = { traceId: string; spanId: string; parentSpanId: string | null; flags: string };
const storage = new AsyncLocalStorage<TraceContext>();
const hex = (bytes: number) => randomBytes(bytes).toString('hex');

/** Accept only W3C version 00 traceparent values with nonzero identifiers. */
export function parseTraceparent(value: unknown): { traceId: string; spanId: string; flags: string } | null {
    if (typeof value !== 'string' || value.length !== 55) return null;
    const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(value);
    if (!match || /^0+$/.test(match[1]) || /^0+$/.test(match[2])) return null;
    return { traceId: match[1], spanId: match[2], flags: (parseInt(match[3], 16) & 1).toString(16).padStart(2, '0') };
}

export function createTraceContext(parent: unknown): TraceContext {
    const parsed = parseTraceparent(parent);
    return { traceId: parsed?.traceId ?? hex(16), spanId: hex(8),
        parentSpanId: parsed?.spanId ?? null, flags: parsed?.flags ?? '00' };
}

export function traceparent(context: TraceContext) {
    return `00-${context.traceId}-${context.spanId}-${context.flags}`;
}

/** Create a child span for an internal downstream call, when inside a request. */
export function childTraceparent(): string | undefined {
    const parent = storage.getStore();
    return parent ? traceparent({ ...parent, spanId: hex(8), parentSpanId: parent.spanId }) : undefined;
}

export function registerRequestTracing(app: FastifyInstance) {
    const contexts = new WeakMap<object, { context: TraceContext; started: bigint }>();
    const raw = Number(process.env.TRACE_SLOW_REQUEST_MS ?? 1000);
    const slowMs = Number.isFinite(raw) && raw >= 10 && raw <= 60000 ? raw : 1000;
    app.addHook('onRequest', (request, reply, done) => {
        const context = createTraceContext(request.headers.traceparent);
        contexts.set(request, { context, started: process.hrtime.bigint() });
        request.log = request.log.child({ trace_id: context.traceId, span_id: context.spanId });
        reply.header('traceparent', traceparent(context));
        storage.run(context, done);
    });
    app.addHook('onResponse', async (request, reply) => {
        const entry = contexts.get(request);
        if (!entry) return;
        const elapsed = Number(process.hrtime.bigint() - entry.started) / 1e6;
        if (reply.statusCode >= 500 || elapsed >= slowMs) {
            request.log.warn({ trace_id: entry.context.traceId, span_id: entry.context.spanId,
                parent_span_id: entry.context.parentSpanId, duration_ms: Math.round(elapsed),
                route: request.routeOptions.url || 'unmatched', status_code: reply.statusCode },
            'Request failed or exceeded the slow request threshold');
        }
    });
}
