import { createHash, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { getReadiness } from '../services/readiness.service';

// This bridge is opt-in and uses a separate credential from user sessions.
// Never accept a missing or short key, including in development.
const key = process.env.AI_INTERNAL_API_KEY?.trim() || '';
const digest = (value: string) => createHash('sha256').update(value).digest();
const expected = digest(key);

async function authenticateBridge(request: FastifyRequest, reply: FastifyReply) {
    if (key.length < 32) {
        return reply.code(503).send({ error: 'AI bridge is not configured' });
    }
    const supplied = request.headers['x-zynclick-internal-key'];
    if (typeof supplied !== 'string' || !timingSafeEqual(expected, digest(supplied))) {
        return reply.code(401).send({ error: 'Unauthorized' });
    }
}

const text = z.string().trim().min(1).max(200);
const optionalText = text.nullable().optional();
const number = z.number().finite().nullable().optional();
const json = z.record(z.unknown()).nullable().optional();
const sinceSchema = z.object({ since: z.string().datetime({ offset: true }) }).strict();
const eventsSchema = sinceSchema.extend({ limit: z.number().int().min(1).max(1000).default(400) });
const idsSchema = z.object({ ids: z.array(text).min(1).max(1000) }).strict();
const feedbackSchema = z.object({
    event_type: z.enum(['impression', 'click', 'viewable_impression', 'conversion']),
    campaign_id: optionalText, ad_unit_id: optionalText, site_code: optionalText,
    slot: optionalText, country: optionalText, device_target: optionalText,
    platform: optionalText, model_variant: optionalText,
    predicted_ctr: number, trust_score: number, confidence: number, model_score: number,
    billed_amount: number, metadata: json,
}).strict();
const decisionSchema = z.object({
    request_id: optionalText, live_campaign_id: optionalText, shadow_campaign_id: optionalText,
    ad_unit_id: optionalText, site_code: optionalText, slot: optionalText, country: optionalText,
    device_target: optionalText, platform: optionalText, selection_mode: optionalText,
    live_combined_score: number, live_rule_score: number, live_model_score: number,
    live_predicted_ctr: number, live_trust_score: number, live_confidence: number,
    shadow_combined_score: number, shadow_model_score: number, shadow_predicted_ctr: number,
    shadow_trust_score: number, shadow_confidence: number,
    candidate_pool_size: z.number().int().nonnegative().nullable().optional(),
    shadow_pool_size: z.number().int().nonnegative().nullable().optional(),
    shadow_diverged: z.boolean().optional(), metadata: json,
}).strict();
const snapshotSchema = z.object({
    model_key: text, model_variant: text.optional(), source: text,
    state_version: z.number().int().nonnegative().nullable().optional(),
    events: z.number().finite().nonnegative().optional(),
    positives: z.number().finite().nonnegative().optional(),
    ctr: z.number().finite().min(0).max(1).optional(),
    bias: z.number().finite().optional(),
    weight_count: z.number().int().nonnegative().optional(),
    calibration_json: json, health_json: json, metadata: json,
}).strict();

function parseSince(value: string): Date | null {
    const date = new Date(value);
    const age = Date.now() - date.getTime();
    return Number.isFinite(age) && age >= -300000 && age <= 366 * 86400000 ? date : null;
}

function jsonInput(value: Record<string, unknown> | null | undefined) {
    return value == null ? undefined : value as Prisma.InputJsonValue;
}

export default async function aiInternalRoutes(app: FastifyInstance) {
    app.addHook('onRequest', authenticateBridge);
    const options = { bodyLimit: 65536 };
    app.get('/api/internal/ai/health', async (_request, reply) => {
        const state = await getReadiness(true);
        if (!state.ready) reply.code(503);
        return { ready: state.ready };
    });
    app.post('/api/internal/ai/campaigns', options, async (request, reply) => {
        const parsed = idsSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid campaign IDs' });
        return prisma.campaign.findMany({
            where: { id: { in: [...new Set(parsed.data.ids)] } },
            select: { id: true, category: true, platform: true, device_target: true, target_url: true },
        });
    });
    app.post('/api/internal/ai/feedback-events', options, async (request, reply) => {
        const parsed = eventsSchema.safeParse(request.body);
        const since = parsed.success ? parseSince(parsed.data.since) : null;
        if (!parsed.success || !since) return reply.code(400).send({ error: 'Invalid feedback query' });
        return prisma.optimizerFeedbackEvent.findMany({
            where: { created_at: { gte: since }, event_type: { in: ['click', 'impression'] },
                campaign_id: { not: null } },
            orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
            take: parsed.data.limit,
        });
    });
    app.post('/api/internal/ai/impression-stats', options, async (request, reply) => {
        const parsed = sinceSchema.safeParse(request.body);
        const since = parsed.success ? parseSince(parsed.data.since) : null;
        if (!since) return reply.code(400).send({ error: 'Invalid time range' });
        const [impressions, clicks, byCampaign] = await Promise.all([
            prisma.impression.count({ where: { created_at: { gte: since } } }),
            prisma.click.count({ where: { created_at: { gte: since } } }),
            prisma.impression.groupBy({ by: ['campaign_id'], where: { created_at: { gte: since } },
                _count: { _all: true }, orderBy: { _count: { campaign_id: 'desc' } }, take: 1000 }),
        ]);
        return { impressions, clicks, by_campaign: byCampaign.map(row => ({
            campaign_id: row.campaign_id, impressions: row._count._all,
        })) };
    });
    app.post('/api/internal/ai/optimizer-feedback', options, async (request, reply) => {
        const parsed = feedbackSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid feedback' });
        const { metadata, ...data } = parsed.data;
        return prisma.optimizerFeedbackEvent.create({ data: { ...data, metadata: jsonInput(metadata) },
            select: { id: true, created_at: true } });
    });
    app.post('/api/internal/ai/optimizer-decision', options, async (request, reply) => {
        const parsed = decisionSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid decision' });
        const { metadata, ...data } = parsed.data;
        return prisma.optimizerDecisionEvent.create({ data: { ...data, metadata: jsonInput(metadata) },
            select: { id: true, created_at: true } });
    });
    app.post('/api/internal/ai/model-snapshot', options, async (request, reply) => {
        const parsed = snapshotSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid snapshot' });
        const { calibration_json, health_json, metadata, ...data } = parsed.data;
        return prisma.optimizerModelSnapshot.create({ data: { ...data,
            calibration_json: jsonInput(calibration_json), health_json: jsonInput(health_json),
            metadata: jsonInput(metadata) }, select: { id: true, created_at: true } });
    });
}
