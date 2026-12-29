import { searchAuditLogs } from './audit-search.service';

const EVENTS: Record<string, { label: string; severity: 'info' | 'warning' }> = {
    'auth.login_success': { label: 'Successful sign-in', severity: 'info' },
    'auth.firebase_login_success': { label: 'Successful sign-in', severity: 'info' },
    'auth.firebase_login_created_user': { label: 'Account created with sign-in', severity: 'info' },
    'auth.password_changed': { label: 'Password changed', severity: 'warning' },
    'auth.logout_all': { label: 'All sessions signed out', severity: 'info' },
    'auth.login_api_key_reset': { label: 'Login key reset', severity: 'warning' },
    'auth.login_api_key_reset_firebase': { label: 'Login key reset', severity: 'warning' },
    'auth.login_api_key_rotated': { label: 'Login key rotated', severity: 'warning' },
    'auth.security_two_step_updated': { label: 'Two-step security updated', severity: 'warning' },
    'auth.account_deletion_requested': { label: 'Account deletion requested', severity: 'warning' },
    'auth.account_deletion_cancelled': { label: 'Account deletion cancelled', severity: 'info' },
};

/** Only return curated events attributed to the authenticated actor. */
export async function getSecurityActivity(userId: string, limit: number, cursor?: string,
    search: typeof searchAuditLogs = searchAuditLogs) {
    if (!userId) throw new Error('Account identity required');
    const result = await search({ actorId: userId, actions: Object.keys(EVENTS), limit, cursor });
    return { items: result.rows.map(row => ({ id: row.id, action: row.action,
        ...EVENTS[row.action], created_at: row.created_at })),
        until: result.until, next_cursor: result.next_cursor };
}
