import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { variantIdentity, wilsonInterval } from '../lib/variant-comparison';
import { ConversionError } from './conversion-attribution.service';
import { getConversionPerformance } from './conversion-performance.service';

/** Compare the actual independently served campaigns created by Variant Lab. */
export async function getVariantComparison(ownerId: string, anchorId: string, days: number, now = new Date()) {
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new ConversionError(400, 'Invalid report window');
    const anchor = await prisma.campaign.findFirst({
        where: { id: anchorId, advertiser_id: ownerId }, select: { creative_payload: true },
    });
    if (!anchor) throw new ConversionError(404, 'Campaign not found');
    const identity = variantIdentity(anchor.creative_payload);
    if (!identity) throw new ConversionError(422, 'Campaign does not belong to a variant pack');
    const d1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    const group = d1
        ? Prisma.sql`json_extract(CASE WHEN json_valid(creative_payload) THEN creative_payload ELSE '{}' END, '$.variant_group_id')`
        : Prisma.sql`creative_payload->>'variant_group_id'`;
    const origin = d1
        ? Prisma.sql`json_extract(CASE WHEN json_valid(creative_payload) THEN creative_payload ELSE '{}' END, '$.variant_origin_campaign_id')`
        : Prisma.sql`creative_payload->>'variant_origin_campaign_id'`;
    const ids = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM campaigns WHERE advertiser_id = ${ownerId} AND ${group} = ${identity.group}
          AND ${origin} = ${identity.origin} ORDER BY id LIMIT 4`);
    if (ids.length > 3) throw new ConversionError(409, 'Variant pack contains duplicate campaigns');
    const campaigns = await prisma.campaign.findMany({
        where: { advertiser_id: ownerId, id: { in: ids.map(row => row.id) } },
        select: { id: true, title: true, status: true, creative_payload: true },
    });
    const variants = campaigns.map(c => ({ ...c, identity: variantIdentity(c.creative_payload) }));
    if (!variants.length || variants.some(v => !v.identity) ||
        new Set(variants.map(v => v.identity?.slot)).size !== variants.length) {
        throw new ConversionError(409, 'Variant pack contains invalid or duplicate slots');
    }
    variants.sort((a, b) => a.identity!.slot.localeCompare(b.identity!.slot));
    const rows = [];
    // Bound reporting queries to avoid amplifying load on the event tables.
    for (const variant of variants) {
        const report = await getConversionPerformance(ownerId, variant.id, days, now);
        const t = report.totals;
        rows.push({
            id: variant.id, title: variant.title, slot: variant.identity!.slot, status: variant.status,
            impressions: t.impressions, clicks: t.clicks, conversions: t.conversions, convertedClicks: t.convertedClicks,
            spendMinor: t.spendMinor, valueMinor: t.valueMinor,
            ctrPercent: t.impressions > 0 ? t.clicks / t.impressions * 100 : null,
            conversionRate: wilsonInterval(t.convertedClicks, t.clicks),
            costPerConversionMinor: t.costPerConversionMinor, returnOnAdSpend: t.returnOnAdSpend,
        });
    }
    const baseline = rows.find(row => row.slot === 'A') || rows[0];
    return {
        groupId: identity.group, originCampaignId: identity.origin, baselineId: baseline.id,
        period: { days, end: now.toISOString() },
        methodology: 'Observed campaign results. Conversion intervals use distinct converted clicks and a 95% Wilson score interval. Traffic is not randomized.',
        rows: rows.map(row => ({ ...row,
            ctrDeltaPoints: row.ctrPercent !== null && baseline.ctrPercent !== null ? row.ctrPercent - baseline.ctrPercent : null,
            conversionDeltaPoints: row.conversionRate && baseline.conversionRate ? row.conversionRate.rate - baseline.conversionRate.rate : null,
        })),
    };
}
