import { createHash, timingSafeEqual } from 'node:crypto';
import { FastifyInstance, FastifyRequest } from 'fastify';

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
type Series = { method: string; route: string; status: string; count: number; sum: number; buckets: number[] };

const escapeLabel = (value: string) => value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const digest = (value: string) => createHash('sha256').update(value).digest();

export function validMetricsToken(header: string | undefined, secret: string): boolean {
    if (!header || header.length > 1024 || secret.length < 32 || !header.startsWith('Bearer ')) return false;
    return timingSafeEqual(digest(header.slice(7)), digest(secret));
}

/** Route templates are bounded and never include query strings or parameter values. */
export class HttpMetrics {
    private readonly series = new Map<string, Series>();

    observe(method: string, route: string | undefined, status: number, seconds: number) {
        if (!Number.isFinite(seconds) || seconds < 0) return;
        let labels = { method: METHODS.has(method) ? method : 'OTHER', route: route?.slice(0, 200) || 'unmatched',
            status: status >= 100 && status <= 599 ? `${Math.floor(status / 100)}xx` : 'other' };
        let key = JSON.stringify(labels);
        if (!this.series.has(key) && this.series.size >= 512) {
            labels = { method: 'OTHER', route: 'overflow', status: 'other' };
            key = JSON.stringify(labels);
        }
        let entry = this.series.get(key);
        if (!entry) {
            entry = { ...labels, count: 0, sum: 0, buckets: BUCKETS.map(() => 0) };
            this.series.set(key, entry);
        }
        entry.count++;
        entry.sum += seconds;
        BUCKETS.forEach((bound, index) => { if (seconds <= bound) entry!.buckets[index]++; });
    }

    render(): string {
        const lines = [
            '# HELP zynclick_http_requests_total Completed HTTP requests.',
            '# TYPE zynclick_http_requests_total counter',
            '# HELP zynclick_http_request_duration_seconds HTTP response duration in seconds.',
            '# TYPE zynclick_http_request_duration_seconds histogram',
        ];
        for (const entry of this.series.values()) {
            const labels = `method="${escapeLabel(entry.method)}",route="${escapeLabel(entry.route)}",status="${entry.status}"`;
            lines.push(`zynclick_http_requests_total{${labels}} ${entry.count}`);
            BUCKETS.forEach((bound, index) => lines.push(`zynclick_http_request_duration_seconds_bucket{${labels},le="${bound}"} ${entry.buckets[index]}`));
            lines.push(`zynclick_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${entry.count}`,
                `zynclick_http_request_duration_seconds_sum{${labels}} ${entry.sum}`,
                `zynclick_http_request_duration_seconds_count{${labels}} ${entry.count}`);
        }
        const memory = process.memoryUsage();
        lines.push('# TYPE zynclick_process_uptime_seconds gauge', `zynclick_process_uptime_seconds ${process.uptime()}`,
            '# TYPE zynclick_process_resident_memory_bytes gauge', `zynclick_process_resident_memory_bytes ${memory.rss}`,
            '# TYPE zynclick_process_heap_used_bytes gauge', `zynclick_process_heap_used_bytes ${memory.heapUsed}`);
        return lines.join('\n') + '\n';
    }
}

export function registerHttpMetrics(app: FastifyInstance, secret = process.env.METRICS_BEARER_TOKEN || '') {
    if (secret && secret.length < 32) throw new Error('METRICS_BEARER_TOKEN must contain at least 32 characters');
    const metrics = new HttpMetrics();
    const starts = new WeakMap<FastifyRequest, bigint>();
    app.addHook('onRequest', async request => { starts.set(request, process.hrtime.bigint()); });
    app.addHook('onResponse', async (request, reply) => {
        const start = starts.get(request);
        if (start === undefined || request.routeOptions.url === '/metrics') return;
        metrics.observe(request.method, request.routeOptions.url, reply.statusCode,
            Number(process.hrtime.bigint() - start) / 1e9);
    });
    app.get('/metrics', async (request, reply) => {
        if (!secret) return reply.code(404).send();
        if (!validMetricsToken(request.headers.authorization, secret)) {
            return reply.code(401).header('WWW-Authenticate', 'Bearer').send();
        }
        return reply.header('Cache-Control', 'no-store').type('text/plain; version=0.0.4; charset=utf-8').send(metrics.render());
    });
}
