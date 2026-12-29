import prisma from '../lib/prisma';
import { campaignFrequencyPolicySchema, parseCampaignFrequencyPolicy, type CampaignFrequencyPolicy } from '../lib/campaign-frequency-policy';

export async function getCampaignFrequencyPolicy(id: string, advertiserId: string) {
    const campaign = await prisma.campaign.findFirst({ where: { id, advertiser_id: advertiserId },
        select: { id: true, frequency_policy: true } });
    if (!campaign) return null;
    try { return { id, policy: parseCampaignFrequencyPolicy(campaign.frequency_policy), invalid: false }; }
    catch { return { id, policy: null, invalid: true }; }
}

export async function setCampaignFrequencyPolicy(id: string, advertiserId: string, input: CampaignFrequencyPolicy | null) {
    const policy = input === null ? null : campaignFrequencyPolicySchema.parse(input);
    const result = await prisma.campaign.updateMany({ where: { id, advertiser_id: advertiserId },
        data: { frequency_policy: policy ? JSON.stringify(policy) : null } });
    return result.count ? { id, policy, invalid: false } : null;
}
