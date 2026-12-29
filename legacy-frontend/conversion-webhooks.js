(() => {
  const root = document.getElementById('conversionWebhook');
  if (!root) return;
  const get = name => document.getElementById('webhook' + name);
  const form = get('Form'), url = get('Url'), enabled = get('Enabled'), status = get('Status');
  const test = get('Test'), rotate = get('Rotate'), refresh = get('Refresh'), next = get('Next');
  const secret = get('Secret'), panel = get('SecretPanel'), rows = get('Rows');
  let busy = false, exists = false, cursor = null, loaded = false;
  const hideSecret = () => { secret.value = ''; panel.hidden = true; };
  const controls = () => {
    root.querySelectorAll('button:not(#webhookHideSecret)').forEach(button => { button.disabled = busy; });
    test.disabled = rotate.disabled = refresh.disabled = busy || !exists;
    next.disabled = busy || !cursor;
    url.disabled = enabled.disabled = busy;
  };
  const run = async action => {
    if (busy) return;
    busy = true; controls();
    try { await action(); }
    catch (error) { status.textContent = error.message || 'Webhook operation failed.'; }
    finally { busy = false; controls(); }
  };
  const showSecret = value => {
    if (value) { secret.value = value; panel.hidden = false; }
  };
  const loadDeliveries = async (append = false) => {
    const query = new URLSearchParams({ limit: '30' });
    if (append && cursor) query.set('cursor', cursor);
    const page = (await request('/api/webhooks/conversions/deliveries?' + query))?.data;
    if (!page || !Array.isArray(page.items)) throw new Error('Invalid delivery response.');
    if (!append) rows.replaceChildren();
    for (const item of page.items) {
      const tr = document.createElement('tr');
      for (const value of [item.id, item.status, item.attempts]) {
        const td = document.createElement('td'); td.textContent = String(value); tr.append(td);
      }
      const action = document.createElement('td');
      if (item.status === 'DEAD') {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'btn btn-light'; button.textContent = 'Replay';
        button.addEventListener('click', () => void run(async () => {
          await request('/api/webhooks/conversions/deliveries/' + encodeURIComponent(item.id) + '/replay', { method: 'POST' });
          await loadDeliveries(); status.textContent = 'Delivery queued for replay.';
        }));
        action.append(button);
      } else action.textContent = '—';
      tr.append(action); rows.append(tr);
    }
    cursor = page.next_cursor;
  };
  const load = async () => {
    const endpoint = (await request('/api/webhooks/conversions'))?.data;
    exists = Boolean(endpoint); url.value = endpoint?.url || ''; enabled.checked = Boolean(endpoint?.enabled);
    rows.replaceChildren(); cursor = null;
    if (exists) await loadDeliveries();
    status.textContent = exists ? 'Endpoint loaded.' : 'Configure an endpoint to begin.';
    loaded = true;
  };
  root.addEventListener('toggle', () => { if (root.open && !loaded) void run(load); else if (!root.open) hideSecret(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      hideSecret();
      const result = (await request('/api/webhooks/conversions', { method: 'PUT',
        body: { url: url.value.trim(), enabled: enabled.checked } }))?.data;
      if (!result?.endpoint) throw new Error('Invalid endpoint response.');
      exists = true; url.value = result.endpoint.url; enabled.checked = result.endpoint.enabled;
      showSecret(result.secret);
      status.textContent = result.secret ? 'Store the signing secret securely. It is shown once.' : 'Endpoint saved.';
      await loadDeliveries();
    });
  });
  test.addEventListener('click', () => void run(async () => {
    const result = (await request('/api/webhooks/conversions/test', { method: 'POST' }))?.data;
    status.textContent = result?.delivered ? 'Test delivered.' : 'Test returned HTTP ' + (result?.status || 'unknown') + '.';
  }));
  rotate.addEventListener('click', () => {
    if (!window.confirm('Rotate the signing secret? Update your receiver immediately.')) return;
    void run(async () => {
      hideSecret();
      const result = (await request('/api/webhooks/conversions/rotate-secret', { method: 'POST' }))?.data;
      if (!result?.secret) throw new Error('Invalid secret response.');
      showSecret(result.secret); status.textContent = 'Store the new secret securely. It is shown once.';
    });
  });
  refresh.addEventListener('click', () => void run(async () => { await loadDeliveries(); status.textContent = 'Deliveries refreshed.'; }));
  next.addEventListener('click', () => void run(() => loadDeliveries(true)));
  get('HideSecret').addEventListener('click', hideSecret);
  window.addEventListener('pagehide', hideSecret);
})();
