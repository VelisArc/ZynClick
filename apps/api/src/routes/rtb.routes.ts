import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { requireRtbPublisher } from '../middleware/rtb-auth';
import { adServeRateLimit, checkBannedIP } from '../middleware/rateLimit';
import { serveAd } from '../services/ad.service';
import { bannerMarkup, nativeMarkup, parseNative } from '../services/rtb-creative';
import { getClientIP, getCountryFromIP, getCountryFromRequest, getDeviceType } from '../utils/helpers';

const identifier = z.string().min(1).max(200);
const dimension = z.number().int().positive().max(4096);
const bannerSize = z.object({ w: dimension, h: dimension });
const bidRequest = z.object({
    id: identifier,
    cur: z.array(z.string().length(3)).max(10).optional(),
    imp: z.array(z.object({
        id: identifier, tagid: identifier,
        banner: z.object({
            w: dimension.optional(), h: dimension.optional(),
            format: z.array(bannerSize).max(20).optional(),
        }).optional(),
        native: z.object({ request: z.string().max(32768), ver: z.string().max(10).optional() }).optional(),
        bidfloor: z.number().finite().min(0).max(1000000).optional(),
        bidfloorcur: z.string().length(3).optional(),
        secure: z.number().int().min(0).max(1).optional(),
    })).min(1).max(5),
    site: z.object({ id: identifier, domain: z.string().min(1).max(253),
        page: z.string().url().max(2048) }),
    device: z.object({ ua: z.string().max(1024).optional(),
        ip: z.string().max(45).optional() }).optional(),
});
function webUrl(value: string | null | undefined): URL | null {
    try {
        const url = new URL(value || '');
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
    } catch { return null; }
}
export default async function rtbRoutes(fastify: FastifyInstance) {
    fastify.post('/api/rtb/bid', {
        preHandler: [requireRtbPublisher, checkBannedIP, adServeRateLimit],
        bodyLimit: 65536,
    }, async (request, reply) => {
        reply.header('x-openrtb-version', '2.5').header('Cache-Control', 'no-store');
        const parsed = bidRequest.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid OpenRTB request' });
        const body = parsed.data;
        if (new Set(body.imp.map(imp => imp.id)).size !== body.imp.length)
            return reply.code(400).send({ error: 'Duplicate impression IDs' });
        const page = webUrl(body.site.page);
        const base = webUrl(process.env.PUBLIC_API_URL || process.env.APP_BASE_URL);
        if (!base || (process.env.NODE_ENV === 'production' && base.protocol !== 'https:'))
            return reply.code(503).send({ error: 'RTB tracking origin is not configured' });
        if (!page || page.hostname.toLowerCase() !== body.site.domain.toLowerCase())
            return reply.code(400).send({ error: 'Site domain must match page' });
        // OpenRTB defaults to USD when currency is omitted.
        if (!body.cur?.includes('INR')) return reply.code(204).send();
        const ua = body.device?.ua || '';
        if (!ua) return reply.code(204).send();
        const ip = body.device?.ip && isIP(body.device.ip) ? body.device.ip : getClientIP(request);
        const bids: object[] = [];
        try {
            for (const imp of body.imp) {
                if ((imp.bidfloor || 0) > 0 && imp.bidfloorcur !== 'INR') continue;
                if (!imp.banner && !imp.native) continue;
                const unit = await prisma.adUnit.findFirst({
                    where: { id: imp.tagid, is_active: true, is_archived: false,
                        publisher: { user_id: request.user.id, integration_code: body.site.id } },
                    select: { size: true, platform: true },
                });
                if (!unit) continue;
                const [w, h] = unit.size.split('x').map(Number);
                if (!w || !h) continue;
                const native = imp.native && (!imp.native.ver || imp.native.ver === '1.2')
                    ? parseNative(imp.native.request) : null;
                const bannerMatches = imp.banner && (
                    (imp.banner.w === w && imp.banner.h === h) ||
                    imp.banner.format?.some(f => f.w === w && f.h === h));
                if (!native && !bannerMatches) continue;
                const ad = await serveAd(imp.tagid, getDeviceType(ua), unit.platform, body.site.id,
                    undefined, body.device?.ip && isIP(body.device.ip)
                        ? getCountryFromIP(ip) : getCountryFromRequest(request),
                    ip, page.toString(), page.toString(),
                    body.site.domain, ua, unit.size, undefined, undefined, undefined, request.id,
                    false, undefined, true);
                if (!ad || !ad.click_url || !ad.rtb_bid_cpm || ad.rtb_bid_cpm < (imp.bidfloor || 0)) continue;
                const image = webUrl(ad.image_url);
                const target = webUrl(ad.target_url);
                const click = new URL(ad.click_url, base).toString();
                const impression = new URL('/impression', base);
                impression.searchParams.set('cid', ad.campaign_id);
                impression.searchParams.set('uid', ad.ad_unit_id);
                impression.searchParams.set('token', ad.impression_token);
                if (!image || !target || (imp.secure === 1 &&
                    (image.protocol !== 'https:' || base.protocol !== 'https:'))) continue;
                let adm: string | null = null;
                if (native) adm = nativeMarkup(native, ad, image.toString(), click, impression.toString());
                const nativeBid = Boolean(adm);
                if (!adm && bannerMatches) adm = bannerMarkup(ad.title, image.toString(), click, impression.toString(), w, h);
                if (!adm) continue;
                bids.push({ id: randomUUID(), impid: imp.id, price: ad.rtb_bid_cpm,
                    adm, adomain: [target.hostname], crid: ad.campaign_id, w, h, mtype: nativeBid ? 4 : 1 });
            }
            if (!bids.length) return reply.code(204).send();
            return reply.send({ id: body.id, bidid: randomUUID(), cur: 'INR',
                seatbid: [{ seat: 'zynclick', bid: bids }] });
        } catch (err) {
            request.log.error({ err }, 'RTB decision failed');
            return reply.code(503).send({ error: 'Bid service unavailable' });
        }
    });
}
