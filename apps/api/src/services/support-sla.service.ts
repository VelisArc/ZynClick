import { SupportTicketPriority, SupportTicketStatus } from '@prisma/client';
import type { Prisma } from '@prisma/client';

const HOUR = 3600000;
export const SUPPORT_SLA_HOURS: Record<SupportTicketPriority, number> = {
    LOW: 72, MEDIUM: 24, HIGH: 12, URGENT: 4,
};
export const SLA_FILTERS = ['overdue', 'due_soon', 'on_track'] as const;
export type SlaFilter = typeof SLA_FILTERS[number];

/** Resolution targets use elapsed wall-clock hours from ticket creation. */
export function supportSla(ticket: {
    priority: SupportTicketPriority; status: SupportTicketStatus; created_at: Date; closed_at: Date | null;
}, now = new Date()) {
    const targetMs = SUPPORT_SLA_HOURS[ticket.priority] * HOUR;
    const due = ticket.created_at.getTime() + targetMs;
    const terminal = ticket.status === SupportTicketStatus.RESOLVED || ticket.status === SupportTicketStatus.CLOSED;
    const observed = terminal && ticket.closed_at ? ticket.closed_at.getTime() : now.getTime();
    const remainingMs = due - observed;
    const state = terminal ? (ticket.closed_at ? (remainingMs < 0 ? 'resolved_late' : 'resolved_on_time') : 'unknown') :
        remainingMs <= 0 ? 'overdue' : remainingMs <= targetMs * 0.2 ? 'due_soon' : 'on_track';
    return { state, due_at: new Date(due).toISOString(), target_hours: SUPPORT_SLA_HOURS[ticket.priority], remaining_ms: remainingMs };
}

/** Match the same boundaries as supportSla, for active tickets only. */
export function supportSlaWhere(filter: SlaFilter, now = new Date()): Prisma.SupportTicketWhereInput {
    const time = now.getTime();
    return {
        status: { in: [SupportTicketStatus.OPEN, SupportTicketStatus.IN_REVIEW] },
        OR: Object.entries(SUPPORT_SLA_HOURS).map(([priority, hours]) => {
            const deadlineStart = new Date(time - hours * HOUR);
            const warningStart = new Date(time - hours * HOUR * 0.8);
            const created_at = filter === 'overdue' ? { lte: deadlineStart } :
                filter === 'due_soon' ? { gt: deadlineStart, lte: warningStart } : { gt: warningStart };
            return { priority: priority as SupportTicketPriority, created_at };
        }),
    };
}
