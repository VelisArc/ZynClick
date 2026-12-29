import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { decodeAuditCursor, encodeAuditCursor, searchAuditLogs } from '../services/audit-search.service';

test('audit cursors preserve timestamp, tie-breaker and upper bound', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const until = new Date('2026-01-02T00:00:00Z');
    assert.deepEqual(decodeAuditCursor(encodeAuditCursor(at, 'log123', until)), {
        at: at.toISOString(), id: 'log123', until: until.toISOString(),
    });
    assert.throws(() => decodeAuditCursor('invalid!'));
});

test('invalid audit search ranges fail before database access', async () => {
    await assert.rejects(searchAuditLogs({ limit: 0 }), /Invalid audit search range/);
    await assert.rejects(searchAuditLogs({ limit: 10, from: '2027-01-01T00:00:00Z' }, new Date('2026-01-01T00:00:00Z')), /Invalid audit search range/);
});
