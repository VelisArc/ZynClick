import { analyzeReport } from '../services/report-insights.service';
import { deliveryScheduleSchema, DeliverySchedule, previewDeliverySchedule } from '../lib/delivery-schedule';
import { getDeliverySchedule, setDeliverySchedule } from '../services/campaign-delivery-schedule.service';
import { inventoryDomainPolicySchema } from '../lib/inventory-domain-policy';
import { getInventoryDomainPolicy, setInventoryDomainPolicy } from '../services/inventory-domain-policy.service';
import { campaignFrequencyPolicySchema } from '../lib/campaign-frequency-policy';
import { getCampaignFrequencyPolicy, setCampaignFrequencyPolicy } from '../services/campaign-frequency-policy.service';
import { dailySpendLimitSchemaValue, getCampaignDailySpend, setCampaignDailySpendLimit } from '../services/campaign-daily-spend.service';
import { AdCategory, CampaignBillingModel, CampaignStatus, InventoryPlatform } from '@prisma/client';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isCategoryAllowedForPlatform } from '../constants/ads';
import {
    CREATIVE_MODE_IMAGE_ONLY,
    CREATIVE_MODE_IMAGE_WITH_LINK,
    CREATIVE_MODES,
} from '../constants/campaign';
import { requireAdminOrAdvertiser } from '../middleware/auth';
import { JWTPayload } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import {
    createCampaign,
    getAdvertiserReport,
    getAdvertiserCampaigns,
    getAdvertiserCampaignPacing,
    getCampaignById,
    settleCampaign,
    updateCampaign,
} from '../services/campaign.service';
import {
    launchCampaignCreativeVariantPack,
    previewCampaignCreativeVariants,
} from '../services/campaign-variant.service';
import { writeAuditLog } from '../services/audit.service';
import { forecastCampaign } from '../services/campaign-forecast.service';
import { getCampaignHistory } from '../services/audit-search.service';
import { getCampaignInsights } from '../services/campaign-insights.service';
import { getCreativePreflight } from '../services/creative-preflight.service';
import { getVariantComparison } from '../services/variant-comparison.service';
import { variantComparisonCsv } from '../lib/variant-comparison';
import { ConversionError } from '../services/conversion-attribution.service';
import { apiResponse, getClientIP } from '../utils/helpers';
import { daysQuerySchema, idParamSchema, paginationQuerySchema } from '../utils/validation';

const adSizeSchema = z.string().trim().regex(/^\d{2,4}x\d{2,4}$/i, 'Invalid ad size');
const creativeModeSchema = z.enum(CREATIVE_MODES);
const lockedTemplateSchema = z
    .object({
        version: z.string().trim().min(1).max(40).optional(),
        format_key: z.enum(['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']).optional(),
        layout_key: z.string().trim().min(1).max(60).optional(),
        asset_mode: z.enum(['MEDIA', 'TEXT_ONLY']).optional(),
        size_label: adSizeSchema.optional(),
        locked_canvas_width: z.number().int().min(120).max(2400).optional(),
        custom_width: z.number().int().min(120).max(1920).optional(),
        custom_height: z.number().int().min(90).max(1600).optional(),
        sponsor_label: z.string().trim().min(1).max(60).optional(),
        brand_name: z.string().trim().min(1).max(120).optional(),
        headline: z.string().trim().min(1).max(200).optional(),
        secondary_title: z.string().trim().min(1).max(200).optional(),
        description: z.string().trim().min(1).max(500).optional(),
        cta_label: z.string().trim().min(1).max(40).optional(),
        render_text: z.boolean().optional(),
        text_position: z.enum(['AUTO', 'BELOW', 'SIDE', 'OVERLAY']).optional(),
        media_fit: z.enum(['COVER', 'CONTAIN']).optional(),
        preview_theme: z.string().trim().min(1).max(40).optional(),
        font_stack: z.string().trim().min(1).max(160).optional(),
    })
    .strict();
const campaignCreativePayloadSchema = z
    .object({
        ad_format: z.enum(['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']).optional(),
        primary_format: z.enum(['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']).optional(),
        enabled_formats: z
            .array(z.enum(['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']))
            .min(1)
            .max(3)
            .optional(),
        builder_mode: z.enum(['RECOMMENDED', 'MANUAL']).optional(),
        asset_mode: z.enum(['MEDIA', 'TEXT_ONLY']).optional(),
        layout: z.string().trim().min(1).max(60).optional(),
        card_style: z.string().trim().min(1).max(60).optional(),
        brand_name: z.string().trim().min(1).max(120).optional(),
        sponsor_label: z.string().trim().min(1).max(60).optional(),
        render_text: z.boolean().optional(),
        headline: z.string().trim().min(1).max(200).optional(),
        secondary_title: z.string().trim().min(1).max(200).optional(),
        description: z.string().trim().min(1).max(500).optional(),
        cta_label: z.string().trim().min(1).max(40).optional(),
        preview_theme: z.string().trim().min(1).max(40).optional(),
        multi_placement_mode: z.boolean().optional(),
        recommended_placement: z.string().trim().min(1).max(120).optional(),
        placement_hint: z.string().trim().min(1).max(120).optional(),
        custom_width: z.number().int().min(120).max(1920).optional(),
        custom_height: z.number().int().min(90).max(1600).optional(),
        text_position: z.enum(['AUTO', 'BELOW', 'SIDE', 'OVERLAY']).optional(),
        content_width: z.enum(['AUTO', 'FIT', 'ARTICLE', 'FULL']).optional(),
        content_balance: z.enum(['AUTO', 'BALANCED', 'IMAGE_LARGE', 'TEXT_LARGE']).optional(),
        media_fit: z.enum(['COVER', 'CONTAIN']).optional(),
        creative_mode: creativeModeSchema.optional(),
        media_type: z.enum(['IMAGE', 'GIF', 'VIDEO']).optional(),
        asset_pricing_tier: z.enum(['STANDARD', 'MOTION', 'PREMIUM_VIDEO']).optional(),
        asset_file_name: z.string().trim().min(1).max(160).optional(),
        format_notes: z.string().trim().min(1).max(240).optional(),
        template_lock: z.boolean().optional(),
        lock_render_mode: z.enum(['RESPONSIVE', 'POSTER_SCALE']).optional(),
        locked_canvas_width: z.number().int().min(120).max(2400).optional(),
        locked_template: lockedTemplateSchema.optional(),
    })
    .strict();

function isTextOnlyCreativePayload(
    payload: z.infer<typeof campaignCreativePayloadSchema> | undefined
) {
    return String(payload?.asset_mode || '')
        .trim()
        .toUpperCase() === 'TEXT_ONLY';
}

function textOnlyCreativeHasCopy(
    payload: z.infer<typeof campaignCreativePayloadSchema> | undefined
) {
    return [
        payload?.headline,
        payload?.secondary_title,
        payload?.description,
        payload?.cta_label,
        payload?.brand_name,
    ].some((value) => String(value || '').trim().length > 0);
}

const createCampaignSchema = z
    .object({
        title: z.string().min(2).max(200),
        description: z.string().max(500).optional(),
        target_url: z.string().url('Invalid target URL').optional(),
        image_url: z.string().url('Invalid image URL').optional(),
        creative_mode: creativeModeSchema.default(CREATIVE_MODE_IMAGE_ONLY),
        geo_target: z.array(z.string().length(2)).default([]),
        platform: z.nativeEnum(InventoryPlatform).default(InventoryPlatform.WEB),
        category: z.nativeEnum(AdCategory).default(AdCategory.GENERAL),
        device_target: z.enum(['ALL', 'MOBILE', 'DESKTOP', 'TABLET']).default('ALL'),
        budget: z.number().positive('Budget must be positive'),
        bid_amount: z.number().positive('Bid amount must be positive'),
        billing_model: z.nativeEnum(CampaignBillingModel).default(CampaignBillingModel.CPM),
        total_amount: z.number().positive('Total amount must be positive').optional(),
        expected_ctr: z.number().min(0).max(100).optional(),
        daily_impression_cap: z.number().int().positive().max(2000000000).optional(),
        schedule_mode: z.enum(['ONE_TIME', 'LONG_RUNNING']).default('ONE_TIME'),
        ad_size: adSizeSchema.default('300x250'),
        creative_payload: campaignCreativePayloadSchema.optional(),
        start_date: z.string().datetime(),
        end_date: z.string().datetime().optional(),
        accept_ad_policy: z.literal(true),
    })
    .superRefine((data, ctx) => {
        const textOnlyCreative = isTextOnlyCreativePayload(data.creative_payload);
        if (data.schedule_mode === 'ONE_TIME' && !data.end_date) {
            ctx.addIssue({
                path: ['end_date'],
                code: z.ZodIssueCode.custom,
                message: 'end_date is required for ONE_TIME campaign',
            });
        }

        if (
            data.start_date &&
            data.end_date &&
            new Date(data.end_date) <= new Date(data.start_date)
        ) {
            ctx.addIssue({
                path: ['end_date'],
                code: z.ZodIssueCode.custom,
                message: 'end_date must be greater than start_date',
            });
        }

        if (!isCategoryAllowedForPlatform(data.category, data.platform)) {
            ctx.addIssue({
                path: ['category'],
                code: z.ZodIssueCode.custom,
                message: `${data.category} is not allowed for ${data.platform} inventory`,
            });
        }

        if (!textOnlyCreative && !data.image_url) {
            ctx.addIssue({
                path: ['image_url'],
                code: z.ZodIssueCode.custom,
                message: 'Image URL is required unless text-only creative is enabled',
            });
        }

        if (textOnlyCreative && !textOnlyCreativeHasCopy(data.creative_payload)) {
            ctx.addIssue({
                path: ['creative_payload'],
                code: z.ZodIssueCode.custom,
                message: 'Text-only creative requires headline, description, CTA, or brand text',
            });
        }

        if (data.creative_mode === CREATIVE_MODE_IMAGE_WITH_LINK && !data.target_url) {
            ctx.addIssue({
                path: ['target_url'],
                code: z.ZodIssueCode.custom,
                message: 'Target URL is required for IMAGE_WITH_LINK creative mode',
            });
        }

        if (data.creative_mode === CREATIVE_MODE_IMAGE_ONLY && data.target_url) {
            ctx.addIssue({
                path: ['target_url'],
                code: z.ZodIssueCode.custom,
                message: 'Target URL is not allowed for IMAGE_ONLY creative mode',
            });
        }
        if (
            data.creative_mode === CREATIVE_MODE_IMAGE_ONLY &&
            data.billing_model === CampaignBillingModel.CPC
        ) {
            ctx.addIssue({
                path: ['billing_model'],
                code: z.ZodIssueCode.custom,
                message: 'CPC pricing is not allowed for IMAGE_ONLY creative mode',
            });
        }

        if (typeof data.total_amount === 'number') {
            const delta = Math.abs(data.total_amount - data.budget);
            if (delta > 0.01) {
                ctx.addIssue({
                    path: ['total_amount'],
                    code: z.ZodIssueCode.custom,
                    message: 'total_amount must match budget',
                });
            }
        }

        if (data.bid_amount > data.budget) {
            ctx.addIssue({
                path: ['bid_amount'],
                code: z.ZodIssueCode.custom,
                message: 'bid_amount cannot exceed total budget',
            });
        }
    });

const updateCampaignSchema = z
    .object({
        title: z.string().min(2).max(200).optional(),
        description: z.string().max(500).optional(),
        target_url: z.string().url().optional(),
        image_url: z.string().url().optional(),
        creative_mode: creativeModeSchema.optional(),
        geo_target: z.array(z.string().length(2)).optional(),
        platform: z.nativeEnum(InventoryPlatform).optional(),
        category: z.nativeEnum(AdCategory).optional(),
        device_target: z.enum(['ALL', 'MOBILE', 'DESKTOP', 'TABLET']).optional(),
        budget: z.number().nonnegative().optional(),
        bid_amount: z.number().positive().optional(),
        billing_model: z.nativeEnum(CampaignBillingModel).optional(),
        expected_ctr: z.number().min(0).max(100).optional(),
        daily_impression_cap: z.number().int().positive().max(2000000000).optional(),
        schedule_mode: z.enum(['ONE_TIME', 'LONG_RUNNING']).optional(),
        ad_size: adSizeSchema.optional(),
        creative_payload: campaignCreativePayloadSchema.optional(),
        status: z.enum(['DRAFT', 'PAUSED', 'ACTIVE']).optional(),
        start_date: z.string().datetime().optional(),
        end_date: z.string().datetime().optional(),
    })
    .superRefine((data, ctx) => {
        if (
            data.start_date &&
            data.end_date &&
            new Date(data.end_date) <= new Date(data.start_date)
        ) {
            ctx.addIssue({
                path: ['end_date'],
                code: z.ZodIssueCode.custom,
                message: 'end_date must be greater than start_date',
            });
        }

        if (
            data.category &&
            data.platform &&
            !isCategoryAllowedForPlatform(data.category, data.platform)
        ) {
            ctx.addIssue({
                path: ['category'],
                code: z.ZodIssueCode.custom,
                message: `${data.category} is not allowed for ${data.platform} inventory`,
            });
        }

        if (data.creative_mode === CREATIVE_MODE_IMAGE_ONLY && data.target_url) {
            ctx.addIssue({
                path: ['target_url'],
                code: z.ZodIssueCode.custom,
                message: 'Target URL is not allowed for IMAGE_ONLY creative mode',
            });
        }
        if (
            data.creative_mode === CREATIVE_MODE_IMAGE_ONLY &&
            data.billing_model === CampaignBillingModel.CPC
        ) {
            ctx.addIssue({
                path: ['billing_model'],
                code: z.ZodIssueCode.custom,
                message: 'CPC pricing is not allowed for IMAGE_ONLY creative mode',
            });
        }

        if (data.schedule_mode === 'ONE_TIME' && data.start_date && !data.end_date) {
            ctx.addIssue({
                path: ['end_date'],
                code: z.ZodIssueCode.custom,
                message: 'end_date is required for ONE_TIME campaign',
            });
        }
    });

const campaignVariantCountSchema = z.object({
    count: z.number().int().min(1).max(3).optional(),
});

export default async function campaignRoutes(fastify: FastifyInstance) {
    const schedulePreviewSchema = z.object({
        schedule: deliveryScheduleSchema,
        from: z.string().datetime({ offset: true }).refine(value => {
            const time = Date.parse(value);
            return time >= Date.UTC(2000, 0, 1) && time < Date.UTC(2100, 0, 1);
        }, 'Preview date must be between 2000 and 2100').optional(),
        days: z.number().int().min(1).max(14).default(7),
    }).strict();
    fastify.post('/api/campaigns/delivery-schedule/preview', {
        preHandler: [requireAdminOrAdvertiser, validateBody(schedulePreviewSchema)],
    }, async (request, reply) => {
        const input = schedulePreviewSchema.parse(request.body);
        return reply.send(apiResponse(previewDeliverySchedule(input.schedule, input.from ? new Date(input.from) : new Date(), input.days)));
    });
    fastify.get('/api/campaigns/:id/delivery-schedule', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const result = await getDeliverySchedule(id, (request.user as JWTPayload).id);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        return reply.send(apiResponse(result));
    });

    const updateSchedule = async (id: string, user: JWTPayload, schedule: DeliverySchedule | null) => {
        const result = await setDeliverySchedule(id, user.id, schedule);
        if (result) await writeAuditLog({ actor: user, action: 'campaign.delivery_schedule_updated',
            entityType: 'campaign', entityId: id, metadata: { timezone: schedule?.timezone ?? null,
                window_count: schedule?.windows.length ?? 0 } });
        return result;
    };
    fastify.put('/api/campaigns/:id/delivery-schedule', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateBody(deliveryScheduleSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const result = await updateSchedule(id, request.user as JWTPayload, request.body as DeliverySchedule);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        return reply.send(apiResponse(result));
    });
    fastify.delete('/api/campaigns/:id/delivery-schedule', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const result = await updateSchedule(id, request.user as JWTPayload, null);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        return reply.send(apiResponse(result));
    });
    fastify.get('/api/campaigns/:id/inventory-domain-policy', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const result = await getInventoryDomainPolicy(id, request.user.id);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
    });
    fastify.put('/api/campaigns/:id/inventory-domain-policy', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateBody(inventoryDomainPolicySchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const policy = request.body as z.infer<typeof inventoryDomainPolicySchema>;
        const result = await setInventoryDomainPolicy(id, request.user.id, policy);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        await writeAuditLog({ actor: request.user, action: 'campaign.inventory_domain_policy_updated',
            entityType: 'campaign', entityId: id,
            metadata: { allow_count: policy.allow.length, block_count: policy.block.length } });
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
    });
    fastify.get('/api/campaigns/:id/frequency-policy', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const result = await getCampaignFrequencyPolicy(id, request.user.id);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
    });
    fastify.put('/api/campaigns/:id/frequency-policy', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateBody(z.object({ policy: campaignFrequencyPolicySchema.nullable() }).strict())],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { policy } = request.body as { policy: z.infer<typeof campaignFrequencyPolicySchema> | null };
        const result = await setCampaignFrequencyPolicy(id, request.user.id, policy);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        await writeAuditLog({ actor: request.user, action: 'campaign.frequency_policy_updated',
            entityType: 'campaign', entityId: id, metadata: { policy } });
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
    });
    const dailySpendLimitBody = z.object({
        limit: z.number().finite().positive().max(dailySpendLimitSchemaValue)
            .refine(value => Number(value.toFixed(2)) === value, 'Use at most two decimal places').nullable(),
    }).strict();
    fastify.get('/api/campaigns/:id/daily-spend-limit', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const result = await getCampaignDailySpend(id, request.user.id);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
    });
    fastify.put('/api/campaigns/:id/daily-spend-limit', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateBody(dailySpendLimitBody)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { limit } = request.body as z.infer<typeof dailySpendLimitBody>;
        const result = await setCampaignDailySpendLimit(id, request.user.id, limit);
        if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
        await writeAuditLog({ actor: request.user, action: 'campaign.daily_spend_limit_updated',
            entityType: 'campaign', entityId: id, metadata: { limit } });
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
    });
    fastify.post('/api/campaigns/:id/submit-review', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const user = request.user as JWTPayload;
        const { id } = request.params as z.infer<typeof idParamSchema>;
        let campaign: Awaited<ReturnType<typeof updateCampaign>>;
        try {
            campaign = await updateCampaign(id, user.id, { status: CampaignStatus.PENDING });
        } catch (error) {
            const message = error instanceof Error ? error.message : '';
            if (message === 'Campaign not found or access denied') {
                return reply.code(404).send({ success: false, message: 'Campaign not found' });
            }
            if (message === 'Only draft or rejected campaigns can be submitted for review.' ||
                message === 'Settled campaign is read-only. Create a new campaign.') {
                return reply.code(409).send({ success: false, message });
            }
            request.log.error({ err: error, campaignId: id }, 'Campaign submission failed');
            return reply.code(500).send({ success: false, message: 'Campaign submission failed' });
        }
        await writeAuditLog({
            actor: { id: user.id, role: user.role },
            action: 'campaign.submitted_for_review', entityType: 'campaign', entityId: id,
            ip: getClientIP(request), userAgent: request.headers['user-agent'],
            metadata: { status: campaign.status },
        });
        return reply.header('Cache-Control', 'no-store').send(apiResponse(campaign));
    });
    fastify.get('/api/campaigns/:id/history', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateQuery(z.object({
            limit: z.coerce.number().int().min(1).max(50).default(20),
            cursor: z.string().min(1).max(512).optional(),
        }).strict())],
    }, async (request, reply) => {
        const user = request.user as JWTPayload;
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { limit, cursor } = request.query as { limit: number; cursor?: string };
        try {
            const history = await getCampaignHistory(id, user.id, limit, cursor);
            if (!history) return reply.code(404).send({ success: false, message: 'Campaign not found' });
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(history));
        } catch (error) {
            if (error instanceof Error && error.message === 'Invalid audit cursor') {
                return reply.code(400).send({ success: false, message: error.message });
            }
            throw error;
        }
    });
    const bulkStatusSchema = z.object({
        ids: z.array(z.string().min(1).max(128)).min(1).max(25)
            .refine(ids => new Set(ids).size === ids.length, 'Campaign IDs must be unique'),
        status: z.enum(['PAUSED', 'ACTIVE']),
    }).strict();
    fastify.post('/api/campaigns/bulk-status', {
        preHandler: [requireAdminOrAdvertiser, validateBody(bulkStatusSchema)],
    }, async (request, reply) => {
        const user = request.user as JWTPayload;
        const { ids, status } = request.body as z.infer<typeof bulkStatusSchema>;
        const expected = status === 'PAUSED' ? CampaignStatus.ACTIVE : CampaignStatus.PAUSED;
        const results: Array<{ id: string; success: boolean; message?: string }> = new Array(ids.length);
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(3, ids.length) }, async () => {
            while (next < ids.length) {
                const index = next++;
                const id = ids[index];
                try {
                    await updateCampaign(id, user.id, { status: status as CampaignStatus }, expected);
                    results[index] = { id, success: true };
                    await writeAuditLog({ actor: { id: user.id, role: user.role },
                        action: 'campaign.bulk_status_changed', entityType: 'campaign', entityId: id,
                        ip: getClientIP(request), userAgent: request.headers['user-agent'], metadata: { status } });
                } catch (error) {
                    if (!results[index]) {
                        const safeMessages = new Set([
                            'Campaign status changed. Refresh and retry.',
                            'Campaign not found or access denied',
                            'Settled campaign is read-only. Create a new campaign.',
                            'Expired campaigns cannot be resumed.',
                            'Campaign has no remaining budget.',
                            'Only paused campaigns can be resumed.',
                            'Only active campaigns can be paused.',
                        ]);
                        const message = error instanceof Error && safeMessages.has(error.message)
                            ? error.message : 'Campaign update failed. Refresh and retry.';
                        results[index] = { id, success: false, message };
                        request.log.warn({ err: error, campaignId: id }, 'Bulk campaign update failed');
                    }
                    else request.log.error({ err: error, campaignId: id }, 'Bulk campaign audit failed');
                }
            }
        }));
        return reply.send(apiResponse({ results, succeeded: results.filter(r => r.success).length }));
    });
    fastify.get('/api/campaigns/:id/creative-preflight', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        try {
            const result = await getCreativePreflight(request.user.id, id);
            if (!result) return reply.code(404).send({ success: false, message: 'Campaign not found' });
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) {
            request.log.error({ err: error }, 'Creative preflight failed');
            return reply.code(500).send({ success: false, message: 'Unable to inspect creative' });
        }
    });
    fastify.get(
        '/api/campaigns/:id/insights',
        { preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateQuery(daysQuerySchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { id } = request.params as z.infer<typeof idParamSchema>;
            const { days } = request.query as z.infer<typeof daysQuerySchema>;
            try {
                const insights = await getCampaignInsights(id, user.id, days);
                if (!insights) {
                    reply.status(404).send({ success: false, message: 'Campaign not found' });
                    return;
                }
                reply.header('Cache-Control', 'private, no-store').send(apiResponse(insights));
            } catch (error) {
                request.log.error({ err: error }, 'Failed to load campaign insights');
                reply.status(500).send({ success: false, message: 'Unable to load campaign insights' });
            }
        }
    );
    fastify.post(
        '/api/campaigns/forecast',
        { preHandler: [requireAdminOrAdvertiser, validateBody(z.object({
            budget: z.number().finite().positive().max(1e12),
            bid: z.number().finite().positive().max(1e12),
            billingModel: z.enum(['CPM', 'CPC']),
            ctrPercent: z.number().finite().min(0).max(100),
            days: z.number().int().min(1).max(365),
            dailyImpressionCap: z.number().int().positive().max(2000000000).optional(),
        }).strict())] },
        async (request, reply) => {
            reply.send(apiResponse(forecastCampaign(request.body as Parameters<typeof forecastCampaign>[0])));
        }
    );
    fastify.post(
        '/api/campaigns',
        { preHandler: [requireAdminOrAdvertiser, validateBody(createCampaignSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const data = request.body as z.infer<typeof createCampaignSchema>;

                const campaign = await createCampaign(user.id, {
                    ...data,
                    geo_target: data.geo_target.map((country) => country.toUpperCase()),
                    start_date: data.start_date ? new Date(data.start_date) : undefined,
                    end_date: data.end_date ? new Date(data.end_date) : undefined,
                });
                const status = String(campaign.status || '').toUpperCase();
                const message =
                    status === 'ACTIVE'
                        ? 'Campaign created and activated'
                        : status === 'PENDING'
                          ? 'Campaign submitted for admin review'
                          : 'Campaign rejected by policy checks';
                const action =
                    status === 'ACTIVE'
                        ? 'campaign.created_active'
                        : status === 'PENDING'
                          ? 'campaign.submitted_for_review'
                          : status === 'REJECTED'
                            ? 'campaign.rejected_by_policy'
                            : 'campaign.created';
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action,
                    entityType: 'campaign',
                    entityId: campaign.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        title: campaign.title,
                        status,
                        platform: campaign.platform,
                        category: campaign.category,
                        billing_model: campaign.billing_model,
                        budget: campaign.budget,
                        bid_amount: campaign.bid_amount,
                    },
                });
                reply.status(201).send(apiResponse(campaign, message));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign creation failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/campaigns',
        { preHandler: [requireAdminOrAdvertiser, validateQuery(paginationQuerySchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { page, limit } = request.query as z.infer<typeof paginationQuerySchema>;

                const result = await getAdvertiserCampaigns(user.id, page, limit);
                reply.send(apiResponse(result));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load campaigns';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/campaigns/reports',
        { preHandler: [requireAdminOrAdvertiser, validateQuery(daysQuerySchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { days } = request.query as z.infer<typeof daysQuerySchema>;
                const report = await getAdvertiserReport(user.id, days);
                reply.send(apiResponse({ ...report, diagnostics: analyzeReport(report.daily) }));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load advertiser report';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/campaigns/:id/pacing',
        { preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { id } = request.params as z.infer<typeof idParamSchema>;
            const pacing = await getAdvertiserCampaignPacing(id, user.id);
            if (!pacing) {
                return reply.status(404).send({ success: false, message: 'Campaign not found' });
            }
            return reply.send(apiResponse(pacing));
        }
    );

    fastify.get(
        '/api/campaigns/:id',
        { preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;

                const campaign = await getCampaignById(id, user.id);
                reply.send(apiResponse(campaign));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign not found';
                reply.status(404).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/campaigns/:id',
        {
            preHandler: [
                requireAdminOrAdvertiser,
                validateParams(idParamSchema),
                validateBody(updateCampaignSchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const data = request.body as z.infer<typeof updateCampaignSchema>;

                const campaign = await updateCampaign(id, user.id, {
                    ...data,
                    geo_target: data.geo_target?.map((country) => country.toUpperCase()),
                    start_date: data.start_date ? new Date(data.start_date) : undefined,
                    end_date: data.end_date ? new Date(data.end_date) : undefined,
                });

                reply.send(apiResponse(campaign, 'Campaign updated'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign update failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get('/api/campaigns/:id/creative-variants/comparison', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateQuery(z.object({
            days: z.coerce.number().int().min(1).max(90).default(30),
            format: z.enum(['json', 'csv']).default('json'),
        }).strict())],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { days, format } = request.query as { days: number; format: 'json' | 'csv' };
        try {
            const report = await getVariantComparison(request.user.id, id, days);
            reply.header('Cache-Control', 'private, no-store');
            if (format === 'csv') {
                return reply.type('text/csv; charset=utf-8')
                    .header('Content-Disposition', 'attachment; filename="creative-variant-comparison.csv"')
                    .send(variantComparisonCsv(report.rows));
            }
            return reply.send(apiResponse(report));
        } catch (error) {
            if (error instanceof ConversionError) return reply.code(error.statusCode).send({ success: false, message: error.message });
            throw error;
        }
    });

    fastify.post(
        '/api/campaigns/:id/creative-variants/preview',
        {
            preHandler: [
                requireAdminOrAdvertiser,
                validateParams(idParamSchema),
                validateBody(campaignVariantCountSchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { count } = request.body as z.infer<typeof campaignVariantCountSchema>;
                const preview = await previewCampaignCreativeVariants(user.id, id, count || 3);
                reply.send(apiResponse(preview, 'Creative variant pack ready'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to generate creative variants';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/campaigns/:id/creative-variants/launch',
        {
            preHandler: [
                requireAdminOrAdvertiser,
                validateParams(idParamSchema),
                validateBody(campaignVariantCountSchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { count } = request.body as z.infer<typeof campaignVariantCountSchema>;
                const result = await launchCampaignCreativeVariantPack(user.id, id, count || 3);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'campaign.variant_pack_launched',
                    entityType: 'campaign',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        created_count: result.created_count,
                        budget_each: result.budget_each,
                        total_budget_reserved: result.total_budget_reserved,
                        variant_group_id: result.variant_group_id,
                    },
                });
                reply.status(201).send(apiResponse(result, 'Creative variant pack launched'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to launch creative variants';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/campaigns/:id/settle',
        {
            preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const campaign = await settleCampaign(id, user.id);
                reply.send(apiResponse(campaign, 'Campaign stopped and settled'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign settlement failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/campaigns/:id',
        { preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)] },
        async (_request, reply) => {
            reply.status(405).send({
                success: false,
                message:
                    'Campaign delete is disabled. Use "Stop & Settle" to close delivery and settle unused balance.',
            });
        }
    );
}
