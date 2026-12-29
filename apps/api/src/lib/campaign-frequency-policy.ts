import { createHash } from 'node:crypto';
import { z } from 'zod';

export const campaignFrequencyPolicySchema = z.object({
    limit: z.number().int().min(1).max(1000),
    windowSeconds: z.number().int().min(60).max(30 * 86400),
    identity: z.enum(['VISITOR', 'NETWORK']),
    scope: z.enum(['CAMPAIGN', 'AD_UNIT']),
}).strict();
export type CampaignFrequencyPolicy = z.infer<typeof campaignFrequencyPolicySchema>;

export function parseCampaignFrequencyPolicy(stored: string | null): CampaignFrequencyPolicy | null {
    if (stored === null) return null;
    return campaignFrequencyPolicySchema.parse(JSON.parse(stored));
}

/** A configured cap requires consent and a valid identifier of the selected kind. */
export function frequencyReservationKey(policy: CampaignFrequencyPolicy, campaignId: string, adUnitId: string,
    consent: boolean, visitorId: string | null, networkUserKey: string | null): string | null {
    const identity = policy.identity === 'VISITOR' ? visitorId : networkUserKey;
    if (!consent || !identity || !/^[A-Za-z0-9_-]{12,160}$/.test(identity)) return null;
    const hash = createHash('sha256').update(identity).digest('hex');
    const scope = policy.scope === 'AD_UNIT' ? 'unit:' + adUnitId : 'campaign';
    return `ads:campaign-frequency:v1:${campaignId}:${policy.identity}:${scope}:${policy.windowSeconds}:${hash}`;
}
