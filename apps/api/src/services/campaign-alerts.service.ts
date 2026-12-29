import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { targetedQuery } from '../lib/targeted-query';
import { alertRuleSchema, type AlertRuleInput, evaluateCampaignAlert } from '../lib/campaign-alerts';
import { readDailyCampaignCounts } from './daily-analytics.service';

export class AlertError extends Error {
    constructor(public statusCode: number, message: string) { super(message); }
}
export async function listCampaignAlertRules(owner: string, campaignId: string) {
    const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, advertiser_id: owner }, select: { id: true } });
    if (!campaign) throw new AlertError(404, 'Campaign not found');
    return prisma.campaignAlertRule.findMany({ where: { campaign_id: campaignId }, orderBy: { kind: 'asc' } });
}
export async function setCampaignAlertRule(owner: string, campaignId: string, input: AlertRuleInput) {
    const rule = alertRuleSchema.parse(input), now = new Date();
    const rows = await targetedQuery<{ id: string }>(Prisma.sql`INSERT INTO campaign_alert_rules
        (id, campaign_id, kind, threshold, window_days, min_impressions, enabled, version, created_at, updated_at)
        SELECT ${randomUUID()}, id, ${rule.kind}, ${rule.threshold}, ${rule.windowDays}, ${rule.minImpressions},
            ${rule.enabled}, 1, ${now}, ${now} FROM campaigns WHERE id = ${campaignId} AND advertiser_id = ${owner}
        ON CONFLICT(campaign_id, kind) DO UPDATE SET threshold = excluded.threshold,
            window_days = excluded.window_days, min_impressions = excluded.min_impressions,
            enabled = excluded.enabled, version = campaign_alert_rules.version + 1, updated_at = excluded.updated_at
        RETURNING id`);
    if (!rows.length) throw new AlertError(404, 'Campaign not found');
    return prisma.campaignAlertRule.findUniqueOrThrow({ where: { id: rows[0].id } });
}
export async function listCampaignAlerts(owner: string, limit: number, cursor?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new AlertError(400, 'Invalid page size');
    const owned = { rule: { campaign: { advertiser_id: owner } } };
    if (cursor && !await prisma.campaignAlertEvent.findFirst({ where: { id: cursor, ...owned }, select: { id: true } })) {
        throw new AlertError(400, 'Invalid cursor');
    }
    const [rows, unread] = await Promise.all([
        prisma.campaignAlertEvent.findMany({ where: owned, orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: limit + 1,
            include: { rule: { select: { kind: true, campaign: { select: { id: true, title: true } } } } } }),
        prisma.campaignAlertEvent.count({ where: { ...owned, read_at: null } }),
    ]);
    const items = rows.slice(0, limit);
    return { items, unread, next_cursor: rows.length > limit ? items[items.length - 1].id : null };
}
export async function markCampaignAlertRead(owner: string, id: string) {
    const rows = await targetedQuery<{ id: string }>(Prisma.sql`UPDATE campaign_alert_events
        SET read_at = COALESCE(read_at, ${new Date()}) WHERE id = ${id} AND rule_id IN
        (SELECT r.id FROM campaign_alert_rules r JOIN campaigns c ON c.id = r.campaign_id WHERE c.advertiser_id = ${owner})
        RETURNING id`);
    if (!rows.length) throw new AlertError(404, 'Alert not found');
}

let cursor: string | undefined;
/** Scan a bounded page each tick. The unique rule/day key makes concurrent workers idempotent. */
export async function evaluateCampaignAlerts(now = new Date()) {
    const rules = await prisma.campaignAlertRule.findMany({
        where: { enabled: true, campaign: { status: 'ACTIVE' }, ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: 'asc' }, take: 50,
        include: { campaign: { select: { id: true, budget: true, spent: true, start_date: true, created_at: true } } },
    });
    cursor = rules.length === 50 ? rules[rules.length - 1].id : undefined;
    let emitted = 0, failures = 0, next = 0;
    const dayKey = now.toISOString().slice(0, 10);
    await Promise.all(Array.from({ length: Math.min(4, rules.length) }, async () => {
        while (next < rules.length) {
            const rule = rules[next++];
            try {
                const parsed = alertRuleSchema.parse({ kind: rule.kind, threshold: rule.threshold,
                    windowDays: rule.window_days, minImpressions: rule.min_impressions, enabled: rule.enabled });
                const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
                const start = today - parsed.windowDays * 86400000;
                const completeWindow = Math.max(rule.campaign.created_at.getTime(), rule.campaign.start_date?.getTime() ?? 0) <= start;
                let impressions = 0, clicks = 0;
                if (parsed.kind !== 'BUDGET_PERCENT' && completeWindow) {
                    const daily = await readDailyCampaignCounts(rule.campaign_id, parsed.windowDays + 1, now);
                    for (const day of daily) if (day.date < dayKey) {
                        impressions += day.impressions; clicks += day.clicks;
                    }
                }
                const result = evaluateCampaignAlert(parsed, { ...rule.campaign, impressions, clicks, completeWindow });
                if (!result) continue;
                const rows = await targetedQuery<{ id: string }>(Prisma.sql`INSERT INTO campaign_alert_events
                    (id, rule_id, day_key, observed, message, created_at)
                    SELECT ${randomUUID()}, r.id, ${dayKey}, ${result.observed}, ${result.message}, ${now}
                    FROM campaign_alert_rules r JOIN campaigns c ON c.id = r.campaign_id
                    WHERE r.id = ${rule.id} AND r.version = ${rule.version} AND r.enabled = ${true}
                      AND CAST(c.status AS TEXT) = 'ACTIVE'
                    ON CONFLICT(rule_id, day_key) DO NOTHING RETURNING id`);
                emitted += rows.length;
            } catch { failures++; }
        }
    }));
    if (failures) throw new Error('Campaign alert evaluation failed for ' + failures + ' rules');
    return { examined: rules.length, emitted };
}
