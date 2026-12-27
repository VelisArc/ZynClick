import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fetchPublicWebText, isPublicWebAddress } from '../utils/public-web-fetch';

test('rejects private, reserved and mapped addresses', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.0.1',
        '192.168.1.1', '::1', '::ffff:127.0.0.1', 'fc00::1', '2001:db8::1', 'not-an-ip']) {
        assert.equal(isPublicWebAddress(address), false, address);
    }
    assert.equal(isPublicWebAddress('8.8.8.8'), true);
    assert.equal(isPublicWebAddress('2606:4700:4700::1111'), true);
});

test('local access requires an explicit host and redirects stay on the same host', async () => {
    const server = createServer((request, response) => {
        if (request.url === '/redirect') { response.writeHead(302, { location: '/ok' }); response.end(); }
        else if (request.url === '/outside') { response.writeHead(302, { location: 'http://127.0.0.2/' }); response.end(); }
        else response.end('verified');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const base = `http://127.0.0.1:${address.port}`;
        const trusted = (host: string) => host === '127.0.0.1';
        assert.equal(await fetchPublicWebText(base + '/ok'), '');
        assert.equal(await fetchPublicWebText(base + '/redirect', 2000, trusted), 'verified');
        assert.equal(await fetchPublicWebText(base + '/outside', 2000, trusted), '');
        assert.equal(await fetchPublicWebText(`http://localhost:${address.port}/ok`, 2000,
            host => host === 'localhost'), 'verified');
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});
