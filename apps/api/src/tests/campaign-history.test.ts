import assert from 'node:assert/strict';
import test from 'node:test';
import { Role } from '@prisma/client';
import { campaignHistoryEntry, decodeAuditCursor, encodeAuditCursor } from '../services/audit-search.service';

test('campaign history excludes audit identifiers and private metadata', () => {
    const row = {
        action: 'admin.campaign_approved', actor_role: Role.ADMIN, created_at: new Date('2026-01-01T00:00:00Z'),
        actor_user_id: 'private-user', ip: '192.0.2.1', metadata: { internal: 'private' },
    };
    assert.deepEqual(campaignHistoryEntry(row), {
        action: row.action, actor_role: Role.ADMIN, created_at: row.created_at,
    });
});

test('audit cursors preserve the reporting cutoff and reject invalid input', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const until = new Date('2026-01-02T00:00:00Z');
    assert.deepEqual(decodeAuditCursor(encodeAuditCursor(at, 'event', until)), {
        at: at.toISOString(), id: 'event', until: until.toISOString(),
    });
    assert.throws(() => decodeAuditCursor('invalid!'));
});
