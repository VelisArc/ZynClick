import { getSupportQueueHealth, listOverdueSupportTickets, InvalidSupportCursorError } from '../services/support-queue-health.service';
import { auditAccountBalance, auditBalancePage } from '../services/balance-audit.service';
import { getEventPipelineDiagnostics, replayDeadDeliveryEvents } from '../services/events.service';
import { getCashfreePayoutDiagnostics, reconcileCashfreePayouts } from '../services/cashfree-payout.service';
import {
    CampaignStatus,
    PublisherStatus,
    Role,
    SupportTicketPriority,
    SupportTicketStatus,
} from '@prisma/client';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { JWTPayload, requireAdmin } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import {
    approveAccountDeletionRequest,
    getAccountDeletionRequests,
    rejectAccountDeletionRequest,
} from '../services/account-deletion.service';
import { rescanPublisherCompliance } from '../services/publisher.service';
import {
    activateAdUnit,
    banPublisher,
    deactivateAdUnit,
    activateUser,
    banIP,
    getAllAdUnits,
    getAllWebsites,
    getAdminUserProfileDetails,
    approveCampaign,
    approvePublisher,
    getAllCampaigns,
    getAllUsers,
    getGlobalStats,
    getPendingPublishers,
    reactivatePublisherForReview,
    rejectCampaign,
    rejectPublisher,
    settleCampaignByAdmin,
    suspendUser,
    unbanIP,
} from '../services/admin.service';
import { triggerOptimizerCalibrationMaintenance } from '../services/optimizer-maintenance.service';
import { getOptimizerDiagnostics, warmStartOptimizerSeedData } from '../services/optimizer.service';
import { triggerOfflineRetrainingWorker } from '../services/optimizer-retraining-worker.service';
import {
    bulkDeleteSupportTickets,
    listSupportTicketsForAdmin,
    updateSupportTicketByAdmin,
    SupportTicketConflictError, SupportTicketNotFoundError,
} from '../services/support-ticket.service';
import { writeAuditLog } from '../services/audit.service';
import { SLA_FILTERS } from '../services/support-sla.service';
import { searchAuditLogs } from '../services/audit-search.service';
import { evaluateModel } from '../services/model-evaluation.service';
import { getTrafficQualityReport, trafficQualityCsv } from '../services/traffic-quality.service';
import { getPlatformMaintenanceDiagnostics, MAINTENANCE_JOBS, triggerPlatformLifecycleMaintenance } from '../services/platform-maintenance.service';
import { apiResponse, getClientIP } from '../utils/helpers';
import { idParamSchema, paginationQuerySchema } from '../utils/validation';

const banIPSchema = z.object({
    ip: z.string().ip('Invalid IP address'),
    reason: z.string().min(2).max(500),
});

const campaignListQuerySchema = paginationQuerySchema.extend({
    status: z.nativeEnum(CampaignStatus).optional(),
    search: z.string().trim().min(1).max(200).optional(),
});

const pendingPublishersQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().min(1).max(200).optional(),
});

const websiteListQuerySchema = paginationQuerySchema.extend({
    status: z.nativeEnum(PublisherStatus).optional(),
    search: z.string().trim().min(1).max(200).optional(),
});

const adUnitsListQuerySchema = paginationQuerySchema.extend({
    publisher_id: z.string().min(1).optional(),
    search: z.string().trim().min(1).max(200).optional(),
    is_active: z
        .enum(['true', 'false'])
        .optional()
        .transform((value) => {
            if (value === undefined) {
                return undefined;
            }

            return value === 'true';
        }),
});

const usersListQuerySchema = paginationQuerySchema.extend({
    role: z.nativeEnum(Role).optional(),
    search: z.string().trim().min(1).max(200).optional(),
    is_active: z
        .enum(['true', 'false'])
        .optional()
        .transform((value) => {
            if (value === undefined) {
                return undefined;
            }

            return value === 'true';
        }),
});

const accountDeletionListQuerySchema = paginationQuerySchema.extend({
    status: z
        .enum(['PENDING', 'PROCESSING', 'APPROVED', 'REJECTED', 'CANCELLED', 'OPEN', 'CLOSED'])
        .optional(),
    search: z.string().trim().min(1).max(200).optional(),
});

const accountDeletionDecisionSchema = z.object({
    note: z.string().trim().min(2).max(500).optional(),
});

const supportTicketListQuerySchema = paginationQuerySchema.extend({
    sla: z.enum(SLA_FILTERS).optional(),
    status: z.nativeEnum(SupportTicketStatus).optional(),
    priority: z.nativeEnum(SupportTicketPriority).optional(),
    has_attachment: z
        .enum(['true', 'false'])
        .optional()
        .transform((value) => {
            if (value === undefined) {
                return undefined;
            }

            return value === 'true';
        }),
    search: z.string().trim().min(1).max(200).optional(),
});

const supportTicketUpdateSchema = z.object({
    status: z.nativeEnum(SupportTicketStatus).optional(),
    priority: z.nativeEnum(SupportTicketPriority).optional(),
    admin_note: z.string().trim().min(2).max(2000).optional().or(z.literal('')),
    expected_updated_at: z.string().datetime({ offset: true }).optional(),
});

const supportTicketBulkDeleteSchema = z.object({
    ids: z.array(z.string().trim().min(1)).min(1).max(250),
});

const ipParamSchema = z.object({
    ip: z.string().ip('Invalid IP address'),
});

let trafficReportRunning = false;
export default async function adminRoutes(fastify: FastifyInstance) {
    fastify.get('/api/admin/operations/payouts', { preHandler: [requireAdmin] }, async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return reply.send(apiResponse(await getCashfreePayoutDiagnostics()));
    });
    fastify.post('/api/admin/operations/payouts/reconcile', { preHandler: [requireAdmin] }, async (request, reply) => {
        const result = await reconcileCashfreePayouts();
        await writeAuditLog({ actor: request.user, action: 'admin.payout_reconciliation',
            entityType: 'cashfree_payout', ip: getClientIP(request), metadata: result });
        return reply.send(apiResponse(result));
    });
    fastify.get('/api/admin/support-tickets/queue-health', { preHandler: [requireAdmin] },
        async (_request, reply) => reply.send(apiResponse(await getSupportQueueHealth())));
    const triageQuery = z.object({
        priority: z.nativeEnum(SupportTicketPriority).optional(),
        cursor: z.string().min(1).max(512).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(25),
    });
    fastify.get('/api/admin/support-tickets/triage', {
        preHandler: [requireAdmin, validateQuery(triageQuery)],
    }, async (request, reply) => {
        try {
            return reply.send(apiResponse(await listOverdueSupportTickets(
                request.query as z.infer<typeof triageQuery>
            )));
        } catch (error) {
            if (error instanceof InvalidSupportCursorError) {
                return reply.code(400).send({ success: false, message: error.message });
            }
            throw error;
        }
    });
    const trafficQuery = z.object({
        days: z.coerce.number().int().min(1).max(7).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        campaignId: z.string().trim().regex(/^[A-Za-z0-9_-]{8,128}$/).optional(),
        format: z.enum(['json', 'csv']).default('json'),
    }).strict();
    fastify.get('/api/admin/traffic-quality', {
        preHandler: [requireAdmin, validateQuery(trafficQuery)],
    }, async (request, reply) => {
        if (trafficReportRunning) return reply.code(429).send({ success: false, message: 'Traffic report is already running' });
        const { days, limit, campaignId, format } = request.query as z.infer<typeof trafficQuery>;
        trafficReportRunning = true;
        try {
            const report = await getTrafficQualityReport(days, limit, campaignId);
            reply.header('Cache-Control', 'private, no-store');
            if (format === 'csv') return reply.type('text/csv; charset=utf-8')
                .header('Content-Disposition', 'attachment; filename="traffic-quality.csv"').send(trafficQualityCsv(report));
            return reply.send(apiResponse(report));
        } catch (error) {
            request.log.warn({ err: error }, 'Traffic quality report unavailable');
            return reply.code(503).send({ success: false, message: 'Traffic quality report unavailable' });
        } finally {
            trafficReportRunning = false;
        }
    });
    const evaluationSchema = z.object({
        rows: z.array(z.object({ label: z.union([z.literal(0), z.literal(1)]),
            probability: z.number().finite().min(0).max(1),
            segment: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_. -]{0,63}$/).nullable().optional(),
            baseline: z.number().finite().min(0).max(1).nullable().optional() }).strict()).min(1).max(10000),
        bins: z.number().int().min(2).max(50).default(10),
        threshold: z.number().finite().min(0).max(1).default(0.5),
    }).strict();
    fastify.post('/api/admin/ai/evaluate', {
        preHandler: [requireAdmin, validateBody(evaluationSchema)],
    }, async (request, reply) => {
        const input = request.body as z.infer<typeof evaluationSchema>;
        try {
            const result = await evaluateModel(input);
            return reply.header('Cache-Control', 'no-store').send(apiResponse(result));
        } catch (error) {
            const message = error instanceof Error ? error.message : '';
            if (message === 'Invalid evaluation dataset') return reply.code(400).send({ success: false, message });
            request.log.warn({ err: error }, 'Model evaluation unavailable');
            return reply.code(503).send({ success: false, message: 'AI evaluation service unavailable' });
        }
    });
    const auditSearchQuery = z.object({
        limit: z.coerce.number().int().min(1).max(100).default(50),
        cursor: z.string().min(1).max(512).optional(),
        action: z.string().trim().min(1).max(120).optional(),
        entityType: z.string().trim().min(1).max(80).optional(),
        actorId: z.string().trim().min(1).max(128).optional(),
        from: z.string().datetime().optional(), to: z.string().datetime().optional(),
    }).strict();
    fastify.get('/api/admin/audit-logs', { preHandler: [requireAdmin, validateQuery(auditSearchQuery)] }, async (request, reply) => {
        try {
            const result = await searchAuditLogs(request.query as z.infer<typeof auditSearchQuery>);
            return reply.header('Cache-Control', 'no-store').send(apiResponse(result));
        } catch (error) {
            if (error instanceof Error && ['Invalid audit cursor', 'Invalid audit search range'].includes(error.message)) {
                return reply.code(400).send({ success: false, message: error.message });
            }
            throw error;
        }
    });

    fastify.get('/api/admin/operations/event-pipeline', { preHandler: [requireAdmin] }, async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return reply.send({ success: true, data: await getEventPipelineDiagnostics() });
    });
    fastify.post('/api/admin/operations/event-pipeline/replay', {
        preHandler: [requireAdmin, validateBody(z.object({ limit: z.number().int().min(1).max(1000) }))],
    }, async (request, reply) => {
        const { limit } = request.body as { limit: number };
        try {
            const result = await replayDeadDeliveryEvents(limit);
            await writeAuditLog({
                actor: request.user, action: 'admin.delivery_events_replayed', entityType: 'event_pipeline',
                ip: getClientIP(request), userAgent: request.headers['user-agent'], metadata: result,
            });
            return reply.send({ success: true, data: result });
        } catch {
            return reply.code(503).send({ success: false, message: 'Event replay unavailable' });
        }
    });
    fastify.get('/api/admin/maintenance', { preHandler: [requireAdmin] }, async (_request, reply) => {
        return reply.send(apiResponse(getPlatformMaintenanceDiagnostics()));
    });

    fastify.post('/api/admin/maintenance/:job/run', {
        preHandler: [requireAdmin, validateParams(z.object({ job: z.enum(MAINTENANCE_JOBS) }))],
    }, async (request, reply) => {
        const { job } = request.params as { job: typeof MAINTENANCE_JOBS[number] };
        const user = request.user as JWTPayload;
        await writeAuditLog({ actor: user, action: 'maintenance.run_requested', entityType: 'maintenance',
            entityId: job, ip: getClientIP(request), userAgent: request.headers['user-agent'] }, { required: true });
        const state = getPlatformMaintenanceDiagnostics();
        if (state[job].running) return reply.code(409).send({ success: false, message: 'Job already running on this instance' });
        void triggerPlatformLifecycleMaintenance({ force: true, only: job,
            onError: (err, name) => request.log.warn({ err, job: name }, 'Requested maintenance failed'),
        });
        return reply.code(202).send(apiResponse({ job, diagnostics: getPlatformMaintenanceDiagnostics() }, 'Maintenance run requested'));
    });
    fastify.get('/api/admin/billing/integrity', {
        preHandler: [requireAdmin, validateQuery(z.object({
            after: z.string().trim().min(1).max(128).optional(),
            limit: z.coerce.number().int().min(1).max(20).default(10),
        }))],
    }, async (request, reply) => {
        const { after, limit } = request.query as { after?: string; limit: number };
        return reply.send(apiResponse(await auditBalancePage(after, limit)));
    });

    fastify.get('/api/admin/billing/integrity/:id', {
        preHandler: [requireAdmin, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const result = await auditAccountBalance(id);
        if (!result) return reply.code(404).send({ success: false, message: 'Account not found' });
        return reply.send(apiResponse(result));
    });


    fastify.get('/api/admin/stats', { preHandler: [requireAdmin] }, async (_request, reply) => {
        try {
            const stats = await getGlobalStats();
            reply.send(apiResponse(stats));
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to load stats';
            reply.status(500).send({ success: false, message });
        }
    });

    fastify.get(
        '/api/admin/optimizer/health',
        { preHandler: [requireAdmin] },
        async (_request, reply) => {
            try {
                const diagnostics = await getOptimizerDiagnostics();
                reply.send(apiResponse(diagnostics));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load optimizer diagnostics';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/admin/support-tickets',
        { preHandler: [requireAdmin, validateQuery(supportTicketListQuerySchema)] },
        async (request, reply) => {
            try {
                const { page, limit, status, priority, has_attachment, search, sla } =
                    request.query as z.infer<typeof supportTicketListQuerySchema>;
                const result = await listSupportTicketsForAdmin({
                    page,
                    limit,
                    status,
                    priority,
                    hasAttachment: has_attachment,
                    search,
                    sla,
                });
                reply.send(apiResponse(result));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load support tickets';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/support-tickets/:id',
        { preHandler: [requireAdmin, validateParams(idParamSchema), validateBody(supportTicketUpdateSchema)] },
        async (request, reply) => {
            try {
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { status, priority, admin_note, expected_updated_at } =
                    request.body as z.infer<typeof supportTicketUpdateSchema>;
                const user = request.user as JWTPayload;
                const ticket = await updateSupportTicketByAdmin(id, {
                    status,
                    priority,
                    adminNote: admin_note,
                    expectedUpdatedAt: expected_updated_at,
                    reviewedById: user.id,
                });
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'support.ticket_reviewed',
                    entityType: 'support_ticket',
                    entityId: ticket.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        status: ticket.status,
                        priority: ticket.priority,
                    },
                });
                reply.send(apiResponse(ticket, 'Support ticket updated'));
            } catch (err) {
                if (err instanceof SupportTicketConflictError) return reply.status(409).send({ success: false, message: err.message });
                if (err instanceof SupportTicketNotFoundError) return reply.status(404).send({ success: false, message: err.message });
                const message =
                    err instanceof Error ? err.message : 'Failed to update support ticket';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/admin/support-tickets/bulk-delete',
        { preHandler: [requireAdmin, validateBody(supportTicketBulkDeleteSchema)] },
        async (request, reply) => {
            try {
                const { ids } = request.body as z.infer<typeof supportTicketBulkDeleteSchema>;
                const user = request.user as JWTPayload;
                const result = await bulkDeleteSupportTickets(ids);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'support.ticket_bulk_deleted',
                    entityType: 'support_ticket',
                    entityId: null,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        deleted_count: result.count,
                    },
                });
                reply.send(apiResponse(result, 'Support tickets deleted'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to delete support tickets';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/admin/optimizer/calibrate',
        { preHandler: [requireAdmin] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const summary = await triggerOptimizerCalibrationMaintenance({
                    force: true,
                    source: 'manual',
                    onError: (error) => {
                        request.log.warn({ err: error }, 'Manual optimizer calibration failed');
                    },
                });
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.optimizer_calibration_run',
                    entityType: 'optimizer',
                    entityId: summary?.calibration?.snapshot_id || null,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        source: 'manual',
                        looked_back_hours: summary?.calibration?.looked_back_hours || null,
                        offline_queue_processed: summary?.offline_training_queue?.processed || 0,
                    },
                });
                reply.send(apiResponse(summary, 'Optimizer calibration completed'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Optimizer calibration failed';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/admin/optimizer/warm-start',
        { preHandler: [requireAdmin] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const summary = await warmStartOptimizerSeedData('admin_manual');
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.optimizer_warm_start_run',
                    entityType: 'optimizer',
                    entityId: null,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        seeded: summary.seeded,
                        created_decision_events: summary.created_decision_events || 0,
                        created_feedback_events: summary.created_feedback_events || 0,
                    },
                });
                reply.send(apiResponse(summary, 'Optimizer warm-start completed'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Optimizer warm-start failed';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/admin/optimizer/retrain',
        { preHandler: [requireAdmin] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const summary = await triggerOfflineRetrainingWorker('manual');
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.optimizer_offline_retraining_run',
                    entityType: 'optimizer',
                    entityId: null,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        replayed_events: summary.replayed_events,
                        replayed_clicks: summary.replayed_clicks,
                        replayed_impressions: summary.replayed_impressions,
                        queue_processed: summary.queue_processed,
                        skipped_reason: summary.skipped_reason,
                    },
                });
                reply.send(apiResponse(summary, 'Offline retraining completed'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Offline retraining failed';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/admin/users',
        { preHandler: [requireAdmin, validateQuery(usersListQuerySchema)] },
        async (request, reply) => {
            try {
                const { page, limit, role, is_active, search } = request.query as z.infer<
                    typeof usersListQuerySchema
                >;
                const result = await getAllUsers({
                    page,
                    limit,
                    role,
                    isActive: is_active,
                    search,
                });
                reply.send(apiResponse(result));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load users';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/admin/account-deletion-requests',
        { preHandler: [requireAdmin, validateQuery(accountDeletionListQuerySchema)] },
        async (request, reply) => {
            try {
                const { page, limit, status, search } = request.query as z.infer<
                    typeof accountDeletionListQuerySchema
                >;
                const result = await getAccountDeletionRequests({
                    page,
                    limit,
                    status,
                    search,
                });
                reply.send(apiResponse(result));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load account deletion queue';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/admin/publishers',
        { preHandler: [requireAdmin, validateQuery(pendingPublishersQuerySchema)] },
        async (request, reply) => {
            try {
                const { page, limit, search } = request.query as z.infer<
                    typeof pendingPublishersQuerySchema
                >;
                const result = await getPendingPublishers(page, limit, search);
                reply.send(apiResponse(result));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load publishers';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/admin/websites',
        { preHandler: [requireAdmin, validateQuery(websiteListQuerySchema)] },
        async (request, reply) => {
            try {
                const { status, page, limit, search } = request.query as z.infer<
                    typeof websiteListQuerySchema
                >;
                const result = await getAllWebsites({ status, page, limit, search });
                reply.send(apiResponse(result));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load websites';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/admin/ad-units',
        { preHandler: [requireAdmin, validateQuery(adUnitsListQuerySchema)] },
        async (request, reply) => {
            try {
                const { page, limit, publisher_id, is_active, search } = request.query as z.infer<
                    typeof adUnitsListQuerySchema
                >;
                const result = await getAllAdUnits({
                    page,
                    limit,
                    publisherId: publisher_id,
                    isActive: is_active,
                    search,
                });
                reply.send(apiResponse(result));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load ad units';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/users/:id/suspend',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                if (id === user.id) {
                    reply.status(400).send({
                        success: false,
                        message: 'You cannot suspend your own admin account',
                    });
                    return;
                }
                const updated = await suspendUser(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.user_suspended',
                    entityType: 'user',
                    entityId: updated.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(updated, 'User suspended'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'User suspend failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/admin/users/:id/profile',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const profile = await getAdminUserProfileDetails(id);
                reply.send(apiResponse(profile));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load user profile';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/users/:id/activate',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const updated = await activateUser(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.user_activated',
                    entityType: 'user',
                    entityId: updated.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(updated, 'User activated'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'User activation failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/admin/users/:id',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            reply.status(403).send({
                success: false,
                message: 'Admin delete actions are disabled for safety. Use suspend or account deletion workflow instead.',
            });
        }
    );

    fastify.patch(
        '/api/admin/account-deletion-requests/:id/approve',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const result = await approveAccountDeletionRequest({
                    requestId: id,
                    adminUserId: user.id,
                });
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.account_deletion_approved',
                    entityType: 'account_deletion_request',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        payout_state: result.payout_state,
                        payout_status: result.payout_status,
                        refund_amount: result.refund_amount || 0,
                        deactivated: result.deactivated,
                    },
                });
                reply.send(
                    apiResponse(
                        result,
                        result.deactivated
                            ? 'Account deletion approved and completed'
                            : result.payout_state === 'PENDING'
                              ? 'Refund transfer started. Account deletion will finish after payout confirmation.'
                              : 'Account deletion approval processed'
                    )
                );
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to approve account deletion';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/account-deletion-requests/:id/reject',
        {
            preHandler: [
                requireAdmin,
                validateParams(idParamSchema),
                validateBody(accountDeletionDecisionSchema),
            ],
        },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { note } = request.body as z.infer<typeof accountDeletionDecisionSchema>;
                const result = await rejectAccountDeletionRequest({
                    requestId: id,
                    adminUserId: user.id,
                    note,
                });
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.account_deletion_rejected',
                    entityType: 'account_deletion_request',
                    entityId: id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        status: result.status,
                        note: result.admin_note || null,
                    },
                });
                reply.send(apiResponse(result, 'Account deletion request rejected'));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to reject account deletion';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/admin/account-deletion-requests/:id',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            reply.status(403).send({
                success: false,
                message: 'Admin delete actions are disabled for safety. Closed request history is retained.',
            });
        }
    );

    fastify.patch(
        '/api/admin/publishers/:id/approve',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const publisher = await approvePublisher(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.publisher_approved',
                    entityType: 'publisher',
                    entityId: publisher.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(publisher, 'Publisher approved'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Publisher approval failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/publishers/:id/reject',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const publisher = await rejectPublisher(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.publisher_rejected',
                    entityType: 'publisher',
                    entityId: publisher.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(publisher, 'Publisher rejected'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Publisher rejection failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/publishers/:id/reactivate',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const publisher = await reactivatePublisherForReview(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.publisher_reactivated',
                    entityType: 'publisher',
                    entityId: publisher.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(
                    apiResponse(
                        publisher,
                        'Website reactivated in pending mode. Publisher must run Final Verify and submit for approval.'
                    )
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Website reactivation failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/publishers/:id/ban',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const publisher = await banPublisher(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.publisher_banned',
                    entityType: 'publisher',
                    entityId: publisher.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(publisher, 'Publisher banned'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Publisher ban failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/admin/publishers/:id/rescan-compliance',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const result = await rescanPublisherCompliance(id, {
                    trigger: 'admin_manual_rescan',
                });
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.publisher_compliance_rescanned',
                    entityType: 'publisher',
                    entityId: result.publisher_id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        previous_status: result.previous_status,
                        status: result.status,
                        compliance_note: result.note,
                    },
                });
                reply.send(apiResponse(result, 'Website compliance re-scan completed'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Website compliance re-scan failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/admin/publishers/:id',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            reply.status(403).send({
                success: false,
                message: 'Admin delete actions are disabled for safety. Use reject, suspend, or re-scan instead.',
            });
        }
    );

    fastify.get(
        '/api/admin/campaigns',
        { preHandler: [requireAdmin, validateQuery(campaignListQuerySchema)] },
        async (request, reply) => {
            try {
                const { status, page, limit, search } = request.query as z.infer<
                    typeof campaignListQuerySchema
                >;
                const result = await getAllCampaigns(status, page, limit, search);
                reply.send(apiResponse(result));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load campaigns';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/campaigns/:id/approve',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const campaign = await approveCampaign(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.campaign_approved',
                    entityType: 'campaign',
                    entityId: campaign.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(campaign, 'Campaign approved and activated'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign approval failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/campaigns/:id/reject',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const campaign = await rejectCampaign(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.campaign_rejected',
                    entityType: 'campaign',
                    entityId: campaign.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(campaign, 'Campaign rejected'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign rejection failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/campaigns/:id/settle',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const campaign = await settleCampaignByAdmin(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.campaign_settled',
                    entityType: 'campaign',
                    entityId: campaign.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(campaign, 'Campaign stopped and settled'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign settlement failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/admin/campaigns/:id',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            reply.status(403).send({
                success: false,
                message: 'Admin delete actions are disabled for safety. Use Stop & Settle instead.',
            });
        }
    );

    fastify.patch(
        '/api/admin/ad-units/:id/activate',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const adUnit = await activateAdUnit(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.ad_unit_activated',
                    entityType: 'ad_unit',
                    entityId: adUnit.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(adUnit, 'Ad unit activated'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Ad unit activation failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.patch(
        '/api/admin/ad-units/:id/deactivate',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const adUnit = await deactivateAdUnit(id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.ad_unit_deactivated',
                    entityType: 'ad_unit',
                    entityId: adUnit.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                });
                reply.send(apiResponse(adUnit, 'Ad unit deactivated'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Ad unit deactivation failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/admin/ad-units/:id',
        { preHandler: [requireAdmin, validateParams(idParamSchema)] },
        async (request, reply) => {
            reply.status(403).send({
                success: false,
                message: 'Admin delete actions are disabled for safety. Use suspend delivery instead.',
            });
        }
    );

    fastify.post(
        '/api/admin/ban-ip',
        { preHandler: [requireAdmin, validateBody(banIPSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { ip, reason } = request.body as z.infer<typeof banIPSchema>;
                const result = await banIP(ip, reason, user.id);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.ip_banned',
                    entityType: 'banned_ip',
                    entityId: result.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        banned_ip: ip,
                        reason,
                    },
                });
                reply.send(apiResponse(result, `IP ${ip} banned`));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'IP ban failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.delete(
        '/api/admin/unban-ip/:ip',
        { preHandler: [requireAdmin, validateParams(ipParamSchema)] },
        async (request, reply) => {
            try {
                const user = request.user as JWTPayload;
                const { ip } = request.params as z.infer<typeof ipParamSchema>;
                const result = await unbanIP(ip);
                await writeAuditLog({
                    actor: {
                        id: user.id,
                        role: user.role,
                    },
                    action: 'admin.ip_unbanned',
                    entityType: 'banned_ip',
                    entityId: ip,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        unbanned_ip: ip,
                    },
                });
                reply.send(apiResponse(result, `IP ${ip} unbanned`));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'IP unban failed';
                reply.status(400).send({ success: false, message });
            }
        }
    );
}
