import test from 'node:test';
import assert from 'node:assert/strict';
import { getSecurityActivity } from '../services/security-activity.service';
import { searchAuditLogs } from '../services/audit-search.service';

test('security history scopes queries to the account and exposes only curated fields', async () => {
    const search: typeof searchAuditLogs = async options => {
        assert.equal(options.actorId, 'user-1');
        assert.equal(options.limit, 25);
        assert.equal(options.cursor, 'cursor');
        assert.ok(options.actions?.includes('auth.password_changed'));
        assert.ok(!options.actions?.includes('auth.session_refreshed'));
        return { rows: [{ id: 'log-1', actor_user_id: 'user-1', actor_role: null,
            action: 'auth.password_changed', entity_type: 'user', entity_id: 'user-1', created_at: new Date(0) }],
            until: new Date(0).toISOString(), next_cursor: null };
    };
    const result = await getSecurityActivity('user-1', 25, 'cursor', search);
    assert.equal(result.items[0].label, 'Password changed');
    assert.equal(result.items[0].severity, 'warning');
    assert.ok(!('actor_user_id' in result.items[0]));
    await assert.rejects(getSecurityActivity('', 25, undefined, search), /identity required/);
});
