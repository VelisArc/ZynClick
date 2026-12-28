(() => {
  try {
    const protectedPages = new Set([
      'publisher-dashboard.html',
      'websites.html',
      'inventory.html',
      'ad-units.html',
      'reports.html',
      'payments.html',
      'settings.html',
      'workflow-center.html',
      'error-center.html',
      'help-feedback.html',
      'admin-dashboard.html',
      'admin-users.html',
      'admin-publisher-queue.html',
      'admin-campaign-queue.html',
      'admin-websites.html',
      'admin-ad-units.html'

    ]);
    const path = String(window.location.pathname || '').replace(/\\/g, '/').split('/').filter(Boolean);
    const file = (path.length ? path[path.length - 1] : 'index.html').toLowerCase();
    if (!protectedPages.has(file)) return;
    const token = window.localStorage.getItem('zynclick_token');
    const user = window.localStorage.getItem('zynclick_user');
    if (!token || !user) return;
    document.documentElement.classList.add('app-shell-preload');
  } catch {}
})();
