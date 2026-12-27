import crypto from 'crypto';
import { getCache, setCache } from '../lib/redis';

export interface TranslationLanguage {
    code: string;
    label: string;
    rtl: boolean;
}

export interface TranslateBatchInput {
    language: string;
    sourceLanguage?: string;
    texts: string[];
}

export interface TranslateBatchResult {
    targetLanguage: string;
    sourceLanguage: string;
    rtl: boolean;
    provider: string;
    degraded: boolean;
    translations: Record<string, string>;
}

type TranslateSingleResult = {
    translated: string;
    provider: string;
    degraded: boolean;
};

const SUPPORTED_TRANSLATION_LANGUAGES: TranslationLanguage[] = [
    { code: 'en', label: 'English', rtl: false },
    { code: 'hi', label: 'Hindi', rtl: false },
    { code: 'bn', label: 'Bengali', rtl: false },
    { code: 'te', label: 'Telugu', rtl: false },
    { code: 'mr', label: 'Marathi', rtl: false },
    { code: 'ta', label: 'Tamil', rtl: false },
    { code: 'ur', label: 'Urdu', rtl: true },
    { code: 'gu', label: 'Gujarati', rtl: false },
    { code: 'kn', label: 'Kannada', rtl: false },
    { code: 'ml', label: 'Malayalam', rtl: false },
    { code: 'pa', label: 'Punjabi', rtl: false },
    { code: 'es', label: 'Spanish', rtl: false },
    { code: 'fr', label: 'French', rtl: false },
    { code: 'de', label: 'German', rtl: false },
    { code: 'pt', label: 'Portuguese', rtl: false },
    { code: 'ru', label: 'Russian', rtl: false },
    { code: 'ar', label: 'Arabic', rtl: true },
    { code: 'zh', label: 'Chinese', rtl: false },
    { code: 'ja', label: 'Japanese', rtl: false },
    { code: 'id', label: 'Indonesian', rtl: false },
    { code: 'it', label: 'Italian', rtl: false },
    { code: 'ko', label: 'Korean', rtl: false },
    { code: 'tr', label: 'Turkish', rtl: false },
    { code: 'nl', label: 'Dutch', rtl: false },
    { code: 'pl', label: 'Polish', rtl: false },
    { code: 'vi', label: 'Vietnamese', rtl: false },
    { code: 'th', label: 'Thai', rtl: false },
    { code: 'fa', label: 'Persian', rtl: true },
    { code: 'he', label: 'Hebrew', rtl: true },
    { code: 'uk', label: 'Ukrainian', rtl: false },
    { code: 'ms', label: 'Malay', rtl: false },
    { code: 'fil', label: 'Filipino', rtl: false },
    { code: 'sv', label: 'Swedish', rtl: false },
    { code: 'no', label: 'Norwegian', rtl: false },
    { code: 'da', label: 'Danish', rtl: false },
    { code: 'fi', label: 'Finnish', rtl: false },
    { code: 'cs', label: 'Czech', rtl: false },
    { code: 'ro', label: 'Romanian', rtl: false },
    { code: 'hu', label: 'Hungarian', rtl: false },
    { code: 'el', label: 'Greek', rtl: false },
];

const SUPPORTED_LANGUAGE_CODES = new Set(
    SUPPORTED_TRANSLATION_LANGUAGES.map((language) => language.code)
);
const RTL_LANGUAGE_CODES = new Set(
    SUPPORTED_TRANSLATION_LANGUAGES.filter((language) => language.rtl).map(
        (language) => language.code
    )
);

const I18N_AUTO_FILL_ENABLED =
    String(process.env.I18N_AUTO_FILL_ENABLED || 'true').toLowerCase() === 'true';
const I18N_PROVIDER = String(process.env.I18N_PROVIDER || 'auto').trim().toLowerCase();
const I18N_PROVIDER_URL = String(process.env.I18N_PROVIDER_URL || '').trim();
const I18N_PROVIDER_API_KEY = String(process.env.I18N_PROVIDER_API_KEY || '').trim();
const I18N_SOURCE_LANGUAGE = normalizeTranslationLanguage(
    process.env.I18N_SOURCE_LANGUAGE || 'en'
) || 'en';
const I18N_CACHE_TTL_SECONDS = Math.max(
    Number.parseInt(process.env.I18N_CACHE_TTL_SECONDS || `${60 * 60 * 24 * 30}`, 10) ||
        60 * 60 * 24 * 30,
    60
);
const I18N_REQUEST_TIMEOUT_MS = Math.max(
    Number.parseInt(process.env.I18N_REQUEST_TIMEOUT_MS || '15000', 10) || 15000,
    1000
);
const I18N_PROVIDER_CONCURRENCY = Math.max(
    Number.parseInt(process.env.I18N_PROVIDER_CONCURRENCY || '3', 10) || 3,
    1
);
const GOOGLE_GTX_ENDPOINT = String(
    process.env.I18N_GOOGLE_GTX_ENDPOINT ||
        'https://translate.googleapis.com/translate_a/single'
).trim();

const inMemoryTranslationCache = new Map<string, { value: string; expiresAt: number }>();

function buildCacheKey(sourceLanguage: string, targetLanguage: string, text: string): string {
    const digest = crypto.createHash('sha1').update(text).digest('hex');
    return `i18n:translation:${sourceLanguage}:${targetLanguage}:${digest}`;
}

function normalizeLanguageToken(value: string | undefined | null): string {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw) {
        return '';
    }

    const primary = raw.split('-')[0];
    return primary;
}

export function normalizeTranslationLanguage(value: string | undefined | null): string {
    const normalized = normalizeLanguageToken(value);
    if (SUPPORTED_LANGUAGE_CODES.has(normalized)) {
        return normalized;
    }

    return 'en';
}

export function isRtlLanguage(value: string | undefined | null): boolean {
    return RTL_LANGUAGE_CODES.has(normalizeTranslationLanguage(value));
}

export function getSupportedTranslationLanguages(): TranslationLanguage[] {
    return SUPPORTED_TRANSLATION_LANGUAGES.map((language) => ({ ...language }));
}

export function getTranslationRuntimeSettings() {
    return {
        enabled: I18N_AUTO_FILL_ENABLED,
        provider: I18N_PROVIDER,
        defaultLanguage: I18N_SOURCE_LANGUAGE,
        cacheTtlSeconds: I18N_CACHE_TTL_SECONDS,
    };
}

function getCachedTranslationFromMemory(cacheKey: string): string | null {
    const cached = inMemoryTranslationCache.get(cacheKey);
    if (!cached) {
        return null;
    }

    if (cached.expiresAt <= Date.now()) {
        inMemoryTranslationCache.delete(cacheKey);
        return null;
    }

    return cached.value;
}

function setCachedTranslationInMemory(cacheKey: string, value: string) {
    inMemoryTranslationCache.set(cacheKey, {
        value,
        expiresAt: Date.now() + I18N_CACHE_TTL_SECONDS * 1000,
    });
}

async function getCachedTranslation(
    sourceLanguage: string,
    targetLanguage: string,
    text: string
): Promise<string | null> {
    const cacheKey = buildCacheKey(sourceLanguage, targetLanguage, text);
    const memoryValue = getCachedTranslationFromMemory(cacheKey);
    if (memoryValue) {
        return memoryValue;
    }

    const redisValue = await getCache<string>(cacheKey);
    if (typeof redisValue === 'string' && redisValue.length > 0) {
        setCachedTranslationInMemory(cacheKey, redisValue);
        return redisValue;
    }

    return null;
}

async function cacheTranslation(
    sourceLanguage: string,
    targetLanguage: string,
    text: string,
    value: string
): Promise<void> {
    const cacheKey = buildCacheKey(sourceLanguage, targetLanguage, text);
    setCachedTranslationInMemory(cacheKey, value);
    await setCache(cacheKey, value, I18N_CACHE_TTL_SECONDS);
}

function extractTranslatedSegments(payload: unknown): string {
    if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
        return '';
    }

    return payload[0]
        .map((segment) => {
            if (!Array.isArray(segment)) {
                return '';
            }

            return String(segment[0] || '');
        })
        .join('')
        .trim();
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), I18N_REQUEST_TIMEOUT_MS);

    try {
        return await fetch(url, {
            ...init,
            signal: controller.signal,
        });
    } finally {
        clearTimeout(timeout);
    }
}

async function translateViaGoogleGtx(
    text: string,
    targetLanguage: string,
    sourceLanguage: string
): Promise<string> {
    const url = new URL(GOOGLE_GTX_ENDPOINT);
    url.searchParams.set('client', 'gtx');
    url.searchParams.set('sl', sourceLanguage || 'en');
    url.searchParams.set('tl', targetLanguage);
    url.searchParams.set('dt', 't');
    url.searchParams.set('q', text);

    const response = await fetchWithTimeout(url.toString(), {
        method: 'GET',
        headers: {
            Accept: 'application/json,text/plain,*/*',
            'User-Agent': 'ZynClick-Network/1.2.0',
        },
    });

    if (!response.ok) {
        throw new Error(`Google GTX translation failed (${response.status})`);
    }

    const payload = (await response.json()) as unknown;
    const translated = extractTranslatedSegments(payload);
    if (!translated) {
        throw new Error('Google GTX translation response was empty');
    }

    return translated;
}

async function translateViaLibreTranslate(
    text: string,
    targetLanguage: string,
    sourceLanguage: string
): Promise<string> {
    if (!I18N_PROVIDER_URL) {
        throw new Error('LibreTranslate provider URL is not configured');
    }

    const response = await fetchWithTimeout(I18N_PROVIDER_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(I18N_PROVIDER_API_KEY ? { Authorization: `Bearer ${I18N_PROVIDER_API_KEY}` } : {}),
        },
        body: JSON.stringify({
            q: text,
            source: sourceLanguage || 'en',
            target: targetLanguage,
            format: 'text',
            ...(I18N_PROVIDER_API_KEY ? { api_key: I18N_PROVIDER_API_KEY } : {}),
        }),
    });

    if (!response.ok) {
        throw new Error(`LibreTranslate request failed (${response.status})`);
    }

    const payload = (await response.json()) as { translatedText?: string };
    const translated = String(payload?.translatedText || '').trim();
    if (!translated) {
        throw new Error('LibreTranslate response was empty');
    }

    return translated;
}

function shouldUseLibreTranslateProvider(): boolean {
    if (I18N_PROVIDER === 'libretranslate') {
        return true;
    }

    if (I18N_PROVIDER === 'google-gtx') {
        return false;
    }

    return Boolean(I18N_PROVIDER_URL);
}

async function translateSingleText(
    text: string,
    targetLanguage: string,
    sourceLanguage: string
): Promise<TranslateSingleResult> {
    if (!I18N_AUTO_FILL_ENABLED || targetLanguage === sourceLanguage) {
        return {
            translated: text,
            provider: 'identity',
            degraded: false,
        };
    }

    const cached = await getCachedTranslation(sourceLanguage, targetLanguage, text);
    if (cached) {
        return {
            translated: cached,
            provider: 'cache',
            degraded: false,
        };
    }

    const preferLibreTranslate = shouldUseLibreTranslateProvider();

    try {
        const translated = preferLibreTranslate
            ? await translateViaLibreTranslate(text, targetLanguage, sourceLanguage)
            : await translateViaGoogleGtx(text, targetLanguage, sourceLanguage);

        await cacheTranslation(sourceLanguage, targetLanguage, text, translated);

        return {
            translated,
            provider: preferLibreTranslate ? 'libretranslate' : 'google-gtx',
            degraded: false,
        };
    } catch {
        if (preferLibreTranslate && I18N_PROVIDER === 'auto') {
            try {
                const translated = await translateViaGoogleGtx(
                    text,
                    targetLanguage,
                    sourceLanguage
                );
                await cacheTranslation(sourceLanguage, targetLanguage, text, translated);
                return {
                    translated,
                    provider: 'google-gtx',
                    degraded: false,
                };
            } catch {
                // Fall through to identity response below.
            }
        }

        return {
            translated: text,
            provider: 'identity',
            degraded: true,
        };
    }
}

async function mapWithConcurrency<T>(
    values: T[],
    worker: (value: T) => Promise<void>
): Promise<void> {
    const queue = [...values];
    const runners = Array.from(
        { length: Math.min(I18N_PROVIDER_CONCURRENCY, Math.max(queue.length, 1)) },
        async () => {
            while (queue.length > 0) {
                const next = queue.shift();
                if (next === undefined) {
                    return;
                }
                await worker(next);
            }
        }
    );

    await Promise.all(runners);
}

export async function translateBatch(input: TranslateBatchInput): Promise<TranslateBatchResult> {
    const targetLanguage = normalizeTranslationLanguage(input.language);
    const sourceLanguage = normalizeTranslationLanguage(input.sourceLanguage || I18N_SOURCE_LANGUAGE);
    const rtl = isRtlLanguage(targetLanguage);
    const translations: Record<string, string> = {};
    const providerNames = new Set<string>();
    let degraded = false;

    for (const text of input.texts) {
        if (!String(text || '').trim()) {
            translations[text] = text;
        }
    }

    const uniqueTexts = Array.from(
        new Set(
            input.texts
                .map((text) => String(text || '').trim())
                .filter((text) => text.length > 0)
        )
    );

    await mapWithConcurrency(uniqueTexts, async (text) => {
        const result = await translateSingleText(text, targetLanguage, sourceLanguage);
        translations[text] = result.translated;
        providerNames.add(result.provider);
        degraded ||= result.degraded;
    });

    return {
        targetLanguage,
        sourceLanguage,
        rtl,
        provider: providerNames.size > 0 ? Array.from(providerNames).join(',') : 'identity',
        degraded,
        translations,
    };
}
