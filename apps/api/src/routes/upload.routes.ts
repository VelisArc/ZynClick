import { randomUUID } from 'crypto';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { basename, extname, resolve, sep } from 'path';
import { FastifyInstance, FastifyRequest } from 'fastify';
import sharp from 'sharp';
import { z } from 'zod';
import { authenticate, JWTPayload } from '../middleware/auth';
import { writeAuditLog } from '../services/audit.service';
import { getUploadObject, putUploadObject, usesObjectStorage } from '../services/upload-storage.service';
import { apiResponse, getClientIP } from '../utils/helpers';

const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_MEDIA_UPLOAD_BYTES = 20 * 1024 * 1024;
const UPLOAD_DIR = process.env.UPLOAD_DIR
    ? resolve(process.env.UPLOAD_DIR)
    : resolve(process.cwd(), 'uploads');

type UploadAssetKind = 'IMAGE' | 'GIF' | 'VIDEO';

type UploadProcessingResult = {
    kind: UploadAssetKind;
    payload: Buffer;
    storedExtension: string;
    normalizedMimeType: string;
    successMessage: string;
    auditAction: string;
};

const IMAGE_MIME_TO_EXTENSION: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
};

const VIDEO_MIME_TO_EXTENSION: Record<string, string> = {
    'video/mp4': 'mp4',
    'video/webm': 'webm',
};

const MIME_TO_EXTENSION: Record<string, string> = {
    ...IMAGE_MIME_TO_EXTENSION,
    ...VIDEO_MIME_TO_EXTENSION,
};

const EXTENSION_TO_MIME: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4',
    webm: 'video/webm',
};

const uploadParamsSchema = z.object({
    filename: z.string().regex(/^[A-Za-z0-9._-]+$/, 'Invalid file name'),
});

const NORMALIZED_IMAGE_MIME_TYPE = 'image/webp';
const NORMALIZED_IMAGE_EXTENSION = 'webp';

async function normalizeImagePayload(payload: Buffer): Promise<Buffer> {
    try {
        return await sharp(payload, { animated: true })
            .rotate()
            .webp({ quality: 86, effort: 4 })
            .toBuffer();
    } catch {
        throw new Error('Unable to process image. Please upload a valid JPG, PNG, WEBP, or GIF.');
    }
}

function detectImageExtension(payload: Buffer): string | null {
    if (payload.length < 12) {
        return null;
    }

    if (payload[0] === 0xff && payload[1] === 0xd8 && payload[2] === 0xff) {
        return 'jpg';
    }

    if (
        payload[0] === 0x89 &&
        payload[1] === 0x50 &&
        payload[2] === 0x4e &&
        payload[3] === 0x47 &&
        payload[4] === 0x0d &&
        payload[5] === 0x0a &&
        payload[6] === 0x1a &&
        payload[7] === 0x0a
    ) {
        return 'png';
    }

    if (payload.subarray(0, 6).toString('ascii') === 'GIF87a') {
        return 'gif';
    }
    if (payload.subarray(0, 6).toString('ascii') === 'GIF89a') {
        return 'gif';
    }

    if (
        payload.subarray(0, 4).toString('ascii') === 'RIFF' &&
        payload.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'webp';
    }

    return null;
}

function detectVideoExtension(payload: Buffer): string | null {
    if (payload.length < 12) {
        return null;
    }

    if (payload.subarray(4, 8).toString('ascii') === 'ftyp') {
        return 'mp4';
    }

    if (
        payload[0] === 0x1a &&
        payload[1] === 0x45 &&
        payload[2] === 0xdf &&
        payload[3] === 0xa3
    ) {
        return 'webm';
    }

    return null;
}

function detectAssetExtension(payload: Buffer): string | null {
    return detectImageExtension(payload) || detectVideoExtension(payload);
}

function extensionKind(extension: string): UploadAssetKind | null {
    if (extension === 'gif') {
        return 'GIF';
    }
    if (['jpg', 'jpeg', 'png', 'webp'].includes(extension)) {
        return 'IMAGE';
    }
    if (['mp4', 'webm'].includes(extension)) {
        return 'VIDEO';
    }
    return null;
}

function getConfiguredPublicBaseUrl() {
    const configuredCandidates = [
        process.env.PUBLIC_SITE_URL,
        process.env.PUBLIC_BASE_URL,
        process.env.APP_BASE_URL,
        process.env.PUBLIC_API_URL,
    ]
        .map((value) => String(value || '').trim())
        .filter(Boolean);
    const publicCandidate = configuredCandidates.find((value) => {
        try {
            const parsed = new URL(value);
            const host = String(parsed.hostname || '').toLowerCase();
            return host !== 'localhost' && host !== '127.0.0.1';
        } catch {
            return false;
        }
    });
    if (publicCandidate) {
        return publicCandidate.replace(/\/$/, '');
    }
    const fallbackPort = process.env.PORT || '3000';
    return `http://localhost:${fallbackPort}`.replace(/\/$/, '');
}

function firstHeaderValue(value: string | string[] | undefined): string {
    if (Array.isArray(value)) {
        return String(value[0] || '')
            .split(',')[0]
            .trim();
    }
    return String(value || '')
        .split(',')[0]
        .trim();
}

function getRequestPublicBaseUrl(request: FastifyRequest) {
    const forwardedHost = firstHeaderValue(request.headers['x-forwarded-host']);
    const directHost = firstHeaderValue(request.headers.host);
    const host = forwardedHost || directHost;
    const forwardedProto =
        firstHeaderValue(request.headers['x-forwarded-proto']) ||
        firstHeaderValue(request.headers['x-forwarded-scheme']);
    const protocol = forwardedProto || (request.protocol === 'https' ? 'https' : 'http');
    if (host) {
        return `${protocol}://${host}`.replace(/\/$/, '');
    }
    return getConfiguredPublicBaseUrl();
}

async function streamToBuffer(
    stream: NodeJS.ReadableStream,
    maxBytes: number,
    overflowMessage: string
) {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buffer.length;
        if (totalBytes > maxBytes) {
            throw new Error(overflowMessage);
        }
        chunks.push(buffer);
    }

    return Buffer.concat(chunks);
}

async function processUpload(
    mimetype: string,
    payload: Buffer,
    allowKinds: Set<UploadAssetKind>
): Promise<UploadProcessingResult> {
    const declaredExtension = MIME_TO_EXTENSION[mimetype];
    if (!declaredExtension) {
        throw new Error(
            allowKinds.has('VIDEO')
                ? 'Only JPG, PNG, WEBP, GIF, MP4, and WEBM files are allowed'
                : 'Only JPG, PNG, WEBP, and GIF images are allowed'
        );
    }

    const declaredKind = extensionKind(declaredExtension);
    if (!declaredKind || !allowKinds.has(declaredKind)) {
        throw new Error(
            allowKinds.has('VIDEO')
                ? 'Only JPG, PNG, WEBP, GIF, MP4, and WEBM files are allowed'
                : 'Only JPG, PNG, WEBP, and GIF images are allowed'
        );
    }

    const detectedExtension = detectAssetExtension(payload);
    if (!detectedExtension) {
        throw new Error(
            declaredKind === 'VIDEO'
                ? 'Uploaded file is not a valid MP4 or WEBM video'
                : 'Uploaded file is not a valid JPG, PNG, WEBP, or GIF image'
        );
    }

    if (detectedExtension !== declaredExtension) {
        throw new Error('File content does not match declared media MIME type');
    }

    const detectedKind = extensionKind(detectedExtension);
    if (!detectedKind || !allowKinds.has(detectedKind)) {
        throw new Error(
            allowKinds.has('VIDEO')
                ? 'This upload route does not accept the detected media type'
                : 'This upload route accepts image files only'
        );
    }

    if (detectedKind === 'IMAGE') {
        const normalizedPayload = await normalizeImagePayload(payload);
        return {
            kind: 'IMAGE',
            payload: normalizedPayload,
            storedExtension: NORMALIZED_IMAGE_EXTENSION,
            normalizedMimeType: NORMALIZED_IMAGE_MIME_TYPE,
            successMessage: 'Media uploaded',
            auditAction: 'media.image_uploaded',
        };
    }

    if (detectedKind === 'GIF') {
        return {
            kind: 'GIF',
            payload,
            storedExtension: 'gif',
            normalizedMimeType: 'image/gif',
            successMessage: 'Media uploaded',
            auditAction: 'media.gif_uploaded',
        };
    }

    return {
        kind: 'VIDEO',
        payload,
        storedExtension: detectedExtension,
        normalizedMimeType: EXTENSION_TO_MIME[detectedExtension] || 'video/mp4',
        successMessage: 'Media uploaded',
        auditAction: 'media.video_uploaded',
    };
}

async function handleUpload(
    request: FastifyRequest,
    reply: { status: (code: number) => { send: (payload: unknown) => void }; send: (payload: unknown) => void },
    options: {
        allowKinds: Set<UploadAssetKind>;
        maxBytes: number;
        emptyMessage: string;
        overflowMessage: string;
    }
) {
    try {
        const file = await request.file({
            limits: {
                files: 1,
                fileSize: options.maxBytes,
            },
        });

        if (!file) {
            reply.status(400).send({
                success: false,
                message: options.emptyMessage,
            });
            return;
        }

        const payload = await streamToBuffer(file.file, options.maxBytes, options.overflowMessage);
        if (payload.length === 0) {
            reply.status(400).send({
                success: false,
                message: 'Uploaded file is empty',
            });
            return;
        }

        const processed = await processUpload(file.mimetype, payload, options.allowKinds);

        const filename = `${Date.now()}-${randomUUID()}.${processed.storedExtension}`;
        if (usesObjectStorage()) {
            try {
                await putUploadObject(filename, processed.payload, processed.normalizedMimeType);
            } catch (error) {
                request.log.error({ err: error }, 'Upload object storage failed');
                reply.status(503).send({ success: false, message: 'Media storage is temporarily unavailable' });
                return;
            }
        } else {
            await mkdir(UPLOAD_DIR, { recursive: true });
            await writeFile(resolve(UPLOAD_DIR, filename), processed.payload);
        }

        const url = `${getRequestPublicBaseUrl(request)}/uploads/${filename}`;
        const user = request.user as JWTPayload;
        await writeAuditLog({
            actor: {
                id: user.id,
                role: user.role,
            },
            action: processed.auditAction,
            entityType: 'upload',
            entityId: filename,
            ip: getClientIP(request),
            userAgent: request.headers['user-agent'],
            metadata: {
                filename,
                asset_type: processed.kind,
                original_mimetype: file.mimetype,
                normalized_mimetype: processed.normalizedMimeType,
                original_bytes: payload.length,
                stored_bytes: processed.payload.length,
            },
        });

        reply.status(201).send(
            apiResponse(
                {
                    filename,
                    url,
                    bytes: processed.payload.length,
                    mime_type: processed.normalizedMimeType,
                    original_mime_type: file.mimetype,
                    asset_type: processed.kind,
                },
                processed.successMessage
            )
        );
    } catch (err) {
        const code = (err as { code?: string } | undefined)?.code;
        if (code === 'FST_REQ_FILE_TOO_LARGE') {
            reply.status(413).send({
                success: false,
                message: options.overflowMessage,
            });
            return;
        }

        const message = err instanceof Error ? err.message : 'Media upload failed';
        reply.status(400).send({
            success: false,
            message,
        });
    }
}

export default async function uploadRoutes(fastify: FastifyInstance) {
    fastify.post('/api/uploads/image', { preHandler: [authenticate] }, async (request, reply) => {
        await handleUpload(request, reply, {
            allowKinds: new Set<UploadAssetKind>(['IMAGE', 'GIF']),
            maxBytes: MAX_IMAGE_UPLOAD_BYTES,
            emptyMessage: 'No image file uploaded',
            overflowMessage: 'Image size exceeds 5MB limit',
        });
    });

    fastify.post('/api/uploads/media', { preHandler: [authenticate] }, async (request, reply) => {
        await handleUpload(request, reply, {
            allowKinds: new Set<UploadAssetKind>(['IMAGE', 'GIF', 'VIDEO']),
            maxBytes: MAX_MEDIA_UPLOAD_BYTES,
            emptyMessage: 'No media file uploaded',
            overflowMessage: 'Media size exceeds 20MB limit',
        });
    });

    fastify.get('/uploads/:filename', async (request, reply) => {
        const parsed = uploadParamsSchema.safeParse(request.params);
        if (!parsed.success) {
            reply.status(400).send({
                success: false,
                message: 'Invalid file name',
            });
            return;
        }

        const filename = basename(parsed.data.filename);
        const filePath = resolve(UPLOAD_DIR, filename);
        if (!filePath.startsWith(UPLOAD_DIR + sep)) {
            reply.status(400).send({
                success: false,
                message: 'Invalid file path',
            });
            return;
        }

        try {
            const extension = extname(filename).replace('.', '').toLowerCase();
            const contentType = EXTENSION_TO_MIME[extension] || 'application/octet-stream';
            reply
                .header('Cache-Control', 'public, max-age=31536000, immutable')
                .header('Access-Control-Allow-Origin', '*')
                .header('Cross-Origin-Resource-Policy', 'cross-origin')
                .header('Content-Type', contentType);
            if (usesObjectStorage()) {
                const range = typeof request.headers.range === 'string' &&
                    /^bytes=\d*-\d*$/.test(request.headers.range) ? request.headers.range : undefined;
                const object = await getUploadObject(filename, range);
                if (object) {
                    reply.code(object.status).header('Accept-Ranges', 'bytes');
                    if (object.length !== undefined) reply.header('Content-Length', object.length);
                    if (object.range) reply.header('Content-Range', object.range);
                    return reply.send(object.body);
                }
            }
            return reply.send(await readFile(filePath));
        } catch (error) {
            reply.removeHeader('Cache-Control');
            const failure = error as { code?: string; $metadata?: { httpStatusCode?: number } };
            const status = failure.$metadata?.httpStatusCode === 416 ? 416 :
                failure.code === 'ENOENT' ? 404 : 503;
            if (status === 503) request.log.error({ err: error }, 'Upload retrieval failed');
            reply.status(status).send({
                success: false,
                message: status === 404 ? 'Media file not found' : 'Media storage unavailable',
            });
        }
    });
}
