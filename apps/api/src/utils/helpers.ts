import { FastifyRequest } from 'fastify';

const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;

function extractCountryFromLanguageTag(value: string): string | null {
    const normalized = String(value || '')
        .trim()
        .replace(/_/g, '-');
    if (!normalized) {
        return null;
    }

    const segments = normalized.split('-').filter(Boolean);
    for (let index = segments.length - 1; index >= 1; index -= 1) {
        const segment = segments[index];
        if (/^[A-Za-z]{2}$/.test(segment)) {
            return segment.toUpperCase();
        }
    }

    return null;
}

function extractCountryFromCompositeHeader(value: string): string | null {
    const normalized = String(value || '').trim();
    if (!normalized) {
        return null;
    }

    const direct = normalizeCountryCode(normalized);
    if (direct) {
        return direct;
    }

    const pairs = normalized.split(/[;,]/g);
    for (const pair of pairs) {
        const match = pair.match(/\b(?:country(?:_code)?|geo(?:_country)?|cc)\s*=\s*([A-Za-z]{2})\b/i);
        if (match) {
            return match[1].toUpperCase();
        }
    }

    return null;
}

function getCountryFromAcceptLanguage(rawHeader: string): string | null {
    const values = String(rawHeader || '')
        .split(',')
        .map((item) => item.split(';')[0].trim())
        .filter(Boolean);

    for (const value of values) {
        const country = extractCountryFromLanguageTag(value);
        if (country) {
            return country;
        }
    }

    return null;
}

function isPrivateIPv4(ip: string): boolean {
    if (ip.startsWith('10.') || ip.startsWith('192.168.')) {
        return true;
    }

    const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) {
        return false;
    }

    return parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

export function getClientIP(request: FastifyRequest): string {
    if (typeof request.ip === 'string' && request.ip.trim().length > 0) {
        return request.ip.trim();
    }

    const ips = (request.ips || []).filter(Boolean);
    if (ips.length > 0) {
        return ips[0];
    }

    return '0.0.0.0';
}

function normalizeCountryCode(value?: string | null): string | null {
    if (!value) {
        return null;
    }

    const upper = value.trim().toUpperCase();
    if (COUNTRY_CODE_PATTERN.test(upper)) {
        return upper;
    }

    return null;
}

export function getCountryFromIP(ip: string): string {
    if (!ip) {
        return 'UNKNOWN';
    }

    let normalizedIp = ip.trim();
    if (normalizedIp.startsWith('::ffff:')) {
        normalizedIp = normalizedIp.replace('::ffff:', '');
    }

    const ipv4WithPortMatch = normalizedIp.match(/^(\d+\.\d+\.\d+\.\d+):\d+$/);
    if (ipv4WithPortMatch) {
        normalizedIp = ipv4WithPortMatch[1];
    }

    if (normalizedIp === '127.0.0.1' || normalizedIp === '::1' || isPrivateIPv4(normalizedIp)) {
        const localDefault = normalizeCountryCode(process.env.LOCAL_COUNTRY_CODE);
        return localDefault || 'UNKNOWN';
    }

    return 'UNKNOWN';
}

export function getCountryFromRequest(request: FastifyRequest): string {
    const headerCandidates = [
        request.headers['cf-ipcountry'],
        request.headers['x-vercel-ip-country'],
        request.headers['cloudfront-viewer-country'],
        request.headers['x-appengine-country'],
        request.headers['fastly-client-country-code'],
        request.headers['x-fastly-country-code'],
        request.headers['x-geo-country'],
        request.headers['x-geoip-country'],
        request.headers['x-country'],
        request.headers['x-country-code'],
        request.headers['x-akamai-edgescape'],
    ];

    for (const candidate of headerCandidates) {
        if (typeof candidate === 'string') {
            const normalized =
                normalizeCountryCode(candidate) || extractCountryFromCompositeHeader(candidate);
            if (normalized) {
                return normalized;
            }
        }
    }

    const acceptLanguage = request.headers['accept-language'];
    if (typeof acceptLanguage === 'string') {
        const fromAcceptLanguage = getCountryFromAcceptLanguage(acceptLanguage);
        if (fromAcceptLanguage) {
            return fromAcceptLanguage;
        }
    }

    return getCountryFromIP(getClientIP(request));
}

export function getDeviceType(userAgent: string | undefined): 'MOBILE' | 'DESKTOP' | 'TABLET' {
    if (!userAgent) {
        return 'DESKTOP';
    }

    const ua = userAgent.toLowerCase();
    if (/tablet|ipad|playbook|silk/i.test(ua)) {
        return 'TABLET';
    }

    if (/mobile|iphone|ipod|android.*mobile|windows phone|opera mini|opera mobi/i.test(ua)) {
        return 'MOBILE';
    }

    return 'DESKTOP';
}

export function generateAdSnippet(
    adUnitId: string,
    baseUrl: string,
    platform: 'WEB' | 'APP' = 'WEB',
    siteCode?: string,
    adsPerPage: number = 1,
    refreshIntervalSeconds: number = 0,
    size?: string,
    placement?: string | null
): string {
    const escapeAttribute = (value: string) =>
        value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const normalizedPlacement = String(placement || '')
        .trim()
        .toLowerCase();
    const normalizedBaseUrl = String(baseUrl || '')
        .trim()
        .replace(/\/+$/, '');
    const sizeMatch = String(size || '').match(/^(\d{2,4})x(\d{2,4})$/i);
    const width = sizeMatch ? Number.parseInt(sizeMatch[1], 10) : 0;
    const height = sizeMatch ? Number.parseInt(sizeMatch[2], 10) : 0;
    const isVerticalSize = width > 0 && height > 0 ? height / width >= 1.4 : false;
    const isScrollPlacement =
        normalizedPlacement.includes('scroll') ||
        normalizedPlacement.includes('feed') ||
        normalizedPlacement.includes('reel') ||
        normalizedPlacement.includes('short');
    const isScrollLayout = isVerticalSize || isScrollPlacement;

    const normalizedSiteCode = String(siteCode || '').trim();
    const encodedSiteCode = normalizedSiteCode ? encodeURIComponent(normalizedSiteCode) : '';
    const scriptSrc = encodedSiteCode
        ? `${normalizedBaseUrl}/ad.js?site_code=${encodedSiteCode}`
        : `${normalizedBaseUrl}/ad.js`;
    const codeAttr = normalizedSiteCode ? ` data-site-code="${escapeAttribute(normalizedSiteCode)}"` : '';
    const sizeAttr = width > 0 && height > 0 ? ` data-size="${width}x${height}"` : '';
    const slotToken =
        normalizedPlacement
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 48) || 'default';
    const slotAttr = ` data-slot="${slotToken}"`;
    const quantity =
        Number.isFinite(adsPerPage) && adsPerPage > 0
            ? Math.max(1, Math.min(10, Math.floor(adsPerPage)))
            : 1;
    const refreshAttr =
        Number.isFinite(refreshIntervalSeconds) && refreshIntervalSeconds > 0
            ? ` data-refresh-seconds="${Math.floor(refreshIntervalSeconds)}"`
            : '';
    const placementAttr = platform === 'WEB' && !isScrollLayout ? ' data-placement="inline"' : '';
    const multiSlotAttr = platform === 'WEB' && quantity > 1 ? ' data-multi-slot="true"' : '';
    const layoutAttr = isScrollLayout ? ' data-layout="SCROLL" data-scroll-height="78vh"' : '';
    return `<script src="${escapeAttribute(scriptSrc)}" data-ad-unit="${escapeAttribute(adUnitId)}" data-platform="${platform}" data-ads-per-page="${quantity}"${sizeAttr}${slotAttr}${refreshAttr}${placementAttr}${multiSlotAttr}${layoutAttr}${codeAttr}></script>`;
}

export function formatCurrency(amount: number): string {
    return `$${amount.toFixed(2)}`;
}

export function calculateCTR(clicks: number, impressions: number): number {
    if (impressions === 0) {
        return 0;
    }

    return Number.parseFloat(((clicks / impressions) * 100).toFixed(2));
}

export function calculateECPM(earnings: number, impressions: number): number {
    if (impressions === 0) {
        return 0;
    }

    return Number.parseFloat(((earnings / impressions) * 1000).toFixed(2));
}

export function getPagination(page: number = 1, limit: number = 20) {
    const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(1, Math.floor(limit)), 100) : 20;

    return {
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        page: safePage,
        limit: safeLimit,
    };
}

export function apiResponse(data: unknown, message: string = 'Success') {
    return {
        success: true,
        message,
        data,
    };
}

export function apiError(message: string, statusCode: number = 400) {
    return {
        success: false,
        message,
        statusCode,
    };
}
