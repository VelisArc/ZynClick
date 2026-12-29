import { z } from 'zod';

export const CONVERSION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export const conversionInputSchema = z.object({
    campaignId: z.string().trim().min(1).max(128),
    clickId: z.string().trim().min(1).max(128),
    externalId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_.:-]+$/),
    valueMinor: z.number().int().min(0).max(2147483647),
}).strict();

export type ConversionInput = z.infer<typeof conversionInputSchema>;
export const conversionBatchSchema = z.object({
    items: z.array(conversionInputSchema).min(1).max(40),
}).strict();

/** Only a successfully recorded, trusted click may be passed here. */
export function attachConversionClickId(target: string | null, clickId: string | null): string | null {
    if (!target || !clickId) return target;
    try {
        const url = new URL(target);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return target;
        url.searchParams.set('zyn_click_id', clickId);
        return url.toString();
    } catch {
        return target;
    }
}
