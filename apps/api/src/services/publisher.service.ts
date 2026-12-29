import { withPublisherComplianceLease } from './publisher-compliance-lease';
import { resolveComplianceStatus } from '../utils/publisher-compliance-state';
import crypto from 'crypto';

function rethrowPublisherConflict(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new Error('Website changed during verification or review. Reload and retry.');
    }
    throw error;
}

import { resolve4, resolve6, resolveTxt } from 'dns/promises';
import {
    AdCategory,
    AdUnitDeliveryMode,
    AdUnitCreativePreference,
    CampaignStatus,
    InventoryPlatform,
    Prisma,
    PublisherStatus,
} from '@prisma/client';
import { isCategoryAllowedForPlatform } from '../constants/ads';
import {
    PLATFORM_FEE_RATE,
    PUBLISHER_REVENUE_RATE,
    roundMoney,
} from '../constants/monetization';
import prisma from '../lib/prisma';
import { buildRetentionUntil } from './payment-ledger.service';
import { invalidateAdUnitResolutionCache } from './ad.service';
import { writeAuditLog } from './audit.service';
import { calculateCTR, calculateECPM, generateAdSnippet } from '../utils/helpers';
import { fetchPublicWebText } from '../utils/public-web-fetch';

const BASE_URL = (
    process.env.APP_BASE_URL ||
    process.env.PUBLIC_API_URL ||
    process.env.S3_PUBLIC_URL ||
    'http://localhost:3000'
).replace(/\/$/, '');

const DOMAIN_VERIFICATION_METHODS = [
    'AD_CODE_SNIPPET',
    'ADS_TXT',
    'META_TAG',
    'DNS_TXT',
    'HTML_FILE',
    'AUTO',
] as const;
export type DomainVerificationMethod = (typeof DOMAIN_VERIFICATION_METHODS)[number];
export const CURRENT_TERMS_VERSION = '2026.02-global';
const VERIFICATION_ADS_TXT_DOMAIN = 'zynclick.network';
const VERIFICATION_ADS_TXT_AUTHORITY = 'zynclick-v1';

type WebsiteRecordInput = {
    id: string;
    website_url: string;
    domain: string;
    sitemap_url: string | null;
    integration_code: string | null;
    requested_daily_ads?: number | null;
    terms_accepted: boolean;
    terms_version: string | null;
    terms_accepted_at: Date | null;
    data_policy_accepted_at: Date | null;
    domain_verified: boolean;
    domain_auto_verified: boolean;
    domain_last_verified_at: Date | null;
    verification_token: string | null;
    verification_method: string | null;
    verification_requested_at: Date | null;
    sitemap_policy_verified: boolean;
    sitemap_policy_note: string | null;
    integration_snippet_verified: boolean;
    integration_snippet_checked_at: Date | null;
    final_verification_checked_at: Date | null;
    auto_verification_checked_at: Date | null;
    auto_verification_note: string | null;
    verified_at: Date | null;
    is_archived: boolean;
    archived_at: Date | null;
    archive_reason: string | null;
    retention_until: Date | null;
    status: PublisherStatus;
    created_at: Date;
    updated_at: Date;
};

type AutoVerificationResult = {
    verified: boolean;
    proof_url: string;
    note: string;
};

type SitemapPolicyCheck = {
    verified: boolean;
    note: string;
    sitemap_url: string | null;
    checked_urls: string[];
    policy_links: string[];
};

type ComplianceViolation = {
    category: string;
    label: string;
    page_url: string;
    matches: string[];
};

type WebsiteComplianceScan = {
    clean: boolean;
    note: string;
    scanned_pages: string[];
    violations: ComplianceViolation[];
    risk_score: number;
};

type FinalVerificationResult = {
    verified: boolean;
    approved: boolean;
    submitted_for_admin_approval: boolean;
    note: string;
    homepage_checked: string;
    scanned_pages: string[];
    integration_snippet_detected: boolean;
    sitemap_policy: SitemapPolicyCheck;
    compliance_scan: WebsiteComplianceScan;
    requested_daily_ads?: number;
};

const DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const URL_LOC_REGEX = /<loc>(.*?)<\/loc>/gi;
const REQUIRED_SITEMAP_POLICY_KEYWORDS = [
    { key: 'privacy', label: 'Privacy Policy' },
    { key: 'cookie', label: 'Cookie Policy + Consent' },
    { key: 'term', label: 'Terms / Conditions' },
    { key: 'policy', label: 'Publisher/Ad/Compliance Policy' },
];
const PLATFORM_POLICY_LINKS = [
    '/terms-of-service.html',
    '/privacy-policy.html',
    '/cookie-policy.html',
    '/publisher-policy.html',
    '/ad-content-policy.html',
    '/compliance-policy.html',
];
const POLICY_PAGE_KEYWORDS = ['privacy', 'cookie', 'term', 'policy', 'compliance', 'legal'];
const COMPLIANCE_PRIORITY_PATH_HINTS = [
    /adult/i,
    /casino/i,
    /bet/i,
    /poker/i,
    /slot/i,
    /torrent/i,
    /crack/i,
    /apk/i,
    /movie/i,
    /download/i,
    /escort/i,
    /porn/i,
];
const WEBSITE_COMPLIANCE_RECHECK_HOURS = Math.max(
    Number.parseInt(process.env.WEBSITE_COMPLIANCE_RECHECK_HOURS || '24', 10) || 24,
    1
);
const PROHIBITED_CONTENT_RULES: Array<{
    category: string;
    label: string;
    patterns: RegExp[];
}> = [
    {
        category: 'adult',
        label: 'Adult / sexual content',
        patterns: [
            /\bporn\b/i,
            /\bxxx\b/i,
            /\bescort(s)?\b/i,
            /\bsex cam\b/i,
            /\badult video(s)?\b/i,
            /\b18\+\b/i,
            /\bnude\b/i,
            /\bsexual content\b/i,
            /\blive cam(s)?\b/i,
            /\bonlyfans\b/i,
        ],
    },
    {
        category: 'gambling',
        label: 'Gambling / betting',
        patterns: [
            /\bonline casino\b/i,
            /\bsports betting\b/i,
            /\bonline betting\b/i,
            /\broulette\b/i,
            /\bslot machine(s)?\b/i,
            /\bpoker for money\b/i,
            /\bcasino bonus\b/i,
            /\bbet now\b/i,
            /\bjackpot\b/i,
        ],
    },
    {
        category: 'malware',
        label: 'Malware / phishing / hacking',
        patterns: [
            /\bkeygen\b/i,
            /\bcracked software\b/i,
            /\bmalware\b/i,
            /\bphishing\b/i,
            /\bransomware\b/i,
            /\bstolen password(s)?\b/i,
            /\bhack(ed|ing)? account(s)?\b/i,
            /\bmod apk\b/i,
        ],
    },
    {
        category: 'illegal_goods',
        label: 'Illegal goods / drugs / weapons',
        patterns: [
            /\bbuy cocaine\b/i,
            /\bbuy heroin\b/i,
            /\bghost gun\b/i,
            /\billegal weapon(s)?\b/i,
            /\bfake passport\b/i,
            /\bcounterfeit\b/i,
            /\bweapon for sale\b/i,
        ],
    },
    {
        category: 'piracy',
        label: 'Piracy / copyright abuse',
        patterns: [
            /\bwarez\b/i,
            /\bdownload pirated\b/i,
            /\bwatch pirated\b/i,
            /\bfree movie download\b/i,
            /\btorrent download\b/i,
            /\bwatch online free\b/i,
            /\bcrack(ed)? version\b/i,
        ],
    },
];
const ADMIN_REAPPROVAL_ADS_PER_PAGE_THRESHOLD = 2;
const SELF_SERVICE_REQUESTED_DAILY_ADS_LIMIT = 1000000;
const UNLIMITED_REQUESTED_DAILY_ADS_LIMIT = 2000000000;
const ARCHIVE_RETENTION_DAYS = Math.max(
    30,
    Number.parseInt(process.env.ARCHIVE_RETENTION_DAYS || '365', 10) || 365
);

function normalizeHostname(hostname: string) {
    return hostname.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
}

function summarizeComplianceViolations(violations: ComplianceViolation[]) {
    const categories = Array.from(new Set(violations.map((item) => item.label))).slice(0, 3);
    const pages = Array.from(new Set(violations.map((item) => item.page_url))).slice(0, 4);
    const samples = violations
        .flatMap((item) => item.matches.map((match) => `${item.category}:${match}`))
        .slice(0, 6);

    return {
        categories,
        pages,
        samples,
    };
}

function buildComplianceBanNote(prefix: string, complianceScan: WebsiteComplianceScan) {
    const summary = summarizeComplianceViolations(complianceScan.violations);
    const categoryText = summary.categories.length > 0 ? summary.categories.join(', ') : 'policy violations';
    return `${prefix}: ${categoryText}. ${complianceScan.note}`;
}

async function writeComplianceAuditEvent(params: {
    action: string;
    publisherId: string;
    trigger: string;
    previousStatus?: PublisherStatus | null;
    nextStatus?: PublisherStatus | null;
    complianceScan: WebsiteComplianceScan;
    sitemapPolicy: SitemapPolicyCheck;
    integrationDetected: boolean;
}) {
    const summary = summarizeComplianceViolations(params.complianceScan.violations);
    await writeAuditLog({
        action: params.action,
        entityType: 'publisher',
        entityId: params.publisherId,
        metadata: {
            trigger: params.trigger,
            previous_status: params.previousStatus || null,
            next_status: params.nextStatus || null,
            compliance_clean: params.complianceScan.clean,
            compliance_note: params.complianceScan.note,
            compliance_risk_score: params.complianceScan.risk_score,
            compliance_categories: summary.categories,
            compliance_pages: summary.pages,
            compliance_match_samples: summary.samples,
            sitemap_policy_verified: params.sitemapPolicy.verified,
            sitemap_policy_note: params.sitemapPolicy.note,
            integration_snippet_detected: params.integrationDetected,
        },
    });
}

function collectSelfHostedHttpDomains() {
    const domains = new Set<string>();
    const candidates = [
        process.env.APP_BASE_URL,
        process.env.FRONTEND_BASE_URL,
        process.env.PUBLIC_BASE_URL,
        process.env.PUBLIC_SITE_URL,
    ];

    for (const candidate of candidates) {
        const raw = String(candidate || '').trim();
        if (!raw) {
            continue;
        }

        try {
            const parsed = new URL(raw);
            const hostname = normalizeHostname(parsed.hostname).replace(/^www\./i, '');
            if (hostname) {
                domains.add(hostname);
            }
        } catch {
            // Ignore malformed env values.
        }
    }

    return domains;
}

const SELF_HOST_HTTP_DOMAINS = collectSelfHostedHttpDomains();

function isConfiguredSelfHostDomain(hostname: string) {
    const normalized = normalizeHostname(hostname).replace(/^www\./i, '');
    return normalized.length > 0 && SELF_HOST_HTTP_DOMAINS.has(normalized);
}

function isLocalOrPrivateHostname(hostname: string): boolean {
    const normalized = normalizeHostname(hostname);
    if (!normalized) {
        return true;
    }

    if (
        normalized === 'localhost' ||
        normalized === '0.0.0.0' ||
        normalized === '127.0.0.1' ||
        normalized === '::1'
    ) {
        return true;
    }

    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) {
        return false;
    }

    const parts = normalized.split('.').map((value) => Number(value));
    const [a, b] = parts;
    if (parts.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
        return true;
    }

    return (
        a === 10 ||
        a === 127 ||
        a === 0 ||
        (a === 192 && b === 168) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 169 && b === 254)
    );
}

function normalizeWebsiteUrl(websiteUrl: string) {
    const raw = websiteUrl.trim();
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const parsed = new URL(withScheme);
    const normalizedHost = normalizeHostname(parsed.hostname);

    if (!normalizedHost) {
        throw new Error('Invalid website URL: hostname is missing');
    }

    const port = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol.toLowerCase()}//${normalizedHost}${port}`;
}

function normalizeDomainFromUrl(websiteUrl: string) {
    const normalized = normalizeWebsiteUrl(websiteUrl);
    return new URL(normalized).hostname.toLowerCase().replace(/^www\./i, '');
}

function isValidPublicHostname(domain: string): boolean {
    if (domain.length > 253) {
        return false;
    }

    const labels = domain.split('.');
    if (labels.length < 2 || labels.some((label) => label.length === 0)) {
        return false;
    }

    if (!labels.every((label) => DOMAIN_LABEL_PATTERN.test(label))) {
        return false;
    }

    const tld = labels[labels.length - 1];
    return /^[a-z]{2,63}$/i.test(tld);
}

function toUTCDateKey(value: Date): string {
    const year = value.getUTCFullYear();
    const month = String(value.getUTCMonth() + 1).padStart(2, '0');
    const day = String(value.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function toSafeNumber(value: unknown): number {
    if (typeof value === 'bigint') {
        return Number(value);
    }
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeSitemapUrl(value?: string) {
    if (!value) {
        return null;
    }

    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function isIPv4Address(value: string): boolean {
    const parts = value.split('.');
    return (
        parts.length === 4 &&
        parts.every((part) => {
            const parsed = Number.parseInt(part, 10);
            return !Number.isNaN(parsed) && parsed >= 0 && parsed <= 255;
        })
    );
}

function isIPv6Address(value: string): boolean {
    return value.includes(':');
}

function getRealDomainValidationError(domain: string): string | null {
    const normalized = domain.trim().toLowerCase();
    if (
        normalized.length < 4 ||
        normalized === 'localhost' ||
        normalized.endsWith('.local') ||
        normalized.endsWith('.internal') ||
        normalized.endsWith('.test')
    ) {
        return 'Use a real public domain. Local/internal/test domains are not allowed.';
    }

    if (isIPv4Address(normalized) || isIPv6Address(normalized)) {
        return 'Use a domain name, not an IP address. Example: https://yourdomain.com';
    }

    if (!isValidPublicHostname(normalized)) {
        return 'Invalid domain format. Use a valid public domain like https://yourdomain.com';
    }

    return null;
}

function assertSitemapMatchesWebsite(websiteUrl: string, sitemapUrl?: string | null) {
    if (!sitemapUrl) {
        return;
    }

    const normalizedWebsiteUrl = normalizeWebsiteUrl(websiteUrl);
    const websiteHost = normalizeDomainFromUrl(normalizedWebsiteUrl);
    const parsedSitemap = new URL(sitemapUrl.trim());
    const allowSelfHostedHttp =
        parsedSitemap.protocol === 'http:' && isConfiguredSelfHostDomain(websiteHost);
    if (parsedSitemap.protocol !== 'https:' && !allowSelfHostedHttp) {
        throw new Error('Sitemap URL must use HTTPS');
    }

    const sitemapPath = parsedSitemap.pathname.toLowerCase();
    if (!sitemapPath.includes('sitemap') && !sitemapPath.endsWith('.xml')) {
        throw new Error('Sitemap URL must point to a valid sitemap path');
    }

    const sitemapHost = normalizeHostname(parsedSitemap.hostname).replace(/^www\./i, '');
    if (websiteHost !== sitemapHost) {
        throw new Error('Sitemap URL must belong to the same domain as website URL');
    }
}

function assertRealDomainWebsite(websiteUrl: string): string {
    const normalizedWebsiteUrl = normalizeWebsiteUrl(websiteUrl);
    const parsed = new URL(normalizedWebsiteUrl);
    const domain = normalizeDomainFromUrl(normalizedWebsiteUrl);
    const allowSelfHostedHttp = parsed.protocol === 'http:' && isConfiguredSelfHostDomain(domain);

    if (parsed.protocol !== 'https:' && !allowSelfHostedHttp) {
        throw new Error('Website URL must start with https:// for real-domain verification');
    }

    const domainError = getRealDomainValidationError(domain);
    if (domainError) {
        throw new Error(domainError);
    }

    return normalizedWebsiteUrl;
}

function parseSitemapUrls(xml: string, websiteUrl: string): string[] {
    const urls: string[] = [];
    const seen = new Set<string>();
    const website = new URL(websiteUrl);
    const host = website.host.toLowerCase().replace(/^www\./, '');

    for (const match of xml.matchAll(URL_LOC_REGEX)) {
        const raw = String(match[1] || '').trim();
        if (!raw) {
            continue;
        }

        try {
            const parsed = new URL(raw);
            if (parsed.host.toLowerCase().replace(/^www\./, '') !== host ||
                (parsed.protocol !== 'https:' && parsed.protocol !== website.protocol) ||
                parsed.username || parsed.password) continue;
            const normalized = parsed.toString();
            if (!seen.has(normalized)) {
                seen.add(normalized);
                urls.push(normalized);
            }
        } catch {
            // Ignore invalid sitemap entries.
        }
    }

    return urls;
}

function isLikelyHtml(content: string): boolean {
    const normalized = content.toLowerCase();
    return (
        normalized.includes('<html') || normalized.includes('<head') || normalized.includes('<body')
    );
}

function containsCookieConsentSignals(content: string): boolean {
    const normalized = content.toLowerCase();
    const hasCookieLanguage = normalized.includes('cookie');
    const hasConsentLanguage =
        normalized.includes('consent') ||
        normalized.includes('accept cookies') ||
        normalized.includes('cookie banner') ||
        normalized.includes('cookie preference') ||
        normalized.includes('cookie preferences') ||
        normalized.includes('consent management') ||
        normalized.includes('consent manager') ||
        normalized.includes('opt-in') ||
        normalized.includes('opt in') ||
        normalized.includes('opt-out') ||
        normalized.includes('opt out') ||
        normalized.includes('gdpr');
    return (
        (hasCookieLanguage && hasConsentLanguage) ||
        normalized.includes('cookie policy') ||
        normalized.includes('manage cookies')
    );
}

function mapPolicyLinks(baseUrl: string): string[] {
    return PLATFORM_POLICY_LINKS.map((path) => `${baseUrl}${path}`);
}

function isPolicyLikePageUrl(pageUrl: string): boolean {
    try {
        const path = new URL(pageUrl).pathname.toLowerCase();
        return POLICY_PAGE_KEYWORDS.some((keyword) => path.includes(keyword));
    } catch {
        return false;
    }
}

function matchComplianceSignals(content: string, patterns: RegExp[]): string[] {
    const signals = new Set<string>();
    for (const pattern of patterns) {
        const match = content.match(pattern);
        if (match?.[0]) {
            signals.add(match[0].toLowerCase());
        }
    }
    return Array.from(signals);
}

function stripHtmlForCompliance(content: string): string {
    return content
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function compliancePathPriority(pageUrl: string): number {
    return COMPLIANCE_PRIORITY_PATH_HINTS.reduce((score, pattern) => {
        if (pattern.test(pageUrl)) {
            return score + 2;
        }
        return score;
    }, 0);
}

function generateVerificationToken() {
    return crypto.randomBytes(16).toString('hex');
}

function userCodeSegment(userId: string): string {
    const compact = userId.toUpperCase().replace(/[^A-Z0-9]/g, '');
    return compact.slice(-6).padStart(6, '0');
}

function buildArchiveRetentionDate(baseline?: Date | string | null) {
    return buildRetentionUntil({
        baseline,
        minimumDays: ARCHIVE_RETENTION_DAYS,
    });
}

function isPublisherArchived<T extends { is_archived?: boolean } | null | undefined>(publisher: T) {
    return Boolean(publisher?.is_archived);
}

function deterministicIntegrationSegment(userId: string): string {
    return crypto
        .createHash('sha256')
        .update(`zynclick:user:${userId}`)
        .digest('hex')
        .slice(0, 8)
        .toUpperCase();
}

async function generateUniqueIntegrationCode(userId: string): Promise<string> {
    const userSegment = userCodeSegment(userId);
    const deterministicCode = `VLS-${userSegment}-${deterministicIntegrationSegment(userId)}`;
    const deterministicOwner = await prisma.publisher.findFirst({
        where: { integration_code: deterministicCode },
        select: { id: true, user_id: true },
    });
    if (!deterministicOwner || deterministicOwner.user_id === userId) {
        return deterministicCode;
    }

    for (let i = 0; i < 16; i++) {
        const randomSegment = crypto.randomBytes(4).toString('hex').toUpperCase();
        const code = `VLS-${userSegment}-${randomSegment}`;
        const exists = await prisma.publisher.findFirst({
            where: { integration_code: code },
            select: { id: true, user_id: true },
        });

        if (!exists || exists.user_id === userId) {
            return code;
        }
    }

    throw new Error('Failed to generate integration code');
}

async function resolveStableUserIntegrationCode(userId: string, excludePublisherId?: string) {
    const existingCode = await getExistingUserIntegrationCode(userId, excludePublisherId);
    if (existingCode) {
        return existingCode;
    }
    return generateUniqueIntegrationCode(userId);
}

async function getExistingUserIntegrationCode(userId: string, excludePublisherId?: string) {
    const existing = await prisma.publisher.findFirst({
        where: {
            user_id: userId,
            integration_code: { not: null },
            ...(excludePublisherId ? { id: { not: excludePublisherId } } : {}),
        },
        select: { integration_code: true },
        orderBy: [{ created_at: 'asc' }],
    });
    return existing?.integration_code || null;
}

async function syncUserIntegrationCode(userId: string, integrationCode: string) {
    await prisma.publisher.updateMany({
        where: {
            user_id: userId,
            OR: [{ integration_code: null }, { integration_code: { not: integrationCode } }],
        },
        data: { integration_code: integrationCode },
    });
}

function pickPrimaryPublisherForUser<T extends { status: PublisherStatus; verified_at: Date | null }>(
    websites: Array<T & { is_archived?: boolean }>
) {
    if (!websites.length) {
        return null;
    }
    const activeWebsites = websites.filter((item) => !item.is_archived);
    if (activeWebsites.length <= 0) {
        return null;
    }
    const source = activeWebsites;
    const approved = source.filter(
        (item) => item.status === PublisherStatus.APPROVED && Boolean(item.verified_at)
    );
    if (approved.length > 0) {
        return approved[0];
    }
    return source[0];
}

function resolveSnippetBaseUrl(requestOrigin?: string) {
    const normalizeOrigin = (value?: string | null) => {
        const raw = String(value || '').trim();
        if (!raw) {
            return null;
        }

        try {
            const parsed = new URL(raw);
            const hostname = normalizeHostname(parsed.hostname);
            if (!['http:', 'https:'].includes(parsed.protocol)) {
                return null;
            }
            if (parsed.protocol === 'http:' && !isLocalOrPrivateHostname(hostname)) {
                parsed.protocol = 'https:';
            }
            return {
                value: `${parsed.protocol}//${parsed.host}`.replace(/\/$/, ''),
                isPublic: !isLocalOrPrivateHostname(hostname),
            };
        } catch {
            return null;
        }
    };

    const requestCandidate = normalizeOrigin(requestOrigin);
    if (requestCandidate?.isPublic) {
        return requestCandidate.value;
    }

    const fallbackCandidate = normalizeOrigin(BASE_URL);
    if (fallbackCandidate?.isPublic) {
        return fallbackCandidate.value;
    }

    return requestCandidate?.value || fallbackCandidate?.value || BASE_URL;
}

function toWebsiteRecord(publisher: WebsiteRecordInput) {
    return {
        id: publisher.id,
        website_url: publisher.website_url,
        domain: publisher.domain,
        sitemap_url: publisher.sitemap_url,
        integration_code: publisher.integration_code,
        requested_daily_ads: publisher.requested_daily_ads,
        terms_accepted: publisher.terms_accepted,
        terms_version: publisher.terms_version,
        terms_accepted_at: publisher.terms_accepted_at,
        data_policy_accepted_at: publisher.data_policy_accepted_at,
        domain_verified: publisher.domain_verified,
        domain_auto_verified: publisher.domain_auto_verified,
        domain_last_verified_at: publisher.domain_last_verified_at,
        verification_token: publisher.verification_token,
        verification_method: publisher.verification_method,
        verification_requested_at: publisher.verification_requested_at,
        sitemap_policy_verified: publisher.sitemap_policy_verified,
        sitemap_policy_note: publisher.sitemap_policy_note,
        integration_snippet_verified: publisher.integration_snippet_verified,
        integration_snippet_checked_at: publisher.integration_snippet_checked_at,
        final_verification_checked_at: publisher.final_verification_checked_at,
        auto_verification_checked_at: publisher.auto_verification_checked_at,
        auto_verification_note: publisher.auto_verification_note,
        verified_at: publisher.verified_at,
        is_archived: publisher.is_archived,
        archived_at: publisher.archived_at,
        archive_reason: publisher.archive_reason,
        retention_until: publisher.retention_until,
        status: publisher.status,
        created_at: publisher.created_at,
        updated_at: publisher.updated_at,
    };
}

async function ensureVerificationToken(publisherId: string, existingToken: string | null) {
    if (existingToken) {
        return existingToken;
    }

    const token = generateVerificationToken();
    await prisma.publisher.update({
        where: { id: publisherId },
        data: { verification_token: token },
    });
    return token;
}

async function fetchTextWithTimeout(url: string, timeoutMs: number = 7000) {
    try {
        return await fetchPublicWebText(url, timeoutMs, isConfiguredSelfHostDomain);
    } catch {
        return '';
    }
}

function escapeRegex(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildAdsTxtOwnershipLine(value: string) {
    return `${VERIFICATION_ADS_TXT_DOMAIN}, ${value}, DIRECT, ${VERIFICATION_ADS_TXT_AUTHORITY}`;
}

function buildOwnerSnippet(baseUrl: string, token: string, integrationCode?: string | null) {
    const siteCodeAttr = integrationCode ? ` data-site-code="${integrationCode}"` : '';
    const scriptVersion = '20260313r12';
    const scriptSrc = integrationCode
        ? `${baseUrl}/ad.js?site_code=${encodeURIComponent(integrationCode)}&v=${scriptVersion}`
        : `${baseUrl}/ad.js?v=${scriptVersion}`;
    return `<script src="${scriptSrc}" data-zynclick-owner-token="${token}"${siteCodeAttr}></script>`;
}

async function verifyByMetaTag(websiteUrl: string, token: string) {
    const html = await fetchTextWithTimeout(websiteUrl);
    if (!html) {
        return { verified: false, proof_url: websiteUrl };
    }

    const tokenPattern = new RegExp(
        `<meta[^>]+name=["']zynclick-domain-verification["'][^>]+content=["']${token}["']`,
        'i'
    );
    return { verified: tokenPattern.test(html), proof_url: websiteUrl };
}

async function verifyByAdsTxt(websiteUrl: string, token: string, integrationCode?: string | null) {
    const origin = new URL(websiteUrl).origin;
    const adsTxtUrl = `${origin}/ads.txt`;
    const content = await fetchTextWithTimeout(adsTxtUrl);
    if (!content) {
        return { verified: false, proof_url: adsTxtUrl };
    }

    const expectedValues = [token, integrationCode]
        .map((value) => String(value || '').trim())
        .filter(Boolean)
        .map((value) => value.toLowerCase());

    const lines = content
        .split(/\r?\n/g)
        .map((line) => line.split('#')[0].trim())
        .filter(Boolean)
        .map((line) => line.toLowerCase().replace(/\s+/g, ''));

    const verified = lines.some((line) => {
        if (!line.startsWith(`${VERIFICATION_ADS_TXT_DOMAIN},`)) {
            return false;
        }

        return expectedValues.some((value) => line.includes(`,${value},direct,`));
    });

    return { verified, proof_url: adsTxtUrl };
}

async function verifyByAdCodeSnippet(websiteUrl: string, token: string) {
    const html = await fetchTextWithTimeout(websiteUrl);
    if (!html) {
        return { verified: false, proof_url: websiteUrl };
    }

    const tokenPattern = new RegExp(`data-zynclick-owner-token=["']${escapeRegex(token)}["']`, 'i');
    const hasOwnerToken = tokenPattern.test(html);
    const hasAdScript = /<script[^>]+src=["'][^"']*\/ad\.js(?:\?[^"']*)?["'][^>]*>/i.test(html);

    return { verified: hasOwnerToken && hasAdScript, proof_url: websiteUrl };
}

async function verifyByDnsTxt(domain: string, token: string) {
    try {
        const results = await Promise.allSettled([
            resolveTxt(domain), resolveTxt(`_zynclick-verification.${domain}`)
        ]);
        const records = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
        const flattened = records.map(parts => parts.join('').trim());
        const expected = `zynclick-verification=${token}`;
        const verified = flattened.some(
            (entry) => entry === token || entry.toLowerCase() === expected.toLowerCase()
        );

        return { verified, proof_url: `dns://${domain}` };
    } catch {
        return { verified: false, proof_url: `dns://${domain}` };
    }
}

async function verifyByHtmlFile(websiteUrl: string, token: string) {
    const origin = new URL(websiteUrl).origin;
    const proofUrl = `${origin}/zynclick-${token}.txt`;
    const content = await fetchTextWithTimeout(proofUrl);
    return { verified: content.includes(token), proof_url: proofUrl };
}

function looksLikeXmlSitemap(content: string): boolean {
    const normalized = content.toLowerCase();
    return normalized.includes('<urlset') || normalized.includes('<sitemapindex');
}

async function checkDnsResolution(domain: string): Promise<boolean> {
    const checks = await Promise.allSettled([resolve4(domain), resolve6(domain)]);
    return checks.some((check) => check.status === 'fulfilled' && check.value.length > 0);
}

async function verifySitemapPolicies(
    websiteUrl: string,
    sitemapUrl: string | null
): Promise<SitemapPolicyCheck> {
    const websiteOrigin = new URL(websiteUrl).origin.replace(/\/$/, '');
    const policyLinks = mapPolicyLinks(websiteOrigin);

    if (!sitemapUrl) {
        return {
            verified: false,
            note: 'Sitemap URL is required for policy verification',
            sitemap_url: null,
            checked_urls: [],
            policy_links: policyLinks,
        };
    }

    assertSitemapMatchesWebsite(websiteUrl, sitemapUrl);
    const sitemapContent = await fetchTextWithTimeout(sitemapUrl);
    if (!sitemapContent || !looksLikeXmlSitemap(sitemapContent)) {
        return {
            verified: false,
            note: 'Sitemap is unreachable or invalid XML',
            sitemap_url: sitemapUrl,
            checked_urls: [],
            policy_links: policyLinks,
        };
    }

    const urls = parseSitemapUrls(sitemapContent, websiteUrl);
    if (!urls.length) {
        return {
            verified: false,
            note: 'No valid URLs found in sitemap',
            sitemap_url: sitemapUrl,
            checked_urls: [],
            policy_links: policyLinks,
        };
    }

    const candidatePolicyUrls = urls.filter((url) => {
        const lower = url.toLowerCase();
        return ['privacy', 'cookie', 'term', 'policy', 'compliance'].some((key) =>
            lower.includes(key)
        );
    });

    const requiredPolicyTargets = REQUIRED_SITEMAP_POLICY_KEYWORDS.map((item) => {
        const fromSitemap =
            urls.find((url) => url.toLowerCase().includes(item.key)) ||
            candidatePolicyUrls.find((url) => url.toLowerCase().includes(item.key));
        const fromDefault = policyLinks.find((url) => url.toLowerCase().includes(item.key));
        return {
            ...item,
            url: fromSitemap || fromDefault || null,
            present_in_sitemap: Boolean(fromSitemap),
        };
    });

    const missingTargets = requiredPolicyTargets.filter((item) => !item.url);
    if (missingTargets.length > 0) {
        return {
            verified: false,
            note: `Missing required policy URLs: ${missingTargets.map((item) => item.label).join(', ')}`,
            sitemap_url: sitemapUrl,
            checked_urls: urls.slice(0, 25),
            policy_links: policyLinks,
        };
    }

    const urlsToCheck = Array.from(
        new Set(
            [
                ...candidatePolicyUrls,
                ...requiredPolicyTargets.map((item) => item.url).filter(Boolean),
            ].slice(0, 20)
        )
    ) as string[];

    const pageChecks = await Promise.all(
        urlsToCheck.map(async (url) => {
            const content = await fetchTextWithTimeout(url);
            return {
                url,
                reachable: content.length > 0 && isLikelyHtml(content),
                hasCookieConsentLanguage: containsCookieConsentSignals(content),
            };
        })
    );

    const unreachable = pageChecks.filter((item) => !item.reachable).map((item) => item.url);
    if (unreachable.length > 0) {
        return {
            verified: false,
            note: `Policy pages are unreachable: ${unreachable.slice(0, 3).join(', ')}`,
            sitemap_url: sitemapUrl,
            checked_urls: pageChecks.map((item) => item.url),
            policy_links: policyLinks,
        };
    }

    const checksByUrl = new Map(pageChecks.map((item) => [item.url, item]));
    const requiredUnreachable = requiredPolicyTargets.filter((item) => {
        const target = item.url;
        if (!target) {
            return true;
        }

        const check = checksByUrl.get(target);
        return !check || !check.reachable;
    });

    if (requiredUnreachable.length > 0) {
        return {
            verified: false,
            note: `Required policy pages are unreachable: ${requiredUnreachable.map((item) => item.label).join(', ')}`,
            sitemap_url: sitemapUrl,
            checked_urls: pageChecks.map((item) => item.url),
            policy_links: policyLinks,
        };
    }

    const warnings: string[] = [];
    const cookieTarget = requiredPolicyTargets.find((item) => item.key === 'cookie');
    const cookiePage = cookieTarget?.url ? checksByUrl.get(cookieTarget.url) : null;
    if (cookiePage && !cookiePage.hasCookieConsentLanguage) {
        warnings.push('Cookie policy page should mention consent acceptance');
    }

    const missingFromSitemap = requiredPolicyTargets
        .filter((item) => !item.present_in_sitemap)
        .map((item) => item.label);

    let note =
        missingFromSitemap.length > 0
            ? `Policy pages reachable, but add these URLs in sitemap for strict compliance: ${missingFromSitemap.join(', ')}`
            : 'Sitemap and policy URL checks passed';
    if (warnings.length > 0) {
        note = `${note}. ${warnings.join('; ')}`;
    }

    return {
        verified: true,
        note,
        sitemap_url: sitemapUrl,
        checked_urls: pageChecks.map((item) => item.url),
        policy_links: policyLinks,
    };
}

async function detectIntegrationSnippetOnWebsite(
    websiteUrl: string,
    sitemapUrl: string | null,
    integrationCode: string
): Promise<{ detected: boolean; scanned_pages: string[] }> {
    const pages = new Set<string>([websiteUrl]);

    if (sitemapUrl) {
        const sitemapContent = await fetchTextWithTimeout(sitemapUrl);
        if (sitemapContent && looksLikeXmlSitemap(sitemapContent)) {
            parseSitemapUrls(sitemapContent, websiteUrl)
                .slice(0, 5)
                .forEach((url) => pages.add(url));
        }
    }

    const scannedPages = Array.from(pages);
    for (const pageUrl of scannedPages) {
        const html = await fetchTextWithTimeout(pageUrl);
        if (!html) {
            continue;
        }

        const normalized = html.toLowerCase();
        const hasAdScript =
            normalized.includes('/ad.js') ||
            normalized.includes('/delivery.js') ||
            normalized.includes('/ads-sdk.js') ||
            /\/u\/[a-z0-9_-]{8,96}\.js/.test(normalized) ||
            normalized.includes('data-ad-unit=');
        const hasSiteCode = html.includes(integrationCode);
        if (hasAdScript && hasSiteCode) {
            return { detected: true, scanned_pages: scannedPages };
        }
    }

    return { detected: false, scanned_pages: scannedPages };
}

async function scanWebsiteForProhibitedContent(
    websiteUrl: string,
    sitemapUrl: string | null
): Promise<WebsiteComplianceScan> {
    const pages = new Set<string>([websiteUrl]);
    if (sitemapUrl) {
        const sitemapContent = await fetchTextWithTimeout(sitemapUrl);
        if (sitemapContent && looksLikeXmlSitemap(sitemapContent)) {
            parseSitemapUrls(sitemapContent, websiteUrl)
                .filter((url) => !isPolicyLikePageUrl(url))
                .sort((left, right) => compliancePathPriority(right) - compliancePathPriority(left))
                .slice(0, 10)
                .forEach((url) => pages.add(url));
        }
    }

    const scannedPages = Array.from(pages);
    const violations: ComplianceViolation[] = [];

    for (const pageUrl of scannedPages) {
        const html = await fetchTextWithTimeout(pageUrl);
        if (!html || !isLikelyHtml(html)) {
            continue;
        }
        const pageText = `${pageUrl}\n${stripHtmlForCompliance(html)}`;

        for (const rule of PROHIBITED_CONTENT_RULES) {
            const matches = matchComplianceSignals(pageText, rule.patterns);
            if (!matches.length) {
                continue;
            }

            violations.push({
                category: rule.category,
                label: rule.label,
                page_url: pageUrl,
                matches,
            });
        }
    }

    const riskScore = violations.reduce((score, violation) => {
        return score + Math.min(violation.matches.length, 4) + 2;
    }, 0);

    if (!violations.length) {
        return {
            clean: true,
            note: 'No prohibited-content signals found in the sampled website pages.',
            scanned_pages: scannedPages,
            violations,
            risk_score: 0,
        };
    }

    const summary = violations
        .slice(0, 3)
        .map((violation) => {
            try {
                const path = new URL(violation.page_url).pathname || '/';
                return `${violation.label} on ${path}`;
            } catch {
                return `${violation.label} on sampled page`;
            }
        })
        .join('; ');

    return {
        clean: false,
        note: `Prohibited content detected (risk ${riskScore}): ${summary}`,
        scanned_pages: scannedPages,
        violations,
        risk_score: riskScore,
    };
}

async function evaluateWebsiteCompliance(params: {
    websiteUrl: string;
    sitemapUrl: string | null;
    integrationCode: string;
}) {
    const sitemapPolicy = await verifySitemapPolicies(params.websiteUrl, params.sitemapUrl);
    const snippetCheck = await detectIntegrationSnippetOnWebsite(
        params.websiteUrl,
        params.sitemapUrl,
        params.integrationCode
    );
    const complianceScan = await scanWebsiteForProhibitedContent(
        params.websiteUrl,
        params.sitemapUrl
    );

    return {
        sitemapPolicy,
        snippetCheck,
        complianceScan,
        allChecksPassed:
            sitemapPolicy.verified && snippetCheck.detected && complianceScan.clean,
    };
}

async function verifyByAutomaticRealDomain(
    websiteUrl: string,
    domain: string,
    sitemapUrl: string | null | undefined,
    token: string,
    integrationCode?: string | null
): Promise<AutoVerificationResult> {
    const normalizedWebsiteUrl = assertRealDomainWebsite(websiteUrl);
    const homepageProtocol = new URL(normalizedWebsiteUrl).protocol === 'https:' ? 'HTTPS' : 'HTTP';
    if (sitemapUrl) {
        assertSitemapMatchesWebsite(normalizedWebsiteUrl, sitemapUrl);
    }

    const [dnsResolved, html, ...proofs] = await Promise.all([
        checkDnsResolution(domain), fetchTextWithTimeout(normalizedWebsiteUrl),
        verifyByDnsTxt(domain, token), verifyByMetaTag(normalizedWebsiteUrl, token),
        verifyByAdCodeSnippet(normalizedWebsiteUrl, token),
        verifyByHtmlFile(normalizedWebsiteUrl, token),
        verifyByAdsTxt(normalizedWebsiteUrl, token, integrationCode)
    ] as const);
    const homepageReachable = html.length > 0;
    const ownershipVerified = proofs.some(proof => proof.verified);

    const checks = [
        dnsResolved ? 'DNS resolved' : 'DNS lookup failed',
        homepageReachable
            ? `${homepageProtocol} homepage reachable`
            : `${homepageProtocol} homepage unreachable`,
        ownershipVerified ? 'Ownership proof verified' : 'Ownership proof required',
        sitemapUrl
            ? 'Sitemap provided (full validation in final verification step)'
            : 'Sitemap not provided',
    ];

    return {
        verified: dnsResolved && homepageReachable && ownershipVerified,
        proof_url: normalizedWebsiteUrl,
        note: checks.join('; '),
    };
}

export async function registerPublisher(
    userId: string,
    websiteUrl: string,
    sitemapUrl?: string,
    options?: {
        accept_terms: boolean;
        accept_data_policy: boolean;
        terms_version?: string;
    }
) {
    const normalizedWebsiteUrl = assertRealDomainWebsite(websiteUrl);
    const domain = normalizeDomainFromUrl(normalizedWebsiteUrl);
    const normalizedSitemap = normalizeSitemapUrl(sitemapUrl);
    assertSitemapMatchesWebsite(normalizedWebsiteUrl, normalizedSitemap);
    const existing = await prisma.publisher.findFirst({
        where: { user_id: userId, domain },
        orderBy: { created_at: 'desc' },
    });
    if (existing?.status === PublisherStatus.BANNED) {
        throw new Error('This website is banned. Contact an administrator.');
    }
    const verificationToken = generateVerificationToken();
    const now = new Date();
    const acceptTerms = options?.accept_terms ?? existing?.terms_accepted ?? false;
    const acceptDataPolicy =
        options?.accept_data_policy ?? Boolean(existing?.data_policy_accepted_at);
    const termsAcceptedAt = acceptTerms ? existing?.terms_accepted_at || now : null;
    const dataPolicyAcceptedAt = acceptDataPolicy ? existing?.data_policy_accepted_at || now : null;
    const sharedIntegrationCode = await resolveStableUserIntegrationCode(userId, existing?.id);

    if (existing) {
        const updated = await prisma.publisher.update({
            where: { id: existing.id },
            data: {
                website_url: normalizedWebsiteUrl,
                domain,
                sitemap_url: normalizedSitemap,
                integration_code: sharedIntegrationCode || existing.integration_code,
                terms_accepted: acceptTerms,
                terms_version:
                    options?.terms_version || existing.terms_version || CURRENT_TERMS_VERSION,
                terms_accepted_at: termsAcceptedAt,
                data_policy_accepted_at: dataPolicyAcceptedAt,
                status: PublisherStatus.PENDING,
                domain_verified: false,
                domain_auto_verified: false,
                domain_last_verified_at: null,
                verification_token: verificationToken,
                verification_method: null,
                verification_requested_at: null,
                sitemap_policy_verified: false,
                sitemap_policy_note: null,
                integration_snippet_verified: false,
                integration_snippet_checked_at: null,
                final_verification_checked_at: null,
                auto_verification_checked_at: null,
                auto_verification_note: null,
                verified_at: null,
                is_archived: false,
                archived_at: null,
                archive_reason: null,
                retention_until: null,
                archived_snapshot: Prisma.DbNull,
            },
        });

        if (updated.integration_code) {
            await syncUserIntegrationCode(userId, updated.integration_code);
        }

        return updated;
    }

    const publisher = await prisma.publisher.create({
        data: {
            user_id: userId,
            website_url: normalizedWebsiteUrl,
            domain,
            sitemap_url: normalizedSitemap,
            integration_code: sharedIntegrationCode,
            terms_accepted: acceptTerms,
            terms_version: options?.terms_version || CURRENT_TERMS_VERSION,
            terms_accepted_at: termsAcceptedAt,
            data_policy_accepted_at: dataPolicyAcceptedAt,
            status: PublisherStatus.PENDING,
            domain_verified: false,
            domain_auto_verified: false,
            domain_last_verified_at: null,
            verification_token: verificationToken,
            verification_method: null,
            verification_requested_at: null,
            sitemap_policy_verified: false,
            sitemap_policy_note: null,
            integration_snippet_verified: false,
            integration_snippet_checked_at: null,
            final_verification_checked_at: null,
            auto_verification_checked_at: null,
            auto_verification_note: null,
            verified_at: null,
            is_archived: false,
            archived_at: null,
            archive_reason: null,
            retention_until: null,
            archived_snapshot: Prisma.DbNull,
        },
    });

    if (publisher.integration_code) {
        await syncUserIntegrationCode(userId, publisher.integration_code);
    }

    return publisher;
}

export async function listPublisherWebsites(userId: string) {
    const publishers = await prisma.publisher.findMany({
        where: { user_id: userId },
        orderBy: [{ is_archived: 'asc' }, { created_at: 'desc' }],
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    });

    if (!publishers.length) {
        return [];
    }

    return publishers.map(toWebsiteRecord);
}

export async function updatePublisherWebsite(
    userId: string,
    publisherId: string,
    websiteUrl: string,
    sitemapUrl?: string
) {
    const publisher = await prisma.publisher.findFirst({
        where: {
            id: publisherId,
            user_id: userId,
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (publisher.status === PublisherStatus.BANNED) {
        throw new Error('This website is banned. Contact an administrator.');
    }

    if (isPublisherArchived(publisher)) {
        throw new Error('Website is archived. Restore it before updating sitemap.');
    }

    const normalizedWebsiteUrl = assertRealDomainWebsite(websiteUrl);
    const domain = normalizeDomainFromUrl(normalizedWebsiteUrl);
    const normalizedSitemap = normalizeSitemapUrl(
        sitemapUrl ?? (publisher.sitemap_url || undefined)
    );
    assertSitemapMatchesWebsite(normalizedWebsiteUrl, normalizedSitemap);
    const verificationToken = generateVerificationToken();
    const sharedIntegrationCode = await resolveStableUserIntegrationCode(userId, publisher.id);

    const updated = await prisma.publisher.update({
        where: { id: publisher.id, user_id: userId, updated_at: publisher.updated_at, status: publisher.status, is_archived: false },
        data: {
            website_url: normalizedWebsiteUrl,
            domain,
            sitemap_url: normalizedSitemap,
            integration_code: sharedIntegrationCode || publisher.integration_code,
            requested_daily_ads: null,
            status: PublisherStatus.PENDING,
            domain_verified: false,
            domain_auto_verified: false,
            domain_last_verified_at: null,
            verification_token: verificationToken,
            verification_method: null,
            verification_requested_at: null,
            sitemap_policy_verified: false,
            sitemap_policy_note: null,
            integration_snippet_verified: false,
            integration_snippet_checked_at: null,
            final_verification_checked_at: null,
            auto_verification_checked_at: null,
            auto_verification_note: null,
            verified_at: null,
            is_archived: false,
            archived_at: null,
            archive_reason: null,
            retention_until: null,
            archived_snapshot: Prisma.DbNull,
        },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    }).catch(rethrowPublisherConflict);

    if (updated.integration_code) {
        await syncUserIntegrationCode(userId, updated.integration_code);
    }

    return toWebsiteRecord(updated);
}

export async function updatePublisherSitemap(
    userId: string,
    publisherId: string,
    sitemapUrl: string
) {
    const publisher = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (publisher.status === PublisherStatus.BANNED) {
        throw new Error('This website is banned. Contact an administrator.');
    }

    if (isPublisherArchived(publisher)) {
        throw new Error('Website is archived. Restore it before updating sitemap.');
    }

    const normalizedSitemap = normalizeSitemapUrl(sitemapUrl);
    assertSitemapMatchesWebsite(publisher.website_url, normalizedSitemap);

    const previousSitemap = normalizeSitemapUrl(publisher.sitemap_url || undefined);
    const sitemapChanged = normalizedSitemap !== previousSitemap;
    const shouldRequireReapproval =
        sitemapChanged &&
        (publisher.status === PublisherStatus.APPROVED || Boolean(publisher.verified_at));

    const updated = await prisma.publisher.update({
        where: { id: publisher.id, user_id: userId, updated_at: publisher.updated_at, status: publisher.status, is_archived: false },
        data: {
            sitemap_url: normalizedSitemap,
            sitemap_policy_verified: sitemapChanged ? false : publisher.sitemap_policy_verified,
            sitemap_policy_note: sitemapChanged
                ? 'Sitemap updated. Run Final Verify to refresh policy scan.'
                : publisher.sitemap_policy_note,
            requested_daily_ads: sitemapChanged ? null : publisher.requested_daily_ads,
            final_verification_checked_at: sitemapChanged
                ? null
                : publisher.final_verification_checked_at,
            auto_verification_note: sitemapChanged
                ? 'Sitemap updated. Run Final Verify to send approval request to admin.'
                : publisher.auto_verification_note,
            status: shouldRequireReapproval ? PublisherStatus.PENDING : publisher.status,
            verified_at: shouldRequireReapproval ? null : publisher.verified_at,
        },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    }).catch(rethrowPublisherConflict);

    return toWebsiteRecord(updated);
}

export async function getWebsiteVerificationInfo(userId: string, publisherId: string) {
    const publisher = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            verification_token: true,
            terms_accepted: true,
            terms_version: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (isPublisherArchived(publisher)) {
        throw new Error('Website is archived. Restore it before loading verification details.');
    }

    const token = await ensureVerificationToken(publisher.id, publisher.verification_token);
    const origin = new URL(publisher.website_url).origin;
    const requiresHttps = !isConfiguredSelfHostDomain(publisher.domain);
    const htmlFilename = `zynclick-${token}.txt`;
    const policyLinks = mapPolicyLinks(origin);
    const dnsTxtValue = `zynclick-verification=${token}`;
    const dnsHost = `_zynclick-verification.${publisher.domain}`;
    const ownershipSnippet = buildOwnerSnippet(
        resolveSnippetBaseUrl(origin),
        token,
        publisher.integration_code
    );
    const adsTxtOwnershipLine = buildAdsTxtOwnershipLine(publisher.integration_code || token);
    const adsTxtFallbackLine = buildAdsTxtOwnershipLine(token);
    const missingChecks = [
        !publisher.domain_verified ? 'Domain ownership verification' : null,
        !publisher.sitemap_url ? 'Sitemap URL submission' : null,
        !publisher.sitemap_policy_verified ? 'Sitemap policy validation' : null,
        !publisher.integration_snippet_verified
            ? 'Installed universal script delivery code detection'
            : null,
        !publisher.verified_at ? 'Final verification approval' : null,
    ].filter(Boolean);

    return {
        website_id: publisher.id,
        website_url: publisher.website_url,
        domain: publisher.domain,
        sitemap_url: publisher.sitemap_url,
        token,
        integration_code: publisher.integration_code,
        terms_accepted: publisher.terms_accepted,
        terms_version: publisher.terms_version,
        domain_verified: publisher.domain_verified,
        domain_auto_verified: publisher.domain_auto_verified,
        domain_last_verified_at: publisher.domain_last_verified_at,
        verification_method: publisher.verification_method,
        verification_requested_at: publisher.verification_requested_at,
        sitemap_policy_verified: publisher.sitemap_policy_verified,
        sitemap_policy_note: publisher.sitemap_policy_note,
        integration_snippet_verified: publisher.integration_snippet_verified,
        integration_snippet_checked_at: publisher.integration_snippet_checked_at,
        final_verification_checked_at: publisher.final_verification_checked_at,
        auto_verification_checked_at: publisher.auto_verification_checked_at,
        auto_verification_note: publisher.auto_verification_note,
        verified_at: publisher.verified_at,
        checklist: {
            domain: publisher.domain_verified,
            sitemap_url_added: Boolean(publisher.sitemap_url),
            sitemap_policy: publisher.sitemap_policy_verified,
            snippet_detected: publisher.integration_snippet_verified,
            final_verified: Boolean(publisher.verified_at),
            missing: missingChecks,
        },
        rules: {
            requires_real_domain: true,
            requires_https: requiresHttps,
            requires_terms_agreement: true,
            requires_data_policy_agreement: true,
            consent_required_for_cookie_targeting: true,
            requires_domain_text_file_verification: true,
            requires_sitemap_policy_verification: true,
            requires_final_install_snippet_verification: true,
        },
        policy_links: policyLinks,
        options: {
            ad_code_snippet: {
                snippet: ownershipSnippet,
                token_attribute: 'data-zynclick-owner-token',
                token_value: token,
                notes: 'Paste this snippet once in homepage before </body>, deploy, then run Manual Verify -> AD_CODE_SNIPPET.',
            },
            ads_txt: {
                filename: 'ads.txt',
                upload_url: `${origin}/ads.txt`,
                line: adsTxtOwnershipLine,
                fallback_line: adsTxtFallbackLine,
                notes: 'If integration code is not available yet, publish fallback_line with token value.',
            },
            meta_tag: `<meta name="zynclick-domain-verification" content="${token}" />`,
            dns_txt: {
                type: 'TXT',
                host: dnsHost,
                value: dnsTxtValue,
                root_record_value: token,
                notes: 'If your DNS panel does not support _zynclick-verification subdomain host, add TXT on root with token value.',
            },
            html_file: {
                filename: htmlFilename,
                content: token,
                upload_url: `${origin}/${htmlFilename}`,
                download_api_path: `/api/publishers/websites/${publisher.id}/verification-file`,
            },
            step_by_step: {
                ad_code_snippet: [
                    'Open your homepage template and paste the ownership script before </body>.',
                    `Ensure it contains data-zynclick-owner-token="${token}".`,
                    'Deploy the website and run Manual Verify -> AD_CODE_SNIPPET.',
                ],
                ads_txt: [
                    'Open or create /ads.txt at domain root.',
                    `Add this line: ${adsTxtOwnershipLine}`,
                    `If code not generated yet, add fallback line: ${adsTxtFallbackLine}`,
                    'Deploy and run Manual Verify -> ADS_TXT.',
                ],
                dns_txt: [
                    `Add a TXT record in your DNS panel: host ${dnsHost}`,
                    `TXT value: ${dnsTxtValue}`,
                    'A records are for domain/server mapping; TXT records are required for ownership verification.',
                    'After DNS propagation, run Manual Verify -> DNS_TXT.',
                ],
                meta_tag: [
                    'Add the meta verification line inside the homepage <head> tag.',
                    'Deploy the page, clear cache, then run Manual Verify -> META_TAG.',
                ],
                html_file: [
                    `Upload file ${htmlFilename} to your domain root path.`,
                    `The file content must exactly match this token: ${token}`,
                    'After upload, run Manual Verify -> HTML_FILE.',
                ],
                final_verify: [
                    'Install the universal script URL on your live website.',
                    'Include all required policy URLs in your sitemap.',
                    'Run the Final Verify action.',
                ],
            },
            auto: {
                mode: 'AUTO',
                notes: 'Checks DNS, homepage reachability, and an ownership proof. Run final verification for sitemap and install-code checks.',
            },
            final_verification: {
                api_path: `/api/publishers/websites/${publisher.id}/final-verify`,
                required_install_snippet: true,
            },
        },
    };
}

export async function verifyPublisherWebsiteDomain(
    userId: string,
    publisherId: string,
    method: DomainVerificationMethod
) {
    if (!DOMAIN_VERIFICATION_METHODS.includes(method)) {
        throw new Error('Invalid verification method');
    }

    const publisher = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            verification_token: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            status: true,
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (publisher.status === PublisherStatus.BANNED) {
        throw new Error('This website is banned. Contact an administrator.');
    }

    if (isPublisherArchived(publisher)) {
        throw new Error('Website is archived. Restore it before running verification.');
    }

    if (!publisher.terms_accepted) {
        throw new Error('You must accept publisher agreement before domain verification');
    }

    const token = await ensureVerificationToken(publisher.id, publisher.verification_token);
    let result: { verified: boolean; proof_url: string; note?: string };

    if (method === 'AD_CODE_SNIPPET') {
        result = await verifyByAdCodeSnippet(publisher.website_url, token);
    } else if (method === 'ADS_TXT') {
        result = await verifyByAdsTxt(publisher.website_url, token, publisher.integration_code);
    } else if (method === 'META_TAG') {
        result = await verifyByMetaTag(publisher.website_url, token);
    } else if (method === 'DNS_TXT') {
        result = await verifyByDnsTxt(publisher.domain, token);
    } else if (method === 'AUTO') {
        result = await verifyByAutomaticRealDomain(
            publisher.website_url,
            publisher.domain,
            publisher.sitemap_url,
            token,
            publisher.integration_code
        );
    } else {
        result = await verifyByHtmlFile(publisher.website_url, token);
    }

    const now = new Date();
    const stableUserIntegrationCode = await resolveStableUserIntegrationCode(userId, publisher.id);
    const integrationCode = stableUserIntegrationCode || publisher.integration_code;
    const shouldResetDownstreamChecks = !result.verified;
    const statusAfterVerification = shouldResetDownstreamChecks
        ? PublisherStatus.PENDING
        : publisher.status;
    const verifiedAtAfterVerification = shouldResetDownstreamChecks ? null : publisher.verified_at;

    const updated = await prisma.publisher.update({
        where: { id: publisher.id, user_id: userId, status: publisher.status, website_url: publisher.website_url, sitemap_url: publisher.sitemap_url, verification_token: token, is_archived: false },
        data: {
            domain_verified: result.verified,
            domain_auto_verified: method === 'AUTO' ? result.verified : false,
            domain_last_verified_at: result.verified ? now : null,
            integration_code: integrationCode,
            // Older AUTO checks only tested reachability. Mark the new proof-based check distinctly.
            verification_method: method === 'AUTO' && result.verified ? 'AUTO_PROOF' : method,
            verification_requested_at: now,
            sitemap_policy_verified: shouldResetDownstreamChecks
                ? false
                : publisher.sitemap_policy_verified,
            sitemap_policy_note: shouldResetDownstreamChecks ? null : publisher.sitemap_policy_note,
            integration_snippet_verified: shouldResetDownstreamChecks
                ? false
                : publisher.integration_snippet_verified,
            integration_snippet_checked_at: shouldResetDownstreamChecks
                ? null
                : publisher.integration_snippet_checked_at,
            requested_daily_ads: shouldResetDownstreamChecks
                ? null
                : publisher.requested_daily_ads,
            final_verification_checked_at: shouldResetDownstreamChecks
                ? null
                : publisher.final_verification_checked_at,
            auto_verification_checked_at:
                method === 'AUTO' ? now : publisher.auto_verification_checked_at,
            auto_verification_note:
                method === 'AUTO'
                    ? result.note || null
                    : shouldResetDownstreamChecks
                      ? null
                      : publisher.auto_verification_note,
            status: statusAfterVerification,
            verified_at: verifiedAtAfterVerification,
        },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    }).catch(rethrowPublisherConflict);

    if (updated.integration_code) {
        await syncUserIntegrationCode(userId, updated.integration_code);
    }

    return {
        website: toWebsiteRecord(updated),
        verification: {
            method,
            verified: result.verified,
            proof_url: result.proof_url,
            note: result.note || null,
            integration_code: integrationCode || null,
            next_step: result.verified
                ? 'Run final verification after sitemap policy checks and install-code deployment.'
                : 'Complete domain verification and retry.',
            checked_at: now.toISOString(),
        },
    };
}

export async function getWebsiteIntegrationInfo(
    userId: string,
    publisherId: string,
    requestOrigin?: string
) {
    const publisher = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
        select: {
            id: true,
            website_url: true,
            domain: true,
            domain_verified: true,
            integration_code: true,
            terms_accepted: true,
            terms_version: true,
            is_archived: true,
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (isPublisherArchived(publisher)) {
        throw new Error('Website is archived. Restore it before loading integration.');
    }

    const sharedIntegrationCode = await resolveStableUserIntegrationCode(userId);
    const integrationCode = sharedIntegrationCode || publisher.integration_code;

    if (!publisher.domain_verified || !integrationCode) {
        throw new Error('Complete real-domain verification first to receive integration code');
    }

    if (publisher.integration_code !== integrationCode) {
        await prisma.publisher.update({
            where: { id: publisher.id },
            data: { integration_code: integrationCode },
        });
    }

    await syncUserIntegrationCode(userId, integrationCode);

    const apiBase = resolveSnippetBaseUrl(requestOrigin);
    const adUnits = await prisma.adUnit.findMany({
        where: { publisher_id: publisher.id, is_active: true, is_archived: false },
        select: {
            id: true,
            name: true,
            size: true,
            platform: true,
            placement: true,
            display_preferences: true,
            ads_per_page: true,
            refresh_interval_seconds: true,
            creative_preference: true,
            is_active: true,
            code_snippet: true,
            created_at: true,
        },
        orderBy: { created_at: 'desc' },
        take: 20,
    });
    const sampleAdUnit = adUnits[0] || null;
    const sampleWebSize =
        sampleAdUnit?.platform === InventoryPlatform.WEB ? sampleAdUnit.size : '300x250';
    const sampleAppSize =
        sampleAdUnit?.platform === InventoryPlatform.APP ? sampleAdUnit.size : '320x50';
    const scriptVersion = '20260313r12';
    const universalScriptUrl = `${apiBase}/ad.js?site_code=${encodeURIComponent(integrationCode)}&v=${scriptVersion}`;
    const universalSnippet = `<script src="${universalScriptUrl}" data-slot="homepage_top"></script>`;
    const advancedWebSnippet = `<script src="${universalScriptUrl}" data-platform="WEB" data-size="${sampleWebSize}" data-slot="homepage_top"></script>`;
    const advancedAppSnippet = `<script src="${universalScriptUrl}" data-platform="APP" data-size="${sampleAppSize}" data-slot="feed_inline"></script>`;
    const advancedScrollSnippet = `<script src="${universalScriptUrl}" data-platform="APP" data-size="1080x1920" data-slot="feed_scroll" data-layout="SCROLL" data-ads-per-page="5"></script>`;
    const fixedSnippet = sampleAdUnit
        ? generateAdSnippet(
              sampleAdUnit.id,
              apiBase,
              sampleAdUnit.platform,
              integrationCode || undefined,
              sampleAdUnit.ads_per_page,
              sampleAdUnit.refresh_interval_seconds,
              sampleAdUnit.size,
              sampleAdUnit.placement
          )
        : null;
    const fixedUnitSnippets = adUnits.map((unit) => ({
        id: unit.id,
        name: unit.name,
        size: unit.size,
        platform: unit.platform,
        placement: unit.placement,
        display_preferences: unit.display_preferences,
        ads_per_page: unit.ads_per_page,
        refresh_interval_seconds: unit.refresh_interval_seconds,
        creative_preference: unit.creative_preference,
        is_active: unit.is_active,
        snippet: generateAdSnippet(
            unit.id,
            apiBase,
            unit.platform,
            integrationCode || undefined,
            unit.ads_per_page,
            unit.refresh_interval_seconds,
            unit.size,
            unit.placement
        ),
    }));

    return {
        website_id: publisher.id,
        website_url: publisher.website_url,
        domain: publisher.domain,
        integration_code: integrationCode,
        sample_ad_unit_id: sampleAdUnit?.id || null,
        sample_ad_unit_size: sampleAdUnit?.size || null,
        sample_ad_unit_platform: sampleAdUnit?.platform || null,
        ad_units: fixedUnitSnippets,
        terms_version: publisher.terms_version || CURRENT_TERMS_VERSION,
        final_verification_required: true,
        rules: {
            must_keep_https: true,
            must_keep_domain_verified: true,
            must_show_consent_notice_for_cookie_targeting: true,
            prohibited: ['adult', 'malware', 'fake-traffic', 'copyright-violation'],
        },
        install: {
            mode: 'SINGLE_ALL_IN_CODE',
            ad_unit_id_required: false,
            universal_script_url: universalScriptUrl,
            universal_snippet_template: universalSnippet,
            advanced_variants: {
                web: advancedWebSnippet,
                app: advancedAppSnippet,
                scroll_feed: advancedScrollSnippet,
                fixed_ad_unit: fixedSnippet,
            },
            dns_mapping_required: {
                apex_host: '@',
                www_host: 'www',
                notes: 'Point both @ and www to your live site/server. Your user-level integration code is embedded in the script URL.',
            },
            ad_unit_usage_notes:
                'This account uses one stable permanent script URL across all your websites. Keep the same install code on every approved site and control live ad types from the Websites workspace.',
            consent_cookie: 'zynclick_consent=1',
            where_to_paste:
                'Paste one script tag before closing </body> in website/app template. For multiple placements, reuse the same URL with different data-slot or data-anchor values.',
            final_verify_api_path: `/api/publishers/websites/${publisher.id}/final-verify`,
        },
        policy_links: mapPolicyLinks(new URL(publisher.website_url).origin.replace(/\/$/, '')),
    };
}

export async function getWebsiteDeliveryDiagnostics(userId: string, publisherId: string) {
    const website = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
        select: {
            id: true,
            website_url: true,
            domain: true,
            status: true,
            verified_at: true,
            domain_verified: true,
            sitemap_policy_verified: true,
            integration_snippet_verified: true,
            integration_code: true,
            is_archived: true,
            archived_at: true,
            retention_until: true,
        },
    });

    if (!website) {
        throw new Error('Website not found');
    }

    if (isPublisherArchived(website)) {
        throw new Error('Website is archived. Restore it before viewing delivery diagnostics.');
    }

    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const scheduledActiveWindow = [
        { OR: [{ active_from: null }, { active_from: { lte: now } }] },
        { OR: [{ active_until: null }, { active_until: { gte: now } }] },
    ];

    const [activeRules, activeCampaigns, recentImpressions, recentClicks] = await Promise.all([
        prisma.adUnit.findMany({
            where: {
                publisher_id: website.id,
                is_active: true,
                is_archived: false,
                OR: [
                    { delivery_mode: AdUnitDeliveryMode.IMMEDIATE },
                    {
                        delivery_mode: AdUnitDeliveryMode.SCHEDULED,
                        AND: scheduledActiveWindow,
                    },
                ],
            },
            select: {
                id: true,
                platform: true,
            },
        }),
        prisma.campaign.findMany({
            where: {
                status: CampaignStatus.ACTIVE,
                OR: [{ start_date: null }, { start_date: { lte: now } }],
                AND: [{ OR: [{ end_date: null }, { end_date: { gte: now } }] }],
            },
            select: {
                id: true,
                platform: true,
                budget: true,
                spent: true,
            },
        }),
        prisma.impression.count({
            where: {
                ad_unit: { publisher_id: website.id },
                created_at: { gte: oneHourAgo },
            },
        }),
        prisma.click.count({
            where: {
                ad_unit: { publisher_id: website.id },
                created_at: { gte: oneHourAgo },
            },
        }),
    ]);

    const campaignPool = activeCampaigns.filter(
        (campaign) => Number(campaign.budget || 0) - Number(campaign.spent || 0) > 0
    );
    const platforms = [InventoryPlatform.WEB, InventoryPlatform.APP];
    const platformCoverage = platforms.map((platform) => {
        const activeRulesForPlatform = activeRules.filter((rule) => rule.platform === platform).length;
        const matchedCampaigns = campaignPool.filter((campaign) => campaign.platform === platform).length;
        return {
            platform,
            active_rules: activeRulesForPlatform,
            matched_campaigns: matchedCampaigns,
        };
    });
    const rulesWithPlatformMatch = platformCoverage.reduce((count, row) => {
        if (row.active_rules > 0 && row.matched_campaigns > 0) {
            return count + row.active_rules;
        }
        return count;
    }, 0);

    const blockers: string[] = [];
    const nextSteps: string[] = [];

    if (!website.domain_verified) {
        blockers.push('Domain ownership is not verified.');
        nextSteps.push('Run Auto Verify (or Manual Verify) from Websites page.');
    }

    if (!website.sitemap_policy_verified) {
        blockers.push('Sitemap policy verification is incomplete.');
        nextSteps.push('Run Final Verify after sitemap and policy pages are live.');
    }

    if (!website.integration_snippet_verified) {
        blockers.push('Install code detection is not connected.');
        nextSteps.push('Paste universal install code before </body> and run Final Verify again.');
    }

    if (!website.integration_code) {
        blockers.push('Integration code is missing.');
        nextSteps.push('Complete domain verification to generate the integration code.');
    }

    if (website.status !== PublisherStatus.APPROVED || !website.verified_at) {
        blockers.push('Website is not approved for live serving yet.');
        nextSteps.push('Complete Final Verify and wait for admin approval.');
    }

    if (!activeRules.length) {
        blockers.push('No live ad type selection is configured for this website.');
        nextSteps.push(
            'Choose at least one live ad type in the Websites workspace before Final Verify.'
        );
    }

    if (!campaignPool.length) {
        blockers.push('No ACTIVE campaigns with remaining budget are available.');
        nextSteps.push('List a campaign and make sure status is ACTIVE with budget > spent.');
    }

    if (activeRules.length && campaignPool.length && rulesWithPlatformMatch === 0) {
        blockers.push('No platform match exists between the website ad types and active campaigns.');
        nextSteps.push('Align campaign platform (WEB/APP) with the website inventory you want to serve.');
    }

    if (!blockers.length && recentImpressions === 0) {
        nextSteps.push(
            'No hard blocker found. Open live pages with installed script and check /serve-ad network calls for no-fill.'
        );
    }

    return {
        website: {
            id: website.id,
            domain: website.domain,
            website_url: website.website_url,
            status: website.status,
            verified_at: website.verified_at,
            domain_verified: website.domain_verified,
            sitemap_policy_verified: website.sitemap_policy_verified,
            integration_snippet_verified: website.integration_snippet_verified,
            integration_code: website.integration_code,
        },
        summary: {
            active_rules: activeRules.length,
            active_campaign_pool: campaignPool.length,
            rules_with_platform_match: rulesWithPlatformMatch,
            impressions_last_60m: recentImpressions,
            clicks_last_60m: recentClicks,
            platform_coverage: platformCoverage,
        },
        blockers,
        next_steps: Array.from(new Set(nextSteps)),
        generated_at: now.toISOString(),
    };
}

export async function performFinalWebsiteVerification(
    userId: string,
    publisherId: string,
    requestedDailyAds: number
): Promise<FinalVerificationResult & { website: ReturnType<typeof toWebsiteRecord> }> {
    const publisher = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            domain_verified: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (publisher.status === PublisherStatus.BANNED || publisher.is_archived) {
        throw new Error('Banned or archived websites cannot be verified.');
    }

    if (!publisher.domain_verified) {
        throw new Error('Domain verification is required before final verification');
    }
    if (publisher.verification_method === 'AUTO') {
        throw new Error('Run domain verification again to establish ownership proof.');
    }

    if (!publisher.integration_code) {
        throw new Error('Integration code not generated. Verify domain first.');
    }

    const configuredRuleCount = await prisma.adUnit.count({
        where: {
            publisher_id: publisher.id,
            is_active: true,
            is_archived: false,
        },
    });
    if (configuredRuleCount < 1) {
        throw new Error(
            'Configure at least one active Ad Delivery Rule before Final Verify so admin can review your delivery setup.'
        );
    }

    const { sitemapPolicy, snippetCheck, complianceScan, allChecksPassed } =
        await evaluateWebsiteCompliance({
            websiteUrl: publisher.website_url,
            sitemapUrl: publisher.sitemap_url,
            integrationCode: publisher.integration_code,
        });
    const rawRequestedDailyAds = Math.floor(
        Number(requestedDailyAds || SELF_SERVICE_REQUESTED_DAILY_ADS_LIMIT)
    );
    if (!Number.isFinite(rawRequestedDailyAds) || rawRequestedDailyAds < 1) {
        throw new Error('Requested daily ads must be at least 1');
    }
    const requestedUnlimited = rawRequestedDailyAds > SELF_SERVICE_REQUESTED_DAILY_ADS_LIMIT;
    const normalizedRequestedDailyAds = requestedUnlimited
        ? UNLIMITED_REQUESTED_DAILY_ADS_LIMIT
        : Math.max(1, Math.min(SELF_SERVICE_REQUESTED_DAILY_ADS_LIMIT, rawRequestedDailyAds));
    const wasAlreadyApproved =
        publisher.status === PublisherStatus.APPROVED && Boolean(publisher.verified_at);
    const submittedForAdminApproval = allChecksPassed && (!wasAlreadyApproved || requestedUnlimited);
    const hasBlockedContent = !complianceScan.clean;
    const nextStatus = hasBlockedContent
        ? PublisherStatus.BANNED
        : allChecksPassed
          ? requestedUnlimited
              ? PublisherStatus.PENDING
              : wasAlreadyApproved
                ? PublisherStatus.APPROVED
                : PublisherStatus.PENDING
          : PublisherStatus.PENDING;
    const nextVerifiedAt =
        nextStatus === PublisherStatus.APPROVED
            ? publisher.verified_at || new Date()
            : null;
    const now = new Date();

    const finalNote = hasBlockedContent
        ? buildComplianceBanNote('Final verification blocked', complianceScan)
        : allChecksPassed
          ? requestedUnlimited
              ? 'Final verification passed. Unlimited ads/day request sent to admin queue.'
              : wasAlreadyApproved
                ? 'Final verification passed. Website remains approved at 1,000,000 ads/day.'
                : 'Final verification passed. Approval request sent to admin queue.'
          : !sitemapPolicy.verified
            ? `Final verification failed: ${sitemapPolicy.note}`
            : 'Final verification failed: Universal install script not detected';

    const updated = await prisma.publisher.update({
        where: { id: publisher.id, user_id: userId, updated_at: publisher.updated_at, status: publisher.status, is_archived: false },
        data: {
            status: nextStatus,
            verified_at: nextVerifiedAt,
            requested_daily_ads: normalizedRequestedDailyAds,
            sitemap_policy_verified: sitemapPolicy.verified,
            sitemap_policy_note: sitemapPolicy.note,
            integration_snippet_verified: snippetCheck.detected,
            integration_snippet_checked_at: now,
            final_verification_checked_at: now,
            auto_verification_note: finalNote,
            auto_verification_checked_at: now,
        },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    }).catch(rethrowPublisherConflict);

    if (publisher.status !== nextStatus) {
        invalidateAdUnitResolutionCache();
    }

    if (nextStatus === PublisherStatus.BANNED) {
        await writeComplianceAuditEvent({
            action: 'publisher.auto_banned_after_final_verification',
            publisherId: publisher.id,
            trigger: requestedUnlimited ? 'final_verify_unlimited_request' : 'final_verify',
            previousStatus: publisher.status,
            nextStatus,
            complianceScan,
            sitemapPolicy,
            integrationDetected: snippetCheck.detected,
        });
    }

    return {
        website: toWebsiteRecord(updated),
        verified: allChecksPassed,
        approved: nextStatus === PublisherStatus.APPROVED && Boolean(nextVerifiedAt),
        submitted_for_admin_approval: submittedForAdminApproval,
        note: finalNote,
        homepage_checked: publisher.website_url,
        scanned_pages: snippetCheck.scanned_pages,
        integration_snippet_detected: snippetCheck.detected,
        sitemap_policy: sitemapPolicy,
        compliance_scan: complianceScan,
        requested_daily_ads: normalizedRequestedDailyAds,
    };
}

export async function rescanPublisherCompliance(
    publisherId: string,
    options?: { trigger?: string }
) {
    const publisher = await prisma.publisher.findUnique({
        where: { id: publisherId },
        select: {
            id: true,
            domain: true,
            website_url: true,
            sitemap_url: true,
            integration_code: true,
            domain_verified: true,
            requested_daily_ads: true,
            status: true,
            verified_at: true,
            is_archived: true,
            updated_at: true,
            auto_verification_note: true,
        },
    });

    if (!publisher || publisher.is_archived) {
        throw new Error('Website not found');
    }

    if (!publisher.integration_code) {
        throw new Error('Integration code not found for this website');
    }

    const { sitemapPolicy, snippetCheck, complianceScan, allChecksPassed } =
        await evaluateWebsiteCompliance({
            websiteUrl: publisher.website_url,
            sitemapUrl: publisher.sitemap_url,
            integrationCode: publisher.integration_code,
        });

    const previousStatus = publisher.status;
    const nextStatus = resolveComplianceStatus({
        previous: previousStatus, domainVerified: publisher.domain_verified,
        checksPassed: allChecksPassed, contentClean: complianceScan.clean,
        previouslyVerified: Boolean(publisher.verified_at),
    });
    const verifiedAt =
        nextStatus === PublisherStatus.APPROVED ? publisher.verified_at || new Date() : null;
    const note = nextStatus === PublisherStatus.REJECTED
        ? publisher.auto_verification_note || 'Website remains rejected pending explicit administrator review.'
        : previousStatus === PublisherStatus.BANNED
        ? publisher.auto_verification_note || 'Website remains banned pending explicit administrator review.'
        : !publisher.domain_verified
        ? 'Compliance re-scan failed: domain verification is missing.'
        : !complianceScan.clean
          ? buildComplianceBanNote('Compliance re-scan blocked', complianceScan)
          : !sitemapPolicy.verified
            ? `Compliance re-scan failed: ${sitemapPolicy.note}`
            : !snippetCheck.detected
              ? 'Compliance re-scan failed: Universal install script not detected.'
              : nextStatus === PublisherStatus.APPROVED
                ? 'Compliance re-scan passed. Website remains approved.'
                : 'Compliance re-scan passed. Website is clean and pending admin review.';

    const applied = await prisma.publisher.updateMany({
        where: { id: publisher.id, status: previousStatus, updated_at: publisher.updated_at, is_archived: false },
        data: {
            status: nextStatus,
            verified_at: verifiedAt,
            sitemap_policy_verified: sitemapPolicy.verified,
            sitemap_policy_note: sitemapPolicy.note,
            integration_snippet_verified: snippetCheck.detected,
            integration_snippet_checked_at: new Date(),
            auto_verification_checked_at: new Date(),
            auto_verification_note: note,
        },
    });
    if (applied.count !== 1) {
        throw new Error('Website changed during compliance scan. Retry with the latest state.');
    }
    const updated = { id: publisher.id, domain: publisher.domain, status: nextStatus,
        verified_at: verifiedAt, auto_verification_note: note };

    if (previousStatus !== nextStatus) {
        invalidateAdUnitResolutionCache();
    }

    if (nextStatus === PublisherStatus.BANNED && previousStatus !== PublisherStatus.BANNED) {
        await writeComplianceAuditEvent({
            action: 'publisher.auto_banned_after_compliance_rescan',
            publisherId: publisher.id,
            trigger: options?.trigger || 'manual',
            previousStatus,
            nextStatus,
            complianceScan,
            sitemapPolicy,
            integrationDetected: snippetCheck.detected,
        });
    }

    return {
        publisher_id: updated.id,
        domain: updated.domain,
        previous_status: previousStatus,
        status: updated.status,
        approved: updated.status === PublisherStatus.APPROVED && Boolean(updated.verified_at),
        trigger: options?.trigger || 'manual',
        note: updated.auto_verification_note || note,
        scanned_pages: Array.from(
            new Set([
                publisher.website_url,
                ...snippetCheck.scanned_pages,
                ...complianceScan.scanned_pages,
                ...sitemapPolicy.checked_urls,
            ])
        ),
        compliance_scan: complianceScan,
        sitemap_policy: sitemapPolicy,
        integration_snippet_detected: snippetCheck.detected,
    };
}

let lastComplianceScanId: string | null = null;

export async function rescanApprovedPublishersDue(limit: number = 10) {
    const maxLimit = Math.min(Math.max(limit, 1), 50);
    const dueBefore = new Date(Date.now() - WEBSITE_COMPLIANCE_RECHECK_HOURS * 60 * 60 * 1000);
    const due = {
            is_archived: false,
            status: PublisherStatus.APPROVED,
            verified_at: { not: null },
            OR: [
                { auto_verification_checked_at: null },
                { auto_verification_checked_at: { lt: dueBefore } },
            ],
    };
    const fetchBatch = (after: string | null) => prisma.publisher.findMany({
        where: { ...due, ...(after ? { id: { gt: after } } : {}) },
        orderBy: { id: 'asc' },
        take: maxLimit,
        select: {
            id: true,
        },
    });
    // A failing site must not permanently occupy the first batch of every sweep.
    let publishers = await fetchBatch(lastComplianceScanId);
    if (!publishers.length && lastComplianceScanId) publishers = await fetchBatch(null);
    lastComplianceScanId = publishers[publishers.length - 1]?.id || null;

    const results = [];
    for (const publisher of publishers) {
        try {
            const scan = await withPublisherComplianceLease(publisher.id, () =>
                rescanPublisherCompliance(publisher.id, { trigger: 'scheduled_monitor' })
            );
            if (scan.skipped) {
                results.push({ publisher_id: publisher.id, skipped: true });
                continue;
            }
            results.push({
                publisher_id: scan.result.publisher_id,
                domain: scan.result.domain,
                status: scan.result.status,
                coordinated: scan.coordinated,
            });
        } catch (error) {
            results.push({
                publisher_id: publisher.id,
                error: error instanceof Error ? error.message : 'Compliance re-scan failed',
            });
        }
    }

    return {
        scanned: publishers.length,
        interval_hours: WEBSITE_COMPLIANCE_RECHECK_HOURS,
        results,
    };
}

export async function deletePublisherWebsite(userId: string, publisherId: string) {
    const publisher = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
        select: {
            id: true,
            domain: true,
            website_url: true,
            status: true,
            domain_verified: true,
            integration_code: true,
            requested_daily_ads: true,
            verified_at: true,
            created_at: true,
            updated_at: true,
            is_archived: true,
            _count: {
                select: {
                    ad_units: true,
                },
            },
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (publisher.is_archived) {
        return {
            archived: true,
            already_archived: true,
            id: publisher.id,
        };
    }

    const retentionUntil = buildArchiveRetentionDate(
        publisher.verified_at || publisher.updated_at || publisher.created_at
    );
    await prisma.publisher.update({
        where: { id: publisher.id },
        data: {
            is_archived: true,
            archived_at: new Date(),
            archive_reason: 'user_requested_archive',
            retention_until: retentionUntil,
            archived_snapshot: {
                domain: publisher.domain,
                website_url: publisher.website_url,
                status: publisher.status,
                domain_verified: publisher.domain_verified,
                integration_code: publisher.integration_code,
                requested_daily_ads: publisher.requested_daily_ads,
                ad_unit_count: publisher._count.ad_units,
            },
        },
    });
    invalidateAdUnitResolutionCache();

    return {
        archived: true,
        id: publisher.id,
        retention_until: retentionUntil.toISOString(),
    };
}

export async function restorePublisherWebsite(userId: string, publisherId: string) {
    const publisher = await prisma.publisher.findFirst({
        where: { id: publisherId, user_id: userId },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }

    if (!publisher.is_archived) {
        return {
            restored: true,
            already_active: true,
            website: toWebsiteRecord(publisher),
        };
    }

    const updated = await prisma.publisher.update({
        where: { id: publisher.id },
        data: {
            is_archived: false,
            archived_at: null,
            archive_reason: null,
            retention_until: null,
            archived_snapshot: Prisma.DbNull,
        },
        select: {
            id: true,
            website_url: true,
            domain: true,
            sitemap_url: true,
            integration_code: true,
            requested_daily_ads: true,
            terms_accepted: true,
            terms_version: true,
            terms_accepted_at: true,
            data_policy_accepted_at: true,
            domain_verified: true,
            domain_auto_verified: true,
            domain_last_verified_at: true,
            verification_token: true,
            verification_method: true,
            verification_requested_at: true,
            sitemap_policy_verified: true,
            sitemap_policy_note: true,
            integration_snippet_verified: true,
            integration_snippet_checked_at: true,
            final_verification_checked_at: true,
            auto_verification_checked_at: true,
            auto_verification_note: true,
            verified_at: true,
            is_archived: true,
            archived_at: true,
            archive_reason: true,
            retention_until: true,
            status: true,
            created_at: true,
            updated_at: true,
        },
    });
    invalidateAdUnitResolutionCache();

    return {
        restored: true,
        website: toWebsiteRecord(updated),
    };
}

export async function getPublisherProfile(userId: string) {
    const websites = await prisma.publisher.findMany({
        where: { user_id: userId },
        include: {
            ad_units: true,
            user: {
                select: {
                    email: true,
                    name: true,
                },
            },
        },
        orderBy: [{ is_archived: 'asc' }, { verified_at: 'desc' }, { created_at: 'desc' }],
    });

    if (!websites.length) {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                created_at: true,
                updated_at: true,
            },
        });

        if (!user) {
            throw new Error('User not found');
        }

        return {
            id: `onboarding-${user.id}`,
            user_id: user.id,
            website_url: null,
            domain: null,
            sitemap_url: null,
            integration_code: null,
            terms_accepted: true,
            terms_version: CURRENT_TERMS_VERSION,
            terms_accepted_at: user.created_at,
            data_policy_accepted_at: user.created_at,
            domain_verified: false,
            domain_auto_verified: false,
            domain_last_verified_at: null,
            verification_token: null,
            verification_method: null,
            verification_requested_at: null,
            sitemap_policy_verified: false,
            sitemap_policy_note: null,
            integration_snippet_verified: false,
            integration_snippet_checked_at: null,
            final_verification_checked_at: null,
            auto_verification_checked_at: null,
            auto_verification_note: 'Complete domain + sitemap onboarding to activate ad serving.',
            verified_at: null,
            is_archived: false,
            archived_at: null,
            archive_reason: null,
            retention_until: null,
            status: PublisherStatus.PENDING,
            created_at: user.created_at,
            updated_at: user.updated_at,
            onboarding_required: true,
            ad_units: [],
            website_count: 0,
            approved_website_count: 0,
            websites: [],
            no_active_websites: true,
            user: {
                email: user.email,
                name: user.name,
            },
        };
    }
    const activeWebsites = websites.filter((website) => !website.is_archived);
    if (!activeWebsites.length) {
        const user = websites[0]?.user;
        return {
            id: `onboarding-${userId}`,
            user_id: userId,
            website_url: null,
            domain: null,
            sitemap_url: null,
            integration_code: null,
            terms_accepted: true,
            terms_version: CURRENT_TERMS_VERSION,
            terms_accepted_at: null,
            data_policy_accepted_at: null,
            domain_verified: false,
            domain_auto_verified: false,
            domain_last_verified_at: null,
            verification_token: null,
            verification_method: null,
            verification_requested_at: null,
            sitemap_policy_verified: false,
            sitemap_policy_note: null,
            integration_snippet_verified: false,
            integration_snippet_checked_at: null,
            final_verification_checked_at: null,
            auto_verification_checked_at: null,
            auto_verification_note: 'No active domain. Add a website to continue.',
            verified_at: null,
            is_archived: false,
            archived_at: null,
            archive_reason: null,
            retention_until: null,
            status: PublisherStatus.PENDING,
            created_at: new Date(),
            updated_at: new Date(),
            onboarding_required: true,
            ad_units: [],
            user: {
                email: user?.email || null,
                name: user?.name || null,
            },
            website_count: websites.length,
            approved_website_count: 0,
            websites: websites.map((website) => toWebsiteRecord(website)),
            no_active_websites: true,
        };
    }
    const primary = pickPrimaryPublisherForUser(activeWebsites);
    if (!primary) {
        throw new Error('Publisher profile not found');
    }
    const allAdUnits = websites.flatMap((website) => website.ad_units);
    const approvedCount = websites.filter(
        (website) => website.status === PublisherStatus.APPROVED && Boolean(website.verified_at)
    ).length;
    return {
        ...primary,
        ad_units: allAdUnits,
        website_count: websites.length,
        approved_website_count: approvedCount,
        websites: websites.map((website) => toWebsiteRecord(website)),
    };
}

export async function createAdUnit(
    userId: string,
    data: {
        website_id?: string;
        name: string;
        size: string;
        platform: InventoryPlatform;
        category: AdCategory;
        placement?: string;
        ads_per_page: number;
        creative_preference: AdUnitCreativePreference;
        display_preferences?: Record<string, unknown>;
        delivery_mode: AdUnitDeliveryMode;
        refresh_interval_seconds: number;
        active_from?: Date;
        active_until?: Date;
    },
    requestOrigin?: string
) {
    const targetWebsiteId = String(data.website_id || '').trim() || null;
    const websites = await prisma.publisher.findMany({
        where: { user_id: userId },
        select: {
            id: true,
            domain: true,
            website_url: true,
            status: true,
            domain_verified: true,
            sitemap_policy_verified: true,
            integration_snippet_verified: true,
            verified_at: true,
            integration_code: true,
            is_archived: true,
        },
        orderBy: [{ is_archived: 'asc' }, { verified_at: 'desc' }, { created_at: 'desc' }],
    });

    if (!websites.length) {
        throw new Error('Website onboarding not completed. Register and verify your domain first.');
    }

    const isWebsiteReadyForRuleConfiguration = (website: {
        status: PublisherStatus;
        verified_at: Date | null;
        domain_verified: boolean;
        sitemap_policy_verified: boolean;
        integration_snippet_verified: boolean;
        integration_code: string | null;
        domain: string;
        website_url: string;
        is_archived: boolean;
    }) =>
        !website.is_archived &&
        website.status !== PublisherStatus.BANNED &&
        website.domain_verified &&
        Boolean(website.integration_code);

    const selectedWebsite = targetWebsiteId
        ? (() => {
              const selectedWebsite = websites.find((website) => website.id === targetWebsiteId);
              if (!selectedWebsite) {
                  throw new Error('Selected website not found');
              }
              if (selectedWebsite.is_archived) {
                  throw new Error(
                      'Selected website is archived. Restore it first before editing live ad types.'
                  );
              }
              if (selectedWebsite.status === PublisherStatus.BANNED) {
                  throw new Error('Publisher is banned and cannot create ad units');
              }
              if (!isWebsiteReadyForRuleConfiguration(selectedWebsite)) {
                  const missingSteps = [
                      !selectedWebsite.domain_verified ? 'Domain verification' : null,
                      !selectedWebsite.integration_code ? 'Install code generation' : null,
                  ].filter(Boolean);
                  const missingText =
                      missingSteps.length > 0 ? missingSteps.join(', ') : 'Approval checks';
                  throw new Error(
                      `Selected website is not ready for ad-type setup yet. Missing: ${missingText}.`
                  );
              }
              return selectedWebsite;
          })()
        : websites.find(isWebsiteReadyForRuleConfiguration) || null;
    if (!selectedWebsite) {
        const anyBanned = websites.some((website) => website.status === PublisherStatus.BANNED);
        if (anyBanned) {
            throw new Error('Publisher is banned and cannot create ad units');
        }
        if (websites.every((website) => website.is_archived)) {
            throw new Error(
                'All available websites are archived or incomplete. Restore a website first from Websites page.'
            );
        }
        const primary = pickPrimaryPublisherForUser(websites);
        if (!primary) {
            throw new Error('Website onboarding not completed. Register and verify your domain first.');
        }
        const missingSteps = [
            !primary.domain_verified ? 'Domain verification' : null,
            !primary.integration_code ? 'Install code generation' : null,
        ].filter(Boolean);
        const missingText = missingSteps.length > 0 ? missingSteps.join(', ') : 'Approval checks';
        throw new Error(
            `Publisher website is not ready for ad-type setup yet. Missing: ${missingText}. Complete these from Websites page.`
        );
    }

    if (!selectedWebsite.domain_verified || !selectedWebsite.integration_code) {
        throw new Error(
            'Verify your real domain first. Integration code is generated only after verification.'
        );
    }

    if (!isCategoryAllowedForPlatform(data.category, data.platform)) {
        throw new Error(`Category ${data.category} is not allowed for ${data.platform}`);
    }

    if (data.delivery_mode === AdUnitDeliveryMode.SCHEDULED && !data.active_from) {
        throw new Error('active_from is required for scheduled ad units');
    }

    if (data.active_from && data.active_until && data.active_until <= data.active_from) {
        throw new Error('active_until must be greater than active_from');
    }

    if (data.refresh_interval_seconds < 0 || data.refresh_interval_seconds > 86400) {
        throw new Error('refresh_interval_seconds must be between 0 and 86400');
    }

    if (!Number.isFinite(data.ads_per_page) || data.ads_per_page < 1 || data.ads_per_page > 10) {
        throw new Error('ads_per_page must be between 1 and 10');
    }

    const normalizedAdsPerPage = Math.max(1, Math.min(10, Math.floor(data.ads_per_page)));
    const normalizedPlacement = String(data.placement || '').trim() || null;
    const cleanedDisplayPreferences =
        data.display_preferences &&
        typeof data.display_preferences === 'object' &&
        !Array.isArray(data.display_preferences)
            ? Object.fromEntries(
                  Object.entries(data.display_preferences).filter(
                      ([, value]) => value !== undefined
                  )
              )
            : undefined;
    const normalizedDisplayPreferences =
        cleanedDisplayPreferences && Object.keys(cleanedDisplayPreferences).length > 0
            ? (cleanedDisplayPreferences as Prisma.InputJsonValue)
            : undefined;

    const requiresAdminReapproval =
        normalizedAdsPerPage > ADMIN_REAPPROVAL_ADS_PER_PAGE_THRESHOLD &&
        (selectedWebsite.status === PublisherStatus.APPROVED || Boolean(selectedWebsite.verified_at));

    const matchingManagedRules = targetWebsiteId
        ? await prisma.adUnit.findMany({
              where: {
                  publisher_id: selectedWebsite.id,
                  platform: data.platform,
                  placement: normalizedPlacement,
                  is_archived: false,
              },
              select: {
                  id: true,
              },
              orderBy: [{ created_at: 'desc' }],
          })
        : [];

    const primaryManagedRule = matchingManagedRules[0] || null;

    const adUnit = primaryManagedRule
        ? await prisma.$transaction(async (tx) => {
              const updated = await tx.adUnit.update({
                  where: { id: primaryManagedRule.id },
                  data: {
                      name: data.name,
                      size: data.size,
                      platform: data.platform,
                      category: data.category,
                      placement: normalizedPlacement,
                      display_preferences:
                          normalizedDisplayPreferences === undefined
                              ? undefined
                              : normalizedDisplayPreferences,
                      ads_per_page: normalizedAdsPerPage,
                      creative_preference: data.creative_preference,
                      delivery_mode: data.delivery_mode,
                      refresh_interval_seconds: data.refresh_interval_seconds,
                      active_from: data.active_from || null,
                      active_until: data.active_until || null,
                      is_active: true,
                  },
              });

              const duplicateIds = matchingManagedRules
                  .slice(1)
                  .map((rule) => rule.id)
                  .filter(Boolean);
              if (duplicateIds.length > 0) {
                  await tx.adUnit.updateMany({
                      where: { id: { in: duplicateIds } },
                      data: { is_active: false },
                  });
              }

              return updated;
          })
        : await prisma.adUnit.create({
              data: {
                  publisher_id: selectedWebsite.id,
                  name: data.name,
                  size: data.size,
                  platform: data.platform,
                  category: data.category,
                  placement: normalizedPlacement,
                  display_preferences: normalizedDisplayPreferences,
                  ads_per_page: normalizedAdsPerPage,
                  creative_preference: data.creative_preference,
                  delivery_mode: data.delivery_mode,
                  refresh_interval_seconds: data.refresh_interval_seconds,
                  active_from: data.active_from || null,
                  active_until: data.active_until || null,
                  code_snippet: '',
              },
          });

    const snippet = generateAdSnippet(
        adUnit.id,
        resolveSnippetBaseUrl(requestOrigin),
        adUnit.platform,
        selectedWebsite.integration_code || undefined,
        adUnit.ads_per_page,
        adUnit.refresh_interval_seconds,
        adUnit.size,
        adUnit.placement
    );
    const updated = await prisma.adUnit.update({
        where: { id: adUnit.id },
        data: { code_snippet: snippet },
    });

    invalidateAdUnitResolutionCache();

    if (requiresAdminReapproval) {
        await prisma.publisher.update({
            where: { id: selectedWebsite.id },
            data: {
                status: PublisherStatus.PENDING,
                verified_at: null,
                auto_verification_note: `High-density ad type configuration detected (${normalizedAdsPerPage} ads/page). Admin re-approval is required before live serving resumes.`,
                auto_verification_checked_at: new Date(),
            },
        });
    }

    return {
        ...updated,
        review_required: requiresAdminReapproval,
        review_reason: requiresAdminReapproval
            ? `More than ${ADMIN_REAPPROVAL_ADS_PER_PAGE_THRESHOLD} ads per page requires admin re-approval.`
            : null,
    };
}

export async function getPublisherAdUnits(userId: string, requestOrigin?: string) {
    const apiBase = resolveSnippetBaseUrl(requestOrigin);
    const adUnits = await prisma.adUnit.findMany({
        where: {
            publisher: {
                user_id: userId,
            },
        },
        orderBy: [{ is_archived: 'asc' }, { created_at: 'desc' }],
        include: {
            _count: {
                select: { impressions: true },
            },
            publisher: {
                select: {
                    integration_code: true,
                },
            },
        },
    });

    return adUnits.map(({ publisher, ...unit }) => ({
        ...unit,
        code_snippet: generateAdSnippet(
            unit.id,
            apiBase,
            unit.platform,
            publisher?.integration_code || undefined,
            unit.ads_per_page,
            unit.refresh_interval_seconds,
            unit.size,
            unit.placement
        ),
    }));
}

export async function deletePublisherAdUnit(userId: string, adUnitId: string) {
    const adUnit = await prisma.adUnit.findFirst({
        where: {
            id: adUnitId,
            publisher: {
                user_id: userId,
            },
        },
        select: {
            id: true,
            name: true,
            publisher_id: true,
            is_archived: true,
            is_active: true,
            active_until: true,
            created_at: true,
            refresh_interval_seconds: true,
            ads_per_page: true,
        },
    });

    if (!adUnit) {
        throw new Error('Ad type selection not found');
    }

    if (adUnit.is_archived) {
        return {
            archived: true,
            already_archived: true,
            id: adUnit.id,
            name: adUnit.name,
            website_id: adUnit.publisher_id,
        };
    }

    const retentionUntil = buildArchiveRetentionDate(adUnit.active_until || adUnit.created_at);
    await prisma.adUnit.update({
        where: { id: adUnit.id },
        data: {
            is_archived: true,
            archived_at: new Date(),
            archive_reason: 'user_requested_archive',
            retention_until: retentionUntil,
            archived_snapshot: {
                was_active: adUnit.is_active,
                active_until: adUnit.active_until,
                refresh_interval_seconds: adUnit.refresh_interval_seconds,
                ads_per_page: adUnit.ads_per_page,
            },
            is_active: false,
        },
    });

    invalidateAdUnitResolutionCache();

    return {
        archived: true,
        id: adUnit.id,
        name: adUnit.name,
        website_id: adUnit.publisher_id,
        retention_until: retentionUntil.toISOString(),
    };
}

export async function restorePublisherAdUnit(userId: string, adUnitId: string) {
    const adUnit = await prisma.adUnit.findFirst({
        where: {
            id: adUnitId,
            publisher: {
                user_id: userId,
            },
        },
        select: {
            id: true,
            name: true,
            publisher_id: true,
            is_archived: true,
            archived_snapshot: true,
        },
    });

    if (!adUnit) {
        throw new Error('Ad type selection not found');
    }

    if (!adUnit.is_archived) {
        return {
            restored: true,
            already_active: true,
            id: adUnit.id,
            name: adUnit.name,
            website_id: adUnit.publisher_id,
        };
    }

    const archivedSnapshot =
        adUnit.archived_snapshot && typeof adUnit.archived_snapshot === 'object'
            ? (adUnit.archived_snapshot as Record<string, unknown>)
            : {};
    const wasActive =
        typeof archivedSnapshot.was_active === 'boolean' ? archivedSnapshot.was_active : true;

    await prisma.adUnit.update({
        where: { id: adUnit.id },
        data: {
            is_archived: false,
            archived_at: null,
            archive_reason: null,
            retention_until: null,
            archived_snapshot: Prisma.DbNull,
            is_active: wasActive,
        },
    });

    invalidateAdUnitResolutionCache();

    return {
        restored: true,
        id: adUnit.id,
        name: adUnit.name,
        website_id: adUnit.publisher_id,
    };
}

export async function getPublisherEarnings(userId: string) {
    const adUnitCount = await prisma.adUnit.count({
        where: {
            publisher: {
                user_id: userId,
            },
        },
    });

    if (adUnitCount === 0) {
        return {
            total_impressions: 0,
            total_earnings: 0,
            gross_revenue: 0,
            platform_fee: 0,
            ecpm: 0,
            gross_ecpm: 0,
            platform_fee_rate: PLATFORM_FEE_RATE,
            publisher_share_rate: PUBLISHER_REVENUE_RATE,
            ad_units: 0,
        };
    }

    const impressionAggregates = await prisma.$queryRaw<
        Array<{
            impressions: bigint | number;
            gross_revenue: number | null;
            publisher_revenue: number | null;
            platform_fee: number | null;
        }>
    >`
        SELECT
            COUNT(*) AS impressions,
            COALESCE(SUM(i.billed_amount), 0) AS gross_revenue,
            COALESCE(SUM(i.publisher_earnings), 0) AS publisher_revenue,
            COALESCE(SUM(i.platform_fee), 0) AS platform_fee
        FROM impressions i
        INNER JOIN campaigns c ON c.id = i.campaign_id
        INNER JOIN ad_units au ON au.id = i.ad_unit_id
        INNER JOIN publishers p ON p.id = au.publisher_id
        WHERE p.user_id = ${userId}
    `;

    const clickAggregates = await prisma.$queryRaw<
        Array<{
            gross_revenue: number | null;
            publisher_revenue: number | null;
            platform_fee: number | null;
        }>
    >`
        SELECT
            COALESCE(SUM(c.billed_amount), 0) AS gross_revenue,
            COALESCE(SUM(c.publisher_earnings), 0) AS publisher_revenue,
            COALESCE(SUM(c.platform_fee), 0) AS platform_fee
        FROM clicks c
        INNER JOIN ad_units au ON au.id = c.ad_unit_id
        INNER JOIN publishers p ON p.id = au.publisher_id
        WHERE p.user_id = ${userId}
    `;

    const impressionAggregate = impressionAggregates[0] || {
        impressions: 0,
        gross_revenue: 0,
        publisher_revenue: 0,
        platform_fee: 0,
    };
    const clickAggregate = clickAggregates[0] || {
        gross_revenue: 0,
        publisher_revenue: 0,
        platform_fee: 0,
    };
    const totalImpressions = toSafeNumber(impressionAggregate.impressions);
    const grossRevenue = roundMoney(
        toSafeNumber(impressionAggregate.gross_revenue) + toSafeNumber(clickAggregate.gross_revenue)
    );
    const publisherRevenue = roundMoney(
        toSafeNumber(impressionAggregate.publisher_revenue) +
            toSafeNumber(clickAggregate.publisher_revenue)
    );
    const platformFee = roundMoney(
        toSafeNumber(impressionAggregate.platform_fee) + toSafeNumber(clickAggregate.platform_fee)
    );

    return {
        total_impressions: totalImpressions,
        total_earnings: publisherRevenue,
        gross_revenue: grossRevenue,
        platform_fee: platformFee,
        ecpm: calculateECPM(publisherRevenue, totalImpressions),
        gross_ecpm: calculateECPM(grossRevenue, totalImpressions),
        platform_fee_rate: PLATFORM_FEE_RATE,
        publisher_share_rate: PUBLISHER_REVENUE_RATE,
        ad_units: adUnitCount,
    };
}

export async function getPublisherReport(userId: string, days: number = 30) {
    const safeDays = Math.min(Math.max(days, 1), 365);
    const adUnitCount = await prisma.adUnit.count({
        where: {
            publisher: {
                user_id: userId,
            },
        },
    });
    if (adUnitCount === 0) {
        return {
            period_days: safeDays,
            summary: {
                impressions: 0,
                clicks: 0,
                ctr: 0,
                ecpm: 0,
                gross_ecpm: 0,
                revenue: 0,
                gross_revenue: 0,
                platform_fee: 0,
                platform_fee_rate: PLATFORM_FEE_RATE,
                publisher_share_rate: PUBLISHER_REVENUE_RATE,
            },
            daily: [],
        };
    }

    const startDate = new Date();
    startDate.setUTCHours(0, 0, 0, 0);
    startDate.setUTCDate(startDate.getUTCDate() - (safeDays - 1));

    const [dailySpendRows, dailyClickRows, dailyClickSpendRows] = await Promise.all([
        prisma.$queryRaw<
            Array<{
                day: Date;
                impressions: bigint | number;
                gross_revenue: number | null;
                publisher_revenue: number | null;
                platform_fee: number | null;
            }>
        >`
            SELECT
                DATE(i.created_at) AS day,
                COUNT(*) AS impressions,
                COALESCE(SUM(i.billed_amount), 0) AS gross_revenue,
                COALESCE(SUM(i.publisher_earnings), 0) AS publisher_revenue,
                COALESCE(SUM(i.platform_fee), 0) AS platform_fee
            FROM impressions i
            INNER JOIN campaigns c ON c.id = i.campaign_id
            INNER JOIN ad_units au ON au.id = i.ad_unit_id
            INNER JOIN publishers p ON p.id = au.publisher_id
            WHERE p.user_id = ${userId}
              AND i.created_at >= ${startDate}
            GROUP BY day
        `,
        prisma.$queryRaw<Array<{ day: Date; clicks: bigint | number }>>`
            SELECT
                DATE(c.created_at) AS day,
                COUNT(*) AS clicks
            FROM clicks c
            INNER JOIN ad_units au ON au.id = c.ad_unit_id
            INNER JOIN publishers p ON p.id = au.publisher_id
            WHERE p.user_id = ${userId}
              AND c.created_at >= ${startDate}
            GROUP BY day
        `,
        prisma.$queryRaw<
            Array<{
                day: Date;
                gross_revenue: number | null;
                publisher_revenue: number | null;
                platform_fee: number | null;
            }>
        >`
            SELECT
                DATE(c.created_at) AS day,
                COALESCE(SUM(c.billed_amount), 0) AS gross_revenue,
                COALESCE(SUM(c.publisher_earnings), 0) AS publisher_revenue,
                COALESCE(SUM(c.platform_fee), 0) AS platform_fee
            FROM clicks c
            INNER JOIN ad_units au ON au.id = c.ad_unit_id
            INNER JOIN publishers p ON p.id = au.publisher_id
            WHERE p.user_id = ${userId}
              AND c.created_at >= ${startDate}
            GROUP BY day
        `,
    ]);

    const dailyMap = new Map<
        string,
        { impressions: number; clicks: number; gross_revenue: number; publisher_revenue: number; platform_fee: number }
    >();
    for (let i = 0; i < safeDays; i++) {
        const day = new Date(startDate);
        day.setUTCDate(startDate.getUTCDate() + i);
        dailyMap.set(toUTCDateKey(day), {
            impressions: 0,
            clicks: 0,
            gross_revenue: 0,
            publisher_revenue: 0,
            platform_fee: 0,
        });
    }

    for (const row of dailySpendRows) {
        const key = toUTCDateKey(new Date(row.day));
        const entry = dailyMap.get(key);
        if (entry) {
            entry.impressions += toSafeNumber(row.impressions);
            entry.gross_revenue += toSafeNumber(row.gross_revenue);
            entry.publisher_revenue += toSafeNumber(row.publisher_revenue);
            entry.platform_fee += toSafeNumber(row.platform_fee);
        }
    }

    for (const row of dailyClickSpendRows) {
        const key = toUTCDateKey(new Date(row.day));
        const entry = dailyMap.get(key);
        if (entry) {
            entry.gross_revenue += toSafeNumber(row.gross_revenue);
            entry.publisher_revenue += toSafeNumber(row.publisher_revenue);
            entry.platform_fee += toSafeNumber(row.platform_fee);
        }
    }

    for (const row of dailyClickRows) {
        const key = toUTCDateKey(new Date(row.day));
        const entry = dailyMap.get(key);
        if (entry) {
            entry.clicks += toSafeNumber(row.clicks);
        }
    }

    const daily = Array.from(dailyMap.entries())
        .map(([date, stats]) => {
            const grossRevenue = roundMoney(stats.gross_revenue);
            const publisherRevenue = roundMoney(stats.publisher_revenue);
            const platformFee = roundMoney(stats.platform_fee);
            return {
                date,
                impressions: stats.impressions,
                clicks: stats.clicks,
                ctr: calculateCTR(stats.clicks, stats.impressions),
                ecpm: calculateECPM(publisherRevenue, stats.impressions),
                gross_ecpm: calculateECPM(grossRevenue, stats.impressions),
                revenue: publisherRevenue,
                gross_revenue: grossRevenue,
                platform_fee: platformFee,
            };
        })
        .sort((a, b) => a.date.localeCompare(b.date));

    const impressions = daily.reduce((sum, row) => sum + row.impressions, 0);
    const clicks = daily.reduce((sum, row) => sum + row.clicks, 0);
    const revenue = roundMoney(daily.reduce((sum, row) => sum + row.revenue, 0));
    const grossRevenue = roundMoney(daily.reduce((sum, row) => sum + row.gross_revenue, 0));
    const platformFee = roundMoney(daily.reduce((sum, row) => sum + row.platform_fee, 0));

    return {
        period_days: safeDays,
        summary: {
            impressions,
            clicks,
            ctr: calculateCTR(clicks, impressions),
            ecpm: calculateECPM(revenue, impressions),
            gross_ecpm: calculateECPM(grossRevenue, impressions),
            revenue,
            gross_revenue: grossRevenue,
            platform_fee: platformFee,
            platform_fee_rate: PLATFORM_FEE_RATE,
            publisher_share_rate: PUBLISHER_REVENUE_RATE,
        },
        daily,
    };
}
