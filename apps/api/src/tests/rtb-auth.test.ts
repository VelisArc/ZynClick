import assert from 'node:assert/strict';
import test from 'node:test';
import { signAccessToken, signRtbToken, verifyAccessToken, verifyRtbToken } from '../lib/jwt';
import { Role } from '@prisma/client';

test('RTB credentials and workspace sessions have separate audiences', async () => {
    const scoped = await signRtbToken({ id: 'publisher-1', token_version: 4 });
    const session = await signAccessToken({ id: 'publisher-1', email: 'p@example.com', role: Role.PUBLISHER });
    assert.deepEqual(await verifyRtbToken(scoped), { id: 'publisher-1', token_version: 4 });
    assert.equal(await verifyAccessToken(scoped), null);
    assert.equal(await verifyRtbToken(session), null);
    assert.equal(await verifyRtbToken('invalid'), null);
});
