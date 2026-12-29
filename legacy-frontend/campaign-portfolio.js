(() => {
  const root = document.getElementById('campaignPortfolio');
  if (!root) return;
  const byId = id => document.getElementById(id);
  const days = byId('portfolioDays');
  const filterStatus = byId('portfolioFilterStatus');
  const billing = byId('portfolioBilling');
  const load = byId('portfolioLoad');
  const save = byId('portfolioExport');
  const cancel = byId('portfolioCancelExport');
  const pause = byId('portfolioPause');
  const resume = byId('portfolioResume');
  const selection = byId('portfolioSelection');
  const selectHeading = byId('portfolioSelectHeading');
  const selected = new Map();
  let canPause = false;
  pause.hidden = resume.hidden = selectHeading.hidden = !canPause;
  const previous = byId('portfolioPrevious');
  const next = byId('portfolioNext');
  const status = byId('portfolioStatus');
  const body = byId('portfolioRows');
  let cursors = [];
  let page = 0;
  let nextCursor = null;
  let cutoff = null;
  let busy = false;
  let exportCancelled = false;
  const money = value => Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
  const controls = () => {
    days.disabled = filterStatus.disabled = billing.disabled = load.disabled = busy;
    save.disabled = busy || !cutoff;
    previous.disabled = busy || page === 0;
    next.disabled = busy || !nextCursor;
    pause.disabled = busy || !Array.from(selected.values()).includes('ACTIVE');
    resume.disabled = busy || !Array.from(selected.values()).includes('PAUSED');
    selection.textContent = selected.size ? selected.size + ' selected (maximum 25)' : '';
  };
  const read = async (after, asOf) => {
    const query = new URLSearchParams({ days: days.value, limit: '50' });
    if (filterStatus.value) query.set('status', filterStatus.value);
    if (billing.value) query.set('billingModel', billing.value);
    if (after) query.set('after', after);
    if (asOf) query.set('asOf', asOf);
    const response = await request('/api/analytics/portfolio?' + query);
    if (!response?.data || !Array.isArray(response.data.rows)) throw new Error('Invalid portfolio response.');
    return response.data;
  };
  const render = rows => {
    body.replaceChildren();
    for (const row of rows) {
      const tr = document.createElement('tr');
      if (canPause) {
        const td = document.createElement('td');
        if (row.status === 'ACTIVE' || row.status === 'PAUSED') {
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = selected.has(row.id);
          checkbox.setAttribute('aria-label', 'Select ' + row.title);
          checkbox.addEventListener('change', () => {
            if (checkbox.checked && selected.size >= 25 && !selected.has(row.id)) {
              checkbox.checked = false;
              status.textContent = 'Select at most 25 campaigns.';
              return;
            }
            if (checkbox.checked) selected.set(row.id, row.status);
            else selected.delete(row.id);
            controls();
          });
          td.append(checkbox);
        }
        tr.append(td);
      }
      for (const value of [row.title, row.status, row.impressions.toLocaleString(), row.clicks.toLocaleString(),
        row.ctr_percent.toFixed(2) + '%', money(row.billed), money(row.ecpm)]) {
        const td = document.createElement('td');
        td.textContent = String(value);
        tr.append(td);
      }
      body.append(tr);
    }
  };
  const show = async target => {
    if (busy) return;
    busy = true; controls(); status.textContent = 'Loading portfolio…';
    try {
      const result = await read(cursors[target], cutoff);
      canPause = result.permissions?.can_pause === true;
      pause.hidden = resume.hidden = selectHeading.hidden = !canPause;
      cutoff = result.period.end;
      page = target;
      nextCursor = result.next_cursor;
      if (nextCursor) cursors[page + 1] = nextCursor;
      render(result.rows);
      status.textContent = result.rows.length ? 'Page ' + (page + 1) + ' · Through ' + cutoff : 'No campaigns found.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Unable to load portfolio.';
    } finally { busy = false; controls(); }
  };
  load.addEventListener('click', () => {
    if (busy) return;
    cursors = [null]; page = 0; nextCursor = null; cutoff = null; selected.clear();
    body.replaceChildren();
    void show(0);
  });
  const reset = () => {
    cursors = []; page = 0; nextCursor = null; cutoff = null; selected.clear();
    body.replaceChildren(); status.textContent = 'Load the selected portfolio filters.'; controls();
  };
  for (const filter of [days, filterStatus, billing]) filter.addEventListener('change', reset);
  previous.addEventListener('click', () => void show(page - 1));
  next.addEventListener('click', () => void show(page + 1));
  const csvCell = value => {
    let text = String(value ?? '');
    if (typeof value === 'string' && /^[\s]*[=+@\-\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  save.addEventListener('click', async () => {
    if (busy || !cutoff) return;
    busy = true; controls();
    exportCancelled = false;
    cancel.hidden = false;
    cancel.disabled = false;
    const lines = [['campaign_id', 'title', 'status', 'billing_model', 'budget', 'lifetime_spent',
      'impressions', 'clicks', 'period_billed', 'ctr_percent', 'ecpm'].map(csvCell).join(',')];
    let cursor = null;
    const seen = new Set();
    try {
      do {
        if (exportCancelled) throw new Error('Export cancelled.');
        const result = await read(cursor, cutoff);
        if (exportCancelled) throw new Error('Export cancelled.');
        for (const row of result.rows) {
          if (lines.length > 100000) throw new Error('Export exceeds 100,000 campaigns. Narrow the filters.');
          lines.push([row.id, row.title, row.status, row.billing_model, row.budget, row.spent,
            row.impressions, row.clicks, row.billed, row.ctr_percent, row.ecpm].map(csvCell).join(','));
        }
        cursor = result.next_cursor;
        if (cursor && seen.has(cursor)) throw new Error('Repeated export cursor.');
        if (cursor) seen.add(cursor);
        status.textContent = 'Exporting ' + (lines.length - 1) + ' campaigns…';
      } while (cursor);
      const url = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url; link.download = 'campaign-portfolio.csv';
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = 'Exported ' + (lines.length - 1) + ' campaigns.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Export failed.';
    } finally { cancel.hidden = true; busy = false; controls(); }
  });
  cancel.addEventListener('click', () => {
    exportCancelled = true;
    cancel.disabled = true;
    status.textContent = 'Cancelling after the current page…';
  });
  const changeStatus = async target => {
    const expected = target === 'PAUSED' ? 'ACTIVE' : 'PAUSED';
    const ids = Array.from(selected).filter(([, value]) => value === expected).map(([id]) => id);
    const action = target === 'PAUSED' ? 'Pause' : 'Resume';
    if (busy || !ids.length || !window.confirm(action + ' ' + ids.length + ' selected campaigns?')) return;
    busy = true; controls(); status.textContent = action + ' in progress…';
    try {
      const response = await request('/api/campaigns/bulk-status', {
        method: 'POST', body: { ids, status: target }
      });
      const result = response.data;
      selected.clear(); cursors = [null]; page = 0; nextCursor = null; cutoff = null;
      busy = false;
      await show(0);
      status.textContent += ' · Updated ' + result.succeeded + ', skipped ' + (result.results.length - result.succeeded) + '.';
      const failed = result.results.filter(item => !item.success);
      if (failed.length) status.textContent += ' ' + failed.map(item => item.id + ': ' + (item.message || 'Update failed')).join('; ');
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Pause failed.';
    } finally { busy = false; controls(); }
  };
  pause.addEventListener('click', () => void changeStatus('PAUSED'));
  resume.addEventListener('click', () => void changeStatus('ACTIVE'));
  if (typeof state !== 'undefined' && state.user?.role === 'PUBLISHER') root.hidden = true;
  controls();
})();
