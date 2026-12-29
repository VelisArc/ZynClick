import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CampaignBillingModel, type PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { BANNER_ONLY_TARGET_URL } from '../constants/campaign';
import { getCreativePreflight, localCreativeFilename, summarizeCreativePreflight } from '../services/creative-preflight.service';

test('only exact configured origins and generated upload names resolve locally', () => {
    const name = '123-' + randomUUID() + '.webp';
    const origins = ['https://api.example.com'];
    assert.equal(localCreativeFilename('https://api.example.com/uploads/' + name, origins), name);
    for (const url of ['https://evil.example/uploads/' + name, 'https://api.example.com/uploads/../../secret',
        'https://api.example.com/uploads/other.webp']) assert.equal(localCreativeFilename(url, origins), null);
    assert.equal(summarizeCreativePreflight([{ code: 'x', status: 'UNKNOWN', message: '' }]), 'REVIEW');
    assert.equal(summarizeCreativePreflight([{ code: 'x', status: 'FAIL', message: '' }]), 'BLOCKED');
});

test('owned campaign preflight inspects actual local image and detects missing media', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zynclick-preflight-'));
    const originalDir = process.env.UPLOAD_DIR, originalOrigin = process.env.PUBLIC_API_URL;
    process.env.UPLOAD_DIR = dir;
    process.env.PUBLIC_API_URL = 'https://preflight.example';
    try {
        const name = '123-' + randomUUID() + '.webp';
        const image = await sharp({ create: { width: 300, height: 250, channels: 3,
            background: '#ffffff' } }).webp().toBuffer();
        await writeFile(join(dir, name), image);
        const campaign = { id: 'campaign', title: 'Sample offer', description: null,
            target_url: BANNER_ONLY_TARGET_URL, image_url: 'https://preflight.example/uploads/' + name,
            creative_payload: {}, budget: 100, spent: 0, bid_amount: 1, billing_model: CampaignBillingModel.CPM,
            platform: 'WEB', category: 'GENERAL',
            ad_size: '300x250', daily_impression_cap: null, start_date: null,
            end_date: new Date('2030-01-01T00:00:00Z'), schedule_mode: 'ONE_TIME' };
        const db = { campaign: { findFirst: async ({ where }: { where: { advertiser_id: string } }) =>
            where.advertiser_id === 'owner' ? campaign : null } } as unknown as PrismaClient;
        const now = new Date('2026-12-29T00:00:00Z');
        assert.equal(await getCreativePreflight('other', 'campaign', db, now), null);
        const report = await getCreativePreflight('owner', 'campaign', db, now);
        assert.equal(report?.readiness, 'READY');
        assert.equal(report?.asset.width, 300);
        campaign.image_url = 'https://preflight.example/uploads/123-' + randomUUID() + '.webp';
        assert.equal((await getCreativePreflight('owner', 'campaign', db, now))?.readiness, 'BLOCKED');
        campaign.image_url = 'https://external.example/image.webp';
        assert.equal((await getCreativePreflight('owner', 'campaign', db, now))?.readiness, 'REVIEW');
    } finally {
        if (originalDir === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = originalDir;
        if (originalOrigin === undefined) delete process.env.PUBLIC_API_URL; else process.env.PUBLIC_API_URL = originalOrigin;
        await rm(dir, { recursive: true, force: true });
    }
});
