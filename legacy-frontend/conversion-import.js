(() => {
  const root = document.getElementById('conversionImport');
  if (!root) return;
  const get = name => document.getElementById('conversionImport' + name);
  const file = get('File'), start = get('Start'), stop = get('Stop'), status = get('Status');
  const progress = get('Progress'), rows = get('Rows'), download = get('Download');
  let items = [], outcomes = [], offset = 0, busy = false, stopped = false, selection = 0, failures = 0;
  let created = 0, repeated = 0, rejected = 0;
  const controls = () => {
    file.disabled = busy;
    start.disabled = busy || !items.length || offset >= items.length;
    start.textContent = offset ? 'Resume import' : 'Import validated rows';
    stop.disabled = !busy || stopped;
    download.disabled = busy || !items.length;
    progress.max = items.length || 1; progress.value = offset;
  };
  const addRow = (index, result) => {
    const tr = document.createElement('tr');
    for (const value of [index + 2, items[index].campaignId, items[index].externalId, result]) {
      const td = document.createElement('td'); td.textContent = String(value); tr.append(td);
    }
    rows.append(tr);
  };
  file.addEventListener('change', async () => {
    const current = ++selection;
    items = []; outcomes = []; offset = created = repeated = rejected = failures = 0;
    rows.replaceChildren(); controls();
    const selected = file.files?.[0];
    if (!selected) { status.textContent = 'Choose a CSV file.'; return; }
    try {
      if (selected.size > 2 * 1024 * 1024) throw new Error('CSV exceeds 2 MB.');
      const text = await selected.text();
      if (current !== selection) return;
      items = ZynConversionCsv.parseConversionCsv(text);
      outcomes = items.map(() => 'pending');
      for (let i = 0; i < Math.min(items.length, 5); i++) addRow(i, 'Preview');
      status.textContent = items.length + ' rows validated. Review the preview before importing.';
    } catch (error) {
      if (current === selection) status.textContent = error.message || 'Unable to read CSV.';
    } finally { if (current === selection) controls(); }
  });
  stop.addEventListener('click', () => { stopped = true; controls(); });
  download.addEventListener('click', () => {
    if (busy || !items.length) return;
    const report = items.map((item, index) => ({ row: index + 2, ...item, status: outcomes[index] }));
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'conversion-import-reconciliation.json';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  start.addEventListener('click', async () => {
    if (busy || !items.length || offset >= items.length) return;
    busy = true; stopped = false;
    if (!offset) rows.replaceChildren();
    controls();
    try {
      while (offset < items.length && !stopped) {
        status.textContent = 'Submitting rows ' + (offset + 1) + '–' + Math.min(offset + 40, items.length) + ' of ' + items.length + '…';
        const batch = items.slice(offset, offset + 40);
        for (let i = 0; i < batch.length; i++) outcomes[offset + i] = 'unconfirmed';
        const response = await request('/api/conversions/batch', { method: 'POST', body: { items: batch } });
        const results = response?.data?.results;
        if (!Array.isArray(results) || results.length !== batch.length ||
            results.some((item, index) => item.index !== index || ![200, 201, 404, 409, 422].includes(item.status))) {
          throw new Error('Invalid batch response. Resume to retry this batch.');
        }
        results.forEach((item, index) => {
          outcomes[offset + index] = item.status;
          if (item.status === 201) created++;
          else if (item.status === 200) repeated++;
          else {
            rejected++; failures++;
            if (failures <= 100) addRow(offset + index, ({ 404: 'Campaign unavailable', 409: 'ID conflict', 422: 'Click ineligible' })[item.status]);
          }
        });
        offset += batch.length; controls();
      }
      status.textContent = (stopped && offset < items.length ? 'Stopped. ' : 'Import complete. ') +
        offset + '/' + items.length + ' processed · ' + created + ' created · ' + repeated + ' already recorded · ' +
        rejected + ' rejected' + (failures > 100 ? ' (first 100 failures shown)' : '') + '.';
    } catch (error) {
      status.textContent = (error.message || 'Import interrupted.') +
        ' Resume to retry from row ' + (offset + 2) + '. The last batch may already have been recorded.';
    } finally { busy = false; controls(); }
  });
  controls();
})();
