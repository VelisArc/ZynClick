import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { z } from 'zod';

/** A rule matches the registered domain and its subdomains on label boundaries. */
export function normalizeInventoryDomain(value: string): string | null {
    const raw = value.trim().toLowerCase().replace(/\.$/, '');
    if (!raw || /[\s/:?#@*\\]/.test(raw)) return null;
    const domain = domainToASCII(raw).toLowerCase();
    if (!domain || domain.length > 253 || isIP(domain)) return null;
    const labels = domain.split('.');
    if (labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    return domain;
}

const domains = z.array(z.string().max(253)).max(200).transform((values, ctx) => {
    const normalized = values.map(normalizeInventoryDomain);
    if (normalized.some(value => value === null)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use domain names without schemes, paths, ports or wildcards' });
        return z.NEVER;
    }
    return [...new Set(normalized as string[])].sort();
});

export const inventoryDomainPolicySchema = z.object({ allow: domains, block: domains }).strict();
export type InventoryDomainPolicy = z.infer<typeof inventoryDomainPolicySchema>;

export function matchesInventoryDomainPolicy(stored: string | null | undefined, publisherDomain: string | null | undefined): boolean {
    if (stored == null) return true;
    try {
        const policy = inventoryDomainPolicySchema.parse(JSON.parse(stored));
        if (!policy.allow.length && !policy.block.length) return true;
        const host = normalizeInventoryDomain(publisherDomain || '');
        if (!host) return false;
        const matches = (domain: string) => host === domain || host.endsWith('.' + domain);
        return !policy.block.some(matches) && (!policy.allow.length || policy.allow.some(matches));
    } catch {
        // A corrupt policy must never broaden delivery.
        return false;
    }
}
