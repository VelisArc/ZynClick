import { createHmac, timingSafeEqual } from 'node:crypto';

/** Server-side client. Supply a current access token from your authenticated session. */
export interface ClientOptions {
    origin: string;
    getAccessToken: () => string | Promise<string>;
    fetch?: typeof globalThis.fetch;
    timeoutMs?: number;
    /** Additional attempts for idempotent operations, from 0 to 5. */
    retries?: number;
}

export interface RequestOptions { signal?: AbortSignal }
export interface ConversionInput { campaignId: string; clickId: string; externalId: string; valueMinor: number }
export interface Conversion {
    id: string;
    click_id: string;
    external_id: string;
    value_minor: number;
    created_at: string;
}
export interface ConversionResult { created: boolean; conversion: Conversion }
export interface ConversionBatchItemResult {
    index: number;
    status: 200 | 201 | 404 | 409 | 422;
    conversion?: Conversion;
}
export interface ConversionPage {
    campaign: { id: string; conversion_tracking_since: string | null };
    currency: 'INR';
    count: number;
    value_minor: number;
    items: Conversion[];
    next_cursor: string | null;
}
export interface ConversionKey {
    id: string; name: string; created_at: string; expires_at: string; revoked_at: string | null;
}
export interface IssuedConversionKey extends ConversionKey { token: string }
export interface WebhookEndpoint { id: string; url: string; enabled: boolean; created_at: string; updated_at: string }
export interface WebhookDelivery {
    id: string; conversion_id: string; status: 'PENDING' | 'PROCESSING' | 'RETRY' | 'DELIVERED' | 'DEAD';
    attempts: number; next_attempt_at: string | null; last_error: string | null;
    delivered_at: string | null; created_at: string;
}
export interface WebhookDeliveryPage { items: WebhookDelivery[]; next_cursor: string | null }

/** Verify the exact raw request body before parsing it. Rejects stale signatures. */
export function verifyConversionWebhook(secret: string, body: string | Uint8Array, signature: string,
    options: { nowSeconds?: number; toleranceSeconds?: number } = {}): boolean {
    const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(signature);
    const tolerance = options.toleranceSeconds ?? 300;
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!match || !secret || !Number.isSafeInteger(tolerance) || tolerance < 0 || tolerance > 3600 ||
        !Number.isSafeInteger(now) || Math.abs(now - Number(match[1])) > tolerance) return false;
    const expected = createHmac('sha256', secret).update(match[1] + '.').update(body).digest();
    return timingSafeEqual(expected, Buffer.from(match[2], 'hex'));
}
export interface PerformanceMetrics {
    date: string; impressions: number; clicks: number; conversions: number; convertedClicks: number;
    spendMinor: number; valueMinor: number; conversionRatePercent: number | null;
    costPerConversionMinor: number | null; returnOnAdSpend: number | null;
}
export interface ConversionPerformance {
    campaign: { id: string; title: string };
    period: { days: number; start: string; end: string; timezone: 'UTC' };
    totals: PerformanceMetrics;
    daily: PerformanceMetrics[];
}
export interface ConversionLag {
    campaign: { id: string; title: string };
    period: { days: number; start: string; end: string; timezone: 'UTC' };
    totals: { events: number; valueMinor: number; meanMs: number | null; invalidTimeEvents: number;
        medianBand: { minMs: number; maxMs: number | null } | null;
        p95Band: { minMs: number; maxMs: number | null } | null };
    bands: Array<{ id: string; minMs: number; maxMs: number | null; events: number; valueMinor: number }>;
}
export interface VariantComparisonRow {
    id: string; title: string; slot: 'A' | 'B' | 'C'; status: CampaignStatus;
    impressions: number; clicks: number; conversions: number; convertedClicks: number;
    spendMinor: number; valueMinor: number; ctrPercent: number | null;
    conversionRate: { rate: number; lower: number; upper: number } | null;
    costPerConversionMinor: number | null; returnOnAdSpend: number | null;
    ctrDeltaPoints: number | null; conversionDeltaPoints: number | null;
}
export interface VariantComparison {
    groupId: string; originCampaignId: string; baselineId: string;
    period: { days: number; end: string }; methodology: string; rows: VariantComparisonRow[];
}
export type TrafficReviewStatus = 'OPEN' | 'IN_REVIEW' | 'RESOLVED' | 'DISMISSED';
export interface TrafficEvidence {
    period: { start: string; endExclusive: string; days: number };
    flagged: boolean;
    thresholds: { repeatedClicksPerSource: number; minimumImpressionsForCtr: number; highCtrPercent: number };
    signal: { campaignId: string; title: string; impressions: number; clicks: number; ctrPercent: number | null;
        repeatedSources: number; excessClicks: number; signals: string[] } | null;
}
export interface TrafficReview {
    id: string; campaign_id: string; status: TrafficReviewStatus; version: number; snapshot: TrafficEvidence;
    opened_by: string; updated_by: string; created_at: string; updated_at: string; campaign: { title: string };
}
export interface TrafficReviewEvent {
    id: string; case_id: string; version: number; status: TrafficReviewStatus; note: string;
    snapshot: TrafficEvidence; actor_id: string; created_at: string;
}
export type CampaignStatus = 'DRAFT' | 'PENDING' | 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'REJECTED';
export type BillingModel = 'CPM' | 'CPC';
export interface InventoryDomainPolicy { allow: string[]; block: string[] }
export interface CampaignFrequencyPolicy {
    limit: number;
    windowSeconds: number;
    identity: 'VISITOR' | 'NETWORK';
    scope: 'CAMPAIGN' | 'AD_UNIT';
}
export interface CampaignDailySpend {
    id: string; day: string; currency: 'INR'; limit: number | null; spent: number; remaining: number | null;
}
export interface PortfolioOptions extends RequestOptions {
    days?: number;
    limit?: number;
    after?: string;
    status?: CampaignStatus;
    billingModel?: BillingModel;
    /** ISO timestamp used to keep the reporting window stable across pages. */
    asOf?: string;
}
export interface PortfolioRow {
    id: string; title: string; status: CampaignStatus; billing_model: BillingModel;
    budget: number; spent: number; impressions: number; clicks: number;
    billed: number; ctr_percent: number; ecpm: number;
}
export interface PortfolioPage {
    period: { start: string; end: string; days: number };
    permissions: { can_pause: boolean };
    rows: PortfolioRow[];
    next_cursor: string | null;
}
export interface SupportMessage { id: string; sender_role: string; body: string; created_at: string }
export interface SupportPage {
    ticket: { id: string; subject: string; message: string; status: string; created_at: string };
    messages: SupportMessage[];
    next_cursor: string | null;
}

export type AlertKind = 'BUDGET_PERCENT' | 'CTR_BELOW' | 'NO_IMPRESSIONS';
export interface CampaignAlertRule {
    id: string; campaign_id: string; kind: AlertKind; threshold: number | null;
    window_days: number; min_impressions: number; enabled: boolean; version: number;
    created_at: string; updated_at: string;
}
export interface CampaignAlertRuleInput {
    kind: AlertKind; threshold: number | null; windowDays: number; minImpressions: number; enabled: boolean;
}
export interface CampaignAlertEvent {
    id: string; rule_id: string; day_key: string; observed: number; message: string;
    created_at: string; read_at: string | null;
    rule: { kind: AlertKind; campaign: { id: string; title: string } };
}
export interface DeliveryWindow { day: number; start: number; end: number }
export interface DeliverySchedule { timezone: string; windows: DeliveryWindow[] }
export interface BulkScheduleChange { id: string; revision: string; schedule: DeliverySchedule | null }
export interface CampaignForecastInput {
    budget: number; bid: number; billingModel: BillingModel; ctrPercent: number; days: number;
    dailyImpressionCap?: number;
}
export type MaintenanceJobName =
    'pending_deposits' | 'cashfree_payouts' | 'elapsed_campaigns' | 'upload_assets' | 'conversion_webhooks' | 'campaign_alerts';
export type AccountExportSection =
    'profile' | 'campaigns' | 'websites' | 'ad_units' | 'transactions' |
    'payment_methods' | 'support_tickets' | 'support_messages' | 'conversions' | 'conversion_keys' |
    'webhook_endpoints' | 'webhook_deliveries' | 'support_article_feedback' | 'activity';

export class ZynClickApiError extends Error {
    constructor(public readonly status: number, message: string, public readonly retryAfterMs?: number) {
        super(message);
        this.name = 'ZynClickApiError';
    }
}

function integerOption(value: number, min: number, max: number, name: string): number {
    if (!Number.isInteger(value) || value < min || value > max) throw new RangeError('Invalid ' + name);
    return value;
}

function segment(id: string): string {
    if (!/^[A-Za-z0-9_:-]{1,128}$/.test(id)) throw new TypeError('Invalid resource ID');
    return encodeURIComponent(id);
}

function retryDelay(header: string | null): number | undefined {
    if (!header) return undefined;
    const seconds = /^\d+$/.test(header.trim()) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(signal.reason); return; }
        const onAbort = () => { clearTimeout(timer); reject(signal?.reason); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

async function readJson(response: Response): Promise<unknown> {
    // Bound memory usage even when the server omits Content-Length.
    const maximum = 4 * 1024 * 1024;
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Empty API response');
    const decoder = new TextDecoder();
    let size = 0;
    let body = '';
    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > maximum) throw new Error('API response exceeds size limit');
            body += decoder.decode(chunk.value, { stream: true });
        }
        body += decoder.decode();
        return JSON.parse(body) as unknown;
    } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
    } finally { reader.releaseLock(); }
}

export class ZynClickClient {
    private readonly origin: string;
    private readonly fetcher: typeof globalThis.fetch;
    private readonly timeoutMs: number;
    private readonly retries: number;
    private readonly token: ClientOptions['getAccessToken'];

    constructor(options: ClientOptions) {
        const url = new URL(options.origin);
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
            url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
            throw new TypeError('origin must be an HTTPS origin or a loopback HTTP origin');
        }
        this.origin = url.origin;
        this.fetcher = options.fetch ?? globalThis.fetch;
        this.token = options.getAccessToken;
        this.timeoutMs = integerOption(options.timeoutMs ?? 15000, 1, 120000, 'timeoutMs');
        this.retries = integerOption(options.retries ?? 2, 0, 5, 'retries');
    }

    private async request<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, query: URLSearchParams,
        body: unknown, idempotent: boolean, signal?: AbortSignal): Promise<T> {
        const url = new URL(path, this.origin);
        url.search = query.toString();
        const serialized = body === undefined ? undefined : JSON.stringify(body);
        for (let attempt = 0; ; attempt++) {
            signal?.throwIfAborted();
            const token = await this.token();
            if (!token || /\s/.test(token)) throw new TypeError('A valid access token is required');
            const controller = new AbortController();
            const abort = () => controller.abort(signal?.reason);
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) abort();
            const timer = setTimeout(() => controller.abort(new Error('Request timed out')), this.timeoutMs);
            let delay: number | undefined;
            try {
                const response = await this.fetcher(url, {
                    method, redirect: 'error', credentials: 'omit', signal: controller.signal,
                    headers: { Accept: 'application/json', Authorization: 'Bearer ' + token,
                        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
                    ...(serialized === undefined ? {} : { body: serialized }),
                });
                const retryAfter = retryDelay(response.headers.get('retry-after'));
                if (!response.ok) {
                    let message = 'API request failed';
                    try {
                        const payload = await readJson(response) as { message?: unknown } | null;
                        if (typeof payload?.message === 'string') message = payload.message.slice(0, 500);
                    } catch { /* Preserve the HTTP status for non-JSON errors. */ }
                    if (idempotent && attempt < this.retries && [429, 502, 503, 504].includes(response.status)) {
                        // Do not retry earlier than the server requests.
                        if (retryAfter !== undefined && retryAfter > 30000) {
                            throw new ZynClickApiError(response.status, message, retryAfter);
                        }
                        delay = retryAfter ?? Math.random() * Math.min(5000, 250 * 2 ** attempt);
                    } else throw new ZynClickApiError(response.status, message, retryAfter);
                } else {
                    const payload = await readJson(response) as { success?: unknown; data?: T } | null;
                    if (!payload || typeof payload !== 'object' || payload.success !== true || !('data' in payload)) {
                        throw new Error('Invalid API response envelope');
                    }
                    return payload.data as T;
                }
            } catch (error) {
                if (signal?.aborted) throw signal.reason;
                // Retry transport failures only. Invalid responses and HTTP errors remain visible.
                if (idempotent && attempt < this.retries &&
                    (error instanceof TypeError || controller.signal.aborted)) {
                    delay = Math.random() * Math.min(5000, 250 * 2 ** attempt);
                } else throw error;
            } finally {
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
            }
            await sleep(delay ?? 0, signal);
        }
    }

    campaignDailySpend(campaignId: string, options: RequestOptions = {}) {
        return this.request<CampaignDailySpend>('GET', '/api/campaigns/' + segment(campaignId) + '/daily-spend-limit',
            new URLSearchParams(), undefined, true, options.signal);
    }

    setCampaignDailySpendLimit(campaignId: string, limit: number | null, options: RequestOptions = {}) {
        if (limit !== null && (!Number.isFinite(limit) || limit <= 0 || limit > 1_000_000_000 ||
            Number(limit.toFixed(2)) !== limit)) throw new RangeError('Invalid daily spend limit');
        return this.request<{ id: string; limit: number | null }>('PUT',
            '/api/campaigns/' + segment(campaignId) + '/daily-spend-limit',
            new URLSearchParams(), { limit }, false, options.signal);
    }

    inventoryDomainPolicy(campaignId: string, options: RequestOptions = {}) {
        return this.request<{ id: string; policy: InventoryDomainPolicy; invalid: boolean }>('GET',
            '/api/campaigns/' + segment(campaignId) + '/inventory-domain-policy',
            new URLSearchParams(), undefined, true, options.signal);
    }

    setInventoryDomainPolicy(campaignId: string, policy: InventoryDomainPolicy, options: RequestOptions = {}) {
        return this.request<{ id: string; policy: InventoryDomainPolicy; invalid: boolean }>('PUT',
            '/api/campaigns/' + segment(campaignId) + '/inventory-domain-policy',
            new URLSearchParams(), policy, false, options.signal);
    }

    campaignFrequencyPolicy(campaignId: string, options: RequestOptions = {}) {
        return this.request<{ id: string; policy: CampaignFrequencyPolicy | null; invalid: boolean }>('GET',
            '/api/campaigns/' + segment(campaignId) + '/frequency-policy',
            new URLSearchParams(), undefined, true, options.signal);
    }

    setCampaignFrequencyPolicy(campaignId: string, policy: CampaignFrequencyPolicy | null, options: RequestOptions = {}) {
        return this.request<{ id: string; policy: CampaignFrequencyPolicy | null; invalid: boolean }>('PUT',
            '/api/campaigns/' + segment(campaignId) + '/frequency-policy',
            new URLSearchParams(), { policy }, false, options.signal);
    }

    setConversionTracking(campaignId: string, enabled: boolean, options: RequestOptions = {}) {
        return this.request<{ id: string; conversion_tracking_since: string | null }>(
            'PATCH', '/api/campaigns/' + segment(campaignId) + '/conversion-tracking',
            new URLSearchParams(), { enabled }, false, options.signal);
    }

    /** Reuse externalId and identical input for every retry of the same conversion. */
    recordConversion(input: ConversionInput, options: RequestOptions = {}) {
        return this.request<ConversionResult>('POST', '/api/conversions', new URLSearchParams(), input, true, options.signal);
    }

    /** Reuse the same external IDs and values when retrying a batch. */
    recordConversions(items: ConversionInput[], options: RequestOptions = {}) {
        integerOption(items.length, 1, 40, 'batch size');
        return this.request<{ results: ConversionBatchItemResult[] }>('POST', '/api/conversions/batch',
            new URLSearchParams(), { items }, true, options.signal);
    }

    /** Streams bounded batches and returns indices relative to the supplied iterable. */
    async *recordConversionBatches(items: Iterable<ConversionInput>, options: RequestOptions = {}):
        AsyncGenerator<ConversionBatchItemResult> {
        let batch: ConversionInput[] = [];
        let offset = 0;
        const send = async (values: ConversionInput[], start: number) => {
            const response = await this.recordConversions(values, options);
            if (!Array.isArray(response.results) || response.results.length !== values.length ||
                response.results.some((item, index) => item.index !== index)) throw new Error('Invalid conversion batch response');
            return response.results.map(item => ({ ...item, index: start + item.index }));
        };
        for (const item of items) {
            options.signal?.throwIfAborted();
            batch.push(item);
            if (batch.length === 40) {
                for (const result of await send(batch, offset)) yield result;
                offset += batch.length;
                batch = [];
            }
        }
        if (batch.length) for (const result of await send(batch, offset)) yield result;
    }

    conversions(campaignId: string, options: RequestOptions & { limit?: number; cursor?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.cursor) query.set('cursor', options.cursor);
        return this.request<ConversionPage>('GET', '/api/campaigns/' + segment(campaignId) + '/conversions',
            query, undefined, true, options.signal);
    }

    conversionLag(campaignId: string, options: RequestOptions & { days?: number } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 90, 'days')));
        return this.request<ConversionLag>('GET', '/api/campaigns/' + segment(campaignId) + '/conversion-lag',
            query, undefined, true, options.signal);
    }

    conversionPerformance(campaignId: string, options: RequestOptions & { days?: number } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 90, 'days')));
        return this.request<ConversionPerformance>('GET', '/api/campaigns/' + segment(campaignId) + '/conversion-performance',
            query, undefined, true, options.signal);
    }

    variantComparison(campaignId: string, options: RequestOptions & { days?: number } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 90, 'days')));
        return this.request<VariantComparison>('GET', '/api/campaigns/' + segment(campaignId) + '/creative-variants/comparison',
            query, undefined, true, options.signal);
    }

    trafficReviews(options: RequestOptions & { limit?: number; after?: string; status?: TrafficReviewStatus; campaignId?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        for (const key of ['after', 'status', 'campaignId'] as const) if (options[key]) query.set(key, options[key]);
        return this.request<{ items: TrafficReview[]; next_cursor: string | null }>('GET',
            '/api/admin/traffic-quality/cases', query, undefined, true, options.signal);
    }

    trafficReview(id: string, options: RequestOptions & { limit?: number; beforeVersion?: number } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.beforeVersion !== undefined) query.set('beforeVersion', String(integerOption(options.beforeVersion, 1, Number.MAX_SAFE_INTEGER, 'beforeVersion')));
        return this.request<{ review: TrafficReview; events: TrafficReviewEvent[]; next_before_version: number | null }>(
            'GET', '/api/admin/traffic-quality/cases/' + segment(id), query, undefined, true, options.signal);
    }

    openTrafficReview(campaignId: string, days: number, note: string, options: RequestOptions = {}) {
        integerOption(days, 1, 7, 'days');
        return this.request<{ id: string; version: number; status: TrafficReviewStatus }>('POST',
            '/api/admin/traffic-quality/cases', new URLSearchParams(), { campaignId, days, note }, false, options.signal);
    }

    updateTrafficReview(id: string, input: { expectedVersion: number; status?: TrafficReviewStatus; refreshDays?: number; note: string },
        options: RequestOptions = {}) {
        return this.request<{ id: string; version: number; status: TrafficReviewStatus }>('PATCH',
            '/api/admin/traffic-quality/cases/' + segment(id), new URLSearchParams(), input, false, options.signal);
    }

    listConversionKeys(options: RequestOptions = {}) {
        return this.request<ConversionKey[]>('GET', '/api/conversion-keys', new URLSearchParams(), undefined, true, options.signal);
    }

    /** The token is returned once. Creation is deliberately not retried automatically. */
    issueConversionKey(name: string, days: number, options: RequestOptions = {}) {
        integerOption(days, 1, 365, 'days');
        return this.request<IssuedConversionKey>('POST', '/api/conversion-keys',
            new URLSearchParams(), { name, days }, false, options.signal);
    }

    revokeConversionKey(id: string, options: RequestOptions = {}) {
        return this.request<{ id: string }>('DELETE', '/api/conversion-keys/' + segment(id),
            new URLSearchParams(), undefined, true, options.signal);
    }

    webhookEndpoint(options: RequestOptions = {}) {
        return this.request<WebhookEndpoint | null>('GET', '/api/webhooks/conversions',
            new URLSearchParams(), undefined, true, options.signal);
    }

    configureWebhook(url: string, enabled: boolean, options: RequestOptions = {}) {
        return this.request<{ endpoint: WebhookEndpoint; secret?: string }>('PUT', '/api/webhooks/conversions',
            new URLSearchParams(), { url, enabled }, false, options.signal);
    }

    rotateWebhookSecret(options: RequestOptions = {}) {
        return this.request<{ secret: string }>('POST', '/api/webhooks/conversions/rotate-secret',
            new URLSearchParams(), undefined, false, options.signal);
    }

    testWebhook(options: RequestOptions = {}) {
        return this.request<{ status: number; delivered: boolean }>('POST', '/api/webhooks/conversions/test',
            new URLSearchParams(), undefined, false, options.signal);
    }

    webhookDeliveries(options: RequestOptions & { limit?: number; cursor?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.cursor) query.set('cursor', options.cursor);
        return this.request<WebhookDeliveryPage>('GET', '/api/webhooks/conversions/deliveries',
            query, undefined, true, options.signal);
    }

    replayWebhookDelivery(id: string, options: RequestOptions = {}) {
        if (!/^[A-Za-z0-9_:-]{1,128}$/.test(id)) throw new TypeError('Invalid delivery ID');
        return this.request<{ id: string }>('POST', '/api/webhooks/conversions/deliveries/' + encodeURIComponent(id) + '/replay',
            new URLSearchParams(), undefined, false, options.signal);
    }

    portfolio(options: PortfolioOptions = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 365, 'days')));
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        for (const key of ['after', 'status', 'billingModel', 'asOf'] as const) {
            if (options[key] !== undefined) query.set(key, options[key]);
        }
        return this.request<PortfolioPage>('GET', '/api/analytics/portfolio', query, undefined, true, options.signal);
    }

    async *portfolioRows(options: PortfolioOptions = {}): AsyncGenerator<PortfolioRow> {
        let after = options.after;
        let asOf = options.asOf;
        const seen = new Set<string>(after ? [after] : []);
        for (;;) {
            const page = await this.portfolio({ ...options, after, asOf });
            asOf ??= page.period.end;
            for (const row of page.rows) yield row;
            if (!page.next_cursor) return;
            if (seen.has(page.next_cursor)) throw new Error('Repeated portfolio cursor');
            seen.add(page.next_cursor);
            after = page.next_cursor;
        }
    }

    supportMessages(ticketId: string, options: RequestOptions & { limit?: number; cursor?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 50, 'limit')));
        if (options.cursor) query.set('cursor', options.cursor);
        return this.request<SupportPage>('GET', '/api/support/tickets/' + segment(ticketId) + '/messages',
            query, undefined, true, options.signal);
    }

    /** Persist requestKey (UUID) with the reply before sending and reuse it on retries. */
    replyToSupport(ticketId: string, body: string, requestKey: string, options: RequestOptions = {}) {
        return this.request<SupportMessage>('POST', '/api/support/tickets/' + segment(ticketId) + '/messages',
            new URLSearchParams(), { body, request_key: requestKey }, true, options.signal);
    }

    campaignAlertRules(campaignId: string, options: RequestOptions = {}) {
        return this.request<CampaignAlertRule[]>('GET', '/api/campaigns/' + segment(campaignId) + '/alert-rules',
            new URLSearchParams(), undefined, true, options.signal);
    }

    setCampaignAlertRule(campaignId: string, input: CampaignAlertRuleInput, options: RequestOptions = {}) {
        integerOption(input.windowDays, 1, 7, 'windowDays');
        integerOption(input.minImpressions, 1, 1000000, 'minImpressions');
        return this.request<CampaignAlertRule>('PUT', '/api/campaigns/' + segment(campaignId) + '/alert-rules',
            new URLSearchParams(), input, false, options.signal);
    }

    campaignAlerts(options: RequestOptions & { limit?: number; cursor?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.cursor) query.set('cursor', options.cursor);
        return this.request<{ items: CampaignAlertEvent[]; unread: number; next_cursor: string | null }>(
            'GET', '/api/campaign-alerts', query, undefined, true, options.signal);
    }

    markCampaignAlertRead(alertId: string, options: RequestOptions = {}) {
        return this.request<{ read: boolean }>('POST', '/api/campaign-alerts/' + segment(alertId) + '/read',
            new URLSearchParams(), undefined, true, options.signal);
    }

    deliverySchedule(campaignId: string, options: RequestOptions = {}) {
        return this.request<{ id: string; schedule: DeliverySchedule | null; invalid: boolean }>(
            'GET', '/api/campaigns/' + segment(campaignId) + '/delivery-schedule',
            new URLSearchParams(), undefined, true, options.signal);
    }

    setDeliverySchedule(campaignId: string, schedule: DeliverySchedule, options: RequestOptions = {}) {
        return this.request<{ id: string; schedule: DeliverySchedule | null; invalid: boolean }>(
            'PUT', '/api/campaigns/' + segment(campaignId) + '/delivery-schedule',
            new URLSearchParams(), schedule, false, options.signal);
    }

    deleteDeliverySchedule(campaignId: string, options: RequestOptions = {}) {
        return this.request<{ id: string; schedule: null; invalid: boolean }>(
            'DELETE', '/api/campaigns/' + segment(campaignId) + '/delivery-schedule',
            new URLSearchParams(), undefined, true, options.signal);
    }

    previewDeliverySchedule(schedule: DeliverySchedule, options: RequestOptions & { from?: string; days?: number } = {}) {
        const body: { schedule: DeliverySchedule; from?: string; days?: number } = { schedule };
        if (options.from !== undefined) body.from = options.from;
        if (options.days !== undefined) body.days = integerOption(options.days, 1, 14, 'days');
        return this.request<Record<string, unknown>>('POST', '/api/campaigns/delivery-schedule/preview',
            new URLSearchParams(), body, true, options.signal);
    }

    previewBulkDeliverySchedule(ids: string[], schedule: DeliverySchedule | null, options: RequestOptions = {}) {
        integerOption(ids.length, 1, 25, 'campaign selection');
        return this.request<{ items: Array<Record<string, unknown>>; schedule: DeliverySchedule | null; preview: Record<string, unknown> | null }>(
            'POST', '/api/campaigns/bulk-delivery-schedule/preview',
            new URLSearchParams(), { ids, schedule }, true, options.signal);
    }

    applyBulkDeliverySchedule(changes: BulkScheduleChange[], options: RequestOptions = {}) {
        integerOption(changes.length, 1, 25, 'schedule changes');
        return this.request<{ results: Array<{ id: string; success: boolean; message?: string; revision?: string; previous?: DeliverySchedule | null }>;
            cacheInvalidated: boolean; auditFailures: string[] }>(
            'POST', '/api/campaigns/bulk-delivery-schedule/apply',
            new URLSearchParams(), { changes }, false, options.signal);
    }

    campaignPacing(campaignId: string, options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('GET', '/api/campaigns/' + segment(campaignId) + '/pacing',
            new URLSearchParams(), undefined, true, options.signal);
    }

    campaignInsights(campaignId: string, options: RequestOptions & { days?: number } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 365, 'days')));
        return this.request<Record<string, unknown>>('GET', '/api/campaigns/' + segment(campaignId) + '/insights',
            query, undefined, true, options.signal);
    }

    forecastCampaign(input: CampaignForecastInput, options: RequestOptions = {}) {
        integerOption(input.days, 1, 365, 'days');
        return this.request<Record<string, unknown>>('POST', '/api/campaigns/forecast',
            new URLSearchParams(), input, true, options.signal);
    }

    creativePreflight(campaignId: string, options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('GET', '/api/campaigns/' + segment(campaignId) + '/creative-preflight',
            new URLSearchParams(), undefined, true, options.signal);
    }

    campaignHistory(campaignId: string, options: RequestOptions & { limit?: number; cursor?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 50, 'limit')));
        if (options.cursor) query.set('cursor', options.cursor);
        return this.request<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(
            'GET', '/api/campaigns/' + segment(campaignId) + '/history',
            query, undefined, true, options.signal);
    }

    submitCampaignForReview(campaignId: string, options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('POST', '/api/campaigns/' + segment(campaignId) + '/submit-review',
            new URLSearchParams(), undefined, false, options.signal);
    }

    bulkCampaignStatus(ids: string[], status: 'PAUSED' | 'ACTIVE', options: RequestOptions = {}) {
        integerOption(ids.length, 1, 25, 'campaign selection');
        return this.request<{ results: Array<{ id: string; success: boolean; message?: string }>; succeeded: number }>(
            'POST', '/api/campaigns/bulk-status',
            new URLSearchParams(), { ids, status }, false, options.signal);
    }

    publisherInventoryReport(options: RequestOptions & {
        days?: number; limit?: number; after?: string; websiteId?: string;
        state?: 'ALL' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED'; asOf?: string;
    } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 365, 'days')));
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        for (const key of ['after', 'websiteId', 'state', 'asOf'] as const) {
            if (options[key] !== undefined) query.set(key, options[key]);
        }
        return this.request<Record<string, unknown>>('GET', '/api/publishers/inventory-report',
            query, undefined, true, options.signal);
    }

    publisherUnitTrend(adUnitId: string, options: RequestOptions & { days?: number; asOf?: string } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 365, 'days')));
        if (options.asOf !== undefined) query.set('asOf', options.asOf);
        return this.request<Record<string, unknown>>('GET', '/api/publishers/inventory-report/' + segment(adUnitId) + '/daily',
            query, undefined, true, options.signal);
    }

    publisherUnitReport(options: RequestOptions & { days?: number; limit?: number; after?: string; asOf?: string } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 365, 'days')));
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.after !== undefined) query.set('after', options.after);
        if (options.asOf !== undefined) query.set('as_of', options.asOf);
        return this.request<Record<string, unknown>>('GET', '/api/publishers/reports/ad-units',
            query, undefined, true, options.signal);
    }

    setAdUnitDelivery(adUnitId: string, active: boolean, options: RequestOptions = {}) {
        return this.request<{ id: string; name: string; website_id: string; is_active: boolean; publisher_paused: boolean }>(
            'PATCH', '/api/publishers/ad-units/' + segment(adUnitId) + '/delivery',
            new URLSearchParams(), { active }, false, options.signal);
    }

    issueRtbToken(options: RequestOptions = {}) {
        return this.request<{ token: string; expires_in_seconds: number; scope: 'rtb:bid' }>(
            'POST', '/api/publishers/rtb-token', new URLSearchParams(), undefined, false, options.signal);
    }

    supportKnowledge(options: RequestOptions & { search?: string; category?: string; after?: string; limit?: number } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        for (const key of ['search', 'category', 'after'] as const) {
            if (options[key] !== undefined) query.set(key, options[key]);
        }
        return this.request<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(
            'GET', '/api/support/knowledge', query, undefined, true, options.signal);
    }

    supportKnowledgeArticle(id: string, options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('GET', '/api/support/knowledge/' + segment(id),
            new URLSearchParams(), undefined, true, options.signal);
    }

    rateSupportKnowledge(id: string, helpful: boolean, options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('POST', '/api/support/knowledge/' + segment(id) + '/feedback',
            new URLSearchParams(), { helpful }, false, options.signal);
    }

    securityActivity(options: RequestOptions & { limit?: number; cursor?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.cursor) query.set('cursor', options.cursor);
        return this.request<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(
            'GET', '/api/auth/security-activity', query, undefined, true, options.signal);
    }

    exportAccountSection(section: AccountExportSection, options: RequestOptions & { limit?: number; after?: string } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.after) query.set('after', options.after);
        return this.request<Record<string, unknown>>('GET', '/api/auth/data-export/' + segment(section),
            query, undefined, true, options.signal);
    }

    maintenanceDiagnostics(options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('GET', '/api/admin/maintenance',
            new URLSearchParams(), undefined, true, options.signal);
    }

    runMaintenanceJob(job: MaintenanceJobName, options: RequestOptions = {}) {
        return this.request<{ job: MaintenanceJobName; diagnostics: Record<string, unknown> }>(
            'POST', '/api/admin/maintenance/' + segment(job) + '/run',
            new URLSearchParams(), undefined, false, options.signal);
    }

    searchAuditLogs(options: RequestOptions & {
        limit?: number; cursor?: string; action?: string; entityType?: string;
        actorId?: string; from?: string; to?: string;
    } = {}) {
        const query = new URLSearchParams();
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        for (const key of ['cursor', 'action', 'entityType', 'actorId', 'from', 'to'] as const) {
            if (options[key] !== undefined) query.set(key, options[key]);
        }
        return this.request<{ items: Array<Record<string, unknown>>; next_cursor: string | null }>(
            'GET', '/api/admin/audit-logs', query, undefined, true, options.signal);
    }

    trafficQualityReport(options: RequestOptions & { days?: number; limit?: number; campaignId?: string } = {}) {
        const query = new URLSearchParams();
        if (options.days !== undefined) query.set('days', String(integerOption(options.days, 1, 7, 'days')));
        if (options.limit !== undefined) query.set('limit', String(integerOption(options.limit, 1, 100, 'limit')));
        if (options.campaignId) query.set('campaignId', options.campaignId);
        return this.request<Record<string, unknown>>('GET', '/api/admin/traffic-quality',
            query, undefined, true, options.signal);
    }

    supportQueueHealth(options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('GET', '/api/admin/support-tickets/queue-health',
            new URLSearchParams(), undefined, true, options.signal);
    }

    payoutDiagnostics(options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('GET', '/api/admin/operations/payouts',
            new URLSearchParams(), undefined, true, options.signal);
    }

    reconcilePayouts(options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('POST', '/api/admin/operations/payouts/reconcile',
            new URLSearchParams(), undefined, false, options.signal);
    }

    eventPipelineDiagnostics(options: RequestOptions = {}) {
        return this.request<Record<string, unknown>>('GET', '/api/admin/operations/event-pipeline',
            new URLSearchParams(), undefined, true, options.signal);
    }

    replayDeadDeliveryEvents(limit: number, options: RequestOptions = {}) {
        integerOption(limit, 1, 1000, 'limit');
        return this.request<Record<string, unknown>>('POST', '/api/admin/operations/event-pipeline/replay',
            new URLSearchParams(), { limit }, false, options.signal);
    }
}
