import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { isPublicWebAddress } from '../utils/public-web-fetch';

export class WebhookConfigurationError extends Error {}

function encryptionKey(): Buffer {
    const raw = process.env.WEBHOOK_ENCRYPTION_KEY?.trim() || '';
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32 || key.toString('base64') !== raw) {
        throw new WebhookConfigurationError('Webhook encryption is not configured');
    }
    return key;
}
export function assertWebhookEncryptionConfigured() { encryptionKey(); }

export function createWebhookSecret(): string { return randomBytes(32).toString('base64url'); }

export function encryptWebhookSecret(secret: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptWebhookSecret(value: string): string {
    const [version, iv, tag, ciphertext, extra] = value.split('.');
    if (version !== 'v1' || !iv || !tag || !ciphertext || extra) throw new Error('Invalid webhook secret');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
}

export function signWebhook(secret: string, timestamp: number, body: string): string {
    return createHmac('sha256', secret).update(String(timestamp) + '.' + body).digest('hex');
}

export function parseWebhookUrl(raw: string): URL {
    let url: URL;
    try { url = new URL(raw); } catch { throw new WebhookConfigurationError('Invalid webhook URL'); }
    if (raw.length > 2048 || url.protocol !== 'https:' || url.username || url.password ||
        url.hash || (url.port && url.port !== '443')) {
        throw new WebhookConfigurationError('Webhook URL must be a public HTTPS URL on port 443');
    }
    return url;
}

/** Resolve every address before connecting. The connection uses the checked address. */
export async function resolveWebhookUrl(raw: string, signal: AbortSignal,
    resolveHost: (host: string, options: { all: true; verbatim: true }) => Promise<LookupAddress[]> = lookup
): Promise<{ url: URL; address: string; family: 4 | 6 }> {
    const url = parseWebhookUrl(raw);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    signal.throwIfAborted();
    const addresses = isIP(host)
        ? [{ address: host, family: isIP(host) }]
        : await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            resolveHost(host, { all: true, verbatim: true }).then(resolve, reject)
                .finally(() => signal.removeEventListener('abort', abort));
        });
    if (!addresses.length || addresses.some(a => !isPublicWebAddress(a.address))) {
        throw new WebhookConfigurationError('Webhook destination must resolve to public addresses');
    }
    const chosen = addresses.find(a => a.family === 4) || addresses[0];
    return { url, address: chosen.address, family: chosen.family as 4 | 6 };
}

export async function sendConversionWebhook(url: string, secret: string, deliveryId: string, body: string): Promise<number> {
    const signal = AbortSignal.timeout(10000);
    const destination = await resolveWebhookUrl(url, signal);
    const timestamp = Math.floor(Date.now() / 1000);
    return new Promise((resolve, reject) => {
        const req = request(destination.url, {
            method: 'POST', agent: false, signal, family: destination.family,
            lookup: (_host, _options, callback) => callback(null, destination.address, destination.family),
            headers: {
                'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
                'x-zynclick-delivery': deliveryId,
                'x-zynclick-signature': 't=' + timestamp + ',v1=' + signWebhook(secret, timestamp, body),
            },
        }, res => {
            const status = res.statusCode || 0;
            // Response bodies and redirects are never followed or retained.
            res.destroy();
            resolve(status);
        });
        req.on('error', reject);
        req.end(body);
    });
}
