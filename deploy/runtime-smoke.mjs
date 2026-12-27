import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const rootEnvFile = path.join(rootDir, '.env');
const backendEnvFile = path.join(rootDir, 'apps', 'api', '.env');

function loadEnvFromFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const separatorIndex = line.indexOf('=');
    if (separatorIndex <= 0) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();
    if (!key || process.env[key]) {
      continue;
    }
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function isLoopbackHost(value) {
  try {
    const { hostname } = new URL(value);
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' || hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

loadEnvFromFile(rootEnvFile);
loadEnvFromFile(backendEnvFile);

const httpPortRaw = Number.parseInt(process.env.HTTP_PORT || '80', 10);
const resolvedHttpPort = Number.isFinite(httpPortRaw) && httpPortRaw > 0 ? httpPortRaw : 80;
const localBaseUrl =
  resolvedHttpPort === 80 ? 'http://127.0.0.1' : `http://127.0.0.1:${resolvedHttpPort}`;

const configuredBaseUrl = normalizeBaseUrl(
  process.env.PUBLIC_BASE_URL || process.env.PUBLIC_SITE_URL || process.env.FRONTEND_BASE_URL
);
const publicSiteUrl = normalizeBaseUrl(
  process.env.PUBLIC_SITE_URL || process.env.PUBLIC_BASE_URL || configuredBaseUrl || 'https://zynclick.online'
);

const baseUrl = normalizeBaseUrl(
  process.env.ZYNCLICK_SMOKE_BASE_URL ||
    (isLoopbackHost(configuredBaseUrl) ? configuredBaseUrl : localBaseUrl)
);

const adminEmail = String(process.env.ADMIN_EMAIL || '').trim();
const adminPassword = String(process.env.ADMIN_PASSWORD || '').trim();

const pages = [
  '/',
  '/policy-center.html',
  '/login.html',
  '/publisher-dashboard.html',
  '/websites.html',
  '/ad-units.html',
  '/payments.html',
  '/workflow-center.html',
  '/settings.html',
  '/admin-dashboard.html',
  '/admin-websites.html',
  '/admin-account-deletions.html',
  '/error-center.html',
  '/app-config.js',
  '/vendor/razorpay-checkout.js',
  '/ad.js',
  '/ads.js',
  '/robots.txt',
  '/sitemap.xml',
];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { response, payload, text };
}

async function checkPages() {
  for (const page of pages) {
    const url = `${baseUrl}${page}`;
    const response = await fetch(url, { redirect: 'follow' });
    const text = await response.text();
    assert(response.ok, `Page failed: ${page} (${response.status})`);
    assert(text.length > 0, `Page empty: ${page}`);
  }
}

async function checkSeoSurface() {
  const homeResponse = await fetch(`${baseUrl}/`, { redirect: 'follow' });
  const homeText = await homeResponse.text();
  const homeRobotsHeader = String(homeResponse.headers.get('x-robots-tag') || '').toLowerCase();
  assert(homeResponse.ok, 'Home page failed during SEO check');
  assert(homeText.includes('ZynClick Network'), 'Home page SEO check missing expected brand text');
  assert(!homeRobotsHeader.includes('noindex'), 'Home page should remain indexable');

  const robotsResponse = await fetch(`${baseUrl}/robots.txt`, { redirect: 'follow' });
  const robotsText = await robotsResponse.text();
  assert(robotsResponse.ok, 'robots.txt failed during SEO check');
  assert(
    robotsText.includes(`Sitemap: ${publicSiteUrl}/sitemap.xml`),
    'robots.txt sitemap URL is incorrect'
  );
  assert(robotsText.includes('Disallow: /login.html'), 'robots.txt missing login disallow');

  const sitemapResponse = await fetch(`${baseUrl}/sitemap.xml`, { redirect: 'follow' });
  const sitemapText = await sitemapResponse.text();
  assert(sitemapResponse.ok, 'sitemap.xml failed during SEO check');
  assert(
    sitemapText.includes(`<loc>${publicSiteUrl}/</loc>`),
    'sitemap.xml missing homepage URL'
  );
  assert(!sitemapText.includes('signup.html'), 'sitemap.xml should not include signup.html');

  const privatePageResponse = await fetch(`${baseUrl}/login.html`, { redirect: 'follow' });
  const privatePageText = await privatePageResponse.text();
  const privateRobotsHeader = String(privatePageResponse.headers.get('x-robots-tag') || '').toLowerCase();
  assert(privatePageResponse.ok, 'Private login page failed during SEO check');
  assert(privatePageText.length > 0, 'Private login page returned empty HTML');
  assert(privateRobotsHeader.includes('noindex'), 'Private login page missing X-Robots-Tag noindex');
}

async function checkI18nSurface() {
  const languages = await requestJson(`${baseUrl}/api/public/i18n/languages`);
  assert(
    languages.response.ok,
    `/api/public/i18n/languages failed (${languages.response.status})`
  );
  const catalog = languages.payload?.data?.languages || [];
  assert(Array.isArray(catalog), 'Language catalog payload missing array');
  assert(catalog.length >= 30, 'Language catalog is smaller than expected');

  const translation = await requestJson(`${baseUrl}/api/public/i18n/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      language: 'es',
      texts: ['Global ad operations platform'],
    }),
  });
  assert(
    translation.response.ok,
    `/api/public/i18n/translate failed (${translation.response.status})`
  );
  assert(translation.payload?.success === true, 'Translation endpoint did not return success');
  assert(translation.payload?.data?.degraded !== true, 'Translation endpoint is degraded');
  const translated = String(
    translation.payload?.data?.translations?.['Global ad operations platform'] || ''
  ).trim();
  assert(translated.length > 0, 'Translation endpoint returned empty text');
  assert(
    translated.toLowerCase() !== 'global ad operations platform',
    'Translation endpoint returned untranslated content'
  );
}

async function checkHealth() {
  const { response, payload } = await requestJson(`${baseUrl}/health`);
  assert(response.ok, `/health failed with ${response.status}`);
  assert(payload && payload.status === 'ok', 'Health payload missing ok status');
  assert(payload.database === 'connected', 'Database health is not connected');
  assert(payload.redis === 'connected', 'Redis health is not connected');
}

async function checkAdminFlow() {
  assert(adminEmail, 'ADMIN_EMAIL is required for runtime smoke test');
  assert(adminPassword, 'ADMIN_PASSWORD is required for runtime smoke test');

  const discover = await requestJson(`${baseUrl}/api/auth/discover`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail }),
  });
  assert(discover.response.ok, `Auth discovery failed (${discover.response.status})`);
  assert(discover.payload?.success === true, 'Auth discovery did not return success');

  const login = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: adminEmail,
      password: adminPassword,
    }),
  });
  assert(login.response.ok, `Admin login failed (${login.response.status})`);
  assert(login.payload?.success === true, 'Admin login did not return success');
  const token = String(login.payload?.data?.token || '').trim();
  assert(token, 'Admin login token missing');

  const me = await requestJson(`${baseUrl}/api/auth/me`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  assert(me.response.ok, `/api/auth/me failed (${me.response.status})`);
  assert(me.payload?.success === true, '/api/auth/me did not return success');
  assert(me.payload?.data?.role === 'ADMIN', 'Admin runtime user role is not ADMIN');
  assert(
    String(me.payload?.data?.email || '').toLowerCase() === adminEmail.toLowerCase(),
    'Admin runtime email mismatch'
  );

  const paymentDiagnostics = await requestJson(`${baseUrl}/api/payments/provider-diagnostics`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  assert(
    paymentDiagnostics.response.ok,
    `/api/payments/provider-diagnostics failed (${paymentDiagnostics.response.status})`
  );
  assert(
    paymentDiagnostics.payload?.data?.razorpay?.ready === true,
    'Razorpay production diagnostics are not ready'
  );
  assert(
    paymentDiagnostics.payload?.data?.cashfree?.ready === true,
    'Cashfree production diagnostics are not ready'
  );

  const websites = await requestJson(`${baseUrl}/api/admin/websites?page=1&limit=1`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  assert(websites.response.ok, `/api/admin/websites failed (${websites.response.status})`);

  const optimizer = await requestJson(`${baseUrl}/api/admin/optimizer/health`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  assert(
    optimizer.response.ok,
    `/api/admin/optimizer/health failed (${optimizer.response.status})`
  );
  assert(
    optimizer.payload?.data?.realtime_model?.model_key === 'realtime_ctr_model_v1',
    'Optimizer diagnostics missing expected model key'
  );

  const firstWebsite = websites.payload?.data?.websites?.[0] || null;
  if (firstWebsite?.integration_code && firstWebsite?.domain) {
    const adProbe = await requestJson(
      `${baseUrl}/serve-ad?site_code=${encodeURIComponent(firstWebsite.integration_code)}&platform=WEB&host=${encodeURIComponent(firstWebsite.domain)}&slot=release_smoke&size=728x120&debug=1`
    );
    assert(adProbe.response.ok, `/serve-ad probe failed (${adProbe.response.status})`);
    assert(adProbe.payload?.success === true, '/serve-ad probe did not return success');
  }
}

async function main() {
  await checkHealth();
  await checkPages();
  await checkSeoSurface();
  await checkI18nSurface();
  await checkAdminFlow();
  console.log(
    JSON.stringify({
      success: true,
      baseUrl,
      checkedPages: pages.length,
      checkedAdminEmail: adminEmail,
    })
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
