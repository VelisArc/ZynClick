import prisma from '../lib/prisma';

export const ACCOUNT_EXPORT_SECTIONS = [
    'profile', 'campaigns', 'websites', 'ad_units', 'transactions',
    'payment_methods', 'support_tickets', 'support_messages', 'conversions', 'conversion_keys',
    'webhook_endpoints', 'webhook_deliveries', 'support_article_feedback', 'activity',
] as const;
export type AccountExportSection = typeof ACCOUNT_EXPORT_SECTIONS[number];

/** Explicit projections keep credentials, provider secrets and integration codes out of exports. */
export async function exportAccountSection(userId: string, section: AccountExportSection, limit: number, after?: string, db: typeof prisma = prisma) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid export page size');
    const page = { ...(after ? { id: { gt: after } } : {}) };
    const paging = { orderBy: { id: 'asc' as const }, take: limit + 1 };
    let rows: Array<{ id: string }>;
    switch (section) {
        case 'profile':
            rows = await db.user.findMany({ where: { id: userId }, take: 1, select: {
                id: true, email: true, name: true, role: true, created_at: true, updated_at: true,
                wallet_balance: true, ad_credit_balance: true, terms_accepted: true, privacy_accepted: true,
                cookie_policy_accepted: true, policy_version: true, policies_accepted_at: true,
                cookie_personalization_opt_in: true, gdpr_consent: true, ccpa_do_not_sell: true,
            } });
            break;
        case 'campaigns':
            rows = await db.campaign.findMany({ where: { advertiser_id: userId, ...page }, ...paging,
                select: { id: true, title: true, description: true, target_url: true, image_url: true,
                    status: true, platform: true, category: true, budget: true, spent: true,
                    bid_amount: true, billing_model: true, conversion_tracking_since: true, inventory_domain_policy: true,
                    frequency_policy: true, daily_spend_limit: true,
                    start_date: true, end_date: true, created_at: true, updated_at: true } });
            break;
        case 'websites':
            rows = await db.publisher.findMany({ where: { user_id: userId, ...page }, ...paging,
                select: { id: true, domain: true, website_url: true, sitemap_url: true, status: true,
                    domain_verified: true, created_at: true, updated_at: true } });
            break;
        case 'ad_units':
            rows = await db.adUnit.findMany({ where: { publisher: { user_id: userId }, ...page }, ...paging,
                select: { id: true, publisher_id: true, name: true, size: true, platform: true,
                    category: true, placement: true, is_active: true, publisher_paused: true,
                    is_archived: true, active_from: true, active_until: true, created_at: true } });
            break;
        case 'transactions':
            rows = await db.paymentTransaction.findMany({ where: { user_id: userId, ...page }, ...paging,
                select: { id: true, type: true, status: true, amount: true, currency: true, created_at: true, updated_at: true } });
            break;
        case 'payment_methods':
            rows = await db.paymentMethod.findMany({ where: { user_id: userId, ...page }, ...paging,
                select: { id: true, type: true, account_holder: true, account_number_last4: true,
                    is_default: true, created_at: true } });
            break;
        case 'support_tickets':
            rows = await db.supportTicket.findMany({ where: { user_id: userId, ...page }, ...paging,
                select: { id: true, subject: true, category: true, message: true, status: true,
                    priority: true, created_at: true, updated_at: true } });
            break;
        case 'support_messages':
            rows = await db.supportMessage.findMany({ where: { ticket: { user_id: userId }, ...page }, ...paging,
                select: { id: true, ticket_id: true, sender_role: true, body: true, created_at: true } });
            break;
        case 'conversions':
            rows = await db.conversion.findMany({ where: { campaign: { advertiser_id: userId }, ...page }, ...paging,
                select: { id: true, campaign_id: true, click_id: true, external_id: true, value_minor: true, created_at: true } });
            break;
        case 'conversion_keys':
            rows = await db.conversionKey.findMany({ where: { user_id: userId, ...page }, ...paging,
                select: { id: true, name: true, created_at: true, expires_at: true, revoked_at: true } });
            break;
        case 'webhook_endpoints':
            rows = await db.webhookEndpoint.findMany({ where: { user_id: userId, ...page }, ...paging,
                select: { id: true, url: true, enabled: true, created_at: true, updated_at: true } });
            break;
        case 'webhook_deliveries':
            rows = await db.webhookDelivery.findMany({ where: { endpoint: { user_id: userId }, ...page }, ...paging,
                select: { id: true, endpoint_id: true, conversion_id: true, status: true, attempts: true,
                    next_attempt_at: true, delivered_at: true, created_at: true } });
            break;
        case 'support_article_feedback':
            rows = await db.supportArticleFeedback.findMany({ where: { user_id: userId, ...page }, ...paging,
                select: { id: true, article_id: true, helpful: true, updated_at: true } });
            break;
        case 'activity':
            rows = await db.auditLog.findMany({ where: { actor_user_id: userId, ...page }, ...paging,
                select: { id: true, action: true, entity_type: true, entity_id: true, created_at: true } });
            break;
    }
    const result = rows.slice(0, limit);
    return { section, rows: result, next_cursor: rows.length > limit ? result[result.length - 1].id : null };
}
