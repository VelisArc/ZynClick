import prisma from '../lib/prisma';
import { deleteCache, deleteCachePattern } from '../lib/redis';
import { DeliverySchedule, deliveryScheduleSchema } from '../lib/delivery-schedule';

export async function getDeliverySchedule(id: string, advertiserId: string) {
    const campaign = await prisma.campaign.findFirst({ where: { id, advertiser_id: advertiserId },
        select: { id: true, title: true, delivery_schedule: true } });
    if (!campaign) return null;
    let schedule: DeliverySchedule | null = null;
    let invalid = false;
    if (campaign.delivery_schedule !== null) {
        try { schedule = deliveryScheduleSchema.parse(JSON.parse(campaign.delivery_schedule)); }
        catch { invalid = true; }
    }
    return { id: campaign.id, title: campaign.title,
        schedule, invalid };
}

export async function setDeliverySchedule(id: string, advertiserId: string, schedule: DeliverySchedule | null) {
    const validated = schedule === null ? null : deliveryScheduleSchema.parse(schedule);
    const result = await prisma.campaign.updateMany({ where: { id, advertiser_id: advertiserId },
        data: { delivery_schedule: validated === null ? null : JSON.stringify(validated) } });
    if (!result.count) return null;
    await Promise.all([deleteCache('active_campaigns'), deleteCachePattern('active_campaigns:*')]);
    return { id, schedule: validated };
}
