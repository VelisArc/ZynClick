import { CPC_CLICK_PRICE_MULTIPLIER, MIN_CLICK_COST_INR, MIN_IMPRESSION_COST_INR } from '../constants/monetization';

export interface CampaignForecastInput {
    budget: number;
    bid: number;
    billingModel: 'CPM' | 'CPC';
    ctrPercent: number;
    days: number;
    dailyImpressionCap?: number;
}

/** Budget-limited estimates assuming continuous delivery and the supplied CTR. */
export function forecastCampaign(input: CampaignForecastInput) {
    const { budget, bid, billingModel, ctrPercent, days, dailyImpressionCap } = input;
    if (!Number.isFinite(budget) || budget <= 0 || !Number.isFinite(bid) || bid <= 0 ||
        !Number.isFinite(ctrPercent) || ctrPercent < 0 || ctrPercent > 100 ||
        !Number.isSafeInteger(days) || days < 1 || days > 365 ||
        !['CPM', 'CPC'].includes(billingModel) ||
        (dailyImpressionCap !== undefined && (!Number.isSafeInteger(dailyImpressionCap) || dailyImpressionCap < 1))) {
        throw new RangeError('Invalid campaign forecast inputs');
    }
    const ctr = ctrPercent / 100;
    // Campaign bids are expressed per thousand impressions for both models.
    // The live auction may apply additional dynamic and creative multipliers.
    const baseImpressionCost = Math.max(MIN_IMPRESSION_COST_INR, bid / 1000);
    const costPerClick = Math.max(MIN_CLICK_COST_INR, baseImpressionCost * CPC_CLICK_PRICE_MULTIPLIER);
    const costPerImpression = billingModel === 'CPM' ? baseImpressionCost : costPerClick * ctr;
    const cap = dailyImpressionCap === undefined ? Infinity : dailyImpressionCap * days;
    const budgetLimit = costPerImpression > 0 ? budget / costPerImpression : Infinity;
    // CPC with zero CTR cannot determine a finite delivery estimate from budget alone.
    const unbounded = !Number.isFinite(Math.min(cap, budgetLimit));
    const impressions = unbounded ? null : Math.floor(Math.min(cap, budgetLimit));
    const clicks = impressions === null ? null : Math.floor(impressions * ctr);
    const estimatedSpend = impressions === null ? null :
        Math.min(budget, Math.round((billingModel === 'CPM' ? impressions * costPerImpression : (clicks ?? 0) * costPerClick) * 100) / 100);
    return {
        estimatedImpressions: impressions,
        estimatedClicks: clicks,
        estimatedSpend,
        remainingBudget: estimatedSpend === null ? null : Math.round((budget - estimatedSpend) * 100) / 100,
        limitingFactor: unbounded ? 'INSUFFICIENT_DELIVERY_ASSUMPTIONS' : cap < budgetLimit ? 'DAILY_CAP' : 'BUDGET',
        assumptions: { ctrPercent, days, billingModel, bid, baseImpressionCost, costPerClick, dailyImpressionCap: dailyImpressionCap ?? null },
    };
}

