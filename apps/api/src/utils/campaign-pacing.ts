/** Shared by live auction scoring and advertiser pacing diagnostics. */
export interface PacingCampaign {
    budget: number;
    spent: number;
    start_date: string | Date | null;
    end_date: string | Date | null;
}

function clampScore(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.min(max, Math.max(min, value));
}

export function campaignLifecycleProgress(campaign: PacingCampaign, now: Date): number | null {
    const startTime = campaign.start_date ? new Date(campaign.start_date).getTime() : Number.NaN;
    const endTime = campaign.end_date ? new Date(campaign.end_date).getTime() : Number.NaN;
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) {
        return null;
    }

    return clampScore((now.getTime() - startTime) / Math.max(endTime - startTime, 1), 0, 1);
}

export function budgetPacingMultiplier(campaign: PacingCampaign, now = new Date()): number {
    const budget = Math.max(Number(campaign.budget || 0), 0);
    const spent = Math.max(Number(campaign.spent || 0), 0);
    if (budget <= 0) {
        return 0.7;
    }

    const remainingRatio = clampScore((budget - spent) / budget, 0, 1);
    const spentRatio = clampScore(spent / budget, 0, 1.4);
    let pacing = 0.68 + Math.sqrt(remainingRatio) * 0.42;
    const lifecycleProgress = campaignLifecycleProgress(campaign, now);
    if (lifecycleProgress !== null) {
        const paceGap = spentRatio - lifecycleProgress;
        if (paceGap > 0) {
            pacing *= clampScore(1 - paceGap * 0.72, 0.45, 1.02);
        } else {
            pacing *= clampScore(1 + Math.min(Math.abs(paceGap) * 0.34, 0.16), 0.92, 1.16);
        }

        if (lifecycleProgress > 0.92 && spentRatio < lifecycleProgress * 0.72) {
            pacing *= 1.06;
        }
    }

    if (remainingRatio < 0.08) {
        pacing *= 0.82;
    }
    if (remainingRatio < 0.02) {
        pacing *= 0.68;
    }

    return clampScore(pacing, 0.38, 1.22);
}

export function describeCampaignPacing(campaign: PacingCampaign & { status: string }, now = new Date()) {
    const budget = Math.max(0, campaign.budget);
    const spent = Math.max(0, campaign.spent);
    const spentRatio = budget > 0 ? spent / budget : 0;
    const lifecycle = campaignLifecycleProgress(campaign, now);
    const gap = lifecycle === null ? null : spentRatio - lifecycle;
    const remaining = Math.max(0, budget - spent);
    const start = campaign.start_date ? new Date(campaign.start_date).getTime() : NaN;
    const end = campaign.end_date ? new Date(campaign.end_date).getTime() : NaN;
    const signals: string[] = [];
    if (campaign.status !== 'ACTIVE') signals.push('DELIVERY_INACTIVE');
    if (Number.isFinite(start) && now.getTime() < start) signals.push('BEFORE_START');
    if (Number.isFinite(end) && now.getTime() >= end) signals.push('AFTER_END');
    if (remaining <= 0) signals.push('BUDGET_EXHAUSTED');
    else if (budget > 0 && remaining / budget < 0.08) signals.push('LOW_REMAINING_BUDGET');
    if (gap !== null && gap > 0.15) signals.push('AHEAD_OF_LINEAR_PACE');
    if (gap !== null && gap < -0.15) signals.push('BEHIND_LINEAR_PACE');
    return {
        as_of: now.toISOString(),
        budget,
        spent,
        remaining_budget: Number(remaining.toFixed(2)),
        spent_ratio: spentRatio,
        lifecycle_progress: lifecycle,
        pace_gap: gap,
        auction_pacing_multiplier: budgetPacingMultiplier(campaign, now),
        signals,
    };
}
