import {
    AdCategory,
    CampaignBillingModel,
    CampaignScheduleMode,
    CampaignStatus,
    DeviceTarget,
    InventoryPlatform,
} from '@prisma/client';
import { CreativeMode, detectCreativeMode } from '../constants/campaign';
import prisma from '../lib/prisma';
import { inventoryDomainPolicySchema } from '../lib/inventory-domain-policy';
import { parseCampaignFrequencyPolicy } from '../lib/campaign-frequency-policy';
import { createCampaign } from './campaign.service';

const ELIGIBLE_SOURCE_STATUSES = [
    CampaignStatus.DRAFT,
    CampaignStatus.PENDING,
    CampaignStatus.ACTIVE,
    CampaignStatus.PAUSED,
];

type VariantSlot = 'A' | 'B' | 'C';

type VariantStrategy = {
    slot: VariantSlot;
    label: string;
    headlinePrefix: string;
    secondaryTitle: string;
    descriptionLead: string;
    ctaLabel: string;
    theme: string;
  };

type VariantSourceCampaign = {
    id: string;
    advertiser_id: string;
    title: string;
    description: string | null;
    image_url: string | null;
    target_url: string;
    creative_payload: unknown;
    geo_target: string[];
    platform: InventoryPlatform;
    category: AdCategory;
    device_target: DeviceTarget;
    budget: number;
    bid_amount: number;
    billing_model: CampaignBillingModel;
    ad_size: string;
    start_date: Date | null;
    end_date: Date | null;
    expected_ctr: number | null;
    daily_impression_cap: number | null;
    inventory_domain_policy: string | null;
    frequency_policy: string | null;
    daily_spend_limit: number | null;
    schedule_mode: CampaignScheduleMode;
    status: CampaignStatus;
};

export type CampaignVariantPreview = {
    slot: VariantSlot;
    label: string;
    strategy: string;
    title: string;
    headline: string;
    secondary_title: string;
    description: string;
    cta_label: string;
    preview_theme: string;
    target_url: string;
    image_url: string;
    creative_payload: Record<string, unknown>;
};

function asObjectRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function roundMoney(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return Math.round(value * 100) / 100;
}

function normalizeTrimmed(value: unknown): string {
    return String(value || '')
        .replace(/\s+/g, ' ')
        .trim();
}

function toTitleCase(value: string): string {
    return String(value || '')
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (match) => match.toUpperCase());
}

function categoryAngle(category: AdCategory): string {
    const label = toTitleCase(category);
    if (category === AdCategory.GENERAL) {
        return 'premium demand';
    }
    return `${label.toLowerCase()} demand`;
}

function variantStrategies(category: AdCategory): VariantStrategy[] {
    const angle = categoryAngle(category);
    return [
        {
            slot: 'A',
            label: 'Performance Angle',
            headlinePrefix: 'Scale',
            secondaryTitle: 'Performance-led delivery',
            descriptionLead: `Sharper reach for ${angle}`,
            ctaLabel: 'See Strategy',
            theme: 'ocean',
        },
        {
            slot: 'B',
            label: 'Trust Angle',
            headlinePrefix: 'Trusted',
            secondaryTitle: 'Signal-led quality',
            descriptionLead: 'Built for safer inventory fit',
            ctaLabel: 'Review Proof',
            theme: 'graphite',
        },
        {
            slot: 'C',
            label: 'Conversion Angle',
            headlinePrefix: 'Move Faster With',
            secondaryTitle: 'Outcome-focused message',
            descriptionLead: 'Launch a higher-conviction offer path',
            ctaLabel: 'Open Offer',
            theme: 'forest',
        },
    ];
}

function buildVariantHeadline(baseHeadline: string, strategy: VariantStrategy): string {
    const cleanBase = normalizeTrimmed(baseHeadline) || 'your next campaign';
    const prefix = strategy.headlinePrefix;
    const headline =
        strategy.slot === 'A'
            ? cleanBase
            : `${prefix} ${cleanBase}`.replace(/\s+/g, ' ').trim();
    return headline.slice(0, 200);
}

function buildVariantDescription(
    baseDescription: string,
    strategy: VariantStrategy,
    category: AdCategory
): string {
    const cleanBase = normalizeTrimmed(baseDescription);
    const lead = strategy.descriptionLead;
    const categoryTail = category === AdCategory.GENERAL ? '' : ` for ${toTitleCase(category)} teams`;
    const built = cleanBase
        ? `${lead}. ${cleanBase}`
        : `${lead}${categoryTail}. Premium creative, stronger relevance, and cleaner delivery control.`;
    return built.slice(0, 500);
}

function recommendedVariantBudget(baseCampaign: VariantSourceCampaign, count: number): number {
    const baseline = Math.max(Number(baseCampaign.bid_amount || 0) * 18, 120);
    const proportional = Math.max(Number(baseCampaign.budget || 0) * 0.08, baseline);
    const capped = Math.min(proportional, Math.max(360, Number(baseCampaign.budget || 0) * 0.18));
    return roundMoney(Math.max(120, capped / Math.max(count, 1)));
}

function buildVariantPackPreview(
    campaign: VariantSourceCampaign,
    count: number
): {
    variant_group_id: string;
    recommended_budget_each: number;
    recommended_total_budget: number;
    variants: CampaignVariantPreview[];
} {
    const creativePayload = asObjectRecord(campaign.creative_payload);
    const baseHeadline = normalizeTrimmed(creativePayload.headline || campaign.title);
    const baseDescription = normalizeTrimmed(creativePayload.description || campaign.description);
    const baseSecondary = normalizeTrimmed(creativePayload.secondary_title);
    const baseCta = normalizeTrimmed(creativePayload.cta_label);
    const baseTheme = normalizeTrimmed(creativePayload.preview_theme) || 'ocean';
    const variantGroupId = `ab_${campaign.id.slice(-6)}_${Date.now().toString(36)}`;
    const strategies = variantStrategies(campaign.category).slice(0, Math.max(1, Math.min(count, 3)));
    const budgetEach = recommendedVariantBudget(campaign, strategies.length);

    const variants = strategies.map((strategy, index) => {
        const headline = buildVariantHeadline(baseHeadline, strategy);
        const description = buildVariantDescription(baseDescription, strategy, campaign.category);
        const secondaryTitle =
            baseSecondary ||
            `${strategy.secondaryTitle}`.slice(0, 200);
        const ctaLabel = (baseCta || strategy.ctaLabel).slice(0, 40);
        const previewTheme = index === 0 ? baseTheme : strategy.theme;
        const nextPayload = {
            ...creativePayload,
            sponsor_label: 'Sponsored',
            headline,
            secondary_title: secondaryTitle,
            description,
            cta_label: ctaLabel,
            preview_theme: previewTheme,
            variant_group_id: variantGroupId,
            variant_slot: strategy.slot,
            variant_label: strategy.label,
            variant_strategy: strategy.label,
            variant_origin_campaign_id: campaign.id,
            variant_generator: 'optimizer_ab_v1',
        };

        return {
            slot: strategy.slot,
            label: strategy.label,
            strategy: strategy.label,
            title: `${campaign.title} | Variant ${strategy.slot}`,
            headline,
            secondary_title: secondaryTitle,
            description,
            cta_label: ctaLabel,
            preview_theme: previewTheme,
            target_url: campaign.target_url,
            image_url: campaign.image_url || '',
            creative_payload: nextPayload,
        } satisfies CampaignVariantPreview;
    });

    return {
        variant_group_id: variantGroupId,
        recommended_budget_each: budgetEach,
        recommended_total_budget: roundMoney(budgetEach * variants.length),
        variants,
    };
}

async function getOwnedCampaign(advertiserId: string, campaignId: string): Promise<VariantSourceCampaign> {
    const campaign = await prisma.campaign.findFirst({
        where: {
            id: campaignId,
            advertiser_id: advertiserId,
            status: { in: ELIGIBLE_SOURCE_STATUSES },
        },
        select: {
            id: true,
            advertiser_id: true,
            title: true,
            description: true,
            image_url: true,
            target_url: true,
            creative_payload: true,
            geo_target: true,
            platform: true,
            category: true,
            device_target: true,
            budget: true,
            bid_amount: true,
            billing_model: true,
            ad_size: true,
            start_date: true,
            end_date: true,
            expected_ctr: true,
            daily_impression_cap: true,
            inventory_domain_policy: true,
            frequency_policy: true,
            daily_spend_limit: true,
            schedule_mode: true,
            status: true,
        },
    });

    if (!campaign) {
        throw new Error('Campaign not found for creative variant lab');
    }

    return campaign;
}

export async function previewCampaignCreativeVariants(
    advertiserId: string,
    campaignId: string,
    count = 3
) {
    const campaign = await getOwnedCampaign(advertiserId, campaignId);
    const pack = buildVariantPackPreview(campaign, count);
    return {
        source_campaign_id: campaign.id,
        source_campaign_title: campaign.title,
        source_status: campaign.status,
        variant_group_id: pack.variant_group_id,
        recommended_budget_each: pack.recommended_budget_each,
        recommended_total_budget: pack.recommended_total_budget,
        variants: pack.variants,
    };
}

export async function launchCampaignCreativeVariantPack(
    advertiserId: string,
    campaignId: string,
    count = 3
) {
    const campaign = await getOwnedCampaign(advertiserId, campaignId);
    const preview = buildVariantPackPreview(campaign, count);
    const account = await prisma.user.findUnique({
        where: { id: advertiserId },
        select: {
            wallet_balance: true,
            ad_credit_balance: true,
        },
    });
    if (!account) {
        throw new Error('Advertiser account not found');
    }

    const spendable = Math.max(
        0,
        roundMoney(Number(account.wallet_balance || 0) + Number(account.ad_credit_balance || 0))
    );
    if (spendable + 0.009 < preview.recommended_total_budget) {
        throw new Error(
            `Insufficient balance for variant pack. Required INR ${preview.recommended_total_budget.toFixed(2)}, available INR ${spendable.toFixed(2)}.`
        );
    }

    const created = [];
    // A corrupt restriction must prevent cloning instead of creating an unrestricted campaign.
    const domainPolicy = campaign.inventory_domain_policy === null ? undefined
        : inventoryDomainPolicySchema.parse(JSON.parse(campaign.inventory_domain_policy));
    const frequencyPolicy = parseCampaignFrequencyPolicy(campaign.frequency_policy) ?? undefined;
    const creativeMode = detectCreativeMode(campaign.target_url);
    for (const variant of preview.variants) {
        const result = await createCampaign(advertiserId, {
            title: variant.title,
            description: campaign.description || variant.description,
            target_url: creativeMode === 'IMAGE_WITH_LINK' ? campaign.target_url : undefined,
            image_url: campaign.image_url || undefined,
            creative_mode: creativeMode as CreativeMode,
            creative_payload: variant.creative_payload,
            geo_target: Array.isArray(campaign.geo_target) ? campaign.geo_target : [],
            platform: campaign.platform,
            category: campaign.category,
            device_target: campaign.device_target,
            budget: preview.recommended_budget_each,
            bid_amount: campaign.bid_amount,
            billing_model: campaign.billing_model,
            ad_size: campaign.ad_size,
            start_date: campaign.start_date || new Date(),
            end_date: campaign.end_date || undefined,
            expected_ctr: campaign.expected_ctr || undefined,
            daily_impression_cap: campaign.daily_impression_cap || undefined,
            inventory_domain_policy: domainPolicy,
            frequency_policy: frequencyPolicy,
            daily_spend_limit: campaign.daily_spend_limit ?? undefined,
            schedule_mode: campaign.schedule_mode,
            total_amount: preview.recommended_budget_each,
            accept_ad_policy: true,
        });
        created.push(result);
    }

    return {
        source_campaign_id: campaign.id,
        variant_group_id: preview.variant_group_id,
        created_count: created.length,
        budget_each: preview.recommended_budget_each,
        total_budget_reserved: roundMoney(preview.recommended_budget_each * created.length),
        variants: created,
    };
}
