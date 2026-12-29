import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import test from 'node:test';

test('object storage handles upload, range reads, listing and deletion', async () => {
    const objects = new Map<string, Buffer>();
    const server = createServer(async (req, res) => {
        const url = new URL(req.url || '/', 'http://localhost');
        const key = decodeURIComponent(url.pathname.replace(/^\/test-bucket\//, ''));
        if (url.searchParams.has('list-type')) {
            res.setHeader('content-type', 'application/xml');
            res.end('<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
                '<Name>test-bucket</Name><IsTruncated>false</IsTruncated>' +
                [...objects].map(([name, body]) => '<Contents><Key>' + name +
                    '</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><Size>' +
                    body.length + '</Size></Contents>').join('') + '</ListBucketResult>');
            return;
        }
        if (req.method === 'PUT') {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(Buffer.from(chunk));
            objects.set(key, Buffer.concat(chunks));
            res.end(); return;
        }
        if (req.method === 'DELETE') { objects.delete(key); res.statusCode = 204; res.end(); return; }
        const body = objects.get(key);
        if (!body) { res.statusCode = 404; res.end(); return; }
        if (req.method === 'HEAD') { res.setHeader('content-length', body.length); res.end(); return; }
        if (req.headers.range === 'bytes=0-1') {
            res.statusCode = 206;
            res.setHeader('content-range', 'bytes 0-1/' + body.length);
            res.setHeader('content-length', 2); res.end(body.subarray(0, 2)); return;
        }
        res.end(body);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    Object.assign(process.env, { NODE_ENV: 'test', UPLOAD_S3_BUCKET: 'test-bucket',
        UPLOAD_S3_REGION: 'us-east-1', UPLOAD_S3_ENDPOINT: 'http://127.0.0.1:' + port,
        UPLOAD_S3_PATH_STYLE: 'true', AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test' });
    try {
        const storage = await import('../services/upload-storage.service');
        await storage.putUploadObject('creative.webp', Buffer.from('abcd'), 'image/webp');
        assert.equal(await storage.hasUploadObject('creative.webp'), true);
        const read = await storage.getUploadObject('creative.webp', 'bytes=0-1');
        assert.equal(read?.status, 206);
        const chunks: Buffer[] = [];
        for await (const chunk of read!.body) chunks.push(Buffer.from(chunk));
        assert.equal(Buffer.concat(chunks).toString(), 'ab');
        assert.equal((await storage.listUploadObjects(undefined, 10)).items[0].filename, 'creative.webp');
        await storage.deleteUploadObject('creative.webp');
        assert.equal(await storage.hasUploadObject('creative.webp'), false);
    } finally { await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); }
});
