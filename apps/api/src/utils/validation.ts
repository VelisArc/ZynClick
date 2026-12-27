import { z } from 'zod';

export const paginationQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const idParamSchema = z.object({
    id: z.string().min(1, 'ID is required'),
});

export const daysQuerySchema = z.object({
    days: z.coerce.number().int().min(1).max(365).default(30),
});

export const optionalCampaignFilterSchema = z.object({
    campaign_id: z.string().min(1).optional(),
});
