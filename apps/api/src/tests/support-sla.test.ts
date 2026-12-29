import test from 'node:test';
import assert from 'node:assert/strict';
import { SupportTicketPriority, SupportTicketStatus } from '@prisma/client';
import { supportSla, supportSlaWhere } from '../services/support-sla.service';

const now = new Date('2026-12-29T12:00:00Z');
const ticket = (ageHours: number) => ({
    priority: SupportTicketPriority.URGENT, status: SupportTicketStatus.OPEN,
    created_at: new Date(now.getTime() - ageHours * 3600000), closed_at: null,
});

test('resolution SLA uses priority targets and inclusive warning boundaries', () => {
    assert.equal(supportSla(ticket(3), now).state, 'on_track');
    assert.equal(supportSla(ticket(3.2), now).state, 'due_soon');
    assert.equal(supportSla(ticket(4), now).state, 'overdue');
    assert.equal(supportSla(ticket(4), now).due_at, now.toISOString());
    const overdue = supportSlaWhere('overdue', now);
    assert.deepEqual(overdue.OR?.find(row => row.priority === 'URGENT')?.created_at,
        { lte: new Date(now.getTime() - 4 * 3600000) });
});

test('resolved tickets retain historical SLA and missing closure is unknown', () => {
    const resolved = { ...ticket(5), status: SupportTicketStatus.RESOLVED, closed_at: now };
    assert.equal(supportSla(resolved, now).state, 'resolved_late');
    assert.equal(supportSla({ ...resolved, closed_at: new Date(now.getTime() - 2 * 3600000) }, now).state, 'resolved_on_time');
    assert.equal(supportSla({ ...resolved, closed_at: null }, now).state, 'unknown');
});
