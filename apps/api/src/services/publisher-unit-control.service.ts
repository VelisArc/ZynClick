import prisma from '../lib/prisma';
import { invalidateAdUnitResolutionCache } from './ad.service';

export class UnitControlError extends Error {
    constructor(public statusCode: number, message: string) { super(message); }
}

type UnitControlState = {
    is_active: boolean; publisher_paused: boolean; is_archived: boolean; active_until: Date | null;
    publisher: { status: string; is_archived: boolean };
};

export function validatePublisherDeliveryChange(unit: UnitControlState, active: boolean, now: Date) {
    if (unit.is_archived) throw new UnitControlError(409, 'Restore the archived unit before changing delivery');
    if (active && !unit.is_active) throw new UnitControlError(409, 'Delivery is suspended by an administrator');
    if (active && (unit.publisher.status !== 'APPROVED' || unit.publisher.is_archived)) {
        throw new UnitControlError(409, 'Website must be approved and active');
    }
    if (active && unit.active_until && unit.active_until <= now) {
        throw new UnitControlError(409, 'The delivery window has ended');
    }
    return unit.publisher_paused === active;
}

/** Change delivery without archiving the unit or replacing its integration code. */
export async function setPublisherUnitDelivery(userId: string, id: string, active: boolean, now = new Date()) {
    const unit = await prisma.adUnit.findFirst({
        where: { id, publisher: { user_id: userId } },
        select: { id: true, name: true, publisher_id: true, is_active: true, publisher_paused: true, is_archived: true,
            active_until: true, publisher: { select: { status: true, is_archived: true } } },
    });
    if (!unit) throw new UnitControlError(404, 'Ad unit not found');
    if (validatePublisherDeliveryChange(unit, active, now)) {
        const changed = await prisma.adUnit.updateMany({
            where: { id, is_archived: false, publisher_paused: active, ...(active ? { is_active: true } : {}), publisher: {
                user_id: userId, ...(active ? { status: 'APPROVED', is_archived: false } : {}),
            }, ...(active ? { OR: [{ active_until: null }, { active_until: { gt: now } }] } : {}) },
            data: { publisher_paused: !active },
        });
        if (!changed.count) throw new UnitControlError(409, 'Ad unit changed. Refresh and retry.');
        invalidateAdUnitResolutionCache();
    }
    return { id: unit.id, name: unit.name, website_id: unit.publisher_id, is_active: unit.is_active, publisher_paused: !active };
}
