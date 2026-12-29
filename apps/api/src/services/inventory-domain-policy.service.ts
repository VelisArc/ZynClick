import prisma from '../lib/prisma';
import { inventoryDomainPolicySchema, InventoryDomainPolicy } from '../lib/inventory-domain-policy';

export async function getInventoryDomainPolicy(id: string, advertiserId: string) {
    const campaign = await prisma.campaign.findFirst({
        where: { id, advertiser_id: advertiserId },
        select: { id: true, inventory_domain_policy: true },
    });
    if (!campaign) return null;
    let policy: InventoryDomainPolicy = { allow: [], block: [] };
    let invalid = false;
    if (campaign.inventory_domain_policy !== null) {
        try { policy = inventoryDomainPolicySchema.parse(JSON.parse(campaign.inventory_domain_policy)); }
        catch { invalid = true; }
    }
    return { id: campaign.id, policy, invalid };
}

export async function setInventoryDomainPolicy(id: string, advertiserId: string, input: InventoryDomainPolicy) {
    const policy = inventoryDomainPolicySchema.parse(input);
    const result = await prisma.campaign.updateMany({
        where: { id, advertiser_id: advertiserId },
        data: { inventory_domain_policy: policy.allow.length || policy.block.length ? JSON.stringify(policy) : null },
    });
    return result.count ? { id, policy, invalid: false } : null;
}
