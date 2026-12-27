import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { adServeRateLimit, checkBannedIP } from '../middleware/rateLimit';
import { validateQuery } from '../middleware/validate';
import { handleClick, recordViewableImpression, serveAd } from '../services/ad.service';
import { getClientIP, getCountryFromRequest, getDeviceType } from '../utils/helpers';

const ID_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const VISITOR_ID_PATTERN = /^[A-Za-z0-9_-]{12,96}$/;
const NETWORK_USER_KEY_PATTERN = /^[A-Za-z0-9_-]{12,160}$/;
const SLOT_PATTERN = /^[a-z0-9_.:-]{1,80}$/i;
const BOT_UA_PATTERN =
    /(bot|crawler|spider|headless|selenium|playwright|phantomjs|scrapy|python-requests|curl|wget|postmanruntime|go-http-client|axios|okhttp|java\/|libwww)/i;
const BROWSER_UA_PATTERN = /(chrome|chromium|safari|firefox|edg|opr|opera|webkit)/i;

function readHeaderValue(value: unknown): string {
    if (Array.isArray(value)) {
        return value.map((item) => String(item || '')).join(',').trim();
    }

    return String(value || '').trim();
}

function detectAutomatedTraffic(
    request: FastifyRequest
): { blocked: boolean; score: number; reasons: string[] } {
    const userAgent = readHeaderValue(request.headers['user-agent']);
    const acceptLanguage = readHeaderValue(request.headers['accept-language']);
    const secFetchSite = readHeaderValue(request.headers['sec-fetch-site']);
    const secFetchMode = readHeaderValue(request.headers['sec-fetch-mode']);
    const secFetchDest = readHeaderValue(request.headers['sec-fetch-dest']);
    const secChUa = readHeaderValue(request.headers['sec-ch-ua']);
    const origin = readHeaderValue(request.headers.origin);
    const referer = readHeaderValue(request.headers.referer);

    let score = 0;
    const reasons: string[] = [];

    if (!userAgent) {
        score += 5;
        reasons.push('missing_user_agent');
    } else if (BOT_UA_PATTERN.test(userAgent)) {
        score += 10;
        reasons.push('known_bot_user_agent');
    }

    const looksLikeBrowser = BROWSER_UA_PATTERN.test(userAgent);
    if (looksLikeBrowser && !secChUa) {
        score += 2;
        reasons.push('browser_without_sec_ch_ua');
    }

    if (!acceptLanguage) {
        score += 1;
        reasons.push('missing_accept_language');
    }

    if (!secFetchSite && !secFetchMode && !secFetchDest) {
        score += 1;
        reasons.push('missing_sec_fetch_headers');
    }

    if (!origin && !referer) {
        score += 1;
        reasons.push('missing_origin_referer');
    }

    return {
        blocked: score >= 8,
        score,
        reasons,
    };
}

const serveAdQuerySchema = z.object({
    unit: z.string().trim().regex(ID_TOKEN_PATTERN, 'Invalid ad unit ID').optional(),
    device: z
        .string()
        .optional()
        .transform((value) => value?.trim().toUpperCase())
        .refine(
            (value) => !value || ['MOBILE', 'DESKTOP', 'TABLET', 'ALL'].includes(value),
            'Invalid device type'
        ),
    platform: z
        .string()
        .optional()
        .transform((value) => value?.trim().toUpperCase())
        .refine((value) => !value || ['WEB', 'APP'].includes(value), 'Invalid inventory platform'),
    site_code: z.string().trim().min(8).max(64),
    size: z
        .string()
        .trim()
        .regex(/^\d{2,4}x\d{2,4}$/i, 'Invalid ad size')
        .optional(),
    slot: z.string().trim().regex(SLOT_PATTERN, 'Invalid slot').optional(),
    exclude: z.string().trim().max(2000).optional(),
    host: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9.-]+$/, 'Invalid host')
        .max(253)
        .optional(),
    vid: z.string().trim().regex(VISITOR_ID_PATTERN, 'Invalid visitor ID').optional(),
    nuid: z.string().trim().regex(NETWORK_USER_KEY_PATTERN, 'Invalid network user key').optional(),
    ctx: z.string().trim().max(2500).optional(),
    debug: z
        .string()
        .optional()
        .transform((value) => ['1', 'true', 'yes'].includes(String(value || '').toLowerCase())),
});

const clickQuerySchema = z.object({
    cid: z.string().trim().regex(ID_TOKEN_PATTERN, 'Invalid campaign ID'),
    uid: z.string().trim().regex(ID_TOKEN_PATTERN, 'Invalid ad unit ID').optional(),
    ctx: z.string().trim().min(16).max(4096).optional(),
    nuid: z.string().trim().regex(NETWORK_USER_KEY_PATTERN, 'Invalid network user key').optional(),
});

const impressionQuerySchema = z.object({
    cid: z.string().trim().regex(ID_TOKEN_PATTERN, 'Invalid campaign ID'),
    uid: z.string().trim().regex(ID_TOKEN_PATTERN, 'Invalid ad unit ID'),
    token: z.string().trim().min(32).max(4096),
    vid: z.string().trim().regex(VISITOR_ID_PATTERN, 'Invalid visitor ID').optional(),
    nuid: z.string().trim().regex(NETWORK_USER_KEY_PATTERN, 'Invalid network user key').optional(),
});

export default async function adRoutes(fastify: FastifyInstance) {
    const serveAdHandler = async (
        request: FastifyRequest,
        reply: FastifyReply
    ) => {
        try {
            const { unit, device, platform, site_code, host, vid, nuid, ctx, size, slot, debug } =
                request.query as z.infer<typeof serveAdQuerySchema>;
            const excludedCampaignIds = String((request.query as z.infer<typeof serveAdQuerySchema>).exclude || '')
                .split(',')
                .map((value) => value.trim())
                .filter((value) => ID_TOKEN_PATTERN.test(value))
                .slice(0, 20);

            const ip = getClientIP(request);
            const userAgent = request.headers['user-agent'];
            const detectedDevice = device || getDeviceType(userAgent);
            const country = getCountryFromRequest(request);
            const origin = request.headers.origin;
            const referer = request.headers.referer;
            const automationCheck = detectAutomatedTraffic(request);

            if (automationCheck.blocked) {
                request.log.warn(
                    {
                        ip,
                        score: automationCheck.score,
                        reasons: automationCheck.reasons,
                    },
                    'Blocked automated ad-serve request'
                );
                reply
                    .header('Cache-Control', 'no-store')
                    .header('Access-Control-Allow-Origin', '*')
                    .send({ success: true, data: null, message: 'No ad available' });
                return;
            }

            const ad = await serveAd(
                unit,
                detectedDevice,
                platform || 'WEB',
                site_code,
                ctx,
                country,
                ip,
                origin,
                referer,
                host,
                userAgent,
                size,
                slot,
                vid,
                nuid,
                request.id,
                debug,
                excludedCampaignIds
            );

            if (!ad) {
                reply
                    .header('Cache-Control', 'no-store')
                    .header('Access-Control-Allow-Origin', '*')
                    .send({ success: true, data: null, message: 'No ad available' });
                return;
            }

            reply
                .header('Cache-Control', 'no-store')
                .header('Access-Control-Allow-Origin', '*')
                .send({ success: true, data: ad });
        } catch (err) {
            request.log.error({ err }, 'Ad serve error');
            reply
                .header('Cache-Control', 'no-store')
                .header('Access-Control-Allow-Origin', '*')
                .send({ success: true, data: null, message: 'No ad available' });
        }
    };

    const serveAdConfig = {
        preHandler: [validateQuery(serveAdQuerySchema), checkBannedIP, adServeRateLimit],
    };
    fastify.get('/serve-ad', serveAdConfig, serveAdHandler);
    fastify.get('/ad-feed', serveAdConfig, serveAdHandler);

    fastify.get(
        '/impression',
        { preHandler: [validateQuery(impressionQuerySchema), checkBannedIP, adServeRateLimit] },
        async (request, reply) => {
            try {
                const { cid, uid, token, vid, nuid } = request.query as z.infer<
                    typeof impressionQuerySchema
                >;
                const ip = getClientIP(request);
                const userAgent = request.headers['user-agent'];
                const country = getCountryFromRequest(request);
                const automationCheck = detectAutomatedTraffic(request);

                if (automationCheck.blocked) {
                    request.log.warn(
                        {
                            ip,
                            score: automationCheck.score,
                            reasons: automationCheck.reasons,
                        },
                        'Blocked automated impression request'
                    );
                    reply.header('Access-Control-Allow-Origin', '*').status(204).send();
                    return;
                }

                await recordViewableImpression(cid, uid, token, ip, country, userAgent, vid, nuid);
                reply.header('Access-Control-Allow-Origin', '*').status(204).send();
            } catch (err) {
                request.log.warn({ err }, 'Impression tracking request failed');
                reply.header('Access-Control-Allow-Origin', '*').status(204).send();
            }
        }
    );

    fastify.get(
        '/click',
        { preHandler: [validateQuery(clickQuerySchema), checkBannedIP] },
        async (request, reply) => {
            try {
                const { cid } = request.query as z.infer<typeof clickQuerySchema>;
                const { uid } = request.query as z.infer<typeof clickQuerySchema>;
                const { ctx } = request.query as z.infer<typeof clickQuerySchema>;
                const { nuid } = request.query as z.infer<typeof clickQuerySchema>;

                const ip = getClientIP(request);
                const userAgent = request.headers['user-agent'];
                const referer = request.headers.referer;
                const country = getCountryFromRequest(request);
                const automationCheck = detectAutomatedTraffic(request);

                if (automationCheck.blocked) {
                    request.log.warn(
                        {
                            ip,
                            score: automationCheck.score,
                            reasons: automationCheck.reasons,
                        },
                        'Blocked automated ad-click request'
                    );
                    reply.status(204).send();
                    return;
                }

                const targetUrl = await handleClick(
                    cid,
                    uid,
                    ip,
                    country,
                    userAgent,
                    referer,
                    ctx,
                    nuid
                );

                if (!targetUrl) {
                    reply.status(404).send({
                        success: false,
                        message: 'Campaign not found or inactive',
                    });
                    return;
                }

                reply.redirect(targetUrl);
            } catch (err) {
                request.log.error({ err }, 'Click handler error');
                reply.status(500).send({
                    success: false,
                    message: 'Internal server error',
                });
            }
        }
    );

    const adScriptHandler = async (_request: FastifyRequest, reply: FastifyReply) => {
        const adScript = `
(function() {
  'use strict';
  function nodeTagName(node) {
    if (!node || !node.nodeName) return '';
    return String(node.nodeName).toUpperCase();
  }

  function mountContainer(script, container) {
    function hashString(input) {
      var hash = 0;
      var source = String(input || '');
      for (var i = 0; i < source.length; i += 1) {
        hash = ((hash << 5) - hash) + source.charCodeAt(i);
        hash |= 0;
      }
      return Math.abs(hash);
    }

    function buildNodeSignature(node) {
      if (!node) return '';
      var tag = nodeTagName(node).toLowerCase();
      var id = String(node.id || '').toLowerCase().slice(0, 40);
      var className = String(node.className || '')
        .toLowerCase()
        .replace(/\\s+/g, '.')
        .slice(0, 90);
      var text = String(node.textContent || '')
        .toLowerCase()
        .replace(/\\s+/g, ' ')
        .trim()
        .slice(0, 56);
      var siblingIndex = 0;
      var parent = node.parentElement;
      if (parent && parent.children) {
        for (var i = 0; i < parent.children.length; i += 1) {
          if (parent.children[i] === node) {
            siblingIndex = i;
            break;
          }
        }
      }
      return [tag, id, className, siblingIndex, text].join('|');
    }

    function placementHistoryKey() {
      var site = String(script.getAttribute('data-site-code') || '').slice(0, 64);
      if (!site) {
        try {
          var sourceUrl = new URL(script.src, location.href);
          site = String(
            sourceUrl.searchParams.get('site_code') ||
            sourceUrl.searchParams.get('sc') ||
            sourceUrl.searchParams.get('pub') ||
            sourceUrl.searchParams.get('client') ||
            sourceUrl.searchParams.get('publisher_id') ||
            'na'
          ).slice(0, 64);
        } catch (_err) {
          site = 'na';
        }
      }
      var slot = String(script.getAttribute('data-slot') || 'default').slice(0, 48);
      var path = String(location.pathname || '/').slice(0, 120);
      return 'zynclick:mount:v5:' + site + ':' + slot + ':' + path;
    }

    function readPlacementHistory(key) {
      try {
        var raw = window.sessionStorage ? window.sessionStorage.getItem(key) : null;
        if (!raw) return {};
        var parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch (_err) {
        return {};
      }
    }

    function writePlacementHistory(key, history) {
      try {
        if (!window.sessionStorage) return;
        window.sessionStorage.setItem(key, JSON.stringify(history || {}));
      } catch (_err) {
        // ignore storage failures
      }
    }

    function prunePlacementHistory(history, nowMs) {
      var next = history || {};
      Object.keys(next).forEach(function(signature) {
        var ts = Number(next[signature] || 0);
        if (!Number.isFinite(ts) || ts <= 0 || (nowMs - ts) > (45 * 60 * 1000)) {
          delete next[signature];
        }
      });
      return next;
    }

    function shuffleArray(items) {
      var list = Array.isArray(items) ? items.slice() : [];
      for (var i = list.length - 1; i > 0; i -= 1) {
        var swapIndex = Math.floor(Math.random() * (i + 1));
        var current = list[i];
        list[i] = list[swapIndex];
        list[swapIndex] = current;
      }
      return list;
    }

    function randomItem(items) {
      if (!items || !items.length) return null;
      return items[Math.floor(Math.random() * items.length)] || null;
    }

    function placementLaneIndex(node) {
      if (!node || typeof node.getBoundingClientRect !== 'function') return -1;
      var rect = node.getBoundingClientRect();
      var viewportW = Math.max(window.innerWidth || 0, 1);
      var center = rect.left + (rect.width / 2);
      if (!Number.isFinite(center)) return -1;
      var ratio = Math.max(0, Math.min(0.999, center / viewportW));
      return Math.max(0, Math.min(2, Math.floor(ratio * 3)));
    }

    function supportsLaneDiversity() {
      return Math.max(window.innerWidth || 0, 0) >= 960;
    }

    function nodeMeta(node) {
      if (!node || node.nodeType !== 1) return '';
      var id = String(node.id || '').toLowerCase();
      var className = String(node.className || '').toLowerCase();
      var role = String((node.getAttribute && node.getAttribute('role')) || '').toLowerCase();
      var ariaLabel = String((node.getAttribute && node.getAttribute('aria-label')) || '').toLowerCase();
      return [id, className, role, ariaLabel].join(' ');
    }

    function hasBlockedToken(node) {
      var source = nodeMeta(node);
      var text = String(node && node.textContent ? node.textContent : '')
        .toLowerCase()
        .replace(/\\s+/g, ' ')
        .trim()
        .slice(0, 280);
      var combined = (source + ' ' + text).trim();
      if (!combined) return false;
      if (/(zynclick|sponsored|ad-slot|ad-unit|footer|site-footer|legal|policy|copyright|terms|privacy|cookie|consent|nav|menu|header|drawer|popup|modal|dialog|breadcrumb|support|contact|about-us|all-rights-reserved|help-center|customer-care)/.test(combined)) {
        return true;
      }
      return /(all rights reserved|privacy policy|terms of service|cookie policy|support@|contact us|copyright)/.test(text);
    }

    function isBlockedZone(node) {
      if (!node) return false;
      if (hasBlockedToken(node)) return true;
      if (typeof node.closest !== 'function') return false;
      var blocked = node.closest('header, nav, footer, form, [aria-hidden="true"], .modal, .dialog, .cookie, .popup, .site-footer, .footer, .footer-col, .footer-links, .legal, .policy, .copyright, .breadcrumb, .drawer, [role="navigation"]');
      if (blocked) return true;
      return false;
    }

    function hasExistingAdNode(node) {
      if (!node) return false;
      if (node.classList && (node.classList.contains('zynclick-container') || node.classList.contains('zynclick-card'))) {
        return true;
      }
      if (typeof node.querySelector !== 'function') return false;
      return !!node.querySelector('.zynclick-container, .zynclick-card, [data-zynclick-mounted="1"]');
    }

    function documentHeight() {
      var body = document.body || { scrollHeight: 0 };
      var doc = document.documentElement || { scrollHeight: 0 };
      return Math.max(body.scrollHeight || 0, doc.scrollHeight || 0, window.innerHeight || 0, 800);
    }

    function nodeDocumentCenter(node) {
      if (!node || typeof node.getBoundingClientRect !== 'function') return Number.NaN;
      var rect = node.getBoundingClientRect();
      var viewportTop = window.scrollY || window.pageYOffset || 0;
      return rect.top + viewportTop + (rect.height / 2);
    }

    function minPlacementGap() {
      var docH = documentHeight();
      return Math.max(320, Math.min(920, docH * 0.26));
    }

    function placementZoneIndex(node) {
      var center = nodeDocumentCenter(node);
      var docH = Math.max(documentHeight(), 1);
      if (!Number.isFinite(center)) return -1;
      var ratio = Math.max(0, Math.min(0.999, center / docH));
      return Math.max(0, Math.min(5, Math.floor(ratio * 6)));
    }

    function placementClusterKey(node) {
      if (!node) return '';
      var anchor = typeof node.closest === 'function'
        ? node.closest('section, article, main, [role="main"], .content, .main-content, .page-content, #content, #main')
        : null;
      var target = anchor || node.parentElement || node;
      return buildNodeSignature(target);
    }

    function ensurePlacementState() {
      var state = container.__zynclickPlacementState;
      if (!state || typeof state !== 'object') {
        state = {
          usedSignatures: {},
          usedCenters: [],
          usedZones: [],
          usedLanes: [],
          usedClusters: {},
          primarySignature: '',
          primaryCenter: null,
          primaryZone: null,
          primaryLane: null,
          primaryCluster: ''
        };
        container.__zynclickPlacementState = state;
      }
      if (!state.usedSignatures || typeof state.usedSignatures !== 'object') {
        state.usedSignatures = {};
      }
      if (!Array.isArray(state.usedCenters)) {
        state.usedCenters = [];
      }
      if (!Array.isArray(state.usedZones)) {
        state.usedZones = [];
      }
      if (!Array.isArray(state.usedLanes)) {
        state.usedLanes = [];
      }
      if (!state.usedClusters || typeof state.usedClusters !== 'object') {
        state.usedClusters = {};
      }
      if (typeof state.primarySignature !== 'string') {
        state.primarySignature = '';
      }
      if (!(typeof state.primaryCenter === 'number' && Number.isFinite(state.primaryCenter)) && state.primaryCenter !== null) {
        state.primaryCenter = null;
      }
      if (!(typeof state.primaryZone === 'number' && Number.isFinite(state.primaryZone)) && state.primaryZone !== null) {
        state.primaryZone = null;
      }
      if (!(typeof state.primaryLane === 'number' && Number.isFinite(state.primaryLane)) && state.primaryLane !== null) {
        state.primaryLane = null;
      }
      if (typeof state.primaryCluster !== 'string') {
        state.primaryCluster = '';
      }
      return state;
    }

    function resetPlacementStateForRender() {
      var state = ensurePlacementState();
      state.usedSignatures = {};
      state.usedCenters = [];
      state.usedZones = [];
      state.usedLanes = [];
      state.usedClusters = {};
      if (state.primarySignature) {
        state.usedSignatures[state.primarySignature] = Date.now();
      }
      if (typeof state.primaryCenter === 'number' && Number.isFinite(state.primaryCenter)) {
        state.usedCenters.push(state.primaryCenter);
      }
      if (typeof state.primaryZone === 'number' && Number.isFinite(state.primaryZone)) {
        state.usedZones.push(state.primaryZone);
      }
      if (typeof state.primaryLane === 'number' && Number.isFinite(state.primaryLane)) {
        state.usedLanes.push(state.primaryLane);
      }
      if (state.primaryCluster) {
        state.usedClusters[state.primaryCluster] = Date.now();
      }
      return state;
    }

    function isReservedTarget(node, state) {
      if (!node || !state || typeof state !== 'object') return false;
      var signature = buildNodeSignature(node);
      return !!(signature && state.usedSignatures && state.usedSignatures[signature]);
    }

    function isClusterTaken(node, state) {
      if (!node || !state || !state.usedClusters) return false;
      var clusterKey = placementClusterKey(node);
      return !!(clusterKey && state.usedClusters[clusterKey]);
    }

    function isZoneCrowded(node, state) {
      if (!node || !state || !Array.isArray(state.usedZones) || state.usedZones.length === 0) {
        return false;
      }
      var zone = placementZoneIndex(node);
      if (zone < 0) return false;
      for (var i = 0; i < state.usedZones.length; i += 1) {
        var usedZone = Number(state.usedZones[i]);
        if (!Number.isFinite(usedZone)) continue;
        if (Math.abs(usedZone - zone) <= 1) {
          return true;
        }
      }
      return false;
    }

    function isLaneCrowded(node, state) {
      if (!supportsLaneDiversity()) return false;
      if (!node || !state || !Array.isArray(state.usedLanes) || state.usedLanes.length === 0) {
        return false;
      }
      var lane = placementLaneIndex(node);
      if (lane < 0) return false;
      for (var i = 0; i < state.usedLanes.length; i += 1) {
        if (Number(state.usedLanes[i]) === lane) {
          return true;
        }
      }
      return false;
    }

    function isCrowdedTarget(node, state) {
      if (!node || !state || !Array.isArray(state.usedCenters) || state.usedCenters.length === 0) {
        return false;
      }
      if (isClusterTaken(node, state) || isZoneCrowded(node, state) || isLaneCrowded(node, state)) {
        return true;
      }
      var center = nodeDocumentCenter(node);
      if (!Number.isFinite(center)) return false;
      var gap = minPlacementGap();
      for (var i = 0; i < state.usedCenters.length; i += 1) {
        var usedCenter = Number(state.usedCenters[i]);
        if (!Number.isFinite(usedCenter)) continue;
        if (Math.abs(usedCenter - center) < gap) {
          return true;
        }
      }
      return false;
    }

    function rememberPlacementTarget(node, state, isPrimary) {
      if (!node) return;
      var placementState = state || ensurePlacementState();
      var nowMs = Date.now();
      var signature = buildNodeSignature(node);
      if (signature) {
        placementState.usedSignatures[signature] = nowMs;
        var historyKey = placementHistoryKey();
        var history = prunePlacementHistory(readPlacementHistory(historyKey), nowMs);
        history[signature] = nowMs;
        writePlacementHistory(historyKey, history);
      }
      var clusterKey = placementClusterKey(node);
      if (clusterKey) {
        placementState.usedClusters[clusterKey] = nowMs;
      }
      var center = nodeDocumentCenter(node);
      if (Number.isFinite(center)) {
        placementState.usedCenters = placementState.usedCenters
          .filter(function(value) { return Number.isFinite(Number(value)); })
          .slice(-11);
        placementState.usedCenters.push(center);
      }
      var zone = placementZoneIndex(node);
      if (zone >= 0) {
        placementState.usedZones = placementState.usedZones
          .filter(function(value) { return Number.isFinite(Number(value)); })
          .slice(-11);
        placementState.usedZones.push(zone);
      }
      var lane = placementLaneIndex(node);
      if (lane >= 0) {
        placementState.usedLanes = placementState.usedLanes
          .filter(function(value) { return Number.isFinite(Number(value)); })
          .slice(-5);
        placementState.usedLanes.push(lane);
      }
      if (isPrimary) {
        placementState.primarySignature = signature || '';
        placementState.primaryCenter = Number.isFinite(center) ? center : null;
        placementState.primaryZone = zone >= 0 ? zone : null;
        placementState.primaryLane = lane >= 0 ? lane : null;
        placementState.primaryCluster = clusterKey || '';
      }
    }

    function isElementVisible(node) {
      if (!node || typeof node.getBoundingClientRect !== 'function') return false;
      var style = window.getComputedStyle(node);
      if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') < 0.08) {
        return false;
      }
      if (style.position === 'fixed' || style.position === 'sticky') {
        return false;
      }
      var rect = node.getBoundingClientRect();
      if (!rect || rect.width < 140 || rect.height < 90) return false;
      return true;
    }

    function isPreferredDocumentRegion(node) {
      if (!node || typeof node.getBoundingClientRect !== 'function') return false;
      var rect = node.getBoundingClientRect();
      var viewportTop = window.scrollY || window.pageYOffset || 0;
      var docH = documentHeight();
      var center = rect.top + viewportTop + (rect.height / 2);
      if (!Number.isFinite(center)) return false;
      if (center < (docH * 0.005)) return false;
      if (center > (docH * 0.975)) return false;
      return true;
    }

    function linkDensity(node) {
      if (!node) return 1;
      var rawText = String(node.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!rawText) return 1;
      var linkNodes = node.querySelectorAll ? node.querySelectorAll('a') : [];
      var linkChars = 0;
      for (var i = 0; i < linkNodes.length; i += 1) {
        linkChars += String(linkNodes[i].textContent || '').trim().length;
      }
      return linkChars / Math.max(rawText.length, 1);
    }

    function isLikelyContentNode(node) {
      if (!node || isBlockedZone(node)) return false;
      var text = String(node.textContent || '').replace(/\\s+/g, ' ').trim();
      var textLen = text.length;
      var linkCount = node.querySelectorAll ? node.querySelectorAll('a').length : 0;
      var headingCount = node.querySelectorAll ? node.querySelectorAll('h1,h2,h3,h4').length : 0;
      var paragraphCount = node.querySelectorAll ? node.querySelectorAll('p,li').length : 0;
      var mediaCount = node.querySelectorAll ? node.querySelectorAll('img,video,picture').length : 0;
      var density = linkDensity(node);
      if (linkCount >= 10 || density > 0.56) return false;
      if (hasBlockedToken(node)) return false;
      if (!isPreferredDocumentRegion(node)) return false;
      if (textLen < 42 && mediaCount === 0 && headingCount === 0) return false;
      if (textLen < 80 && paragraphCount === 0 && mediaCount === 0) return false;
      return true;
    }

    function canPlaceNear(node) {
      if (!node || !node.parentNode || isBlockedZone(node)) return false;
      if (hasExistingAdNode(node)) return false;
      if (!isLikelyContentNode(node)) return false;
      return isElementVisible(node);
    }

    function canPlaceOnSurface(node) {
      if (!node || !node.parentNode || isBlockedZone(node)) return false;
      if (hasExistingAdNode(node)) return false;
      if (!canAppendInsideTarget(node)) return false;
      if (!isElementVisible(node)) return false;
      if (hasTightContentLayout(node)) return false;
      var rect = node.getBoundingClientRect();
      if (!rect || rect.width < 260 || rect.height < 170) return false;
      return true;
    }

    function canAppendInsideTarget(target) {
      if (!target || typeof target.appendChild !== 'function') return false;
      var tag = nodeTagName(target);
      if (!tag) return false;
      var style = window.getComputedStyle ? window.getComputedStyle(target) : null;
      var targetDisplay = style ? String(style.display || '').toLowerCase() : '';
      var targetColumns = style ? Number(style.columnCount || '0') : 0;
      if (
        targetColumns > 1 ||
        /inline|contents/.test(targetDisplay)
      ) {
        return false;
      }
      if (/^(P|SPAN|A|H1|H2|H3|H4|H5|H6|STRONG|EM|LABEL|BUTTON|INPUT|TEXTAREA|SELECT|OPTION|IMG|VIDEO|PICTURE|SVG|CANVAS|TABLE|TBODY|THEAD|TR|TD|TH|UL|OL|LI)$/.test(tag)) {
        return false;
      }
      return true;
    }

    function isStructuredCardSurface(target) {
      if (!target) return false;
      var meta = nodeMeta(target);
      return /(card|panel|tile|widget|feature|spotlight|promo|benefit|service|support)/.test(meta);
    }

    function hasTightContentLayout(target) {
      if (!target || typeof target.getBoundingClientRect !== 'function') return false;
      var rect = target.getBoundingClientRect();
      var textLen = String(target.textContent || '').replace(/\\s+/g, ' ').trim().length;
      var mediaCount = target.querySelectorAll ? target.querySelectorAll('img,video,picture,svg,canvas').length : 0;
      var blockCount = target.children ? target.children.length : 0;
      if (rect.width < 300 || rect.height < 180) return true;
      if (isStructuredCardSurface(target) && rect.width < 560 && rect.height < 420) return true;
      if (mediaCount > 0 && blockCount <= 3 && textLen < 420) return true;
      return false;
    }

    function isTextHeavyPlacementTarget(target) {
      if (!target || !window.getComputedStyle) return false;
      var style = window.getComputedStyle(target);
      if (!style) return false;
      var display = String(style.display || '').toLowerCase();
      var columns = Number(style.columnCount || '0');
      if (/flex|grid|inline|table|contents/.test(display) || columns > 1) return false;
      if (isStructuredCardSurface(target)) return false;
      var rect = target.getBoundingClientRect();
      if (!rect || rect.width < 260 || rect.height < 130) return false;
      var textLen = String(target.textContent || '').replace(/\\s+/g, ' ').trim().length;
      var paragraphCount = target.querySelectorAll ? target.querySelectorAll('p,li,blockquote').length : 0;
      var headingCount = target.querySelectorAll ? target.querySelectorAll('h1,h2,h3,h4,h5,h6').length : 0;
      if (textLen < 180) return false;
      return paragraphCount >= 2 || (paragraphCount >= 1 && headingCount >= 1);
    }

    function findTextFlowAnchor(target) {
      if (!target || !target.children || !target.children.length) return null;
      var preferredTags = { H1: 1, H2: 1, H3: 1, H4: 1, P: 1, UL: 1, OL: 1, BLOCKQUOTE: 1, DIV: 1, SECTION: 1, ARTICLE: 1 };
      var candidates = [];
      for (var i = 0; i < target.children.length; i += 1) {
        var child = target.children[i];
        if (!child || child.nodeType !== 1) continue;
        if (hasExistingAdNode(child) || isBlockedZone(child)) continue;
        var tag = nodeTagName(child);
        if (!preferredTags[tag]) continue;
        if (!isElementVisible(child)) continue;
        candidates.push(child);
      }
      if (!candidates.length) return target.firstElementChild || null;
      var usable = candidates.filter(function(child) {
        var tag = nodeTagName(child);
        return !/^H[1-6]$/.test(tag);
      });
      return randomItem(usable.length ? usable : candidates) || target.firstElementChild || null;
    }

    function applyAdaptiveFlowStyles(target, node) {
      if (!target || !node || typeof target.getBoundingClientRect !== 'function') return false;
      var rect = target.getBoundingClientRect();
      if (!rect || rect.width < 280 || rect.height < 140) return false;
      if (hasTightContentLayout(target)) return false;
      var maxWidth = Math.max(220, Math.min(400, Math.round(overlayBaseMaxWidth() * 1.15)));
      var widthRatio =
        rect.width < 360
          ? 0.72
          : rect.width < 540
            ? 0.54
            : rect.width < 760
              ? 0.42
              : 0.34;
      var computedWidth = Math.round(rect.width * widthRatio);
      computedWidth = Math.max(180, Math.min(computedWidth, maxWidth, Math.max(180, Math.round(rect.width - 28))));
      var gap = Math.max(10, Math.min(18, Math.round(computedWidth * 0.06)));
      var direction = randomItem(['left', 'right']) || 'right';
      var marginValue = direction === 'left'
        ? ('8px ' + gap + 'px 14px 0')
        : ('8px 0 14px ' + gap + 'px');
      node.style.cssText = [
        'position:relative',
        'display:block',
        'float:' + direction,
        'clear:none',
        'width:min(' + computedWidth + 'px, calc(100% - 16px))',
        'max-width:' + computedWidth + 'px',
        'max-height:280px',
        'margin:' + marginValue,
        'padding:0',
        'border:0',
        'line-height:0',
        'background:transparent',
        'box-sizing:border-box',
        'z-index:2',
        'pointer-events:auto'
      ].join(';') + ';';
      node.setAttribute('data-zynclick-flow', direction);
      return true;
    }

    function mountInsideTextFlow(target, node) {
      if (!isTextHeavyPlacementTarget(target)) return false;
      if (!applyAdaptiveFlowStyles(target, node)) return false;
      var anchor = findTextFlowAnchor(target);
      if (!anchor || !anchor.parentNode || anchor.parentNode !== target) {
        target.insertBefore(node, target.firstChild);
        return true;
      }
      var tag = nodeTagName(anchor);
      if (/^H[1-6]$/.test(tag)) {
        target.insertBefore(node, anchor.nextSibling);
        return true;
      }
      target.insertBefore(node, anchor);
      return true;
    }

    function overlayBaseMaxWidth() {
      var raw = parseInt(script.getAttribute('data-max-width') || '420', 10);
      if (!Number.isFinite(raw)) raw = 420;
      raw = Math.min(1200, Math.max(220, raw));
      return Math.max(180, Math.min(340, Math.round(raw * 0.64)));
    }

    function overlayInsetPx(rect) {
      if (!rect) return 8;
      if (rect.width < 220 || rect.height < 150) return 6;
      if (rect.width < 360 || rect.height < 220) return 8;
      return 10;
    }

    function overlayGridPositions(rect, nodeWidth, estimatedHeight, inset) {
      if (!rect) return [];
      var maxLeft = Math.max(inset, Math.round(rect.width - nodeWidth - inset));
      var maxTop = Math.max(inset, Math.round(rect.height - estimatedHeight - inset));
      var sampleCount =
        rect.width >= 1100 || rect.height >= 900
          ? 26
          : rect.width >= 760 || rect.height >= 620
            ? 20
            : rect.width >= 440 || rect.height >= 320
              ? 14
              : 10;
      var positions = [];
      for (var idx = 0; idx < sampleCount; idx += 1) {
        var edgeBias = Math.random() < 0.42;
        var leftRange = Math.max(0, maxLeft - inset);
        var topRange = Math.max(0, maxTop - inset);
        var edgeBandX = Math.max(18, Math.round(leftRange * 0.24));
        var edgeBandY = Math.max(18, Math.round(topRange * 0.24));
        var left;
        var top;
        if (leftRange <= 0) {
          left = inset;
        } else if (edgeBias && Math.random() < 0.5) {
          left = Math.random() < 0.5
            ? inset + Math.round(Math.random() * edgeBandX)
            : maxLeft - Math.round(Math.random() * edgeBandX);
        } else {
          left = inset + Math.round(Math.random() * leftRange);
        }
        if (topRange <= 0) {
          top = inset;
        } else if (edgeBias && Math.random() < 0.5) {
          top = Math.random() < 0.5
            ? inset + Math.round(Math.random() * edgeBandY)
            : maxTop - Math.round(Math.random() * edgeBandY);
        } else {
          top = inset + Math.round(Math.random() * topRange);
        }
        positions.push({
          left: Math.max(inset, Math.min(maxLeft, left)),
          top: Math.max(inset, Math.min(maxTop, top))
        });
      }
      return shuffleArray(positions);
    }

    function overlayCenterBias(rect, inset, nodeWidth, estimatedHeight) {
      if (!rect) return [];
      var maxLeft = Math.max(inset, Math.round(rect.width - nodeWidth - inset));
      var maxTop = Math.max(inset, Math.round(rect.height - estimatedHeight - inset));
      var centerLeft = Math.max(inset, Math.min(maxLeft, Math.round((rect.width - nodeWidth) / 2)));
      var centerTop = Math.max(inset, Math.min(maxTop, Math.round((rect.height - estimatedHeight) / 2)));
      var options = [];
      if (rect.width >= 220) {
        options.push({ left: centerLeft, top: inset });
      }
      if (rect.height >= 180) {
        options.push({ left: inset, top: centerTop });
        if (rect.width > (nodeWidth + (inset * 2))) {
          options.push({ left: maxLeft, top: centerTop });
        }
      }
      if (rect.height > (estimatedHeight + (inset * 2))) {
        options.push({ left: centerLeft, top: maxTop });
      }
      return shuffleArray(options);
    }

    function ensureTargetPositionContext(target) {
      if (!target || !window.getComputedStyle) return;
      var style = window.getComputedStyle(target);
      if (!style) return;
      if (!style.position || style.position === 'static') {
        target.style.position = 'relative';
      }
    }

    function applyAdaptiveOverlayStyles(target, node) {
      if (!target || !node || typeof target.getBoundingClientRect !== 'function') return false;
      var rect = target.getBoundingClientRect();
      if (!rect || rect.width < 140 || rect.height < 90) return false;
      if (hasTightContentLayout(target)) return false;
      ensureTargetPositionContext(target);
      var inset = overlayInsetPx(rect);
      var maxWidth = overlayBaseMaxWidth();
      var widthRatio =
        rect.width < 220
          ? 0.72
          : rect.width < 340
            ? 0.56
            : rect.width < 520
              ? 0.44
              : 0.34;
      var computedWidth = Math.round(rect.width * widthRatio);
      computedWidth = Math.min(computedWidth, maxWidth, Math.max(140, Math.round(rect.width - (inset * 2))));
      computedWidth = Math.max(140, computedWidth);
      var estimatedHeight = Math.max(96, Math.min(240, Math.round(computedWidth * 0.66)));
      var positions = overlayGridPositions(rect, computedWidth, estimatedHeight, inset).concat(
        overlayCenterBias(rect, inset, computedWidth, estimatedHeight)
      );
      var chosen = randomItem(positions) || { left: inset, top: inset };
      var style = [
        'position:absolute',
        'z-index:2147481000',
        'width:' + computedWidth + 'px',
        'max-width:calc(100% - ' + (inset * 2) + 'px)',
        'max-height:min(260px, calc(100% - ' + (inset * 2) + 'px))',
        'margin:0',
        'padding:0',
        'border:0',
        'line-height:0',
        'background:transparent',
        'box-sizing:border-box',
        'pointer-events:auto'
      ];
      style.push('left:' + chosen.left + 'px', 'top:' + chosen.top + 'px');
      node.style.cssText = style.join(';') + ';';
      node.setAttribute('data-zynclick-overlay', '1');
      return true;
    }

    function canInsertAsSiblingTarget(target) {
      if (!target || !target.parentNode || !window.getComputedStyle) return false;
      var parentStyle = window.getComputedStyle(target.parentNode);
      var parentDisplay = String(parentStyle.display || '').toLowerCase();
      var parentColumns = Number(parentStyle.columnCount || '0');
      if (
        /flex|grid|inline|table/.test(parentDisplay) ||
        parentColumns > 1
      ) {
        return false;
      }
      return true;
    }

    function insertNearTarget(target, node) {
      if (!target || !target.parentNode) return false;
      if (isBlockedZone(target)) return false;
      if (hasExistingAdNode(target)) return false;

      var mode = String(script.getAttribute('data-insert') || 'auto').toLowerCase();
      if ((mode === 'auto' || mode === 'append') && canAppendInsideTarget(target)) {
        if (mountInsideTextFlow(target, node)) {
          return true;
        }
        if (!applyAdaptiveOverlayStyles(target, node)) {
          return false;
        }
        target.appendChild(node);
        return true;
      }
      if (mode === 'before') {
        target.parentNode.insertBefore(node, target);
        return true;
      }
      if (mode === 'append' && typeof target.appendChild === 'function') {
        target.appendChild(node);
        return true;
      }

      if (mode === 'auto' && !canInsertAsSiblingTarget(target)) {
        return false;
      }

      target.parentNode.insertBefore(node, target.nextSibling);
      return true;
    }

    function collectCandidates() {
      var unique = new Set();
      var result = [];
      var selectors = [
        String(script.getAttribute('data-auto-anchor-selector') || '').trim(),
        '[data-zynclick-content]',
        '[data-zynclick-anchor]',
        '.hero',
        '.hero-content',
        '.feature',
        '.feature-card',
        '.widget',
        '.widget-card',
        '.panel',
        '.tile',
        '.card',
        '.content-card',
        '.promo',
        '.spotlight',
        '.page > *',
        '.wrapper > *',
        '.site-main > *',
        '[class*="section"] > *',
        '[class*="content"] > *',
        '[class*="feature"] > *',
        '.sidebar > *',
        '[class*="sidebar"] > *',
        '[class*="grid"] > *',
        '[class*="layout"] > *',
        '[class*="container"] > *',
        '.left-column > *',
        '.right-column > *',
        '[class*="left-column"] > *',
        '[class*="right-column"] > *',
        '[class*="column"] > *',
        '[class*="col-"] > *',
        'body > main > *',
        'body > section',
        'body > article',
        'body > aside',
        'body > div',
        'main > div',
        'main > section',
        'main > article',
        'main > aside',
        'aside section',
        'aside article',
        'aside .widget',
        '[role="main"] article',
        '[role="main"] section',
        'main article',
        'main section',
        'section',
        'article',
        'main .content',
        '.main-content section',
        '.page-content section',
        '#content section',
        '#main section',
        '.content section',
        '.content article',
        '[data-section]',
        'div[class*="content"]',
        'div[class*="card"]',
        'div[class*="panel"]'
      ].filter(Boolean);

      var randomizedSelectors = shuffleArray(selectors);
      for (var i = 0; i < randomizedSelectors.length; i += 1) {
        var nodes = document.querySelectorAll(randomizedSelectors[i]);
        if (!nodes || nodes.length === 0) continue;
        var randomizedNodes = shuffleArray(Array.prototype.slice.call(nodes));
        for (var j = 0; j < randomizedNodes.length; j += 1) {
          var node = randomizedNodes[j];
          if (!canPlaceNear(node)) continue;
          if (hasExistingAdNode(node)) continue;
          if (unique.has(node)) continue;
          unique.add(node);
          result.push(node);
          if (result.length >= 120) return result;
        }
      }

      if (result.length === 0) {
        var paragraphs = shuffleArray(Array.prototype.slice.call(document.querySelectorAll('[role="main"] p, main p, article p, .content p, .main-content p, .page-content p, aside p, p')));
        for (var k = 0; k < paragraphs.length; k += 1) {
          var para = paragraphs[k];
          if (!canPlaceNear(para)) continue;
          if (hasExistingAdNode(para)) continue;
          if (String(para.textContent || '').trim().length < 100) continue;
          if (unique.has(para)) continue;
          unique.add(para);
          result.push(para);
          if (result.length >= 120) break;
        }
      }

      return shuffleArray(result);
    }

    function pickFallbackMainBlock() {
      var selectors = '[data-zynclick-content], [data-zynclick-anchor], .hero, .feature, .widget, .panel, .card, [class*="column"] > *, [class*="col-"] > *, aside section, aside article, [role="main"] section, [role="main"] div, main section, main article, main div, #main section, #content section, .main-content section, .page-content section, section, article, div';
      var nodes = document.querySelectorAll(selectors);
      if (!nodes || !nodes.length) return null;

      var viewportH = Math.max(window.innerHeight || 0, 720);
      var viewportTop = window.scrollY || window.pageYOffset || 0;
      var viewportCenter = viewportTop + (viewportH * 0.45);
      var docH = documentHeight();
      var fallbackNodes = [];
      var scanned = 0;

      for (var i = 0; i < nodes.length; i += 1) {
        if (scanned > 320) break;
        var node = nodes[i];
        scanned += 1;
        if (!node || isBlockedZone(node) || !isElementVisible(node)) continue;

        var rect = node.getBoundingClientRect();
        var docTop = rect.top + viewportTop;
        var center = docTop + (rect.height / 2);
        if (!Number.isFinite(center)) continue;
        if (center < 60) continue;
        if (center > (docH * 0.975)) continue;
        if (rect.width < 220 || rect.height < 110) continue;

        var textLen = String(node.textContent || '').replace(/\\s+/g, ' ').trim().length;
        var mediaCount = node.querySelectorAll ? node.querySelectorAll('img,video,picture').length : 0;
        if (textLen < 36 && mediaCount === 0) continue;
        if (hasBlockedToken(node)) continue;

        fallbackNodes.push(node);
      }

      return randomItem(shuffleArray(fallbackNodes));
    }

    function pickAvailableNode(nodes, placementState, predicate, strictSeparation) {
      if (!nodes || typeof nodes.length !== 'number') return null;
      var randomizedNodes = shuffleArray(Array.prototype.slice.call(nodes));
      var zoneRelaxed = null;
      var crowdedRelaxed = null;
      var relaxed = null;
      for (var i = 0; i < randomizedNodes.length; i += 1) {
        var node = randomizedNodes[i];
        if (!node) continue;
        if (predicate && !predicate(node)) continue;
        if (isReservedTarget(node, placementState)) continue;
        if (isClusterTaken(node, placementState)) {
          if (strictSeparation) continue;
          if (!relaxed) relaxed = node;
          continue;
        }
        if (isLaneCrowded(node, placementState)) {
          if (strictSeparation) continue;
          if (!zoneRelaxed) zoneRelaxed = node;
          continue;
        }
        if (isZoneCrowded(node, placementState)) {
          if (strictSeparation) continue;
          if (!zoneRelaxed) zoneRelaxed = node;
          continue;
        }
        if (isCrowdedTarget(node, placementState)) {
          if (strictSeparation) continue;
          if (!crowdedRelaxed) crowdedRelaxed = node;
          continue;
        }
        return node;
      }
      if (strictSeparation) return null;
      return zoneRelaxed || crowdedRelaxed || relaxed;
    }

    function pickSmartTarget(placementState, strictSeparation) {
      var candidates = collectCandidates();
      if (!candidates.length) return null;
      var nowMs = Date.now();
      var historyKey = placementHistoryKey();
      var history = prunePlacementHistory(readPlacementHistory(historyKey), nowMs);

      var randomizedCandidates = shuffleArray(candidates).map(function(node) {
        var signature = buildNodeSignature(node);
        var lastSeen = Number(history[signature] || 0);
        var age = lastSeen > 0 ? nowMs - lastSeen : Number.POSITIVE_INFINITY;
        return {
          node: node,
          signature: signature,
          age: age
        };
      });

      function pickPool(items, options) {
        return items.filter(function(item) {
          if (options.recentSafe && item.age <= 90 * 1000) return false;
          if (isReservedTarget(item.node, placementState)) return false;
          if (options.clusterSafe && isClusterTaken(item.node, placementState)) return false;
          if (options.laneSafe && isLaneCrowded(item.node, placementState)) return false;
          if (options.zoneSafe && isZoneCrowded(item.node, placementState)) return false;
          if (options.gapSafe && isCrowdedTarget(item.node, placementState)) return false;
          return true;
        });
      }

      var zoneDistinct = pickPool(randomizedCandidates, {
        recentSafe: true,
        clusterSafe: true,
        laneSafe: true,
        zoneSafe: true,
        gapSafe: true
      });
      var clusterSafeRecent = pickPool(randomizedCandidates, {
        recentSafe: true,
        clusterSafe: true,
        laneSafe: true,
        zoneSafe: false,
        gapSafe: true
      });
      var signatureSafeRecent = pickPool(randomizedCandidates, {
        recentSafe: true,
        clusterSafe: false,
        laneSafe: true,
        zoneSafe: false,
        gapSafe: true
      });
      var zoneDistinctAnyAge = randomizedCandidates.filter(function(item) {
        return !isReservedTarget(item.node, placementState) &&
          !isClusterTaken(item.node, placementState) &&
          !isLaneCrowded(item.node, placementState) &&
          !isZoneCrowded(item.node, placementState) &&
          !isCrowdedTarget(item.node, placementState);
      });
      var clusterSafeAnyAge = randomizedCandidates.filter(function(item) {
        return !isReservedTarget(item.node, placementState) &&
          !isClusterTaken(item.node, placementState) &&
          !isLaneCrowded(item.node, placementState) &&
          !isCrowdedTarget(item.node, placementState);
      });
      var signatureSafeAnyAge = randomizedCandidates.filter(function(item) {
        return !isReservedTarget(item.node, placementState) &&
          !isLaneCrowded(item.node, placementState) &&
          !isCrowdedTarget(item.node, placementState);
      });
      var usablePool =
        zoneDistinct.length > 0
          ? zoneDistinct
          : clusterSafeRecent.length > 0
            ? clusterSafeRecent
            : signatureSafeRecent.length > 0
              ? signatureSafeRecent
              : zoneDistinctAnyAge.length > 0
                ? zoneDistinctAnyAge
                : clusterSafeAnyAge.length > 0
                  ? clusterSafeAnyAge
                  : signatureSafeAnyAge.length > 0
                    ? signatureSafeAnyAge
                    : randomizedCandidates;
      if (strictSeparation) {
        usablePool =
          zoneDistinct.length > 0
            ? zoneDistinct
            : zoneDistinctAnyAge.length > 0
              ? zoneDistinctAnyAge
              : [];
      }
      var candidatePool = usablePool.length ? usablePool : randomizedCandidates;
      var picked = randomItem(candidatePool) || (strictSeparation ? null : randomItem(randomizedCandidates));
      if (strictSeparation && (!picked || !picked.node)) {
        return null;
      }
      return picked && picked.node ? picked : null;
    }

    function tryAutoMount(nodeOverride, placementState) {
      var mountNode = nodeOverride || container;
      var state = placementState || ensurePlacementState();
      var strictSeparation = mountNode !== container;
      var smartTarget = pickSmartTarget(state, strictSeparation);
      if (smartTarget && smartTarget.node && insertNearTarget(smartTarget.node, mountNode)) {
        rememberPlacementTarget(smartTarget.node, state, mountNode === container);
        return true;
      }

      var bodyAnchor = pickAvailableNode(
        document.querySelectorAll('[data-zynclick-content], [role="main"] section, [role="main"] article, [role="main"] div, main section, main article, main div, .main-content section, .page-content section, .page section, .wrapper > *, .site-main > *, #main section, #content section, body > main > *, body > section, body > article, body > aside, body > div, aside section, aside article, [class*="sidebar"] > *'),
        state,
        canPlaceNear,
        strictSeparation
      );
      if (bodyAnchor && insertNearTarget(bodyAnchor, mountNode)) {
        rememberPlacementTarget(bodyAnchor, state, mountNode === container);
        return true;
      }

      var fallbackMainBlock = pickAvailableNode(
        [pickFallbackMainBlock()].filter(Boolean),
        state,
        function(node) {
          return !!node && !isBlockedZone(node) && isElementVisible(node);
        },
        strictSeparation
      );
      if (fallbackMainBlock && insertNearTarget(fallbackMainBlock, mountNode)) {
        rememberPlacementTarget(fallbackMainBlock, state, mountNode === container);
        return true;
      }

      var fallbackContent = pickAvailableNode(
        document.querySelectorAll('[data-zynclick-content], [role="main"], main, #main, #content, .main-content, .page-content, article'),
        state,
        function(node) {
          return !isBlockedZone(node) && isElementVisible(node);
        },
        strictSeparation
      );
      if (fallbackContent && insertNearTarget(fallbackContent, mountNode)) {
        rememberPlacementTarget(fallbackContent, state, mountNode === container);
        return true;
      }

      var broadSurface = pickAvailableNode(
        document.querySelectorAll('[data-zynclick-content], [role="main"] > *, [role="main"] section, [role="main"] article, [role="main"] div, main > *, main section, main article, main div, .main-content > *, .page-content > *, .page > *, .wrapper > *, .site-main > *, body > main > *, body > section, body > article, body > aside, body > div, aside > *, [class*="column"] > *, [class*="sidebar"] > *, [class*="grid"] > *, [class*="layout"] > *'),
        state,
        canPlaceOnSurface,
        strictSeparation
      );
      if (broadSurface && insertNearTarget(broadSurface, mountNode)) {
        rememberPlacementTarget(broadSurface, state, mountNode === container);
        return true;
      }

      if (strictSeparation) {
        var relaxedSurface = pickAvailableNode(
          document.querySelectorAll('[data-zynclick-content], [role="main"] > *, main > *, .main-content > *, .page-content > *, .page > *, .wrapper > *, .site-main > *, body > main > *, body > section, body > article, body > aside, body > div, aside > *, [class*="column"] > *, [class*="sidebar"] > *'),
          state,
          canPlaceOnSurface,
          false
        );
        if (relaxedSurface && insertNearTarget(relaxedSurface, mountNode)) {
          rememberPlacementTarget(relaxedSurface, state, false);
          return true;
        }
      }

      var firstReadable = pickAvailableNode(
        document.querySelectorAll('main p, [role="main"] p, article p, .content p'),
        state,
        canPlaceNear,
        strictSeparation
      );
      if (firstReadable && insertNearTarget(firstReadable, mountNode)) {
        rememberPlacementTarget(firstReadable, state, mountNode === container);
        return true;
      }

      return false;
    }

    var placementState = ensurePlacementState();
    container.__zynclickTryAutoMount = function(nodeOverride) {
      return tryAutoMount(nodeOverride, placementState);
    };
    container.__zynclickResetPlacementState = function() {
      return resetPlacementStateForRender();
    };

    var mountSelector = String(script.getAttribute('data-mount-selector') || script.getAttribute('data-anchor') || '').trim();
    if (mountSelector) {
      var mountTarget = document.querySelector(mountSelector);
      if (mountTarget && !isBlockedZone(mountTarget) && insertNearTarget(mountTarget, container)) {
        rememberPlacementTarget(mountTarget, placementState, true);
        return;
      }
    }

    var placementMode = String(script.getAttribute('data-placement') || 'auto').toLowerCase();
    if (placementMode === 'inline' && (isBlockedZone(script) || isBlockedZone(script.parentNode))) {
      placementMode = 'auto';
    }

    var parent = script.parentNode;
    var parentTag = nodeTagName(parent);
    var canInlineMount =
      parent &&
      typeof parent.insertBefore === 'function' &&
      parentTag !== 'HEAD' &&
      !isBlockedZone(parent) &&
      !isBlockedZone(script);

    if (placementMode !== 'inline') {
      if (container.__zynclickTryAutoMount()) {
        return;
      }
    } else if (canInlineMount) {
      parent.insertBefore(container, script.nextSibling);
      rememberPlacementTarget(parent, placementState, true);
      return;
    }

    if (container.__zynclickTryAutoMount()) {
      return;
    }

    var mountRetryCount = 0;
    function retryMountLater() {
      if (container.isConnected) return;
      if (container.__zynclickTryAutoMount()) return;
      if (placementMode === 'inline' && canInlineMount) {
        parent.insertBefore(container, script.nextSibling);
        rememberPlacementTarget(parent, placementState, true);
        return;
      }
      mountRetryCount += 1;
      if (mountRetryCount < 16) {
        setTimeout(retryMountLater, 350);
      }
    }

    if (document.readyState === 'loading' || !document.body) {
      document.addEventListener('DOMContentLoaded', retryMountLater, { once: true });
      window.addEventListener('load', retryMountLater, { once: true });
      return;
    }

    setTimeout(retryMountLater, 120);
  }

  var scripts = document.querySelectorAll('script[data-site-code],script[data-publisher-id],script[src*="/delivery.js"],script[src*="/ad.js"],script[src*="/ads-sdk.js"]');
  scripts.forEach(function(script) {
    if (script.getAttribute('data-zynclick-init') === '1') return;
    script.setAttribute('data-zynclick-init', '1');

    var unitId = script.getAttribute('data-ad-unit');
    var siteCode = script.getAttribute('data-site-code') || script.getAttribute('data-publisher-id') || script.getAttribute('data-client') || '';
    if (!siteCode) {
      try {
        var srcUrl = new URL(script.src, window.location.href);
        var fromQuery =
          srcUrl.searchParams.get('site_code') ||
          srcUrl.searchParams.get('sc') ||
          srcUrl.searchParams.get('pub') ||
          srcUrl.searchParams.get('client') ||
          srcUrl.searchParams.get('publisher_id') ||
          '';
        var fromPathMatch = srcUrl.pathname.match(/\\/u\\/([a-z0-9_-]{8,96})\\.js$/i);
        var fromPath = fromPathMatch ? fromPathMatch[1] : '';
        siteCode = fromQuery || fromPath || '';
      } catch (_err) {
        siteCode = '';
      }
    }
    if (!siteCode) return;

    function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value));
    }

    function parseSizePair(raw, fallbackW, fallbackH) {
      var token = String(raw || '').trim();
      if (!/^\\d{2,4}x\\d{2,4}$/i.test(token)) {
        return { width: fallbackW, height: fallbackH };
      }
      var parts = token.toLowerCase().split('x');
      var width = parseInt(parts[0], 10);
      var height = parseInt(parts[1], 10);
      if (!Number.isFinite(width) || width < 50) width = fallbackW;
      if (!Number.isFinite(height) || height < 50) height = fallbackH;
      return { width: width, height: height };
    }

    function normalizeRefreshSeconds(raw, isFastMode) {
      var parsed = parseInt(String(raw || '0'), 10);
      if (!Number.isFinite(parsed) || parsed <= 0) return 0;
      if (isFastMode) {
        return clamp(parsed, 5, 120);
      }
      return clamp(parsed, 5, 86400);
    }

    var device = /Tablet|iPad|PlayBook|Silk/i.test(navigator.userAgent)
      ? 'TABLET'
      : /Mobile|Android|iPhone|iPod/i.test(navigator.userAgent)
        ? 'MOBILE'
        : 'DESKTOP';
    var platform = ((script.getAttribute('data-platform') || 'WEB').toUpperCase() === 'APP') ? 'APP' : 'WEB';
    var size = script.getAttribute('data-size') || '';
    var slot = script.getAttribute('data-slot') || '';
    var layout = String(script.getAttribute('data-layout') || '').toUpperCase();
    var placementMode = String(script.getAttribute('data-placement') || 'auto').toLowerCase();
    if (placementMode !== 'inline') placementMode = 'auto';
    var quantityAttr = script.getAttribute('data-ads-per-page');
    var hasExplicitQuantity = quantityAttr !== null && String(quantityAttr).trim() !== '';
    var quantity = parseInt(quantityAttr || '1', 10);
    var refreshSeconds = 0;
    var scrollHeight = String(script.getAttribute('data-scroll-height') || '64vh');
    var declaredSize = parseSizePair(size, 1200, 628);
    var placementScale = 0.8;
    var maxInlineWidth = parseInt(script.getAttribute('data-max-width') || '420', 10);
    if (!Number.isFinite(maxInlineWidth)) maxInlineWidth = 420;
    maxInlineWidth = clamp(maxInlineWidth, 220, 1400);
    var inlineWidth = Math.max(220, Math.round(maxInlineWidth * placementScale));
    var isVerticalSize = (declaredSize.height / Math.max(declaredSize.width, 1)) >= 1.4;
    var isScrollSlot = /scroll|feed|reel|short/i.test(slot);
    var isScrollLayout = layout === 'SCROLL' || isVerticalSize || isScrollSlot;
    var allowFastRefresh = platform === 'APP' && isScrollLayout;
    refreshSeconds = normalizeRefreshSeconds(script.getAttribute('data-refresh-seconds') || '0', allowFastRefresh);
    var allowMultiSlot = String(script.getAttribute('data-multi-slot') || 'false').toLowerCase() === 'true';
    if (!allowFastRefresh && platform === 'WEB' && !allowMultiSlot) {
      if (!window.__zynclickPageRegistry || typeof window.__zynclickPageRegistry !== 'object') {
        window.__zynclickPageRegistry = {};
      }
      var pageKey = String(siteCode || '').trim().toUpperCase() + '::' + String(location.pathname || '/');
      var existingPageLock = Number(window.__zynclickPageRegistry[pageKey] || 0);
      if (Number.isFinite(existingPageLock) && existingPageLock > 0 && (Date.now() - existingPageLock) < (5 * 60 * 1000)) {
        return;
      }
      window.__zynclickPageRegistry[pageKey] = Date.now();
    }
    if (!Number.isFinite(quantity) || quantity < 1) quantity = 1;
    if (quantity > 10) quantity = 10;
    var refreshTimer = null;
    var mountWaitAttempts = 0;
    var container = document.createElement('div');
    container.className = 'zynclick-container';
    container.setAttribute('data-zynclick-mounted', '1');
    container.setAttribute('data-site-code', String(siteCode || '').trim());
    function baseMountStyles(maxWidth) {
      return 'display:block;position:relative;overflow:visible;width:100%;max-width:' + maxWidth + 'px;min-height:0;margin:18px auto;padding:0;border:0;line-height:0;background:transparent;clear:both;flex:0 0 100%;grid-column:1 / -1;justify-self:center;align-self:start;';
    }
    container.style.cssText = baseMountStyles(inlineWidth);

    if (isScrollLayout) {
      container.style.cssText = 'display:block;position:relative;overflow-y:auto;overflow-x:hidden;max-width:' + Math.max(220, Math.round(Math.min(520, maxInlineWidth) * placementScale)) + 'px;width:100%;height:' + scrollHeight + ';scroll-snap-type:y mandatory;background:transparent;border-radius:14px;padding:4px;margin:18px auto;clear:both;flex:0 0 100%;grid-column:1 / -1;justify-self:center;align-self:start;';
    }
    mountContainer(script, container);

    function hasConsent() {
      var explicit = (script.getAttribute('data-consent') || '').toLowerCase();
      if (explicit === 'granted') return true;
      return /(?:^|;\\s*)zynclick_consent=1(?:;|$)/.test(document.cookie || '');
    }

    var categoryKeywordMap = {
      TECH: ['tech','code','laptop','software','ai','saas'],
      FINANCE: ['finance','loan','bank','upi','stock','crypto'],
      GAMING: ['game','esports','steam','xbox','ps5'],
      NEWS: ['news','headline','breaking','media'],
      EDUCATION: ['edu','course','study','school','college'],
      ENTERTAINMENT: ['movie','series','celebrity','entertainment'],
      LIFESTYLE: ['lifestyle','beauty','fashion','home'],
      HEALTH: ['health','wellness','medical','clinic'],
      TRAVEL: ['travel','flight','hotel','trip'],
      SPORTS: ['sports','football','cricket','tennis','nba'],
      ECOMMERCE: ['shop','cart','buy','store','checkout'],
      FOOD: ['food','restaurant','recipe','delivery']
    };

    function normalizeSearchTerm(raw) {
      return String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '');
    }

    function uniqueList(values, limit) {
      var seen = {};
      var output = [];
      for (var i = 0; i < values.length; i += 1) {
        var value = String(values[i] || '').trim();
        if (!value || seen[value]) continue;
        seen[value] = 1;
        output.push(value);
        if (output.length >= limit) break;
      }
      return output;
    }

    function inferInterestsFromTerms(terms) {
      var joined = terms.join(' ');
      var hits = [];
      Object.keys(categoryKeywordMap).forEach(function(cat){
        var keys = categoryKeywordMap[cat];
        if (keys.some(function(k){ return joined.indexOf(k) !== -1; })) hits.push(cat);
      });
      return hits.slice(0, 6);
    }

    function readSearchTermsFromUrl() {
      var terms = [];
      try {
        var params = new URLSearchParams(location.search || '');
        ['q','query','search','s','keyword','term'].forEach(function(key){
          var value = params.get(key);
          if (!value) return;
          terms = terms.concat(String(value).split(/[\\s,+/|;]+/g));
        });
      } catch (_err) {
        // ignore URL parsing errors
      }
      return uniqueList(terms.map(normalizeSearchTerm).filter(function(item){
        return item.length >= 2 && item.length <= 36;
      }), 8);
    }

    function readBehaviorProfile() {
      try {
        var raw = window.localStorage ? window.localStorage.getItem('zynclick_behavior_v2') : null;
        if (!raw) return { vector: {}, terms: [], updated_at: 0 };
        var parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return { vector: {}, terms: [], updated_at: 0 };
        var vector = parsed.vector && typeof parsed.vector === 'object' ? parsed.vector : {};
        var terms = Array.isArray(parsed.terms) ? parsed.terms : [];
        var updatedAt = Number(parsed.updated_at || 0);
        return {
          vector: vector,
          terms: terms,
          updated_at: Number.isFinite(updatedAt) ? updatedAt : 0
        };
      } catch (_err) {
        return { vector: {}, terms: [], updated_at: 0 };
      }
    }

    function writeBehaviorProfile(profile) {
      try {
        if (!window.localStorage) return;
        window.localStorage.setItem('zynclick_behavior_v2', JSON.stringify(profile));
      } catch (_err) {
        // ignore storage errors
      }
    }

    function updateBehaviorProfile(interests, searchTerms) {
      var profile = readBehaviorProfile();
      var now = Date.now();
      var elapsedHours = profile.updated_at > 0 ? Math.max(0, (now - profile.updated_at) / 3600000) : 0;
      var decay = Math.pow(0.5, elapsedHours / 120);
      var vector = {};
      Object.keys(profile.vector || {}).forEach(function(cat){
        var score = Number(profile.vector[cat] || 0) * decay;
        if (Number.isFinite(score) && score > 0.02) vector[cat] = Math.min(score, 1);
      });

      interests.forEach(function(cat){
        vector[cat] = Math.min(1, Number(vector[cat] || 0) + 0.14);
      });
      inferInterestsFromTerms(searchTerms).forEach(function(cat){
        vector[cat] = Math.min(1, Number(vector[cat] || 0) + 0.2);
      });

      var nextTerms = uniqueList((searchTerms || []).concat(Array.isArray(profile.terms) ? profile.terms : []), 16);
      var strength = Math.min(1, (Object.keys(vector).length * 0.12) + (nextTerms.length * 0.035));
      var compactVector = {};
      Object.keys(vector)
        .sort(function(a, b){ return Number(vector[b] || 0) - Number(vector[a] || 0); })
        .slice(0, 6)
        .forEach(function(cat){ compactVector[cat] = Number(Number(vector[cat] || 0).toFixed(4)); });

      var nextProfile = {
        vector: compactVector,
        terms: nextTerms,
        updated_at: now
      };
      writeBehaviorProfile(nextProfile);

      return {
        vector: compactVector,
        terms: nextTerms.slice(0, 8),
        history_strength: Number(strength.toFixed(4))
      };
    }

    function inferInterests() {
      if (!hasConsent()) return [];
      var cookieKeys = (document.cookie || '')
        .split(';')
        .map(function(x){ return x.trim().split('=')[0].toLowerCase(); })
        .filter(Boolean)
        .slice(0, 16);
      var text = (cookieKeys.join(' ') + ' ' + (location.pathname || '') + ' ' + (document.title || '')).toLowerCase();
      var hits = [];
      Object.keys(categoryKeywordMap).forEach(function(cat){
        var keys = categoryKeywordMap[cat];
        if (keys.some(function(k){ return text.indexOf(k) !== -1; })) hits.push(cat);
      });
      return hits.slice(0, 5);
    }

    function encodeContext() {
      try {
        var locale = String(navigator.language || '').trim();
        var timezone = '';
        try {
          timezone = String((Intl.DateTimeFormat && Intl.DateTimeFormat().resolvedOptions().timeZone) || '').trim();
        } catch (_tzErr) {
          timezone = '';
        }
        var consentGranted = hasConsent();
        if (!consentGranted) {
          return btoa(JSON.stringify({
            consent: false,
            interests: [],
            locale: locale,
            timezone: timezone
          }));
        }
        var searchTerms = readSearchTermsFromUrl();
        var inferredFromPage = inferInterests();
        var inferredFromSearch = inferInterestsFromTerms(searchTerms);
        var mergedInterests = uniqueList(inferredFromPage.concat(inferredFromSearch), 8);
        var behavior = updateBehaviorProfile(mergedInterests, searchTerms);
        var vectorInterests = Object.keys(behavior.vector || {});
        mergedInterests = uniqueList(mergedInterests.concat(vectorInterests), 8);
        var payload = JSON.stringify({
          interests: mergedInterests,
          search_terms: behavior.terms || searchTerms,
          profile_vector: behavior.vector || {},
          history_strength: behavior.history_strength || 0,
          consent: true,
          locale: locale,
          timezone: timezone
        });
        return btoa(payload);
      } catch (e) {
        return '';
      }
    }

    function isValidVisitorId(value) {
      return /^[A-Za-z0-9_-]{12,96}$/.test(String(value || '').trim());
    }

    function isValidNetworkUserKey(value) {
      return /^[A-Za-z0-9_-]{12,160}$/.test(String(value || '').trim());
    }

    function readCookieValue(name) {
      var token = String(name || '').trim();
      if (!token) return '';
      var cookie = String(document.cookie || '');
      var parts = cookie.split(';');
      for (var i = 0; i < parts.length; i += 1) {
        var item = parts[i].trim();
        if (!item) continue;
        var eq = item.indexOf('=');
        var key = eq >= 0 ? item.slice(0, eq).trim() : item;
        if (key !== token) continue;
        return eq >= 0 ? decodeURIComponent(item.slice(eq + 1)) : '';
      }
      return '';
    }

    function writeVisitorCookie(visitorId) {
      if (!isValidVisitorId(visitorId)) return;
      try {
        document.cookie =
          'zynclick_vid=' + encodeURIComponent(visitorId) +
          '; Max-Age=' + String(365 * 24 * 60 * 60) +
          '; Path=/; SameSite=Lax';
      } catch (_err) {
        // ignore cookie write errors
      }
    }

    function generateVisitorId() {
      var alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
      var length = 24;
      var output = '';
      try {
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
          var bytes = new Uint8Array(length);
          window.crypto.getRandomValues(bytes);
          for (var i = 0; i < bytes.length; i += 1) {
            output += alphabet.charAt(bytes[i] % alphabet.length);
          }
        }
      } catch (_err) {
        output = '';
      }
      if (!output) {
        var seed = String(Date.now()) + ':' + String(Math.random());
        for (var j = 0; j < length; j += 1) {
          var code = seed.charCodeAt(j % seed.length) + Math.floor(Math.random() * 53);
          output += alphabet.charAt(Math.abs(code) % alphabet.length);
        }
      }
      return output;
    }

    function getOrCreateVisitorId() {
      var explicit = String(script.getAttribute('data-visitor-id') || '').trim();
      if (isValidVisitorId(explicit)) {
        writeVisitorCookie(explicit);
        try {
          if (window.localStorage) window.localStorage.setItem('zynclick_vid', explicit);
        } catch (_err) {
          // ignore storage errors
        }
        return explicit;
      }

      var stored = '';
      try {
        stored = window.localStorage ? String(window.localStorage.getItem('zynclick_vid') || '').trim() : '';
      } catch (_err) {
        stored = '';
      }
      if (!isValidVisitorId(stored)) {
        stored = String(readCookieValue('zynclick_vid') || '').trim();
      }
      if (!isValidVisitorId(stored)) {
        stored = generateVisitorId();
      }
      if (!isValidVisitorId(stored)) {
        return '';
      }
      try {
        if (window.localStorage) window.localStorage.setItem('zynclick_vid', stored);
      } catch (_err) {
        // ignore storage errors
      }
      writeVisitorCookie(stored);
      return stored;
    }

    function deriveNetworkUserKey(visitorId) {
      var explicit = String(
        script.getAttribute('data-user-key') ||
        script.getAttribute('data-network-user-key') ||
        ''
      ).trim();
      if (isValidNetworkUserKey(explicit)) {
        return explicit;
      }
      if (!hasConsent()) {
        return '';
      }
      var seedParts = [
        String(visitorId || ''),
        String(navigator.userAgent || ''),
        String(navigator.language || ''),
        String(navigator.platform || ''),
        String((window.screen && window.screen.width) || 0) + 'x' + String((window.screen && window.screen.height) || 0),
        String(new Date().getTimezoneOffset()),
        String(navigator.hardwareConcurrency || 0),
        String(navigator.maxTouchPoints || 0)
      ];
      var seed = seedParts.join('|');
      var key = 'n_' + hashString(seed + ':a').toString(36) + hashString(seed + ':b').toString(36) + hashString(seed + ':c').toString(36);
      key = key.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 72);
      return isValidNetworkUserKey(key) ? key : '';
    }

    var debugMode = ['1', 'true', 'yes'].indexOf(String(script.getAttribute('data-debug') || '').toLowerCase()) !== -1;
    var scriptUrl;
    try {
      scriptUrl = new URL(script.src, window.location.href);
    } catch (_err) {
      return;
    }
    var apiBase = scriptUrl.origin + scriptUrl.pathname
      .replace(/\\/(?:ad|delivery|ads-sdk)\\.js$/i, '')
      .replace(/\\/u\\/[a-z0-9_-]{8,96}\\.js$/i, '');
    apiBase = apiBase.replace(/\\/+$/, '');
    var visitorId = getOrCreateVisitorId();
    var networkUserKey = deriveNetworkUserKey(visitorId);
    var context = encodeContext();
    var queryBase = 'device=' + device + '&platform=' + platform + '&site_code=' + encodeURIComponent(siteCode) + '&host=' + encodeURIComponent(location.hostname || '');
    if (unitId) queryBase += '&unit=' + encodeURIComponent(unitId);
    if (size) queryBase += '&size=' + encodeURIComponent(size);
    if (slot) queryBase += '&slot=' + encodeURIComponent(slot);
    if (visitorId) queryBase += '&vid=' + encodeURIComponent(visitorId);
    if (networkUserKey) queryBase += '&nuid=' + encodeURIComponent(networkUserKey);
    if (context) queryBase += '&ctx=' + encodeURIComponent(context);
    if (debugMode) queryBase += '&debug=1';

    function visibleRatio(node) {
      if (!node || typeof node.getBoundingClientRect !== 'function') return 0;
      var rect = node.getBoundingClientRect();
      if (!rect || rect.width <= 1 || rect.height <= 1) return 0;
      var viewW = Math.max(window.innerWidth || 0, 1);
      var viewH = Math.max(window.innerHeight || 0, 1);
      var left = Math.max(0, rect.left);
      var right = Math.min(viewW, rect.right);
      var top = Math.max(0, rect.top);
      var bottom = Math.min(viewH, rect.bottom);
      var visibleW = Math.max(0, right - left);
      var visibleH = Math.max(0, bottom - top);
      var visibleArea = visibleW * visibleH;
      var totalArea = Math.max(rect.width * rect.height, 1);
      return visibleArea / totalArea;
    }

    function isContainerVisible() {
      if (!container || !container.isConnected) return false;
      var style = window.getComputedStyle(container);
      if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
      return visibleRatio(container) >= 0.5;
    }

    function preloadImage(url) {
      return new Promise(function(resolve) {
        if (!url) {
          resolve(false);
          return;
        }
        var settled = false;
        var timer = setTimeout(function() {
          if (!settled) {
            settled = true;
            resolve(false);
          }
        }, 4500);
        var probe = new Image();
        probe.decoding = 'async';
        probe.onload = function() {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(true);
        };
        probe.onerror = function() {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(false);
        };
        probe.src = url;
      });
    }

    function isLikelyVideoUrl(url) {
      var source = String(url || '').toLowerCase();
      return /\\.(mp4|webm|ogg|m3u8)(\\?|#|$)/.test(source);
    }

    function buildVisualFallback(titleText) {
      var fallback = document.createElement('div');
      fallback.style.cssText = 'display:flex;align-items:center;justify-content:center;min-height:132px;padding:12px;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;color:#0f172a;text-align:center;line-height:1.4;font:600 14px/1.4 sans-serif;';
      if (titleText) {
        fallback.textContent = titleText;
      }
      return fallback;
    }

    function normalizeCreativeHostname(value) {
      var raw = String(value || '').trim().toLowerCase();
      if (!raw) return '';
      return raw.replace(/^https?:\\/\\//, '').replace(/^www\\./, '').split('/')[0].split(':')[0];
    }

    function isSelfPromotionalCreative(ad) {
      var currentHost = normalizeCreativeHostname(location.hostname || '');
      if (!currentHost) return false;
      var targetUrl = String(ad && ad.target_url || '').trim();
      if (!targetUrl) return false;
      try {
        var targetHost = normalizeCreativeHostname(new URL(targetUrl, location.href).hostname || '');
        return !!targetHost && targetHost === currentHost;
      } catch (_err) {
        return false;
      }
    }

    function normalizeCreativeFormat(value) {
      var normalized = String(value || '').trim().toUpperCase().replace(/[^A-Z_]+/g, '_');
      if (normalized === 'IN_ARTICLE') return 'IN_FEED';
      if (normalized === 'DISPLAY' || normalized === 'IN_FEED' || normalized === 'MULTIPLEX') return normalized;
      return 'DISPLAY';
    }

    function normalizeCreativeTextPosition(value) {
      var normalized = String(value || '').trim().toUpperCase();
      if (normalized === 'SIDE' || normalized === 'OVERLAY' || normalized === 'BELOW') return normalized;
      return 'AUTO';
    }

    function normalizeCreativeMediaFit(value) {
      return String(value || '').trim().toUpperCase() === 'COVER' ? 'cover' : 'contain';
    }

    function normalizeCreativeTheme(value) {
      var normalized = String(value || '').trim().toLowerCase();
      return normalized || 'sunrise';
    }

    function resolveCreativeTheme(theme) {
      switch (normalizeCreativeTheme(theme)) {
        case 'midnight':
          return { border: '#1f3a8a', surface: '#0f172a', text: '#f8fafc', muted: '#cbd5e1', accent: '#38bdf8', chip: 'rgba(15,23,42,0.78)' };
        case 'forest':
          return { border: '#15803d', surface: '#f0fdf4', text: '#14532d', muted: '#3f6212', accent: '#16a34a', chip: 'rgba(20,83,45,0.78)' };
        case 'ember':
          return { border: '#ea580c', surface: '#fff7ed', text: '#7c2d12', muted: '#9a3412', accent: '#f97316', chip: 'rgba(124,45,18,0.78)' };
        case 'aurora':
          return { border: '#0891b2', surface: '#ecfeff', text: '#164e63', muted: '#155e75', accent: '#06b6d4', chip: 'rgba(8,145,178,0.78)' };
        default:
          return { border: '#dbe7ff', surface: '#ffffff', text: '#0f172a', muted: '#475569', accent: '#2563eb', chip: 'rgba(15,23,42,0.76)' };
      }
    }

    function formatDisplayTargetUrl(targetUrl, fallbackText) {
      var raw = String(targetUrl || '').trim();
      if (raw) {
        try {
          var parsed = new URL(raw, location.href);
          var host = String(parsed.hostname || '').trim().replace(/^www[.]/i, '');
          if (host) {
            var cleanPath = String(parsed.pathname || '/').replace(/[/]+/g, '/').replace(/[/]$/, '');
            var pathSegments = cleanPath && cleanPath !== '/' ? cleanPath.split('/').filter(Boolean).slice(0, 2) : [];
            var candidate = 'https://' + host + (pathSegments.length ? '/' + pathSegments.join('/') : '');
            return candidate.length > 56 ? candidate.slice(0, 53) + '...' : candidate;
          }
        } catch (_err) {}
      }
      var fallback = String(fallbackText || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
      return fallback ? 'https://www.' + fallback.slice(0, 24) + '.com' : '';
    }

    function readCreativePayload(ad) {
      var payload = ad && ad.creative_payload && typeof ad.creative_payload === 'object' ? ad.creative_payload : {};
      var lockedTemplate = payload.locked_template && typeof payload.locked_template === 'object' ? payload.locked_template : {};
      var customWidth = parseInt(String(lockedTemplate.custom_width || payload.custom_width || ''), 10);
      var customHeight = parseInt(String(lockedTemplate.custom_height || payload.custom_height || ''), 10);
      var preferredSize =
        Number.isFinite(customWidth) && customWidth > 0 && Number.isFinite(customHeight) && customHeight > 0
          ? (String(customWidth) + 'x' + String(customHeight))
          : String(lockedTemplate.size_label || (ad && ad.ad_size ? ad.ad_size : size));
      var sizePair = parseSizePair(preferredSize, declaredSize.width, declaredSize.height);
      var assetMode = String(lockedTemplate.asset_mode || payload.asset_mode || '').trim().toUpperCase() === 'TEXT_ONLY'
        ? 'TEXT_ONLY'
        : 'MEDIA';
      var cardStyle = String(lockedTemplate.card_style || payload.card_style || '').trim().toLowerCase();
      var sponsorLabel = String(lockedTemplate.sponsor_label || payload.sponsor_label || '').trim() || 'Sponsored';
      var renderText = lockedTemplate.render_text !== false && payload.render_text !== false;
      var headline = renderText ? String(lockedTemplate.headline || payload.headline || '').trim() : '';
      var secondaryTitle = renderText ? String(lockedTemplate.secondary_title || payload.secondary_title || '').trim() : '';
      var description = renderText ? String(lockedTemplate.description || payload.description || '').trim() : '';
      var ctaLabel = renderText ? String(lockedTemplate.cta_label || payload.cta_label || '').trim() : '';
      var brandName = renderText ? String(lockedTemplate.brand_name || payload.brand_name || '').trim() : '';
      var displayUrl = String(lockedTemplate.display_url || payload.display_url || '').trim() || formatDisplayTargetUrl(ad && ad.target_url, brandName || headline || (ad && ad.title) || '');
      var normalizedCampaignTitle = String(ad && ad.title || '')
        .trim()
        .replace(/ +[(](web|app)[)]$/i, '')
        .toLowerCase();
      var normalizedHeadline = String(headline || '')
        .trim()
        .replace(/ +[(](web|app)[)]$/i, '')
        .toLowerCase();
      var legacyAutoText =
        payload.render_text === undefined &&
        !secondaryTitle &&
        !description &&
        !brandName &&
        normalizedHeadline &&
        normalizedHeadline === normalizedCampaignTitle &&
        (!ctaLabel || /^learn more$/i.test(ctaLabel));
      if (legacyAutoText) {
        headline = '';
        ctaLabel = '';
        renderText = false;
      }
      var formatKey = normalizeCreativeFormat(lockedTemplate.format_key || payload.primary_format || payload.ad_format);
      var imageOnly =
        !renderText ||
        !(headline || secondaryTitle || description || ctaLabel || brandName);
      var mediaFit = normalizeCreativeMediaFit(lockedTemplate.media_fit || payload.media_fit);
      if (imageOnly) {
        mediaFit = 'contain';
      }
      var lockRenderMode = String(payload.lock_render_mode || '').trim().toUpperCase();
      var lockedCanvasWidth = parseInt(String(lockedTemplate.locked_canvas_width || payload.locked_canvas_width || ''), 10);
      var lockedPoster =
        payload.template_lock === true ||
        lockRenderMode === 'POSTER_SCALE' ||
        !!lockedTemplate.version;
      if (!Number.isFinite(lockedCanvasWidth) || lockedCanvasWidth <= 0) {
        lockedCanvasWidth = sizePair.width < 220 ? Math.max(260, sizePair.width * 2) : sizePair.width;
      }
      if (lockedPoster) {
        mediaFit = 'contain';
      }
      return {
        sponsorLabel: sponsorLabel,
        assetMode: assetMode,
        cardStyle: cardStyle,
        displayUrl: displayUrl,
        headline: headline,
        secondaryTitle: secondaryTitle,
        description: description,
        ctaLabel: ctaLabel,
        brandName: brandName,
        formatKey: formatKey,
        layoutKey: String(lockedTemplate.layout_key || payload.layout || '').trim().toLowerCase(),
        textPosition: normalizeCreativeTextPosition(lockedTemplate.text_position || payload.text_position),
        mediaFit: mediaFit,
        theme: resolveCreativeTheme(lockedTemplate.preview_theme || payload.preview_theme),
        fontStack: String(lockedTemplate.font_stack || '-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif'),
        sizePair: sizePair,
        sizeLabel: String(sizePair.width) + 'x' + String(sizePair.height),
        lockedCanvasWidth: lockedCanvasWidth,
        lockRenderMode: lockRenderMode,
        lockedPoster: lockedPoster,
        renderText: renderText,
        imageOnly: imageOnly,
        selfPromotion: isSelfPromotionalCreative(ad)
      };
    }

    function createCreativeCardScaffold(ad) {
      var creative = readCreativePayload(ad);
      var isTextOnlyCreative = creative.assetMode === 'TEXT_ONLY';
      var cardRoot = document.createElement('div');
      var liveRenderWidth =
        creative.sizePair.width < 220
          ? Math.max(240, creative.sizePair.width * 2)
          : creative.sizePair.width;
      var posterOnly = !!creative.lockedPoster && !isTextOnlyCreative;
      var useSideLayout =
        !posterOnly &&
        !creative.imageOnly &&
        !isTextOnlyCreative &&
        creative.textPosition === 'SIDE' &&
        creative.sizePair.width >= 300 &&
        (creative.headline || creative.secondaryTitle || creative.description || creative.brandName || creative.ctaLabel);
      var topLine = document.createElement('div');
      var sponsorBadge = document.createElement('span');
      var mediaShell = document.createElement('div');
      var body = document.createElement('div');
      var contentRow = document.createElement('div');
      var descriptionNode = null;
      var shouldShowSponsor = !!creative.sponsorLabel;
      var isSearchTextCard = isTextOnlyCreative || String(creative.cardStyle || '').indexOf('search') !== -1;
      var borderColor = '#d7e1f0';
      var cardTextColor = '#132238';
      var cardMutedTextColor = '#5b6b82';
      var cardSurfaceColor = '#ffffff';
      var mediaSurfaceColor = '#f8fafc';
      var ctaSurfaceColor = '#0f172a';
      var boxShadow = 'none';

      if (isSearchTextCard) {
        shouldShowSponsor = true;
        borderColor = '#dbe2ea';
        cardTextColor = '#1f2937';
        cardMutedTextColor = '#64748b';
        mediaSurfaceColor = '#ffffff';
        ctaSurfaceColor = '#0f766e';
        boxShadow = '0 6px 18px rgba(15,23,42,0.08)';
      }

      cardRoot.style.cssText =
        'position:relative;display:block;width:' + String(creative.lockedPoster ? creative.lockedCanvasWidth : liveRenderWidth) + 'px;' +
        (creative.lockedPoster ? 'max-width:none;' : 'max-width:100%;') +
        'margin:0;overflow:hidden;' +
        (creative.imageOnly && !isSearchTextCard
          ? 'border:0;border-radius:0;background:transparent;box-shadow:none;'
          : 'border:1px solid ' + borderColor + ';border-radius:0;background:' + cardSurfaceColor + ';box-shadow:' + boxShadow + ';') +
        'font-family:' + creative.fontStack + ';line-height:1.4;color:' + cardTextColor + ';';

      mediaShell.style.cssText =
        'position:relative;display:flex;align-items:center;justify-content:center;width:100%;' +
        (creative.imageOnly ? 'background:transparent;' : 'background:' + mediaSurfaceColor + ';') +
        'overflow:hidden;';
      mediaShell.style.aspectRatio = String(creative.sizePair.width) + ' / ' + String(creative.sizePair.height);
      mediaShell.style.minHeight = '90px';

      topLine.style.cssText = isSearchTextCard
        ? 'display:flex;align-items:center;justify-content:flex-start;gap:8px;padding:10px 14px 0 14px;'
        : 'display:flex;align-items:center;justify-content:flex-start;gap:6px;padding:4px 6px 2px 6px;';

      contentRow.style.cssText = useSideLayout
        ? 'display:grid;grid-template-columns:minmax(0,1.02fr) minmax(132px,0.98fr);gap:0;align-items:stretch;'
        : 'display:block;';

      body.style.cssText = isSearchTextCard
        ? 'display:flex;flex-direction:column;gap:4px;padding:4px 14px 13px 14px;background:' + cardSurfaceColor + ';'
        : 'display:flex;flex-direction:column;gap:4px;padding:6px 8px 8px 8px;background:' + cardSurfaceColor + ';';

      sponsorBadge.textContent = isSearchTextCard ? 'Ad.' : creative.sponsorLabel;
      if (shouldShowSponsor) {
        sponsorBadge.style.cssText = isSearchTextCard
          ? 'display:inline-flex;align-items:center;padding:0;border-radius:0;background:transparent;color:#111827;font:700 13px/1.15 ' + creative.fontStack + ';letter-spacing:0;text-transform:none;'
          : 'display:inline-flex;align-items:center;padding:0;border-radius:0;background:transparent;color:' + cardMutedTextColor + ';font:600 10px/1.2 ' + creative.fontStack + ';letter-spacing:0;text-transform:none;';
        topLine.appendChild(sponsorBadge);
        if (isSearchTextCard && creative.displayUrl) {
          var displayUrlNode = document.createElement('span');
          displayUrlNode.style.cssText =
            'display:inline-flex;align-items:center;flex:1 1 auto;color:' + cardMutedTextColor + ';font:500 12px/1.25 ' + creative.fontStack + ';letter-spacing:0;word-break:break-word;';
          displayUrlNode.textContent = creative.displayUrl;
          topLine.appendChild(displayUrlNode);
        }
      }

      if (!posterOnly && creative.brandName) {
        var brandNode = document.createElement('div');
        brandNode.style.cssText = isSearchTextCard
          ? 'font:600 11px/1.2 ' + creative.fontStack + ';letter-spacing:0;text-transform:none;color:#475569;'
          : 'font:600 10px/1.2 ' + creative.fontStack + ';letter-spacing:0.01em;text-transform:none;color:' + cardMutedTextColor + ';';
        brandNode.textContent = creative.brandName;
        body.appendChild(brandNode);
      }
      if (!posterOnly && creative.headline) {
        var headlineNode = document.createElement('div');
        headlineNode.style.cssText = isSearchTextCard
          ? 'font:700 18px/1.16 ' + creative.fontStack + ';letter-spacing:-0.02em;color:#2563eb;'
          : 'font:700 12px/1.18 ' + creative.fontStack + ';letter-spacing:-0.01em;color:' + cardTextColor + ';';
        headlineNode.textContent = creative.headline;
        body.appendChild(headlineNode);
      }
      if (!posterOnly && creative.secondaryTitle) {
        var secondaryNode = document.createElement('div');
        secondaryNode.style.cssText = isSearchTextCard
          ? 'font:500 12px/1.35 ' + creative.fontStack + ';color:#475569;'
          : 'font:500 10px/1.35 ' + creative.fontStack + ';color:' + cardMutedTextColor + ';';
        secondaryNode.textContent = creative.secondaryTitle;
        body.appendChild(secondaryNode);
      }
      if (!posterOnly && creative.description) {
        descriptionNode = document.createElement('div');
        descriptionNode.style.cssText = isSearchTextCard
          ? 'font:500 13px/1.46 ' + creative.fontStack + ';color:#4b5563;white-space:normal;word-break:break-word;'
          : 'font:500 10px/1.4 ' + creative.fontStack + ';color:' + cardMutedTextColor + ';white-space:normal;word-break:break-word;';
        descriptionNode.textContent = creative.description;
        body.appendChild(descriptionNode);
      }
      if (!posterOnly && creative.ctaLabel) {
        var footer = document.createElement('div');
        var cta = document.createElement('span');
        footer.style.cssText = isSearchTextCard
          ? 'display:flex;align-items:center;justify-content:flex-start;padding-top:0;'
          : 'display:flex;align-items:center;justify-content:flex-start;padding-top:2px;';
        cta.style.cssText = isSearchTextCard
          ? 'display:inline-flex;align-items:center;justify-content:flex-start;min-height:0;padding:0;border-radius:0;background:transparent;color:' + ctaSurfaceColor + ';font:700 11px/1.25 ' + creative.fontStack + ';letter-spacing:0;'
          : 'display:inline-flex;align-items:center;justify-content:center;min-height:20px;padding:0 8px;border-radius:0;background:' + ctaSurfaceColor + ';color:#fff;font:700 10px/1 ' + creative.fontStack + ';letter-spacing:0;';
        cta.textContent = creative.ctaLabel;
        if (isSearchTextCard && descriptionNode) {
          cta.style.cssText += 'white-space:nowrap;margin-left:6px;';
          descriptionNode.appendChild(document.createTextNode(' '));
          descriptionNode.appendChild(cta);
        } else if (isSearchTextCard) {
          footer.style.cssText = 'display:flex;align-items:center;justify-content:flex-start;padding-top:0;';
          footer.appendChild(cta);
          body.appendChild(footer);
        } else {
          footer.appendChild(cta);
          body.appendChild(footer);
        }
      }

      if (creative.imageOnly || posterOnly) {
        if (shouldShowSponsor) {
          cardRoot.appendChild(topLine);
        }
        cardRoot.appendChild(mediaShell);
      } else {
        if (shouldShowSponsor) {
          cardRoot.appendChild(topLine);
        }
        if (isTextOnlyCreative) {
          if (body.childNodes.length) {
            cardRoot.appendChild(body);
          }
        } else if (useSideLayout) {
          contentRow.appendChild(mediaShell);
          contentRow.appendChild(body);
          cardRoot.appendChild(contentRow);
        } else {
          cardRoot.appendChild(mediaShell);
          if (body.childNodes.length) {
            cardRoot.appendChild(body);
          }
        }
      }
      if (!creative.imageOnly && !body.childNodes.length) {
        cardRoot.style.background = cardSurfaceColor;
      }

      return {
        root: cardRoot,
        mediaShell: mediaShell,
        creative: creative
      };
    }

    function trackViewableImpression(card, ad) {
      if (!card || !ad) return;
      var campaignId = String(ad.campaign_id || '').trim();
      var adUnitId = String(ad.ad_unit_id || '').trim();
      var impressionToken = String(ad.impression_token || '').trim();
      if (!campaignId || !adUnitId || !impressionToken) return;

      var tracked = false;
      var timer = null;
      var observer = null;

      function clearTimer() {
        if (!timer) return;
        clearTimeout(timer);
        timer = null;
      }

      function hasViewableCreative() {
        if (!card || !card.isConnected) return false;
        if (card.getAttribute('data-creative-ready') !== '1') return false;
        var rect = card.getBoundingClientRect();
        if (!rect || rect.width < 80 || rect.height < 60) return false;
        return true;
      }

      function pingImpression() {
        if (tracked) return;
        tracked = true;
        clearTimer();
        if (observer) observer.disconnect();
        var requestPath =
          '/impression?cid=' + encodeURIComponent(campaignId) +
          '&uid=' + encodeURIComponent(adUnitId) +
          '&token=' + encodeURIComponent(impressionToken);
        if (visitorId) {
          requestPath += '&vid=' + encodeURIComponent(visitorId);
        }
        if (networkUserKey) {
          requestPath += '&nuid=' + encodeURIComponent(networkUserKey);
        }
        fetch(apiBase + requestPath, {
          method: 'GET',
          credentials: 'omit',
          keepalive: true
        }).catch(function() {});
      }

      function schedulePing() {
        if (tracked || timer) return;
        timer = setTimeout(function() {
          timer = null;
          if (!hasViewableCreative()) {
            if (visibleRatio(card) >= 0.3 && document.visibilityState !== 'hidden') {
              schedulePing();
            }
            return;
          }
          if (visibleRatio(card) >= 0.5 && document.visibilityState !== 'hidden' && document.hasFocus()) {
            pingImpression();
            return;
          }
        }, 1000);
      }

      if (!('IntersectionObserver' in window)) {
        schedulePing();
        return;
      }

      observer = new IntersectionObserver(function(entries) {
        for (var i = 0; i < entries.length; i += 1) {
          var entry = entries[i];
          if (!entry) continue;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            schedulePing();
          } else {
            clearTimer();
          }
        }
      }, { threshold: [0, 0.5, 0.75, 1] });

      observer.observe(card);
      if (visibleRatio(card) >= 0.5) {
        schedulePing();
      }
    }

    function renderAdNode(ad) {
      var usingClickRoute = !!ad.click_url;
      var href = usingClickRoute ? (apiBase + ad.click_url) : (ad.target_url || '');
      if (usingClickRoute && href && networkUserKey && href.indexOf('nuid=') === -1) {
        href += (href.indexOf('?') === -1 ? '?' : '&') + 'nuid=' + encodeURIComponent(networkUserKey);
      }
      var clickable = !!href;
      var card = document.createElement('div');
      card.className = 'zynclick-card';
      card.setAttribute('data-creative-ready', '0');
      card.style.cssText = 'position:relative;display:block;overflow:hidden;border-radius:14px;background:transparent;max-width:100%;width:100%;';
      var wrapper = clickable ? document.createElement('a') : document.createElement('div');
      if (clickable) {
        wrapper.href = href;
        wrapper.target = '_blank';
        wrapper.rel = 'noopener sponsored';
      }
      wrapper.style.cssText = 'display:block;width:100%;text-decoration:none;color:inherit;line-height:1.4;';
      var creativeScaffold = createCreativeCardScaffold(ad);
      wrapper.appendChild(creativeScaffold.root);
      function syncCreativeScale() {
        if (!creativeScaffold || !creativeScaffold.root || !wrapper || !container) return;
        var naturalWidth =
          Number(
            creativeScaffold.creative &&
            (creativeScaffold.creative.lockedPoster
              ? creativeScaffold.creative.lockedCanvasWidth
              : creativeScaffold.creative.sizePair && creativeScaffold.creative.sizePair.width)
          ) || 0;
        if (!Number.isFinite(naturalWidth) || naturalWidth <= 0) return;
        var naturalHeight = creativeScaffold.root.offsetHeight || 0;
        if (!Number.isFinite(naturalHeight) || naturalHeight <= 0) return;
        var hostWidth = container.clientWidth || wrapper.clientWidth || naturalWidth;
        if (!Number.isFinite(hostWidth) || hostWidth <= 0) hostWidth = naturalWidth;
        var scale = Math.min(1, hostWidth / naturalWidth);
        if (!Number.isFinite(scale) || scale <= 0) scale = 1;
        wrapper.style.position = 'relative';
        wrapper.style.minHeight = String(Math.max(1, Math.ceil(naturalHeight * scale))) + 'px';
        creativeScaffold.root.style.position = 'absolute';
        creativeScaffold.root.style.top = '0';
        creativeScaffold.root.style.left = '0';
        creativeScaffold.root.style.transformOrigin = 'top left';
        creativeScaffold.root.style.transform = 'scale(' + String(scale) + ')';
      }
      var creativeReady = false;
      function markCreativeReady() {
        if (creativeReady) return;
        creativeReady = true;
        card.setAttribute('data-creative-ready', '1');
        syncCreativeScale();
      }
      function mountFallbackCreative() {
        if (creativeScaffold && creativeScaffold.creative && creativeScaffold.creative.assetMode === 'TEXT_ONLY') {
          markCreativeReady();
          return;
        }
        creativeScaffold.mediaShell.innerHTML = '';
        creativeScaffold.mediaShell.appendChild(buildVisualFallback(creativeScaffold.creative.sponsorLabel));
        markCreativeReady();
      }

      if (creativeScaffold.creative.assetMode === 'TEXT_ONLY') {
        markCreativeReady();
      } else if (ad.image_url && !ad.__image_preload_failed) {
        if (isLikelyVideoUrl(ad.image_url)) {
          var video = document.createElement('video');
          video.src = ad.image_url;
          video.autoplay = true;
          video.muted = true;
          video.loop = true;
          video.playsInline = true;
          video.preload = 'metadata';
          video.style.cssText =
            'display:block;border:0;width:100%;height:100%;object-fit:' + creativeScaffold.creative.mediaFit +
            ';background:#0f172a;';
          var videoSettled = false;
          var videoTimer = setTimeout(function() {
            if (videoSettled) return;
            videoSettled = true;
            mountFallbackCreative();
          }, 6500);
          video.onloadeddata = function() {
            if (videoSettled) return;
            videoSettled = true;
            clearTimeout(videoTimer);
            markCreativeReady();
          };
          video.onerror = function() {
            if (videoSettled) return;
            videoSettled = true;
            clearTimeout(videoTimer);
            mountFallbackCreative();
          };
          creativeScaffold.mediaShell.appendChild(video);
        } else {
          var img = document.createElement('img');
          img.src = ad.image_url;
          img.alt = ad.title || 'Advertisement';
          img.loading = 'lazy';
          img.decoding = 'async';
          img.style.cssText =
            'display:block;border:0;width:100%;height:100%;object-fit:' + creativeScaffold.creative.mediaFit +
            ';background:#f8fafc;';
          var imageSettled = false;
          var imageTimer = setTimeout(function() {
            if (imageSettled) return;
            imageSettled = true;
            mountFallbackCreative();
          }, 5500);
          img.onload = function() {
            if (imageSettled) return;
            imageSettled = true;
            clearTimeout(imageTimer);
            markCreativeReady();
          };
          img.onerror = function() {
            if (imageSettled) return;
            imageSettled = true;
            clearTimeout(imageTimer);
            mountFallbackCreative();
          };
          creativeScaffold.mediaShell.appendChild(img);
        }
      } else {
        mountFallbackCreative();
      }

      if (isScrollLayout) {
        wrapper.style.cssText += 'display:block;min-height:calc(' + scrollHeight + ' - 12px);margin:0 0 8px 0;scroll-snap-align:start;border-radius:14px;overflow:hidden;';
        card.style.cssText += 'margin:0 0 8px 0;';
      } else {
        card.style.cssText += 'margin:0;';
      }

      card.appendChild(wrapper);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', syncCreativeScale);
      }
      trackViewableImpression(card, ad);
      return card;
    }

    function applyRefreshFromResponse(ad) {
      refreshSeconds = normalizeRefreshSeconds(ad && ad.refresh_interval_seconds ? ad.refresh_interval_seconds : 0, allowFastRefresh);
    }

    function applyQuantityFromResponse(ad) {
      if (hasExplicitQuantity) return;
      var fromResponse = parseInt(ad && ad.ads_per_page ? ad.ads_per_page : 0, 10);
      if (!Number.isFinite(fromResponse) || fromResponse < 1) return;
      quantity = clamp(fromResponse, 1, 10);
    }

    function scheduleNextLoad() {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      if (!refreshSeconds || refreshSeconds <= 0) return;
      refreshTimer = setTimeout(function() {
        if (!isContainerVisible()) {
          scheduleNextLoad();
          return;
        }
        loadAndRenderAds();
      }, refreshSeconds * 1000);
    }

    function getGlobalSeenStore() {
      if (!window.__zynclickSeenCampaigns || typeof window.__zynclickSeenCampaigns !== 'object') {
        window.__zynclickSeenCampaigns = {};
      }
      return window.__zynclickSeenCampaigns;
    }

    var seenCampaignWindowMs = 24 * 60 * 60 * 1000;
    var seenCampaignCooldownMs = 6 * 60 * 60 * 1000;
    var seenCampaignMaxViewsPerDay = 2;

    function readGlobalSeenCampaignIds() {
      var nowMs = Date.now();
      var store = getGlobalSeenStore();
      var ids = [];
      Object.keys(store).forEach(function(campaignId) {
        var entry = store[campaignId];
        var timestamps = [];
        if (typeof entry === 'number') {
          timestamps = [entry];
        } else if (entry && Array.isArray(entry.timestamps)) {
          timestamps = entry.timestamps
            .map(function(value) { return Number(value || 0); })
            .filter(function(value) { return Number.isFinite(value) && value > 0; });
        }
        timestamps = timestamps.filter(function(value) {
          return (nowMs - value) <= seenCampaignWindowMs;
        });
        if (!timestamps.length) {
          delete store[campaignId];
          return;
        }
        timestamps.sort(function(a, b) { return b - a; });
        store[campaignId] = { timestamps: timestamps };
        var latestTs = timestamps[0];
        if ((nowMs - latestTs) < seenCampaignCooldownMs || timestamps.length >= seenCampaignMaxViewsPerDay) {
          ids.push(campaignId);
        }
      });
      return ids.slice(0, 20);
    }

    function markGlobalSeenCampaign(campaignId) {
      var id = String(campaignId || '').trim();
      if (!id) return;
      var store = getGlobalSeenStore();
      var nowMs = Date.now();
      var entry = store[id];
      var timestamps = [];
      if (typeof entry === 'number') {
        timestamps = [entry];
      } else if (entry && Array.isArray(entry.timestamps)) {
        timestamps = entry.timestamps
          .map(function(value) { return Number(value || 0); })
          .filter(function(value) { return Number.isFinite(value) && value > 0; });
      }
      timestamps = timestamps.filter(function(value) {
        return (nowMs - value) <= seenCampaignWindowMs;
      });
      timestamps.push(nowMs);
      timestamps.sort(function(a, b) { return b - a; });
      store[id] = { timestamps: timestamps.slice(0, seenCampaignMaxViewsPerDay + 4) };
    }

    function fetchFromServePaths(extraQuery) {
      // Keep explicit '/serve-ad?' marker for release health checks and observability probes.
      var paths = ['/serve-ad?', '/ad-feed?'];
      var idx = 0;
      function tryNext() {
        if (idx >= paths.length) return Promise.resolve(null);
        var path = paths[idx++];
        var finalQuery = queryBase + (extraQuery ? ('&' + extraQuery) : '');
        var requestPath = path.indexOf('?') !== -1 ? (path + finalQuery) : (path + '?' + finalQuery);
        return fetch(apiBase + requestPath, { credentials: 'omit' })
          .then(function(r) { return r.json(); })
          .then(function(res) {
            if (res && res.success) return res;
            return tryNext();
          })
          .catch(function() { return tryNext(); });
      }
      return tryNext();
    }

    function fetchOneAd(maxAttempts, excludedCampaignIds) {
      var tries = 0;
      var allowedAttempts = Math.max(1, Number(maxAttempts || 3));
      var excludeList = Array.isArray(excludedCampaignIds)
        ? excludedCampaignIds
            .map(function(value) { return String(value || '').trim(); })
            .filter(function(value) { return value.length > 0; })
            .slice(0, 20)
        : [];
      var extraQuery = excludeList.length ? ('exclude=' + encodeURIComponent(excludeList.join(','))) : '';
      function attempt() {
        tries += 1;
        return fetchFromServePaths(extraQuery)
          .then(function(res) {
            if (!(res && res.success && res.data)) {
              return tries < allowedAttempts ? attempt() : null;
            }
            if (!res.data.image_url) {
              return res;
            }
            if (isLikelyVideoUrl(res.data.image_url)) {
              return res;
            }
            return preloadImage(res.data.image_url).then(function(ok) {
              if (ok) return res;
              res.data.__image_preload_failed = true;
              return res;
            });
          })
          .catch(function() {
            return tries < allowedAttempts ? attempt() : null;
          });
      }
      return attempt();
    }

    var extraHosts = [];
    function clearExtraHosts() {
      for (var i = 0; i < extraHosts.length; i += 1) {
        var host = extraHosts[i];
        if (host && host.parentNode) {
          host.parentNode.removeChild(host);
        }
      }
      extraHosts = [];
    }

    function createAdHostContainer() {
      var host = document.createElement('div');
      host.className = 'zynclick-container zynclick-container-extra';
      host.setAttribute('data-zynclick-mounted', '1');
      host.setAttribute('data-site-code', String(siteCode || '').trim());
      host.style.cssText = baseMountStyles(inlineWidth);
      return host;
    }

    var isLoadingAds = false;
    function loadAndRenderAds() {
      if (isLoadingAds) return;
      isLoadingAds = true;
      if (!container || !container.isConnected) {
        isLoadingAds = false;
        return;
      }
      var hadExistingContent = container.childNodes && container.childNodes.length > 0;
      if (!hadExistingContent) {
        for (var existingIndex = 0; existingIndex < extraHosts.length; existingIndex += 1) {
          var existingHost = extraHosts[existingIndex];
          if (existingHost && existingHost.parentNode) {
            hadExistingContent = true;
            break;
          }
        }
      }
      function resolvedTargetCount() {
        return clamp(quantity, 1, 10);
      }
      var excludedIds = readGlobalSeenCampaignIds();
      var seenIds = {};
      var results = [];
      var attempts = 0;
      var maxAttempts = 60;

      function collectNext() {
        if (results.length >= resolvedTargetCount() || attempts >= maxAttempts) {
          return Promise.resolve(results);
        }
        attempts += 1;
        return fetchOneAd(3, excludedIds).then(function(res) {
          if (res && res.success && res.data) {
            applyRefreshFromResponse(res.data);
            applyQuantityFromResponse(res.data);
            var campaignId = String(res.data.campaign_id || '').trim();
            if (campaignId && res.data.__image_preload_failed) {
              seenIds[campaignId] = true;
              excludedIds.push(campaignId);
              excludedIds = excludedIds.slice(-20);
              return collectNext();
            }
            if (campaignId && !seenIds[campaignId]) {
              seenIds[campaignId] = true;
              excludedIds.push(campaignId);
              excludedIds = excludedIds.slice(-20);
              markGlobalSeenCampaign(campaignId);
              results.push(res);
            }
          }
          if (results.length >= resolvedTargetCount()) {
            return results;
          }
          return collectNext();
        }).catch(function() {
          return collectNext();
        });
      }

      collectNext().then(function(results) {
        if (!results || !results.length) {
          clearExtraHosts();
          container.innerHTML = '';
          if (debugMode) {
            container.style.display = 'block';
            container.style.cssText += 'min-height:44px;padding:10px;background:#fff3cd;color:#6a4f00;border:1px solid #ffe69c;font:12px/1.4 sans-serif;';
            container.textContent = 'No ad available right now. Check campaign status, budget, policy approval, and site-code installation.';
          } else {
            container.style.display = 'none';
          }
          isLoadingAds = false;
          scheduleNextLoad();
          return;
        }
        if (typeof container.__zynclickResetPlacementState === 'function') {
          container.__zynclickResetPlacementState();
        }
        clearExtraHosts();
        container.innerHTML = '';
        var rendered = 0;
        var lastMessage = '';
        var renderTargetCount = resolvedTargetCount();
        var distributeAcrossSlots = !isScrollLayout && renderTargetCount > 1;
        var mountExtra = typeof container.__zynclickTryAutoMount === 'function'
          ? container.__zynclickTryAutoMount
          : null;
        results.forEach(function(res) {
          if (res && res.message && !res.data) lastMessage = String(res.message);
          if (!(res && res.success && res.data)) return;
          applyRefreshFromResponse(res.data);
          applyQuantityFromResponse(res.data);
          var card = renderAdNode(res.data);
          if (!card) return;
          if (rendered === 0 || !distributeAcrossSlots || !mountExtra) {
            container.appendChild(card);
            rendered += 1;
            return;
          }

          var host = createAdHostContainer();
          host.appendChild(card);
          var mounted = false;
          try {
            mounted = !!mountExtra(host);
          } catch (_err) {
            mounted = false;
          }
          if (mounted) {
            extraHosts.push(host);
            rendered += 1;
            return;
          }

          if (debugMode) {
            lastMessage = 'Ad fill found, but page did not expose enough separated placement zones for multi-slot delivery.';
          }
        });
        if (rendered === 0 && container.textContent === '') {
          if (debugMode) {
            container.style.display = 'block';
            container.style.cssText += 'min-height:44px;padding:10px;background:#fff3cd;color:#6a4f00;border:1px solid #ffe69c;font:12px/1.4 sans-serif;';
            container.textContent = lastMessage || 'No ad available right now. Check campaign status, budget, policy approval, and site-code installation.';
          } else {
            container.style.display = 'none';
          }
        } else {
          container.style.display = 'block';
        }
        isLoadingAds = false;
        scheduleNextLoad();
      }).catch(function() {
        isLoadingAds = false;
        scheduleNextLoad();
      });
    }

    function loadWhenVisible() {
      if (!container || !container.isConnected) {
        mountWaitAttempts += 1;
        if (mountWaitAttempts > 28) {
          return;
        }
        setTimeout(loadWhenVisible, 280);
        return;
      }
      mountWaitAttempts = 0;
      if (isScrollLayout) {
        var scrollDepth = window.scrollY || window.pageYOffset || 0;
        if (scrollDepth < 140) {
          var waitedForScroll = false;
          var onScrollReady = function() {
            if (waitedForScroll) return;
            var nextDepth = window.scrollY || window.pageYOffset || 0;
            if (nextDepth < 140) return;
            waitedForScroll = true;
            window.removeEventListener('scroll', onScrollReady);
            loadWhenVisible();
          };
          window.addEventListener('scroll', onScrollReady, { passive: true });
          return;
        }
      }
      if (isContainerVisible()) {
        loadAndRenderAds();
        return;
      }
      if (!('IntersectionObserver' in window)) {
        var fallbackPoll = setInterval(function() {
          if (!container || !container.isConnected) {
            clearInterval(fallbackPoll);
            return;
          }
          if (isContainerVisible()) {
            clearInterval(fallbackPoll);
            loadAndRenderAds();
          }
        }, 1500);
        return;
      }

      var started = false;
      var observer = new IntersectionObserver(function(entries) {
        for (var i = 0; i < entries.length; i += 1) {
          if (entries[i].isIntersecting && entries[i].intersectionRatio >= 0.5) {
            if (started) return;
            started = true;
            observer.disconnect();
            loadAndRenderAds();
            return;
          }
        }
      }, { root: null, rootMargin: '0px', threshold: [0, 0.5, 0.75, 1] });
      observer.observe(container);
    }

    loadWhenVisible();
  });
})();
`;

        reply
            .header('Content-Type', 'application/javascript; charset=utf-8')
            .header('Cache-Control', 'no-store, max-age=0, must-revalidate')
            .header('Access-Control-Allow-Origin', '*')
            .header('Cross-Origin-Resource-Policy', 'cross-origin')
            .send(adScript);
    };

    fastify.get('/ad.js', adScriptHandler);
    fastify.get('/ads.js', adScriptHandler);
    fastify.get('/delivery.js', adScriptHandler);
    fastify.get('/ads-sdk.js', adScriptHandler);
}
