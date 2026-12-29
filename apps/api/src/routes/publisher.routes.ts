import { signRtbToken } from '../lib/jwt';
import { analyzeReport } from '../services/report-insights.service';
import {
    AdCategory,
    AdUnitCreativePreference,
    AdUnitDeliveryMode,
    InventoryPlatform,
} from '@prisma/client';
import { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isCategoryAllowedForPlatform } from '../constants/ads';
import { JWTPayload, requirePublisher } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { writeAuditLog } from '../services/audit.service';
import { getPublisherUnitReport } from '../services/publisher-unit-report.service';
import {
    CURRENT_TERMS_VERSION,
    createAdUnit,
    deletePublisherAdUnit,
    deletePublisherWebsite,
    getPublisherAdUnits,
    getPublisherEarnings,
    getPublisherProfile,
    getPublisherReport,
    getWebsiteIntegrationInfo,
    getWebsiteDeliveryDiagnostics,
    getWebsiteVerificationInfo,
    listPublisherWebsites,
    performFinalWebsiteVerification,
    registerPublisher,
    restorePublisherAdUnit,
    restorePublisherWebsite,
    updatePublisherSitemap,
    updatePublisherWebsite,
    verifyPublisherWebsiteDomain,
} from '../services/publisher.service';
import { apiResponse, getClientIP } from '../utils/helpers';
import { daysQuerySchema, idParamSchema } from '../utils/validation';

const registerPublisherSchema = z.object({
    website_url: z.string().trim().min(3, 'Website URL is required'),
    sitemap_url: z.string().trim().min(3, 'Invalid sitemap URL').optional(),
    accept_terms: z.literal(true),
    accept_data_policy: z.literal(true),
    terms_version: z.string().trim().min(1).default(CURRENT_TERMS_VERSION),
    auto_verify: z.boolean().optional().default(true),
});
const adUnitDisplayPreferencesSchema = z
    .object({
        selection_key: z.string().trim().min(1).max(120).optional(),
        ad_format: z.enum(['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']).optional(),
        primary_format: z.enum(['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']).optional(),
        enabled_formats: z
            .array(z.enum(['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']))
            .min(1)
            .max(3)
            .optional(),
        builder_mode: z.enum(['RECOMMENDED', 'MANUAL']).optional(),
        layout: z.string().trim().min(1).max(60).optional(),
        card_style: z.string().trim().min(1).max(60).optional(),
        brand_name: z.string().trim().min(1).max(120).optional(),
        sponsor_label: z.string().trim().min(1).max(60).optional(),
        headline: z.string().trim().min(1).max(200).optional(),
        secondary_title: z.string().trim().min(1).max(200).optional(),
        description: z.string().trim().min(1).max(500).optional(),
        cta_label: z.string().trim().min(1).max(40).optional(),
        preview_theme: z.string().trim().min(1).max(40).optional(),
        allow_platform_recommendations: z.boolean().optional(),
        recommended_group: z.string().trim().min(1).max(120).optional(),
        multi_placement_mode: z.boolean().optional(),
        placement_hint: z.string().trim().min(1).max(120).optional(),
        recommended_placement: z.string().trim().min(1).max(120).optional(),
        custom_width: z.number().int().min(120).max(1920).optional(),
        custom_height: z.number().int().min(90).max(1600).optional(),
        text_position: z.enum(['AUTO', 'BELOW', 'SIDE', 'OVERLAY']).optional(),
        content_width: z.enum(['AUTO', 'FIT', 'ARTICLE', 'FULL']).optional(),
        media_fit: z.enum(['COVER', 'CONTAIN']).optional(),
        format_notes: z.string().trim().min(1).max(240).optional(),
    })
    .strict();

const adSizeSchema = z.string().trim().regex(/^\d{2,4}x\d{2,4}$/i, 'Invalid ad size');

const createAdUnitSchema = z
    .object({
        website_id: z.string().trim().min(1).max(120).optional(),
        name: z.string().trim().min(2).max(100),
        size: adSizeSchema,
        platform: z.nativeEnum(InventoryPlatform).default(InventoryPlatform.WEB),
        category: z.nativeEnum(AdCategory).default(AdCategory.GENERAL),
        placement: z.string().trim().max(120).optional(),
        ads_per_page: z.coerce.number().int().min(1).max(10).default(1),
        creative_preference: z
            .nativeEnum(AdUnitCreativePreference)
            .default(AdUnitCreativePreference.BOTH),
        display_preferences: adUnitDisplayPreferencesSchema.optional(),
        delivery_mode: z.nativeEnum(AdUnitDeliveryMode).default(AdUnitDeliveryMode.IMMEDIATE),
        refresh_interval_seconds: z.coerce.number().int().min(0).max(86400).default(0),
        active_from: z.string().datetime().optional(),
        active_until: z.string().datetime().optional(),
        accept_ad_policy: z.literal(true),
    })
    .superRefine((data, ctx) => {
        if (!isCategoryAllowedForPlatform(data.category, data.platform)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['category'],
                message: `${data.category} is not allowed for ${data.platform} inventory`,
            });
        }

        if (data.delivery_mode === AdUnitDeliveryMode.SCHEDULED && !data.active_from) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['active_from'],
                message: 'active_from is required for scheduled ad units',
            });
        }

        if (data.active_from && data.active_until) {
            const from = new Date(data.active_from);
            const until = new Date(data.active_until);
            if (until <= from) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['active_until'],
                    message: 'active_until must be greater than active_from',
                });
            }
        }
    });

const updateWebsiteSchema = z.object({
    website_url: z.string().trim().min(3, 'Website URL is required'),
    sitemap_url: z.string().trim().min(3, 'Invalid sitemap URL').optional(),
});

const updateSitemapSchema = z.object({
    sitemap_url: z.string().trim().min(3, 'Invalid sitemap URL'),
});

const verifyWebsiteSchema = z.object({
    method: z.enum(['AD_CODE_SNIPPET', 'ADS_TXT', 'META_TAG', 'DNS_TXT', 'HTML_FILE', 'AUTO']),
});

const finalVerifySchema = z.object({
    requested_daily_ads: z.coerce
        .number()
        .int('Requested daily ads must be an integer')
        .min(1, 'Requested daily ads must be at least 1')
        .max(2000000000, 'Requested daily ads cannot exceed 2000000000'),
});

function readFirstHeaderValue(value: string | string[] | undefined): string | null {
    if (typeof value === 'string') {
        const first = value.split(',')[0].trim();
        return first.length > 0 ? first : null;
    }

    if (Array.isArray(value) && value.length > 0) {
        const first = String(value[0]).trim();
        return first.length > 0 ? first : null;
    }

    return null;
}

function getRequestOrigin(request: FastifyRequest): string | undefined {
    const forwardedProto = readFirstHeaderValue(request.headers['x-forwarded-proto']);
    const forwardedHost = readFirstHeaderValue(request.headers['x-forwarded-host']);
    const host = forwardedHost || readFirstHeaderValue(request.headers.host);
    const protocol =
        forwardedProto ||
        ('protocol' in request && typeof request.protocol === 'string' ? request.protocol : null);

    if (!host) {
        return undefined;
    }

    const safeProtocol = protocol === 'https' ? 'https' : 'http';
    return `${safeProtocol}://${host}`.replace(/\/$/, '');
}

const publisherUnitReportQuery = z.object({
    days: z.coerce.number().int().min(1).max(365).default(30),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    after: z.string().trim().min(1).max(128).optional(),
    as_of: z.string().datetime().optional(),
});

export default async function publisherRoutes(fastify: FastifyInstance) {
    fastify.post(
        '/api/publishers',
        { preHandler: [requirePublisher, validateBody(registerPublisherSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const {
                    website_url,
                    sitemap_url,
                    accept_terms,
                    accept_data_policy,
                    terms_version,
                    auto_verify,
                } = request.body as z.infer<typeof registerPublisherSchema>;

                const publisher = await registerPublisher(user.id, website_url, sitemap_url, {
                    accept_terms,
                    accept_data_policy,
                    terms_version,
                });
                const verification = auto_verify
                    ? await verifyPublisherWebsiteDomain(user.id, publisher.id, 'AUTO')
                    : null;
                const finalPublisher = auto_verify
                    ? (await listPublisherWebsites(user.id)).find((site) => site.id === publisher.id) ||
                      verification?.website ||
                      publisher
                    : publisher;
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.website_created',
                    entityType: 'publisher',
                    entityId: publisher.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        domain: publisher.domain,
                        website_url: publisher.website_url,
                        sitemap_url: publisher.sitemap_url,
                    },
                });
                reply.status(201).send(
                    apiResponse(
                        {
                            publisher: finalPublisher,
                            verification: verification?.verification || null,
                        },
                        verification?.verification?.verified
                            ? 'Publisher profile updated and domain verified. Run Final Verify to activate ads.'
                            : 'Publisher profile updated. Complete domain verification.'
                    )
                );
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Publisher registration failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/websites',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const websites = await listPublisherWebsites(user.id);
                reply.send(apiResponse(websites));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load websites';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/publishers/websites',
        { preHandler: [requirePublisher, validateBody(registerPublisherSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const {
                    website_url,
                    sitemap_url,
                    accept_terms,
                    accept_data_policy,
                    terms_version,
                    auto_verify,
                } = request.body as z.infer<typeof registerPublisherSchema>;
                const publisher = await registerPublisher(user.id, website_url, sitemap_url, {
                    accept_terms,
                    accept_data_policy,
                    terms_version,
                });
                const verification = auto_verify
                    ? await verifyPublisherWebsiteDomain(user.id, publisher.id, 'AUTO')
                    : null;
                const finalPublisher = auto_verify
                    ? (await listPublisherWebsites(user.id)).find((site) => site.id === publisher.id) ||
                      verification?.website ||
                      publisher
                    : publisher;
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.website_created',
                    entityType: 'publisher',
                    entityId: publisher.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        domain: publisher.domain,
                        website_url: publisher.website_url,
                        sitemap_url: publisher.sitemap_url,
                    },
                });
                reply.status(201).send(
                    apiResponse(
                        {
                            publisher: finalPublisher,
                            verification: verification?.verification || null,
                        },
                        verification?.verification?.verified
                            ? 'Website registered and domain verified. Run Final Verify to activate ads.'
                            : 'Website submitted. Complete domain verification to activate.'
                    )
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Website registration failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/publishers/websites/:id',
        {
            preHandler: [
                requirePublisher,
                validateParams(idParamSchema),
                validateBody(updateWebsiteSchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { website_url, sitemap_url } = request.body as z.infer<
                    typeof updateWebsiteSchema
                >;
                const website = await updatePublisherWebsite(user.id, id, website_url, sitemap_url);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.website_updated',
                    entityType: 'publisher',
                    entityId: website.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        domain: website.domain,
                        website_url: website.website_url,
                        sitemap_url: website.sitemap_url,
                    },
                });
                reply.send(apiResponse(website, 'Website updated and set to pending review'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Website update failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/publishers/websites/:id/sitemap',
        {
            preHandler: [
                requirePublisher,
                validateParams(idParamSchema),
                validateBody(updateSitemapSchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { sitemap_url } = request.body as z.infer<typeof updateSitemapSchema>;
                const website = await updatePublisherSitemap(user.id, id, sitemap_url);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.sitemap_updated',
                    entityType: 'publisher',
                    entityId: website.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        sitemap_url: website.sitemap_url,
                    },
                });
                reply.send(apiResponse(website, 'Sitemap updated'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Sitemap update failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/websites/:id/verification',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const info = await getWebsiteVerificationInfo(user.id, id);
                reply.send(apiResponse(info));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load verification details';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/websites/:id/verification-file',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const info = await getWebsiteVerificationInfo(user.id, id);
                const filename = info.options.html_file.filename;

                reply
                    .header('Content-Type', 'text/plain; charset=utf-8')
                    .header('Cache-Control', 'no-store')
                    .header('Content-Disposition', `attachment; filename="${filename}"`)
                    .send(info.token);
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to create verification file';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/publishers/websites/:id/verify',
        {
            preHandler: [
                requirePublisher,
                validateParams(idParamSchema),
                validateBody(verifyWebsiteSchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { method } = request.body as z.infer<typeof verifyWebsiteSchema>;
                const result = await verifyPublisherWebsiteDomain(user.id, id, method);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.domain_verification_checked',
                    entityType: 'publisher',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        method,
                        verified: result.verification.verified,
                        proof_url: result.verification.proof_url,
                    },
                });
                reply.send(apiResponse(result, 'Domain verification check completed'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Domain verification failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/publishers/websites/:id/auto-verify',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const result = await verifyPublisherWebsiteDomain(user.id, id, 'AUTO');
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.domain_auto_verification_checked',
                    entityType: 'publisher',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        method: 'AUTO',
                        verified: result.verification.verified,
                        proof_url: result.verification.proof_url,
                        note: result.verification.note,
                    },
                });
                reply.send(apiResponse(result, 'Automatic domain verification completed'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Automatic domain verification failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/publishers/websites/:id/final-verify',
        {
            preHandler: [
                requirePublisher,
                validateParams(idParamSchema),
                validateBody(finalVerifySchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { requested_daily_ads } = request.body as z.infer<typeof finalVerifySchema>;
                const result = await performFinalWebsiteVerification(
                    user.id,
                    id,
                    requested_daily_ads
                );
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.website_final_verification_checked',
                    entityType: 'publisher',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        verified: result.verified,
                        approved: result.approved,
                        submitted_for_admin_approval: result.submitted_for_admin_approval,
                        note: result.note,
                        scanned_pages: result.scanned_pages,
                        requested_daily_ads,
                    },
                });
                reply.send(
                    apiResponse(
                        result,
                        result.approved
                            ? 'Final website verification completed. Ad serving is active.'
                            : result.submitted_for_admin_approval
                              ? 'Final verification passed. Approval request sent to admin.'
                            : 'Final verification failed. Fix policy/install-code requirements and retry.'
                    )
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Final verification failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/websites/:id/integration',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const requestOrigin = getRequestOrigin(request);
                const info = await getWebsiteIntegrationInfo(user.id, id, requestOrigin);
                reply.send(apiResponse(info));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load integration info';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/websites/:id/final-verify',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (_request, reply) => {
            reply.status(405).send({
                success: false,
                message:
                    'Use POST /api/publishers/websites/:id/final-verify to run final verification.',
            });
        }
    );

    fastify.get(
        '/api/publishers/websites/:id/delivery-diagnostics',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const diagnostics = await getWebsiteDeliveryDiagnostics(user.id, id);
                reply.send(apiResponse(diagnostics));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load delivery diagnostics';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/publishers/websites/:id',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const result = await deletePublisherWebsite(user.id, id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.website_archived',
                    entityType: 'publisher',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(result, 'Website archived with retention lock'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Website delete failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/publishers/websites/:id/restore',
        { preHandler: [requirePublisher, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const result = await restorePublisherWebsite(user.id, id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.website_restored',
                    entityType: 'publisher',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(result, 'Website restored'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Website restore failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/me',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const profile = await getPublisherProfile(user.id);
                reply.send(apiResponse(profile));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Publisher profile not found';
                reply.status(404).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/publishers/ad-units',
        { preHandler: [requirePublisher, validateBody(createAdUnitSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const payload = request.body as z.infer<typeof createAdUnitSchema>;
                const requestOrigin = getRequestOrigin(request);

                const adUnit = await createAdUnit(
                    user.id,
                    {
                        ...payload,
                        active_from: payload.active_from
                            ? new Date(payload.active_from)
                            : undefined,
                        active_until: payload.active_until
                            ? new Date(payload.active_until)
                            : undefined,
                    },
                    requestOrigin
                );
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.ad_unit_created',
                    entityType: 'ad_unit',
                    entityId: adUnit.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        size: adUnit.size,
                        name: adUnit.name,
                        category: adUnit.category,
                        platform: adUnit.platform,
                        placement: adUnit.placement,
                        ads_per_page: adUnit.ads_per_page,
                        creative_preference: adUnit.creative_preference,
                        delivery_mode: adUnit.delivery_mode,
                        refresh_interval_seconds: adUnit.refresh_interval_seconds,
                        active_from: adUnit.active_from,
                        active_until: adUnit.active_until,
                        website_id: payload.website_id || adUnit.publisher_id,
                    },
                });
                reply.status(201).send(apiResponse(adUnit, 'Ad unit created'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Ad unit creation failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/ad-units',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const requestOrigin = getRequestOrigin(request);
                const adUnits = await getPublisherAdUnits(user.id, requestOrigin);
                reply.send(apiResponse(adUnits));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load ad units';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/publishers/ad-units/:id',
        {
            preHandler: [requirePublisher, validateParams(idParamSchema)],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const result = await deletePublisherAdUnit(user.id, id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.ad_unit_archived',
                    entityType: 'ad_unit',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        website_id: result.website_id,
                        name: result.name,
                    },
                });
                reply.send(apiResponse(result, 'Ad delivery rule archived'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Ad delivery rule delete failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/publishers/ad-units/:id/restore',
        {
            preHandler: [requirePublisher, validateParams(idParamSchema)],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const result = await restorePublisherAdUnit(user.id, id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'publisher.ad_unit_restored',
                    entityType: 'ad_unit',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        website_id: result.website_id,
                        name: result.name,
                    },
                });
                reply.send(apiResponse(result, 'Ad delivery rule restored'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Ad delivery rule restore failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/publishers/earnings',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const earnings = await getPublisherEarnings(user.id);
                reply.send(apiResponse(earnings));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load earnings';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/publishers/rtb-token',
        { preHandler: [requirePublisher] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const now = Math.floor(Date.now() / 1000);
            if (!user.auth_time || now - user.auth_time > 900) {
                return reply.code(403).send({ success: false, message: 'Sign in again to issue an RTB credential.' });
            }
            const token = await signRtbToken({ id: user.id, token_version: user.token_version ?? 0 });
            await writeAuditLog({
                actor: { id: user.id, role: user.role }, action: 'publisher.rtb_token_issued',
                entityType: 'user', entityId: user.id, ip: getClientIP(request),
                userAgent: request.headers['user-agent'],
            });
            return reply.header('Cache-Control', 'no-store').send(apiResponse({
                token, expires_in_seconds: 2592000, scope: 'rtb:bid',
            }));
        }
    );

    fastify.get(
        '/api/publishers/reports/ad-units',
        { preHandler: [requirePublisher, validateQuery(publisherUnitReportQuery)] },
        async (request, reply) => {
            const user = request.user as JWTPayload;
            const { days, limit, after, as_of } = request.query as z.infer<typeof publisherUnitReportQuery>;
            const end = as_of ? new Date(as_of) : new Date();
            if (end.getTime() > Date.now()) {
                return reply.status(400).send({ success: false, message: "as_of cannot be in the future" });
            }
            return reply.send(apiResponse(await getPublisherUnitReport(user.id, days, limit, after, end)));
        }
    );

    fastify.get(
        '/api/publishers/reports',
        { preHandler: [requirePublisher, validateQuery(daysQuerySchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { days } = request.query as z.infer<typeof daysQuerySchema>;
                const report = await getPublisherReport(user.id, days);
                reply.send(apiResponse({ ...report, diagnostics: analyzeReport(report.daily) }));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load report';
                reply.status(500).send({ success: false, message });
            }
        }
    );
}
