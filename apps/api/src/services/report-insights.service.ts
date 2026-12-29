export type ReportDay = {
    date: string;
    impressions: number;
    clicks: number;
    revenue: number;
};

type Totals = { impressions: number; clicks: number; revenue: number };
type Insight = {
    metric: 'traffic' | 'ctr' | 'value';
    direction: 'up' | 'down';
    change_percent: number;
    explanation: string;
    recommendation: string;
};

const sum = (days: ReportDay[]): Totals => days.reduce((total, day) => ({
    impressions: total.impressions + day.impressions,
    clicks: total.clicks + day.clicks,
    revenue: total.revenue + day.revenue,
}), { impressions: 0, clicks: 0, revenue: 0 });

// Wilson intervals avoid treating small samples as reliable CTR changes.
export function ctrInterval(clicks: number, impressions: number): [number, number] | null {
    if (!Number.isFinite(clicks) || !Number.isFinite(impressions) ||
        impressions <= 0 || clicks < 0 || clicks > impressions) return null;
    const z = 1.96;
    const p = clicks / impressions;
    const denominator = 1 + z * z / impressions;
    const center = (p + z * z / (2 * impressions)) / denominator;
    const margin = z * Math.sqrt(p * (1 - p) / impressions + z * z / (4 * impressions ** 2)) / denominator;
    return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

export function analyzeReport(days: ReportDay[], now = new Date()) {
    const today = now.toISOString().slice(0, 10);
    const completed = days.filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day.date) && day.date < today &&
        [day.impressions, day.clicks, day.revenue].every(value => Number.isFinite(value) && value >= 0))
        .sort((a, b) => a.date.localeCompare(b.date));
    const unique = Array.from(new Map(completed.map(day => [day.date, day])).values());
    const windowDays = Math.min(14, Math.floor(unique.length / 2));
    if (windowDays < 2) return { status: 'insufficient_data' as const, window_days: windowDays, insights: [] as Insight[] };
    const previousDays = unique.slice(-2 * windowDays, -windowDays);
    const currentDays = unique.slice(-windowDays);
    // Missing calendar days would make the comparison misleading.
    const dates = [...previousDays, ...currentDays];
    if (dates.some((day, index) => index > 0 && Date.parse(day.date) - Date.parse(dates[index - 1].date) !== 86400000)) {
        return { status: 'insufficient_data' as const, window_days: windowDays, insights: [] as Insight[] };
    }
    const previous = sum(previousDays);
    const current = sum(currentDays);
    const insights: Insight[] = [];
    const compare = (metric: 'traffic' | 'value', before: number, after: number, minimum: number) => {
        if (before < minimum) return;
        const change = (after - before) / before * 100;
        if (Math.abs(change) >= 20) insights.push({ metric, direction: change > 0 ? 'up' : 'down',
            change_percent: Math.round(change * 10) / 10,
            explanation: `${metric === 'traffic' ? 'Impressions' : 'Reported value'} changed by at least 20% across the compared periods.`,
            recommendation: metric === 'traffic'
                ? (change > 0 ? 'Review inventory capacity and delivery quality.' : 'Review active inventory, targeting and delivery status.')
                : (change > 0 ? 'Review traffic and pricing changes behind the increase.' : 'Review traffic and pricing changes behind the decrease.') });
    };
    compare('traffic', previous.impressions, current.impressions, 100);
    compare('value', previous.revenue, current.revenue, 1);
    const oldInterval = ctrInterval(previous.clicks, previous.impressions);
    const newInterval = ctrInterval(current.clicks, current.impressions);
    if (previous.impressions >= 100 && current.impressions >= 100 && oldInterval && newInterval) {
        const oldRate = previous.clicks / previous.impressions;
        const newRate = current.clicks / current.impressions;
        if (oldRate > 0 && (newInterval[0] > oldInterval[1] || newInterval[1] < oldInterval[0])) {
            const change = (newRate - oldRate) / oldRate * 100;
            insights.push({ metric: 'ctr', direction: change > 0 ? 'up' : 'down',
                change_percent: Math.round(change * 10) / 10,
                explanation: 'CTR intervals do not overlap at the 95% confidence level.',
                recommendation: 'Review creative and placement mix before changing campaign settings.' });
        }
    }
    return { status: 'ready' as const, window_days: windowDays, previous, current,
        previous_start: previousDays[0].date, current_start: currentDays[0].date,
        current_end: currentDays[currentDays.length - 1].date, insights };
}
