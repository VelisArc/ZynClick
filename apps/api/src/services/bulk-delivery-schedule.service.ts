import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { invalidateCacheStrict } from '../lib/redis';
import { deliveryScheduleSchema, type DeliverySchedule, previewDeliverySchedule } from '../lib/delivery-schedule';
import { targetedQuery } from '../lib/targeted-query';

type Snapshot = { id: string; title: string; status: string; delivery_schedule: string | null };
export type BulkScheduleChange = { id: string; revision: string; schedule: DeliverySchedule | null };
const editable = new Set(['DRAFT', 'PENDING', 'ACTIVE', 'PAUSED']);
export function scheduleRevision(row: Pick<Snapshot, 'id' | 'status' | 'delivery_schedule'>) {
    return createHash('sha256').update(JSON.stringify([row.id, row.status, row.delivery_schedule])).digest('hex');
}
function decode(raw: string | null): { schedule: DeliverySchedule | null; invalid: boolean } {
    if (raw === null) return { schedule: null, invalid: false };
    try { return { schedule: deliveryScheduleSchema.parse(JSON.parse(raw)), invalid: false }; }
    catch { return { schedule: null, invalid: true }; }
}
async function snapshots(owner: string, ids: string[]): Promise<Map<string, Snapshot>> {
    if (!ids.length || ids.length > 25 || new Set(ids).size !== ids.length) throw new RangeError('Invalid campaign selection');
    const rows = await prisma.campaign.findMany({ where: { advertiser_id: owner, id: { in: ids } },
        select: { id: true, title: true, status: true, delivery_schedule: true } });
    return new Map(rows.map(row => [row.id, row]));
}
export async function previewBulkSchedule(owner: string, ids: string[], schedule: DeliverySchedule | null, now = new Date()) {
    const validated = schedule === null ? null : deliveryScheduleSchema.parse(schedule);
    const rows = await snapshots(owner, ids);
    const items = ids.map(id => {
        const row = rows.get(id);
        if (!row) return { id, editable: false, reason: 'Campaign not found' };
        const current = decode(row.delivery_schedule);
        const canEdit = editable.has(row.status) && !current.invalid;
        return { id, title: row.title, status: row.status, revision: scheduleRevision(row),
            current: current.schedule, editable: canEdit,
            reason: current.invalid ? 'Stored schedule is invalid; repair it individually.'
                : !editable.has(row.status) ? 'Terminal campaigns are read-only.' : null };
    });
    return { items, schedule: validated, preview: validated ? previewDeliverySchedule(validated, now, 7) : null };
}
/** Compare the stored schedule and status at write time. Each campaign succeeds independently. */
export async function applyBulkSchedule(owner: string, changes: BulkScheduleChange[]) {
    for (const change of changes) if (change.schedule !== null) deliveryScheduleSchema.parse(change.schedule);
    const rows = await snapshots(owner, changes.map(c => c.id));
    type Result = { id: string; success: boolean; message?: string; revision?: string; previous?: DeliverySchedule | null };
    const results: Result[] = new Array(changes.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, changes.length) }, async () => {
        while (next < changes.length) {
            const index = next++, change = changes[index], row = rows.get(change.id);
            if (!row) { results[index] = { id: change.id, success: false, message: 'Campaign not found' }; continue; }
            const previous = decode(row.delivery_schedule);
            if (!editable.has(row.status) || previous.invalid || scheduleRevision(row) !== change.revision) {
                results[index] = { id: change.id, success: false, message: 'Campaign changed or is read-only. Preview again.' };
                continue;
            }
            const raw = change.schedule === null ? null : JSON.stringify(deliveryScheduleSchema.parse(change.schedule));
            try {
                const updated = await targetedQuery<{ id: string; status: string; delivery_schedule: string | null }>(Prisma.sql`
                    UPDATE campaigns SET delivery_schedule = ${raw}, updated_at = ${new Date()}
                    WHERE id = ${row.id} AND advertiser_id = ${owner} AND CAST(status AS TEXT) = ${row.status}
                    AND ${row.delivery_schedule === null ? Prisma.sql`delivery_schedule IS NULL`
                        : Prisma.sql`delivery_schedule = ${row.delivery_schedule}`}
                    RETURNING id, CAST(status AS TEXT) AS status, delivery_schedule`);
                results[index] = updated.length ? { id: row.id, success: true, revision: scheduleRevision(updated[0]),
                    previous: previous.schedule } : { id: row.id, success: false, message: 'Campaign changed. Preview again.' };
            } catch {
                results[index] = { id: row.id, success: false, message: 'Update failed. Refresh before retrying.' };
            }
        }
    }));
    let cacheInvalidated = true;
    if (results.some(r => r.success)) {
        cacheInvalidated = await invalidateCacheStrict(['active_campaigns'], ['active_campaigns:*']);
    }
    return { results, cacheInvalidated };
}
