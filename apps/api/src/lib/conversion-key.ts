import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function createConversionCredential() {
    const id = randomBytes(12).toString('hex');
    const token = `zcv_${id}_${randomBytes(32).toString('base64url')}`;
    return { id, token, hash: hashConversionCredential(token) };
}

export function hashConversionCredential(token: string) {
    return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function conversionCredentialId(token: string) {
    return /^zcv_([a-f0-9]{24})_[A-Za-z0-9_-]{43}$/.exec(token)?.[1] ?? null;
}

export function matchesConversionCredential(token: string, storedHash: string) {
    if (!/^[a-f0-9]{64}$/.test(storedHash)) return false;
    return timingSafeEqual(Buffer.from(hashConversionCredential(token), 'hex'), Buffer.from(storedHash, 'hex'));
}
