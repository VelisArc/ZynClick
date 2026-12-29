export type VariantIdentity = { group: string; origin: string; slot: 'A' | 'B' | 'C' };

export function variantIdentity(payload: unknown): VariantIdentity | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const p = payload as Record<string, unknown>;
    const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    if (!validId(p.variant_group_id) || !validId(p.variant_origin_campaign_id) ||
        typeof p.variant_slot !== 'string' || !['A', 'B', 'C'].includes(p.variant_slot)) return null;
    return { group: p.variant_group_id, origin: p.variant_origin_campaign_id, slot: p.variant_slot as VariantIdentity['slot'] };
}

/** Wilson score interval for the proportion of distinct clicks that converted. */
export function wilsonInterval(successes: number, trials: number): { rate: number; lower: number; upper: number } | null {
    if (!Number.isSafeInteger(successes) || !Number.isSafeInteger(trials) ||
        trials <= 0 || successes < 0 || successes > trials) return null;
    const z = 1.959963984540054;
    const p = successes / trials;
    const denominator = 1 + z * z / trials;
    const center = (p + z * z / (2 * trials)) / denominator;
    const margin = z * Math.sqrt(p * (1 - p) / trials + z * z / (4 * trials * trials)) / denominator;
    return { rate: p * 100, lower: Math.max(0, center - margin) * 100, upper: Math.min(1, center + margin) * 100 };
}

export function variantComparisonCsv(rows: Array<{
    id: string; title: string; slot: string; status: string; impressions: number; clicks: number;
    conversions: number; convertedClicks: number; spendMinor: number; valueMinor: number;
    ctrPercent: number | null; conversionRate: ReturnType<typeof wilsonInterval>;
}>) {
    const cell = (value: unknown) => {
        let text = value == null ? '' : String(value);
        // Prevent spreadsheet formula execution when opening user-controlled titles.
        if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
        return '"' + text.replace(/"/g, '""') + '"';
    };
    const header = ['id', 'title', 'slot', 'status', 'impressions', 'clicks', 'conversions', 'converted_clicks',
        'spend_minor', 'value_minor', 'ctr_percent', 'conversion_rate_percent', 'conversion_rate_lower_95', 'conversion_rate_upper_95'];
    return [header.map(cell).join(','), ...rows.map(r => [
        r.id, r.title, r.slot, r.status, r.impressions, r.clicks, r.conversions, r.convertedClicks,
        r.spendMinor, r.valueMinor, r.ctrPercent, r.conversionRate?.rate, r.conversionRate?.lower, r.conversionRate?.upper,
    ].map(cell).join(','))].join('\r\n');
}
