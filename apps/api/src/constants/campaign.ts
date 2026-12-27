export const CREATIVE_MODE_IMAGE_WITH_LINK = 'IMAGE_WITH_LINK';
export const CREATIVE_MODE_IMAGE_ONLY = 'IMAGE_ONLY';

export const CREATIVE_MODES = [CREATIVE_MODE_IMAGE_WITH_LINK, CREATIVE_MODE_IMAGE_ONLY] as const;

export type CreativeMode = (typeof CREATIVE_MODES)[number];

export const BANNER_ONLY_TARGET_URL = 'https://creative.zynclick.invalid/banner-only';

export function isBannerOnlyTargetUrl(targetUrl: string | null | undefined): boolean {
    return targetUrl === BANNER_ONLY_TARGET_URL;
}

export function detectCreativeMode(targetUrl: string | null | undefined): CreativeMode {
    return isBannerOnlyTargetUrl(targetUrl)
        ? CREATIVE_MODE_IMAGE_ONLY
        : CREATIVE_MODE_IMAGE_WITH_LINK;
}

export function normalizeTargetUrlForStorage(
    mode: CreativeMode,
    targetUrl: string | null | undefined
): string {
    if (mode === CREATIVE_MODE_IMAGE_ONLY) {
        return BANNER_ONLY_TARGET_URL;
    }

    if (!targetUrl) {
        throw new Error('Target URL is required when creative mode is IMAGE_WITH_LINK');
    }

    return targetUrl;
}

export function toPublicTargetUrl(targetUrl: string): string | null {
    return isBannerOnlyTargetUrl(targetUrl) ? null : targetUrl;
}
