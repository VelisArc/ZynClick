import { CampaignStatus, Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { timeRange } from '../lib/database-time-sql';
import { setTimeout as delay } from 'node:timers/promises';

export const dailySpendLimitSchemaValue = 1_000_000_000;
const round = (n: number) => Number(n.toFixed(6));
class CampaignChargeConflict extends Error {}

export function utcSpendDay(now: Date) {
    if (!Number.isFinite(now.getTime())) throw new RangeError('Invalid spend date');
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return { key: start.toISOString().slice(0, 10), start, end: new Date(start.getTime() + 86400000) };
}

export function nextDailySpend(current: number, charge: number, limit: number | null): number | null {
    if (!Number.isFinite(current) || !Number.isFinite(charge) || current < 0 || charge < 0 ||
        (limit !== null && (!Number.isFinite(limit) || limit < 0))) return null;
    const next = round(current + charge);
    return limit !== null && next > limit + 1e-9 ? null : next;
}

/** Read historical billed events when a campaign has no counter for this UTC day. */
export async function readBilledSpendForDay(id: string, now: Date) {
    const { start, end } = utcSpendDay(now);
    const d1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    const range = timeRange(Prisma.raw('e.created_at'), start, end, d1);
    const sums = await Promise.all((['impressions', 'clicks'] as const).map(table =>
        prisma.$queryRaw<Array<{ amount: number | string | null }>>(Prisma.sql`
            SELECT SUM(e.billed_amount) AS amount FROM ${Prisma.raw(table)} e
            WHERE e.campaign_id = ${id} AND ${range}
        `)));
    return round(sums.reduce((sum, rows) => sum + Number(rows[0]?.amount ?? 0), 0));
}

/**
 * Reserve a charge in the same transaction as the billed event. The compare-and-
 * swap protects both the lifetime budget and daily counter against concurrent writers.
 */
export async function prepareCampaignDailySpend(id: string, now: Date) {
    const state = await prisma.campaign.findUnique({ where: { id }, select: { daily_spend_day: true, spent: true } });
    if (!state) return null;
    return state.daily_spend_day === utcSpendDay(now).key ? null
        : { spent: state.spent, amount: await readBilledSpendForDay(id, now) };
}

export async function reserveCampaignCharge(tx: Prisma.TransactionClient, id: string, charge: number, now: Date,
    baseline: { spent: number; amount: number } | null) {
    const state = await tx.campaign.findUnique({ where: { id }, select: {
        status: true, spent: true, budget: true, daily_spend_limit: true,
        daily_spend_day: true, daily_spend_amount: true,
    } });
    if (!state || state.status !== CampaignStatus.ACTIVE || !Number.isFinite(charge) || charge < 0) return false;
    if (charge === 0) return true;
    if (state.spent + charge > state.budget + 1e-9) return false;
    const day = utcSpendDay(now).key;
    // The baseline is read before opening the transaction to avoid holding a
    // database connection while waiting for a second one.
    const current = state.daily_spend_day === day ? state.daily_spend_amount
        : baseline && baseline.spent === state.spent ? baseline.amount : null;
    if (current === null) throw new CampaignChargeConflict();
    const next = nextDailySpend(current, charge, state.daily_spend_limit);
    if (next === null) return false;
    const updated = await tx.campaign.updateMany({ where: {
        id, status: CampaignStatus.ACTIVE, spent: state.spent, budget: state.budget,
        daily_spend_limit: state.daily_spend_limit, daily_spend_day: state.daily_spend_day,
        daily_spend_amount: state.daily_spend_amount,
    }, data: { spent: { increment: charge }, daily_spend_day: day, daily_spend_amount: next } });
    if (updated.count !== 1) throw new CampaignChargeConflict();
    return true;
}

/** Retry only transactions known to have rolled back before replaying billing writes. */
export async function runCampaignBillingTransaction<T>(id: string, time: Date, needsBaseline: boolean,
    work: (tx: Prisma.TransactionClient, baseline: { spent: number; amount: number } | null) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        const baseline = needsBaseline ? await prepareCampaignDailySpend(id, time) : null;
        try {
            return await prisma.$transaction(tx => work(tx, baseline));
        } catch (error) {
            const conflict = error instanceof CampaignChargeConflict ||
                (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') ||
                (error instanceof Error && error.message === 'D1 concurrent update; retry the request');
            if (!conflict || attempt >= 3) throw error;
            await delay(5 * (attempt + 1) + Math.floor(Math.random() * 10));
        }
    }
}

export async function setCampaignDailySpendLimit(id: string, advertiserId: string, limit: number | null) {
    if (limit !== null && (!Number.isFinite(limit) || limit <= 0 || limit > dailySpendLimitSchemaValue ||
        Number(limit.toFixed(2)) !== limit)) throw new RangeError('Invalid daily spend limit');
    const updated = await prisma.campaign.updateMany({ where: { id, advertiser_id: advertiserId },
        data: { daily_spend_limit: limit } });
    return updated.count ? { id, limit } : null;
}

export async function getCampaignDailySpend(id: string, advertiserId: string, now = new Date()) {
    const state = await prisma.campaign.findFirst({ where: { id, advertiser_id: advertiserId },
        select: { id: true, daily_spend_limit: true, daily_spend_day: true, daily_spend_amount: true } });
    if (!state) return null;
    const day = utcSpendDay(now).key;
    const spent = state.daily_spend_day === day ? state.daily_spend_amount : await readBilledSpendForDay(id, now);
    return { id, day, currency: 'INR', limit: state.daily_spend_limit, spent,
        remaining: state.daily_spend_limit === null ? null : Math.max(0, round(state.daily_spend_limit - spent)) };
}
