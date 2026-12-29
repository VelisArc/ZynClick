(() => {
  const form = document.getElementById('conversionKeyForm');
  if (!form) return;
  const get = name => document.getElementById('conversionKey' + name);
  const name = get('Name'), days = get('Days'), secret = get('Secret'), panel = get('SecretPanel');
  const status = get('Status'), list = get('List'), details = form.closest('details');
  let busy = false;
  const hideSecret = () => { secret.value = ''; panel.hidden = true; };
  const load = async () => {
    const keys = (await request('/api/conversion-keys'))?.data;
    if (!Array.isArray(keys)) throw new Error('Invalid key list.');
    list.replaceChildren();
    for (const key of keys) {
      const item = document.createElement('li');
      const state = key.revoked_at ? 'revoked' : new Date(key.expires_at) <= new Date() ? 'expired' : 'active';
      item.append(document.createTextNode(key.name + ' · ' + state + ' · expires ' + new Date(key.expires_at).toLocaleDateString() + ' '));
      if (!key.revoked_at) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'btn btn-light'; button.textContent = 'Revoke';
        button.addEventListener('click', () => {
          if (!window.confirm('Revoke this key? Integrations using it will stop working.')) return;
          void run(async () => {
            await request('/api/conversion-keys/' + encodeURIComponent(key.id), { method: 'DELETE' });
            hideSecret(); await load(); status.textContent = 'Key revoked.';
          });
        });
        item.append(button);
      }
      list.append(item);
    }
  };
  const run = async action => {
    if (busy) return;
    busy = true;
    const buttons = () => details.querySelectorAll('button:not(#conversionKeyDismiss)');
    buttons().forEach(button => { button.disabled = true; });
    try { await action(); } catch (error) { status.textContent = error.message || 'Key operation failed.'; }
    finally { busy = false; buttons().forEach(button => { button.disabled = false; }); }
  };
  form.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      hideSecret();
      const key = (await request('/api/conversion-keys', { method: 'POST', body: { name: name.value, days: Number(days.value) } }))?.data;
      if (!key?.token) throw new Error('Invalid key response.');
      secret.value = key.token; panel.hidden = false; name.value = '';
      status.textContent = 'Copy and store this key securely. It will not be shown again.';
      await load();
    });
  });
  get('Dismiss').addEventListener('click', hideSecret);
  window.addEventListener('pagehide', hideSecret);
  details.addEventListener('toggle', () => { if (details.open) void run(load); else hideSecret(); });
})();
