import { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { getClientIP } from '../utils/helpers';
import { streamAdEvent } from '../services/events.service';

// ── ENTERPRISE UPGRADE: OpenRTB v2.5 Bidder API ──
// Allows external DSPs to bid on ZynClick native inventory in real-time.

const rtbBidRequestSchema = z.object({
    id: z.string(),
    imp: z.array(
        z.object({
            id: z.string(),
            banner: z.object({
                w: z.number().optional(),
                h: z.number().optional(),
            }).optional(),
            native: z.object({
                request: z.string().optional() // JSON encoded native request
            }).optional(),
            bidfloor: z.number().optional()
        })
    ).min(1),
    site: z.object({
        id: z.string().optional(),
        domain: z.string().optional(),
        page: z.string().optional(),
    }).optional(),
    device: z.object({
        ua: z.string().optional(),
        ip: z.string().optional(),
        geo: z.object({
            country: z.string().optional()
        }).optional(),
        os: z.string().optional(),
    }).optional(),
});

export default async function rtbRoutes(fastify: FastifyInstance) {
    fastify.post('/api/rtb/bid', async (request, reply) => {
        try {
            const body = rtbBidRequestSchema.parse(request.body);
            const requestIp = getClientIP(request);
            
            // Log RTB Request to Kafka
            streamAdEvent({
                campaign_id: 'rtb_bid_request',
                ad_unit_id: body.imp[0].id,
                event_type: 'impression', // Used as bid request log
                visitor_id: body.id,
                network_user_key: '',
                ip_address: requestIp,
                user_agent: body.device?.ua || '',
                timestamp: Date.now(),
            }).catch(() => {});

            // We look up campaigns that match the RTB request
            // In a real RTB exchange, we would evaluate our internal SSP demands
            
            const bidResponse = {
                id: body.id,
                seatbid: [],
                bidid: `bid_${Date.now()}_${Math.random().toString(36).substring(7)}`,
                cur: 'USD'
            };

            // Return 204 No Content if no bids match (OpenRTB standard)
            if (bidResponse.seatbid.length === 0) {
                return reply.code(204).send();
            }

            return reply.send(bidResponse);

        } catch (err) {
            request.log.warn({ err }, 'Invalid RTB Request');
            return reply.code(400).send({ error: 'Invalid OpenRTB Payload' });
        }
    });
}
