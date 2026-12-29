(() => {
  const root = document.getElementById('conversionAttribution');
  if (!root) return;
  const get = name => document.getElementById('conversion' + name);
  const select = get('Campaign'), more = get('More'), enable = get('Enable'), disable = get('Disable');
  const refresh = get('Refresh'), previous = get('Previous'), next = get('Next');
  const status = get('Status'), summary = get('Summary'), rows = get('Rows');
  const days = get('Days'), performanceLoad = get('PerformanceLoad'), exportButton = get('Export');
  const performanceStatus = get('PerformanceStatus'), performanceSummary = get('PerformanceSummary');
  const performanceRows = get('PerformanceRows');
  const campaigns = new Map();
  let page = 0, busy = false, cursors = [null], nextCursor = null, reportPage = 0;
  let performance = null;
  const controls = () => {
    const selected = campaigns.get(select.value);
    select.disabled = busy;
    more.disabled = busy;
    enable.disabled = busy || !selected || Boolean(selected.conversion_tracking_since);
    disable.disabled = busy || !selected?.conversion_tracking_since;
    refresh.disabled = busy || !selected;
    previous.disabled = busy || reportPage === 0;
    next.disabled = busy || !nextCursor;
    days.disabled = busy;
    performanceLoad.disabled = busy || !selected;
    exportButton.disabled = busy || !performance;
  };
  const run = async action => {
    if (busy) return;
    busy = true; controls();
    try { await action(); } catch (error) { status.textContent = error.message || 'Unable to load attribution.'; }
    finally { busy = false; controls(); }
  };
  const loadCampaigns = async () => {
    const response = await request('/api/campaigns?page=' + (page + 1) + '&limit=100');
    const list = response?.data?.campaigns;
    if (!Array.isArray(list)) throw new Error('Invalid campaign response.');
    for (const item of list) {
      if (campaigns.has(item.id)) continue;
      campaigns.set(item.id, item);
      const option = document.createElement('option');
      option.value = item.id; option.textContent = item.title;
      select.append(option);
    }
    page++;
    more.hidden = list.length < 100;
    status.textContent = campaigns.size ? 'Select a campaign to view attribution.' : 'No campaigns available.';
  };
  const money = minor => (Number(minor) / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
  const loadReport = async index => {
    if (!select.value) return;
    const query = new URLSearchParams({ limit: '50' });
    if (cursors[index]) query.set('cursor', cursors[index]);
    const result = (await request('/api/campaigns/' + encodeURIComponent(select.value) + '/conversions?' + query))?.data;
    if (!result || !Array.isArray(result.items)) throw new Error('Invalid conversion report.');
    reportPage = index; nextCursor = result.next_cursor;
    if (nextCursor) cursors[index + 1] = nextCursor;
    const selected = campaigns.get(select.value);
    if (selected) selected.conversion_tracking_since = result.campaign.conversion_tracking_since;
    summary.textContent = result.count + ' conversions · ' + money(result.value_minor) +
      ' · Tracking ' + (result.campaign.conversion_tracking_since ? 'enabled' : 'disabled');
    rows.replaceChildren();
    for (const item of result.items) {
      const tr = document.createElement('tr');
      for (const value of [item.external_id, item.click_id, money(item.value_minor), new Date(item.created_at).toLocaleString()]) {
        const td = document.createElement('td'); td.textContent = String(value); tr.append(td);
      }
      rows.append(tr);
    }
    status.textContent = result.count ? 'Report loaded.' : 'No conversions recorded yet.';
  };
  const resetReport = () => {
    cursors = [null]; reportPage = 0; nextCursor = null;
    summary.textContent = ''; rows.replaceChildren();
  };
  const resetPerformance = () => {
    performance = null;
    performanceStatus.textContent = '';
    performanceSummary.textContent = '';
    performanceRows.replaceChildren();
    controls();
  };
  const ratio = value => value == null ? '—' : Number(value).toFixed(2) + '×';
  const loadPerformance = async () => {
    resetPerformance();
    if (!select.value) return;
    performanceStatus.textContent = 'Loading performance…';
    try {
      const result = (await request('/api/campaigns/' + encodeURIComponent(select.value) +
        '/conversion-performance?days=' + encodeURIComponent(days.value)))?.data;
      if (!result || !Array.isArray(result.daily) || !result.totals) throw new Error('Invalid performance report.');
      const t = result.totals;
      performanceSummary.textContent = t.conversions + ' conversions · ' + money(t.valueMinor) +
        ' value · ' + money(t.spendMinor) + ' spend · ROAS ' + ratio(t.returnOnAdSpend) +
        ' · Click conversion rate ' + (t.conversionRatePercent == null ? '—' : t.conversionRatePercent + '%') +
        ' · Cost per conversion ' + (t.costPerConversionMinor == null ? '—' : money(t.costPerConversionMinor));
      for (const row of result.daily) {
        const tr = document.createElement('tr');
        for (const value of [row.date, row.impressions, row.clicks, row.conversions,
          money(row.spendMinor), money(row.valueMinor), ratio(row.returnOnAdSpend)]) {
          const td = document.createElement('td'); td.textContent = String(value); tr.append(td);
        }
        performanceRows.append(tr);
      }
      performance = result;
      performanceStatus.textContent = 'Performance loaded through ' + new Date(result.period.end).toLocaleString() + '.';
    } catch (error) {
      performanceStatus.textContent = error.message || 'Unable to load performance.';
      throw error;
    }
  };
  const exportPerformance = () => {
    if (!performance) return;
    const columns = ['date', 'impressions', 'clicks', 'conversions', 'convertedClicks', 'spendMinor',
      'valueMinor', 'conversionRatePercent', 'costPerConversionMinor', 'returnOnAdSpend'];
    const csv = [columns.join(','), ...performance.daily.map(row =>
      columns.map(key => row[key] ?? '').join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'conversion-performance.csv';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const changeTracking = enabled => run(async () => {
    const id = select.value;
    if (!id) return;
    const result = (await request('/api/campaigns/' + encodeURIComponent(id) + '/conversion-tracking',
      { method: 'PATCH', body: { enabled } }))?.data;
    if (!result) throw new Error('Invalid tracking response.');
    campaigns.get(id).conversion_tracking_since = result.conversion_tracking_since;
    resetReport(); await loadReport(0);
    status.textContent = 'Tracking ' + (enabled ? 'enabled.' : 'disabled.');
  });
  select.addEventListener('change', () => { resetReport(); resetPerformance(); void run(() => loadReport(0)); });
  days.addEventListener('change', resetPerformance);
  performanceLoad.addEventListener('click', () => void run(loadPerformance));
  exportButton.addEventListener('click', exportPerformance);
  more.addEventListener('click', () => void run(loadCampaigns));
  enable.addEventListener('click', () => {
    if (window.confirm('Pass a click ID to this campaign’s landing page and enable conversion tracking?')) void changeTracking(true);
  });
  disable.addEventListener('click', () => {
    if (window.confirm('Disable new conversion attribution for this campaign?')) void changeTracking(false);
  });
  refresh.addEventListener('click', () => { resetReport(); void run(() => loadReport(0)); });
  previous.addEventListener('click', () => void run(() => loadReport(reportPage - 1)));
  next.addEventListener('click', () => void run(() => loadReport(reportPage + 1)));
  void run(loadCampaigns);
})();
