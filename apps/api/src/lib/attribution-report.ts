export const UTC_DAY_MS = 86_400_000;

export function attributionWindow(days: number, now = new Date()) {
    if (!Number.isInteger(days) || days < 1 || days > 90 || !Number.isFinite(now.getTime())) {
        throw new RangeError('Invalid attribution window');
    }
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const start = new Date(end.getTime() - days * UTC_DAY_MS);
    const dates = Array.from({ length: days }, (_, index) =>
        new Date(start.getTime() + index * UTC_DAY_MS).toISOString().slice(0, 10));
    return { start, end, dates };
}

export type AttributionEvent = { day: string; kind: 'impression' | 'click' | 'conversion'; count: number; amount: number };

export function summarizeAttribution(dates: string[], events: AttributionEvent[]) {
    const daily = dates.map(date => ({ date, impressions: 0, clicks: 0, conversions: 0, spend: 0, valueMinor: 0 }));
    const byDay = new Map(daily.map(row => [row.date, row]));
    for (const event of events) {
        const row = byDay.get(event.day);
        if (!row) continue;
        if (event.kind === 'impression') row.impressions += event.count;
        if (event.kind === 'click') row.clicks += event.count;
        if (event.kind === 'conversion') row.conversions += event.count;
        if (event.kind === 'conversion') row.valueMinor += event.amount;
        else row.spend += event.amount;
    }
    const totals = daily.reduce((sum, row) => ({
        impressions: sum.impressions + row.impressions, clicks: sum.clicks + row.clicks,
        conversions: sum.conversions + row.conversions, spend: sum.spend + row.spend,
        valueMinor: sum.valueMinor + row.valueMinor,
    }), { impressions: 0, clicks: 0, conversions: 0, spend: 0, valueMinor: 0 });
    const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
    return {
        totals: { ...totals, spend: round(totals.spend),
            roas: totals.spend > 0 ? round(totals.valueMinor / 100 / totals.spend) : null,
            costPerConversion: totals.conversions > 0 ? round(totals.spend / totals.conversions) : null },
        daily: daily.map(row => ({ ...row, spend: round(row.spend) })),
    };
}
