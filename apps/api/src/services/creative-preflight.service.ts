import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { CampaignBillingModel, type PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { detectCreativeMode, CREATIVE_MODE_IMAGE_ONLY, toPublicTargetUrl } from '../constants/campaign';
import { isCategoryAllowedForPlatform } from '../constants/ads';
import prisma from '../lib/prisma';
import { buildCampaignPolicyReview, minimumBudgetForBillingModel } from './campaign.service';

type Check = { code: string; status: 'PASS' | 'WARN' | 'FAIL' | 'UNKNOWN'; message: string };
type Asset = { state: 'NONE' | 'EXTERNAL' | 'VERIFIED' | 'UNAVAILABLE' | 'BUSY'; bytes?: number;
    format?: string; width?: number; height?: number; pages?: number };
const maxBytes = 20 * 1024 * 1024;
let activeInspections = 0;
const uploadDir = () => resolve(process.env.UPLOAD_DIR || resolve(process.cwd(), 'uploads'));

/** Only map explicitly configured origins to the local upload directory. Never fetch remote URLs. */
export function localCreativeFilename(raw: string | null | undefined, origins: string[]): string | null {
    if (!raw) return null;
    try {
        const url = new URL(raw);
        if (!origins.some(origin => {
            try { return new URL(origin).origin === url.origin; } catch { return false; }
        })) return null;
        const match = /^\/uploads\/(\d+-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(?:jpg|jpeg|png|webp|gif|mp4|webm))$/i.exec(url.pathname);
        return match ? match[1] : null;
    } catch { return null; }
}

async function inspectAsset(raw: string | null): Promise<Asset> {
    if (!raw) return { state: 'NONE' };
    const origins = [process.env.PUBLIC_API_URL, process.env.APP_BASE_URL, process.env.PUBLIC_BASE_URL,
        process.env.PUBLIC_SITE_URL].filter((v): v is string => Boolean(v));
    if (process.env.NODE_ENV !== 'production') origins.push('http://localhost:' + (process.env.PORT || '3000'));
    const filename = localCreativeFilename(raw, origins);
    if (!filename) return { state: 'EXTERNAL' };
    if (activeInspections >= 4) return { state: 'BUSY' };
    activeInspections++;
    try {
        const root = await realpath(uploadDir());
        const path = resolve(root, basename(filename));
        if (!path.startsWith(root + sep) || await realpath(path) !== path) return { state: 'UNAVAILABLE' };
        const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) return { state: 'UNAVAILABLE' };
            const data = await file.readFile();
            if (data.length > maxBytes) return { state: 'UNAVAILABLE' };
            const extension = filename.split('.').pop()!.toLowerCase();
            if (extension === 'mp4' || extension === 'webm') {
                const valid = extension === 'mp4' ? data.subarray(4, 8).toString('ascii') === 'ftyp'
                    : data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
                return valid ? { state: 'VERIFIED', bytes: data.length, format: extension } : { state: 'UNAVAILABLE' };
            }
            const metadata = await sharp(data, { animated: true, limitInputPixels: 40_000_000 }).metadata();
            if (!metadata.width || !metadata.height || !metadata.format) return { state: 'UNAVAILABLE' };
            return { state: 'VERIFIED', bytes: data.length, format: metadata.format, width: metadata.width,
                height: metadata.pageHeight || metadata.height, pages: metadata.pages || 1 };
        } finally { await file.close(); }
    } catch { return { state: 'UNAVAILABLE' }; }
    finally { activeInspections--; }
}

export function summarizeCreativePreflight(checks: Check[]) {
    return checks.some(c => c.status === 'FAIL') ? 'BLOCKED'
        : checks.some(c => c.status === 'WARN' || c.status === 'UNKNOWN') ? 'REVIEW' : 'READY';
}

export async function getCreativePreflight(ownerId: string, id: string, db: PrismaClient = prisma, now = new Date()) {
    const campaign = await db.campaign.findFirst({ where: { id, advertiser_id: ownerId }, select: {
        id: true, title: true, description: true, target_url: true, image_url: true, creative_payload: true,
        budget: true, spent: true, bid_amount: true, billing_model: true, ad_size: true,
        platform: true, category: true,
        daily_impression_cap: true, start_date: true, end_date: true, schedule_mode: true,
    } });
    if (!campaign) return null;
    const payload = campaign.creative_payload && typeof campaign.creative_payload === 'object' &&
        !Array.isArray(campaign.creative_payload) ? campaign.creative_payload as Record<string, unknown> : {};
    const textOnly = payload.asset_mode === 'TEXT_ONLY';
    const policy = buildCampaignPolicyReview({ ...campaign, creative_payload: payload,
        target_url: toPublicTargetUrl(campaign.target_url) });
    const checks: Check[] = [];
    const add = (code: string, status: Check['status'], message: string) => checks.push({ code, status, message });
    add('policy', policy.auto_reject ? 'FAIL' : policy.warnings.length ? 'WARN' : 'PASS',
        policy.reasons.join('; ') || 'Automated policy checks passed. Administrative approval may still be required.');
    const minimum = minimumBudgetForBillingModel(campaign.billing_model, payload);
    const remaining = Math.max(0, campaign.budget - campaign.spent);
    add('funding', campaign.budget < minimum || remaining <= 0 ? 'FAIL' : 'PASS',
        campaign.budget < minimum ? 'Increase the budget to at least INR ' + minimum.toFixed(2) + '.'
            : remaining <= 0 ? 'No campaign budget remains.' : 'Campaign has remaining budget.');
    const invalidBilling = detectCreativeMode(campaign.target_url) === CREATIVE_MODE_IMAGE_ONLY &&
        campaign.billing_model === CampaignBillingModel.CPC;
    add('billing', invalidBilling ? 'FAIL' : 'PASS', invalidBilling
        ? 'Image-only campaigns cannot use CPC billing.' : 'Billing mode is compatible with the creative mode.');
    const validCategory = isCategoryAllowedForPlatform(campaign.category, campaign.platform);
    add('targeting', validCategory ? 'PASS' : 'FAIL', validCategory ? 'Category is allowed for this platform.'
        : 'Choose a category supported by the selected platform.');
    const missingDestination = detectCreativeMode(campaign.target_url) !== CREATIVE_MODE_IMAGE_ONLY && !campaign.target_url;
    add('destination', missingDestination ? 'FAIL' : 'PASS', missingDestination ? 'Add a landing page URL.'
        : 'Creative destination configuration is present or intentionally disabled.');
    const invalidSchedule = (campaign.schedule_mode === 'ONE_TIME' && !campaign.end_date) ||
        Boolean(campaign.start_date && campaign.end_date && campaign.end_date <= campaign.start_date);
    const ended = Boolean(campaign.end_date && campaign.end_date <= now);
    add('schedule', invalidSchedule || ended ? 'FAIL' : 'PASS', invalidSchedule
        ? 'Set a valid end date after the start date for a one-time campaign.'
        : ended ? 'The campaign end date has passed.' : 'Schedule configuration is valid.');
    const asset = textOnly ? { state: 'NONE' as const } : await inspectAsset(campaign.image_url);
    if (textOnly) {
        const hasCopy = ['headline', 'secondary_title', 'description', 'cta_label', 'brand_name']
            .some(key => typeof payload[key] === 'string' && String(payload[key]).trim().length > 0);
        add('asset', hasCopy ? 'PASS' : 'FAIL', hasCopy ? 'Text creative contains copy.' : 'Add text creative copy.');
    } else if (asset.state === 'NONE') add('asset', 'FAIL', 'Add a creative media URL.');
    else if (asset.state === 'UNAVAILABLE') add('asset', 'FAIL', 'Local media is missing, invalid, or exceeds the size limit.');
    else if (asset.state === 'BUSY') add('asset', 'UNKNOWN', 'Media inspection is busy. Retry shortly.');
    else if (asset.state === 'EXTERNAL') add('asset', 'UNKNOWN', 'External media could not be inspected locally. Verify its availability and dimensions.');
    else {
        add('asset', 'PASS', 'Local media signature or image metadata was validated.');
        const size = /^(\d+)x(\d+)$/i.exec(campaign.ad_size);
        if (size && asset.width && asset.height) {
            const matches = asset.width === Number(size[1]) && asset.height === Number(size[2]);
            add('dimensions', matches ? 'PASS' : 'WARN', matches ? 'Image matches the configured ad size.'
                : 'Image dimensions differ from the configured ad size. Review cropping in the preview.');
        } else if (!asset.width) add('dimensions', 'UNKNOWN', 'Video dimensions and playback require separate review.');
    }
    return { campaignId: campaign.id, title: campaign.title, readiness: summarizeCreativePreflight(checks), checks, asset };
}
