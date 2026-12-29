import { z } from 'zod';

export const alertKinds = ['BUDGET_PERCENT', 'CTR_BELOW', 'NO_IMPRESSIONS'] as const;
export type AlertKind = typeof alertKinds[number];
export const alertRuleSchema = z.object({
    kind: z.enum(alertKinds), threshold: z.number().finite().min(0).max(100).nullable(),
    windowDays: z.number().int().min(1).max(7), minImpressions: z.number().int().min(1).max(1000000),
    enabled: z.boolean(),
}).strict().superRefine((rule, ctx) => {
    if ((rule.kind === 'NO_IMPRESSIONS' && rule.threshold !== null) ||
        (rule.kind !== 'NO_IMPRESSIONS' && rule.threshold === null) ||
        (rule.kind === 'BUDGET_PERCENT' && rule.threshold === 0)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['threshold'], message: 'Invalid threshold for alert kind' });
    }
});
export type AlertRuleInput = z.infer<typeof alertRuleSchema>;

export function evaluateCampaignAlert(rule: AlertRuleInput, data: {
    budget: number; spent: number; impressions: number; clicks: number; completeWindow: boolean;
}) {
    if (rule.kind === 'BUDGET_PERCENT') {
        if (data.budget <= 0 || rule.threshold === null) return null;
        const observed = data.spent / data.budget * 100;
        return observed >= rule.threshold ? { observed, message: 'Budget utilization reached ' + observed.toFixed(2) + '%.' } : null;
    }
    if (!data.completeWindow) return null;
    if (rule.kind === 'NO_IMPRESSIONS') {
        return data.impressions === 0 ? { observed: 0, message: 'No impressions in the completed UTC observation days.' } : null;
    }
    if (data.impressions < rule.minImpressions || rule.threshold === null) return null;
    const observed = data.clicks / data.impressions * 100;
    return observed < rule.threshold ? { observed, message: 'Click-through rate fell to ' + observed.toFixed(2) + '%.' } : null;
}
