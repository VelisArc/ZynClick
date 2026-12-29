import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../legacy-frontend/script.js', import.meta.url), 'utf8');
const start = source.indexOf('async function init(){');
const end = source.indexOf('\ninit()', start);
assert.ok(start >= 0 && end > start);
const initSource = source.slice(start, end) + '\ninit();';

async function runBootstrap(result) {
  const events = [];
  const state = { user: { id: 'cached', role: 'PUBLISHER' } };
  const context = {
    page: 'publisher-dashboard', PROTECTED_PAGES: new Set(['publisher-dashboard']),
    STORAGE_KEYS: { user: 'user' }, localStorage: { getItem: () => 'cached' },
    document: { documentElement: { dataset: {} }, body: { classList: { contains: () => true } }, title: 'Dashboard' },
    window: { ZynWorkspaceBoot: { ready: () => {} } }, state,
    request: async (path, options) => {
      events.push(['request', path, options.auth]);
      if (result instanceof Error) throw result;
      return { data: result };
    },
    extractData: value => value.data, normalizeRoleStrict: role => role,
    saveSession: (_, user) => { state.user = user; events.push(['save']); },
    clearSession: () => { state.user = null; events.push(['clear']); },
    showSessionVerificationError: () => events.push(['retry']),
    hydrate: () => {}, getPreferredUiLanguage: () => 'en', bindPageLoader: () => {},
    registerPwa: () => {}, bindInstallPromptButton: () => {},
    ensurePageAccess: () => { events.push(['access']); return Boolean(state.user); },
    configureProtectedNavigation: () => {}, setupAppShell: () => {}, applyUiLanguage: () => {},
    setActiveNav: () => {}, setupResponsiveNav: () => {}, bindSupportContacts: () => {},
    scheduleNonCriticalUiTask: () => {}, bindCurrentPage: () => {}, scheduleDomTranslation: () => {},
    clearAppShellPreload: () => {}
  };
  await vm.runInNewContext(initSource, context);
  return { events, state };
}

test('a valid cookie session is verified before opening the workspace', async () => {
  const { events, state } = await runBootstrap({ id: 'verified', role: 'PUBLISHER' });
  assert.deepEqual(events, [['request', '/api/auth/me', false], ['save'], ['access']]);
  assert.equal(state.user.id, 'verified');
});

test('only a confirmed authentication failure clears the cached session', async () => {
  const expired = Object.assign(new Error('Unauthorized'), { status: 401 });
  const { events, state } = await runBootstrap(expired);
  assert.ok(events.some(([event]) => event === 'clear'));
  assert.equal(state.user, null);
  const offline = await runBootstrap(Object.assign(new Error('Unavailable'), { status: 502 }));
  assert.ok(offline.events.some(([event]) => event === 'retry'));
  assert.equal(offline.state.user.id, 'cached');
  assert.ok(!offline.events.some(([event]) => event === 'access'));
});
