const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, readFileSync, unlinkSync, rmdirSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawn } = require('node:child_process');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createServer } = require('node:net');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const test = require('node:test');
const { createHmac, randomUUID } = require('node:crypto');
const applyTestMigrations = require('./test-support/apply-migrations.cjs');

test('API starts against D1 HTTP and supports registration and login', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zynclick-d1-test-'));
  const file = join(dir, 'test.db');
  const db = new DatabaseSync(file);
  applyTestMigrations(db);
  db.close();
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, [
    '--require', join(__dirname, 'test-support/mock-cloudflare.cjs'),
    resolve(__dirname, '../../apps/api/dist/server.js'),
  ], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1',
      DATABASE_PROVIDER: 'd1', CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
      CLOUDFLARE_DATABASE_ID: '142232a7-0bf7-4ec6-94d2-0c19ef2f7dd5',
      CLOUDFLARE_D1_TOKEN: 'test', ZYNCLICK_TEST_D1_FILE: file,
      JWT_SECRET: 'test-only-jwt-secret-0123456789abcdef',
      RECOVERY_API_KEY_SECRET: 'test-only-recovery-secret-0123456789abcdef',
      WEBHOOK_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      WEBHOOK_DELIVERY_ENABLED: 'false',
      REQUIRE_DB_ON_STARTUP: 'true', REDIS_URL: 'redis://127.0.0.1:1',
      MAINTENANCE_DISTRIBUTED_LEASES: 'false',
      REDIS_STARTUP_TIMEOUT_MS: '1000', WEBSITE_COMPLIANCE_MONITOR_ENABLED: 'false',
      OPTIMIZER_CALIBRATION_ENABLED: 'false', OPTIMIZER_OFFLINE_RETRAIN_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', d => { output = (output + d).slice(-10000); });
  child.stderr.on('data', d => { output = (output + d).slice(-10000); });
  const base = 'http://127.0.0.1:' + port;
  try {
    let health;
    for (let i = 0; i < 300; i++) {
      if (child.exitCode !== null) throw new Error('API exited: ' + output);
      try {
        const res = await fetch(base + '/health');
        if (res.ok) { health = await res.json(); break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(health?.database, 'connected', output);
    const ready = await fetch(base + '/ready');
    assert.equal(ready.status, 200, output + '\n' + await ready.clone().text());
    assert.equal((await ready.json()).schema, 'current');
    const post = async (path, body, headers = {}) => {
      const res = await fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.ok(res.ok && data.success, JSON.stringify(data));
      return data.data;
    };
    const credentials = { email: 'smoke@example.com', password: 'test-password-123' };
    await post('/api/auth/register', {
      ...credentials, name: 'Smoke Test', accept_terms: true, accept_privacy: true, accept_cookie_policy: true,
    });
    if (process.env.ZYNCLICK_SDK_SMOKE === '1') {
      const advertiser = new DatabaseSync(file);
      try { advertiser.prepare('UPDATE users SET role = ? WHERE email = ?').run('ADVERTISER', credentials.email); }
      finally { advertiser.close(); }
    }
    const session = await post('/api/auth/login', credentials);
    const fixture = new DatabaseSync(file);
    try {
      fixture.prepare('INSERT INTO publishers (id, user_id, website_url, domain, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('smoke-site', session.user.id, 'https://example.com', 'example.com', 'APPROVED', new Date().toISOString());
      fixture.prepare('INSERT INTO ad_units (id, publisher_id, name, size, code_snippet) VALUES (?, ?, ?, ?, ?)')
        .run('smoke-unit', 'smoke-site', 'Main', '300x250', '');
      fixture.prepare('INSERT INTO campaigns (id, advertiser_id, title, target_url, geo_target, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('smoke-campaign', session.user.id, 'Smoke campaign', 'https://example.com', '[]', new Date().toISOString());
    } finally { fixture.close(); }
    const headers = { Authorization: 'Bearer ' + session.token };
    const weekly = { timezone: 'Asia/Kolkata', windows: [{ day: 1, start: 540, end: 1020 }] };
    const schedulePreview = await post('/api/campaigns/bulk-delivery-schedule/preview',
      { ids: ['smoke-campaign', 'missing-campaign'], schedule: weekly }, headers);
    assert.equal(schedulePreview.items[0].editable, true);
    assert.equal(schedulePreview.items[1].editable, false);
    assert.ok(schedulePreview.preview.eligible_minutes > 0);
    const scheduleChange = { id: 'smoke-campaign', revision: schedulePreview.items[0].revision, schedule: weekly };
    const scheduleApplied = await post('/api/campaigns/bulk-delivery-schedule/apply', { changes: [scheduleChange] }, headers);
    assert.equal(scheduleApplied.results[0].success, true);
    const staleSchedule = await post('/api/campaigns/bulk-delivery-schedule/apply', { changes: [scheduleChange] }, headers);
    assert.equal(staleSchedule.results[0].success, false);
    const undoSchedule = await post('/api/campaigns/bulk-delivery-schedule/apply', { changes: [{
      id: 'smoke-campaign', revision: scheduleApplied.results[0].revision, schedule: scheduleApplied.results[0].previous,
    }] }, headers);
    assert.equal(undoSchedule.results[0].success, true);
    const domainUrl = base + '/api/campaigns/smoke-campaign/inventory-domain-policy';
    const domainUpdate = await fetch(domainUrl, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ allow: ['Example.com'], block: ['ads.example.com'] }),
    });
    assert.equal(domainUpdate.status, 200, await domainUpdate.clone().text());
    const domainRead = await fetch(domainUrl, { headers });
    assert.deepEqual((await domainRead.json()).data.policy, { allow: ['example.com'], block: ['ads.example.com'] });
    assert.equal((await fetch(domainUrl)).status, 401);
    const invalidDomain = await fetch(domainUrl, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ allow: ['*.example.com'], block: [] }),
    });
    assert.equal(invalidDomain.status, 400);
    const serveFixture = new DatabaseSync(file);
    try {
      serveFixture.prepare('UPDATE publishers SET domain_verified = 1, integration_code = ? WHERE id = ?')
        .run('smoke-site-code', 'smoke-site');
      serveFixture.prepare('UPDATE campaigns SET status = ?, budget = ?, bid_amount = ?, inventory_domain_policy = ? WHERE id = ?')
        .run('ACTIVE', 100, 1, JSON.stringify({ allow: [], block: ['example.com'] }), 'smoke-campaign');
    } finally { serveFixture.close(); }
    const serve = () => fetch(base + '/serve-ad?unit=smoke-unit&site_code=smoke-site-code&platform=WEB', {
      headers: { 'User-Agent': 'Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36', Origin: 'https://example.com',
        'Accept-Language': 'en-US', 'Sec-Fetch-Site': 'cross-site', 'Sec-CH-UA': '"Chromium";v="120"' },
    });
    assert.equal((await (await serve()).json()).data, null, 'blocked domain must receive no ad');
    const allowUpdate = await fetch(domainUrl, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ allow: ['example.com'], block: [] }),
    });
    assert.equal(allowUpdate.status, 200);
    const served = await (await serve()).json();
    assert.equal(served.data?.campaign_id, 'smoke-campaign', JSON.stringify(served));
    const frequencyUrl = base + '/api/campaigns/smoke-campaign/frequency-policy';
    const setFrequency = policy => fetch(frequencyUrl, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ policy }),
    });
    const frequencyPolicy = { limit: 2, windowSeconds: 3600, identity: 'VISITOR', scope: 'CAMPAIGN' };
    assert.equal((await setFrequency(frequencyPolicy)).status, 200);
    assert.deepEqual((await (await fetch(frequencyUrl, { headers })).json()).data.policy, frequencyPolicy);
    assert.equal((await setFrequency({ ...frequencyPolicy, limit: 0 })).status, 400);
    assert.equal((await fetch(frequencyUrl)).status, 401);
    assert.equal((await (await serve()).json()).data, null, 'unidentified traffic must not bypass a configured cap');
    assert.equal((await setFrequency(null)).status, 200);
    const spendFixture = new DatabaseSync(file);
    try {
      spendFixture.prepare('UPDATE campaigns SET spent = ? WHERE id = ?').run(2, 'smoke-campaign');
      spendFixture.prepare('INSERT INTO impressions (id, campaign_id, ad_unit_id, ip, billed_amount, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('legacy-today', 'smoke-campaign', 'smoke-unit', '127.0.0.1', 2, new Date().toISOString());
    } finally { spendFixture.close(); }
    const spendUrl = base + '/api/campaigns/smoke-campaign/daily-spend-limit';
    const setSpend = limit => fetch(spendUrl, { method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ limit }) });
    assert.equal((await setSpend(2.01)).status, 200);
    assert.equal((await (await fetch(spendUrl, { headers })).json()).data.spent, 2);
    const view = async token => {
      const query = new URLSearchParams({ cid: 'smoke-campaign', uid: 'smoke-unit', token });
      return fetch(base + '/impression?' + query, { headers: {
        'User-Agent': 'Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36', Origin: 'https://example.com',
        'Accept-Language': 'en-US', 'Sec-Fetch-Site': 'cross-site', 'Sec-CH-UA': '"Chromium";v="120"',
      } });
    };
    await view(served.data.impression_token);
    const readSpend = new DatabaseSync(file);
    try {
      assert.equal(readSpend.prepare('SELECT count(*) n FROM impressions WHERE campaign_id = ?').get('smoke-campaign').n, 1);
      assert.equal((await setSpend(100)).status, 200);
      const next = (await (await serve()).json()).data;
      assert.ok(next?.impression_token);
      await view(next.impression_token);
      const state = readSpend.prepare('SELECT spent, daily_spend_amount, daily_spend_day FROM campaigns WHERE id = ?').get('smoke-campaign');
      const billed = readSpend.prepare('SELECT SUM(billed_amount) n FROM impressions WHERE campaign_id = ?').get('smoke-campaign').n;
      assert.ok(billed > 2, output);
      assert.ok(Math.abs(state.daily_spend_amount - billed) < 0.000001);
      assert.ok(Math.abs(state.spent - billed) < 0.000001);
      assert.equal(state.daily_spend_day, new Date().toISOString().slice(0, 10));
      const tokens = [];
      for (let i = 0; i < 4; i++) tokens.push((await (await serve()).json()).data.impression_token);
      const concurrentLimit = Math.ceil((state.spent + 0.03) * 100) / 100;
      assert.equal((await setSpend(concurrentLimit)).status, 200);
      await Promise.all(tokens.map(view));
      const after = readSpend.prepare('SELECT spent, daily_spend_amount FROM campaigns WHERE id = ?').get('smoke-campaign');
      assert.ok(after.spent <= concurrentLimit + 0.000001, JSON.stringify(after));
      assert.ok(after.daily_spend_amount <= concurrentLimit + 0.000001, JSON.stringify(after));
    } finally { readSpend.close(); }
    assert.equal((await setSpend(null)).status, 200);
    const tracking = await fetch(base + '/api/campaigns/smoke-campaign/conversion-tracking', {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }),
    });
    assert.equal(tracking.status, 200, await tracking.clone().text());
    const clickFixture = new DatabaseSync(file);
    try {
      clickFixture.prepare('INSERT INTO clicks (id, campaign_id, ip, created_at) VALUES (?, ?, ?, ?)')
        .run('smoke-click', 'smoke-campaign', '127.0.0.1', new Date().toISOString());
    } finally { clickFixture.close(); }
    const conversion = { campaignId: 'smoke-campaign', clickId: 'smoke-click', externalId: 'smoke-order', valueMinor: 12500 };
    const key = await post('/api/conversion-keys', { name: 'Smoke server', days: 30 }, headers);
    const keyHeaders = { Authorization: 'Bearer ' + key.token };
    const recorded = await post('/api/conversions', conversion, keyHeaders);
    const repeated = await post('/api/conversions', conversion, keyHeaders);
    assert.equal(recorded.created, true);
    assert.equal(repeated.created, false);
    assert.equal(recorded.conversion.id, repeated.conversion.id);
    const conversionReport = await fetch(base + '/api/campaigns/smoke-campaign/conversions', { headers });
    assert.equal(conversionReport.status, 200, await conversionReport.clone().text());
    const conversions = (await conversionReport.json()).data;
    assert.equal(conversions.count, 1);
    assert.equal(conversions.value_minor, 12500);
    const webhookResponse = await fetch(base + '/api/webhooks/conversions', {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://1.1.1.1/', enabled: true }),
    });
    const webhook = await webhookResponse.json();
    assert.equal(webhookResponse.status, 200, JSON.stringify(webhook));
    assert.ok(webhook.data.secret);
    assert.equal((await (await fetch(base + '/api/webhooks/conversions', { headers })).json()).data.secret, undefined);
    if (process.env.ZYNCLICK_SDK_SMOKE === '1') {
      const { ZynClickClient } = require('../../packages/sdk/dist');
      const sdk = new ZynClickClient({ origin: base, getAccessToken: () => session.token });
      assert.equal((await sdk.webhookEndpoint()).id, webhook.data.endpoint.id);
      webhook.data.secret = (await sdk.rotateWebhookSecret()).secret;
      await assert.rejects(sdk.testWebhook(), error => error.status === 503);
    }
    await post('/api/conversions', { ...conversion, externalId: 'webhook-order' }, headers);
    const runWorker = async status => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--require', join(__dirname, 'test-support/mock-cloudflare.cjs'),
        join(__dirname, 'test-support/run-webhook-worker.cjs'),
      ], { env: {
        ...process.env, DATABASE_PROVIDER: 'd1', CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
        CLOUDFLARE_DATABASE_ID: '142232a7-0bf7-4ec6-94d2-0c19ef2f7dd5', CLOUDFLARE_D1_TOKEN: 'test',
        ZYNCLICK_TEST_D1_FILE: file, WEBHOOK_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
        ZYNCLICK_TEST_WEBHOOK_SECRET: webhook.data.secret, ZYNCLICK_TEST_WEBHOOK_STATUS: String(status),
      }, timeout: 30000 });
      return JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
    };
    assert.equal((await runWorker(503)).delivered, 0);
    const webhookDb = new DatabaseSync(file);
    try {
      const retry = webhookDb.prepare("SELECT id, status, attempts FROM webhook_deliveries WHERE endpoint_id = ?").get(webhook.data.endpoint.id);
      assert.equal(retry.status, 'RETRY');
      assert.equal(retry.attempts, 1);
      webhookDb.prepare("UPDATE webhook_deliveries SET next_attempt_at = ? WHERE id = ?")
        .run('2000-01-01T00:00:00.000Z', retry.id);
    } finally { webhookDb.close(); }
    assert.equal((await runWorker(400)).failed, 1);
    const deliveries = (await (await fetch(base + '/api/webhooks/conversions/deliveries', { headers })).json()).data;
    assert.equal(deliveries.items[0].status, 'DEAD');
    const replay = await fetch(base + '/api/webhooks/conversions/deliveries/' + deliveries.items[0].id + '/replay', {
      method: 'POST', headers,
    });
    assert.equal(replay.status, 200);
    assert.equal((await runWorker(204)).delivered, 1);
    const batch = await post('/api/conversions/batch', { items: [
      conversion, { ...conversion, externalId: 'smoke-order-2' },
      { ...conversion, valueMinor: 1 }, { ...conversion, campaignId: 'missing' },
      { ...conversion, externalId: 'missing-click', clickId: 'missing' },
    ] }, keyHeaders);
    assert.deepEqual(batch.results.map(item => item.status), [200, 201, 409, 404, 422]);
    const batchRetry = await post('/api/conversions/batch', { items: [
      conversion, { ...conversion, externalId: 'smoke-order-2' },
    ] }, keyHeaders);
    assert.deepEqual(batchRetry.results.map(item => item.status), [200, 200]);
    for (const endpoint of ['conversion-performance', 'attribution-report']) {
      const performance = await fetch(base + '/api/campaigns/smoke-campaign/' + endpoint + '?days=7', { headers });
      assert.equal(performance.status, 200, endpoint + ': ' + await performance.clone().text());
      assert.ok((await performance.json()).data);
    }
    const revoked = await fetch(base + '/api/conversion-keys/' + key.id, { method: 'DELETE', headers });
    assert.equal(revoked.status, 200);
    const rejected = await fetch(base + '/api/conversions', {
      method: 'POST', headers: { ...keyHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(conversion),
    });
    assert.equal(rejected.status, 401);
    if (process.env.ZYNCLICK_SDK_SMOKE === '1') {
      const { ZynClickClient } = require('../../packages/sdk/dist');
      const sdk = new ZynClickClient({ origin: base, getAccessToken: () => session.token });
      const duplicate = await sdk.recordConversion(conversion);
      assert.equal(duplicate.created, false);
      assert.equal(duplicate.conversion.id, recorded.conversion.id);
      assert.equal((await sdk.conversions('smoke-campaign')).count, 3);
      const performance = await sdk.conversionPerformance('smoke-campaign', { days: 7 });
      assert.equal(performance.period.days, 7);
      const key = await sdk.issueConversionKey('SDK smoke', 1);
      assert.ok((await sdk.listConversionKeys()).some(entry => entry.id === key.id));
      const writer = new ZynClickClient({ origin: base, getAccessToken: () => key.token });
      assert.equal((await writer.recordConversion(conversion)).created, false);
      assert.deepEqual((await writer.recordConversions([conversion])).results.map(item => item.status), [200]);
      assert.equal((await sdk.revokeConversionKey(key.id)).id, key.id);
      await assert.rejects(writer.recordConversion(conversion), error => error.status === 401);
      const rows = [];
      for await (const row of sdk.portfolioRows({ days: 7, limit: 1 })) rows.push(row);
      assert.ok(rows.some(row => row.id === 'smoke-campaign'));
    } else {
      const deniedPortfolio = await fetch(base + '/api/analytics/portfolio', { headers });
      assert.equal(deniedPortfolio.status, 403);
    }
    const reportFixture = new DatabaseSync(file);
    try {
      const yesterday = new Date(Date.now() - 86400000).toISOString();
      reportFixture.prepare('UPDATE clicks SET billed_amount = ?, created_at = ? WHERE id = ?')
        .run(5, yesterday, 'smoke-click');
      reportFixture.prepare('UPDATE conversions SET created_at = ? WHERE id = ?')
        .run(yesterday, recorded.conversion.id);
      reportFixture.prepare('INSERT INTO impressions (id, campaign_id, ad_unit_id, ip, billed_amount, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('smoke-impression', 'smoke-campaign', 'smoke-unit', '127.0.0.1', 20, Date.parse(yesterday));
    } finally { reportFixture.close(); }
    const attribution = await fetch(base + '/api/campaigns/smoke-campaign/attribution-report?days=7', { headers });
    assert.equal(attribution.status, 200, await attribution.clone().text());
    const attributionData = (await attribution.json()).data;
    assert.equal(attributionData.daily.length, 7);
    assert.equal(attributionData.totals.spend, 25);
    assert.equal(attributionData.totals.valueMinor, 12500);
    assert.equal(attributionData.totals.roas, 5);
    assert.equal(attributionData.totals.costPerConversion, 25);
    assert.equal((await fetch(base + '/api/campaigns/smoke-campaign/attribution-report?days=91', { headers })).status, 400);
    const report = await fetch(base + '/api/publishers/inventory-report?days=7', { headers });
    if (!report.ok) console.error(output, await report.clone().text());
    assert.equal(report.status, 200);
    const inventory = (await report.json()).data;
    assert.deepEqual(inventory.rows.map(row => row.id), ['smoke-unit']);
    const trend = await fetch(base + '/api/publishers/inventory-report/smoke-unit/daily?days=7', { headers });
    assert.equal(trend.status, 200);
    assert.ok((await trend.json()).data.daily.length >= 7);
    const unauthenticated = await fetch(base + '/api/publishers/inventory-report');
    assert.equal(unauthenticated.status, 401);
    const ticket = await post('/api/support/tickets', {
      subject: 'Smoke support request', category: 'GENERAL', message: 'Please help with this support request.',
    }, headers);
    const reply = { body: 'Additional information', request_key: randomUUID() };
    const first = await post('/api/support/tickets/' + ticket.id + '/messages', reply, headers);
    const retry = await post('/api/support/tickets/' + ticket.id + '/messages', reply, headers);
    assert.equal(first.id, retry.id);
    const conversation = await fetch(base + '/api/support/tickets/' + ticket.id + '/messages', { headers });
    if (!conversation.ok) console.error(output, await conversation.clone().text());
    assert.equal(conversation.status, 200, output + '\n' + await conversation.clone().text());
    assert.equal((await conversation.json()).data.messages.length, 1);
    {
    const adminCredentials = { email: 'knowledge-admin@example.com', password: 'test-password-123' };
    const adminUser = (await post('/api/auth/register', { ...adminCredentials, name: 'Knowledge Admin',
      accept_terms: true, accept_privacy: true, accept_cookie_policy: true })).user;
    const adminFixture = new DatabaseSync(file);
    try { adminFixture.prepare('UPDATE users SET role = ? WHERE email = ?').run('ADMIN', adminCredentials.email); }
    finally { adminFixture.close(); }
    const blockedAdminLogin = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(adminCredentials),
    });
    assert.equal(blockedAdminLogin.status, 403);
    const nowSec = Math.floor(Date.now() / 1000);
    const b64url = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsignedAdmin = b64url({ alg: 'HS256', typ: 'JWT' }) + '.' + b64url({
      id: adminUser.id, email: adminCredentials.email, role: 'ADMIN', token_version: 0,
      auth_time: nowSec, iss: 'zynclick-api', aud: 'zynclick-app', iat: nowSec, exp: nowSec + 3600,
    });
    const adminToken = unsignedAdmin + '.' + createHmac('sha256', 'test-only-jwt-secret-0123456789abcdef')
      .update(unsignedAdmin).digest('base64url');
    const adminHeaders = { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' };
    const trafficFixture = new DatabaseSync(file);
    try {
      const insert = trafficFixture.prepare('INSERT INTO clicks (id, campaign_id, ip, created_at) VALUES (?, ?, ?, ?)');
      for (let i = 0; i < 5; i++) insert.run('traffic-click-' + i, 'smoke-campaign', '192.0.2.44', new Date().toISOString());
    } finally { trafficFixture.close(); }
    const trafficUrl = base + '/api/admin/traffic-quality?days=1';
    assert.equal((await fetch(trafficUrl, { headers })).status, 403);
    const traffic = await fetch(trafficUrl, { headers: adminHeaders });
    assert.equal(traffic.status, 200, await traffic.clone().text());
    const trafficData = (await traffic.json()).data;
    assert.equal(trafficData.rows[0].campaignId, 'smoke-campaign');
    assert.ok(trafficData.rows[0].signals.includes('REPEATED_SOURCE'));
    assert.ok(!JSON.stringify(trafficData).includes('192.0.2.44'));
    const trafficCsv = await fetch(trafficUrl + '&format=csv', { headers: adminHeaders });
    assert.equal(trafficCsv.status, 200);
    assert.match(await trafficCsv.text(), /smoke-campaign/);
    const draft = await post('/api/admin/support/knowledge', { slug: 'payment-help', title: 'Payment help',
      category: 'PAYMENT', body: 'Check your transaction history for the latest payment status.' }, adminHeaders);
    const knowledgeUrl = base + '/api/support/knowledge/' + draft.id;
    assert.equal((await fetch(knowledgeUrl, { headers })).status, 404);
    assert.equal((await fetch(base + '/api/admin/support/knowledge', { headers })).status, 403);
    const publish = await fetch(base + '/api/admin/support/knowledge/' + draft.id, {
      method: 'PUT', headers: adminHeaders, body: JSON.stringify({ title: draft.title, category: draft.category,
        body: draft.body, status: 'PUBLISHED', version: draft.version }),
    });
    assert.equal(publish.status, 200, await publish.clone().text());
    const published = (await publish.json()).data;
    assert.equal(published.version, 2);
    assert.equal((await fetch(knowledgeUrl, { headers })).status, 200);
    assert.equal((await fetch(base + '/api/support/knowledge?search=payment', { headers })).status, 200);
    await post('/api/support/knowledge/' + draft.id + '/feedback', { helpful: true }, headers);
    const history = await fetch(base + '/api/admin/support/knowledge/' + draft.id + '/history', { headers: adminHeaders });
    assert.equal(history.status, 200, await history.clone().text());
    assert.equal((await history.json()).data.items.length, 2);
    const restored = await post('/api/admin/support/knowledge/' + draft.id + '/restore',
      { version: 1, expected_version: 2 }, adminHeaders);
    assert.equal(restored.version, 3);
    }
    if (process.env.ZYNCLICK_SDK_SMOKE === '1') {
      const { ZynClickClient } = require('../../packages/sdk/dist');
      const sdk = new ZynClickClient({ origin: base, getAccessToken: () => session.token });
      const duplicate = await sdk.replyToSupport(ticket.id, reply.body, reply.request_key);
      assert.equal(duplicate.id, first.id);
      assert.equal((await sdk.supportMessages(ticket.id)).messages.length, 1);
    }
    const variantsDb = new DatabaseSync(file);
    try {
      const insert = variantsDb.prepare(`INSERT INTO campaigns
        (id, advertiser_id, title, target_url, geo_target, creative_payload, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const slot of ['A', 'B']) {
        insert.run('variant-' + slot, session.user.id, 'Variant ' + slot, 'https://example.com', '[]',
          JSON.stringify({ variant_group_id: 'ab_smoke', variant_origin_campaign_id: 'smoke-campaign', variant_slot: slot }),
          new Date().toISOString());
      }
      variantsDb.prepare('INSERT INTO clicks (id, campaign_id, ip, created_at) VALUES (?, ?, ?, ?)')
        .run('variant-click', 'variant-A', '127.0.0.1', new Date().toISOString());
      variantsDb.prepare('INSERT INTO conversions (id, campaign_id, click_id, external_id, value_minor, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('variant-conversion', 'variant-A', 'variant-click', 'variant-order', 500, new Date().toISOString());
    } finally { variantsDb.close(); }
    const comparison = await fetch(base + '/api/campaigns/variant-A/creative-variants/comparison?days=7', { headers });
    assert.equal(comparison.status, 200, output + '\n' + await comparison.clone().text());
    const variantReport = (await comparison.json()).data;
    assert.deepEqual(variantReport.rows.map(row => row.slot), ['A', 'B']);
    assert.equal(variantReport.rows[0].convertedClicks, 1);
    assert.equal(variantReport.rows[0].conversionRate.rate, 100);
    assert.equal(variantReport.rows[1].conversionRate, null);
    const csv = await fetch(base + '/api/campaigns/variant-A/creative-variants/comparison?format=csv', { headers });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.equal((await fetch(base + '/api/campaigns/smoke-campaign/creative-variants/comparison', { headers })).status, 422);
    if (process.env.ZYNCLICK_SDK_SMOKE === '1') {
      const { ZynClickClient } = require('../../packages/sdk/dist');
      const sdk = new ZynClickClient({ origin: base, getAccessToken: () => session.token });
      assert.equal((await sdk.variantComparison('variant-B', { days: 7 })).rows.length, 2);
    }
    const duplicateDb = new DatabaseSync(file);
    try {
      duplicateDb.prepare('INSERT INTO campaigns (id, advertiser_id, title, target_url, geo_target, creative_payload, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('variant-duplicate', session.user.id, 'Duplicate', 'https://example.com', '[]',
          JSON.stringify({ variant_group_id: 'ab_smoke', variant_origin_campaign_id: 'smoke-campaign', variant_slot: 'A' }),
          new Date().toISOString());
    } finally { duplicateDb.close(); }
    assert.equal((await fetch(base + '/api/campaigns/variant-A/creative-variants/comparison', { headers })).status, 409);
    assert.equal((await fetch(base + '/api/admin/traffic-quality/cases', { headers })).status, 403);
    const reviewDb = new DatabaseSync(file);
    let tokenVersion;
    try {
      reviewDb.prepare('UPDATE users SET role = ? WHERE id = ?').run('ADMIN', session.user.id);
      tokenVersion = reviewDb.prepare('SELECT token_version FROM users WHERE id = ?').get(session.user.id).token_version;
      const click = reviewDb.prepare('INSERT INTO clicks (id, campaign_id, ip, created_at) VALUES (?, ?, ?, ?)');
      for (let i = 0; i < 5; i++) click.run('review-click-' + i, 'smoke-campaign', '192.0.2.1', new Date().toISOString());
    } finally { reviewDb.close(); }
    const { SignJWT } = await import('jose');
    const adminToken = await new SignJWT({ id: session.user.id, email: credentials.email, role: 'ADMIN', token_version: tokenVersion })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuer('zynclick-api').setAudience('zynclick-app')
      .setSubject(session.user.id).setIssuedAt().setExpirationTime('5m')
      .sign(Buffer.from('test-only-jwt-secret-0123456789abcdef'));
    const reviewHeaders = { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' };
    const createReview = () => fetch(base + '/api/admin/traffic-quality/cases', {
      method: 'POST', headers: reviewHeaders,
      body: JSON.stringify({ campaignId: 'smoke-campaign', days: 1, note: 'Investigate repeated clicks' }),
    });
    const opened = await createReview();
    assert.equal(opened.status, 201, output + '\n' + await opened.clone().text());
    const reviewId = (await opened.json()).data.id;
    assert.equal((await createReview()).status, 409);
    const change = () => fetch(base + '/api/admin/traffic-quality/cases/' + reviewId, {
      method: 'PATCH', headers: reviewHeaders,
      body: JSON.stringify({ expectedVersion: 1, status: 'IN_REVIEW', note: 'Review assigned to admin' }),
    });
    const changes = await Promise.all([change(), change()]);
    assert.deepEqual(changes.map(r => r.status).sort(), [200, 409]);
    const resolved = await fetch(base + '/api/admin/traffic-quality/cases/' + reviewId, {
      method: 'PATCH', headers: reviewHeaders,
      body: JSON.stringify({ expectedVersion: 2, status: 'RESOLVED', refreshDays: 1, note: 'Reviewed source evidence' }),
    });
    assert.equal(resolved.status, 200, await resolved.clone().text());
    const reviewHistory = await (await fetch(base + '/api/admin/traffic-quality/cases/' + reviewId + '?limit=2', { headers: reviewHeaders })).json();
    assert.deepEqual(reviewHistory.data.events.map(e => e.version), [3, 2]);
    assert.equal(reviewHistory.data.review.status, 'RESOLVED');
    const older = await (await fetch(base + '/api/admin/traffic-quality/cases/' + reviewId + '?beforeVersion=2', { headers: reviewHeaders })).json();
    assert.deepEqual(older.data.events.map(e => e.version), [1]);
    const missingTrigger = new DatabaseSync(file);
    try { missingTrigger.exec('DROP TRIGGER support_article_revision_updated'); }
    finally { missingTrigger.close(); }
    let degraded;
    for (let i = 0; i < 40; i++) {
      const response = await fetch(base + '/ready');
      degraded = await response.json();
      if (response.status === 503 && degraded.schema === 'missing') break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.equal(degraded?.ready, false);
    assert.equal(degraded?.schema, 'missing');
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (existsSync(file + suffix)) unlinkSync(file + suffix);
    }
    rmdirSync(dir);
  }
});
