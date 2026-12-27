export const BASE_CPM_RATE = 2.5;
export const PLATFORM_FEE_RATE = 0.3;
export const PUBLISHER_REVENUE_RATE = 0.7;
export const WITHDRAWAL_MAINTENANCE_RATE = 0;
export const DEFAULT_PAYOUT_THRESHOLD = 100;

function toFiniteNumber(value: string | undefined, fallback: number): number {
    const parsed = Number.parseFloat(String(value || '').trim());
    return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export const MIN_IMPRESSION_COST_INR = clamp(
    toFiniteNumber(process.env.AD_MIN_IMPRESSION_COST_INR, 0.03),
    0.001,
    10
);
export const CPC_CLICK_PRICE_MULTIPLIER = clamp(
    toFiniteNumber(process.env.AD_CPC_PRICE_MULTIPLIER, 5),
    1,
    5
);
export const CREATIVE_AD_PRICE_MULTIPLIER = clamp(
    toFiniteNumber(process.env.AD_CREATIVE_PRICE_MULTIPLIER, 3),
    1,
    10
);
export const MIN_CLICK_COST_INR = Number.parseFloat(
    (MIN_IMPRESSION_COST_INR * CPC_CLICK_PRICE_MULTIPLIER).toFixed(6)
);

export function roundMoney(value: number): number {
    return Number.parseFloat(value.toFixed(2));
}

export function roundWholeRupee(value: number): number {
    return Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
}

export function splitRevenue(grossRevenue: number) {
    const safeGross = Math.max(0, grossRevenue);
    const gross = roundMoney(safeGross);
    const platformFee = roundMoney(gross * PLATFORM_FEE_RATE);
    const publisherEarnings = roundMoney(gross - platformFee);

    return {
        gross,
        platform_fee: platformFee,
        publisher_earnings: publisherEarnings,
    };
}

export function calculateWithdrawalBreakdown(requestedAmount: number) {
    const requested = roundWholeRupee(Math.max(0, requestedAmount));
    const maintenanceFee = roundWholeRupee(requested * WITHDRAWAL_MAINTENANCE_RATE);
    const netPayout = roundWholeRupee(Math.max(0, requested - maintenanceFee));

    return {
        requested_amount: requested,
        maintenance_fee: maintenanceFee,
        net_payout: netPayout,
    };
}
