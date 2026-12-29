import {
    DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command,
    PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';

const bucket = (process.env.UPLOAD_S3_BUCKET || '').trim();
const prefix = (process.env.UPLOAD_S3_PREFIX || 'uploads').replace(/^\/+|\/+$/g, '') + '/';
const region = process.env.UPLOAD_S3_REGION || process.env.AWS_REGION || '';
let client: S3Client | undefined;

export function usesObjectStorage() { return Boolean(bucket); }

export async function checkUploadStorage(): Promise<'local' | 'connected' | 'unavailable'> {
    if (!usesObjectStorage()) return 'local';
    try {
        await storage().send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(1500) });
        return 'connected';
    } catch { return 'unavailable'; }
}

function storage() {
    if (!bucket || !region || prefix === '/' || prefix.split('/').some(p => p === '..'))
        throw new Error('Upload object storage configuration is incomplete');
    const endpoint = process.env.UPLOAD_S3_ENDPOINT;
    if (endpoint) {
        const url = new URL(endpoint);
        if (url.username || url.password || url.search || url.hash ||
            (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.protocol === 'http:')))
            throw new Error('Invalid upload object storage endpoint');
    }
    if (!client) client = new S3Client({
        region, ...(endpoint ? { endpoint } : {}),
        forcePathStyle: process.env.UPLOAD_S3_PATH_STYLE === 'true',
    });
    return client;
}
function key(filename: string) {
    if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename === '.' || filename === '..')
        throw new Error('Invalid upload filename');
    return prefix + filename;
}
function missing(error: unknown) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    return e.name === 'NoSuchKey' || e.name === 'NotFound' || e.$metadata?.httpStatusCode === 404;
}

export async function putUploadObject(filename: string, body: Buffer, contentType: string, onlyIfAbsent = false) {
    const kms = process.env.UPLOAD_S3_KMS_KEY_ID;
    try {
        await storage().send(new PutObjectCommand({
            Bucket: bucket, Key: key(filename), Body: body, ContentType: contentType,
            ...(onlyIfAbsent ? { IfNoneMatch: '*' } : {}),
            ...(kms ? { ServerSideEncryption: 'aws:kms', SSEKMSKeyId: kms } : {}),
        }), { abortSignal: AbortSignal.timeout(30000) });
        return true;
    } catch (error) {
        if (onlyIfAbsent && (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412)
            return false;
        throw error;
    }
}

export async function hasUploadObject(filename: string) {
    try {
        await storage().send(new HeadObjectCommand({ Bucket: bucket, Key: key(filename) }),
            { abortSignal: AbortSignal.timeout(5000) });
        return true;
    } catch (error) {
        if (missing(error)) return false;
        throw error;
    }
}

export async function getUploadObject(filename: string, range?: string) {
    try {
        const result = await storage().send(new GetObjectCommand({
            Bucket: bucket, Key: key(filename), ...(range ? { Range: range } : {}),
        }), { abortSignal: AbortSignal.timeout(30000) });
        return { body: result.Body as Readable, length: result.ContentLength,
            range: result.ContentRange, status: result.$metadata.httpStatusCode || 200 };
    } catch (error) {
        if (missing(error)) return null;
        throw error;
    }
}

export async function listUploadObjects(cursor: string | undefined, limit: number) {
    const result = await storage().send(new ListObjectsV2Command({
        Bucket: bucket, Prefix: prefix, MaxKeys: Math.min(limit, 1000),
        ...(cursor ? { ContinuationToken: cursor } : {}),
    }), { abortSignal: AbortSignal.timeout(15000) });
    const items = (result.Contents || []).flatMap(item => {
        const filename = item.Key?.slice(prefix.length) || '';
        return /^[A-Za-z0-9._-]+$/.test(filename) && filename !== '.' && filename !== '..' && item.LastModified
            ? [{ filename, modified: item.LastModified, size: item.Size || 0 }] : [];
    });
    return { items, next: result.NextContinuationToken };
}

export async function deleteUploadObject(filename: string) {
    await storage().send(new DeleteObjectCommand({ Bucket: bucket, Key: key(filename) }),
        { abortSignal: AbortSignal.timeout(15000) });
}
