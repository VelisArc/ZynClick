import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

const privateV4 = new BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
    ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) privateV4.addSubnet(address, prefix, 'ipv4');

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new BlockList();
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
    specialV6.addSubnet(address, prefix, 'ipv6');
}

export function isPublicWebAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 4) return !privateV4.check(address, 'ipv4');
    if (family === 6) return globalV6.check(address, 'ipv6') && !specialV6.check(address, 'ipv6');
    return false;
}

function waitForLookup(host: string, signal: AbortSignal) {
    signal.throwIfAborted();
    return new Promise<LookupAddress[]>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        lookup(host, { all: true, verbatim: true }).then(resolve, reject)
            .finally(() => signal.removeEventListener('abort', abort));
    });
}

// Resolve and pin each hop to a validated address. Redirects are checked afresh.
export async function fetchPublicWebText(
    input: string,
    timeoutMs = 7000,
    isTrustedLocalHost: (host: string) => boolean = () => false
): Promise<string> {
    const signal = AbortSignal.timeout(timeoutMs);
    const initial = new URL(input);
    const trustedHost = isTrustedLocalHost(initial.hostname) ? initial.hostname : '';
    let url = initial;
    try {
        for (let redirects = 0; redirects <= 3; redirects++) {
            const localAllowed = Boolean(trustedHost && url.hostname === trustedHost);
            if ((url.protocol !== 'https:' && !(localAllowed && url.protocol === 'http:')) ||
                url.username || url.password) return '';
            const host = url.hostname.replace(/^\[|\]$/g, '');
            const addresses = await waitForLookup(host, signal);
            if (!addresses.length || (!localAllowed && addresses.some(item => !isPublicWebAddress(item.address)))) return '';
            const pinned = addresses.find(item => item.family === 4) || addresses[0];
            const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
                const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
                    signal, agent: false, family: pinned.family,
                    headers: { 'user-agent': 'ZynClickDomainVerifier/1.0', 'accept-encoding': 'identity' },
                    lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
                }, resolve);
                request.on('error', reject);
                request.end();
            });
            const status = response.statusCode || 0;
            if (status >= 300 && status < 400 && response.headers.location) {
                response.destroy();
                const next = new URL(response.headers.location, url);
                if (next.host.toLowerCase().replace(/^www\./, '') !== initial.host.toLowerCase().replace(/^www\./, '') ||
                    (initial.protocol === 'https:' && next.protocol !== 'https:')) return '';
                url = next;
                continue;
            }
            if (status < 200 || status >= 300) { response.destroy(); return ''; }
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of response) {
                const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                size += bytes.length;
                if (size > 8 * 1024 * 1024) { response.destroy(); return ''; }
                chunks.push(bytes);
            }
            return Buffer.concat(chunks).toString('utf8');
        }
    } catch { return ''; }
    return '';
}
