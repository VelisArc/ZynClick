window.openCreativeVariantComparison = async (id, trigger) => {
  let dialog = document.getElementById('variantComparisonDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'variantComparisonDialog';
    dialog.className = 'campaign-insights-dialog';
    dialog.setAttribute('aria-labelledby', 'variantComparisonTitle');
    const title = document.createElement('h2');
    title.id = 'variantComparisonTitle';
    title.textContent = 'Creative variant comparison';
    const label = document.createElement('label');
    label.textContent = 'Report window ';
    const days = document.createElement('select');
    days.dataset.days = '';
    for (const n of [7, 14, 30, 60, 90]) {
      const option = document.createElement('option');
      option.value = String(n); option.textContent = n + ' days'; option.selected = n === 30;
      days.append(option);
    }
    label.append(days);
    const content = document.createElement('div');
    content.dataset.content = ''; content.setAttribute('role', 'status');
    const exportButton = document.createElement('button');
    exportButton.type = 'button'; exportButton.className = 'btn btn-light';
    exportButton.dataset.export = ''; exportButton.textContent = 'Export CSV';
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'btn btn-light'; close.textContent = 'Close';
    close.addEventListener('click', () => dialog.close());
    dialog.append(title, label, content, exportButton, close);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.returnFocus?.focus());
    days.addEventListener('change', () => dialog.reload?.());
    exportButton.addEventListener('click', () => {
      if (!dialog.report) return;
      const columns = ['id','title','slot','status','impressions','clicks','conversions','convertedClicks',
        'spendMinor','valueMinor','ctrPercent','conversionRatePercent','lower95','upper95'];
      const cell = value => {
        let s = value == null ? '' : String(value);
        if (/^\s*[=+\-@]/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
      };
      const lines = [columns.map(cell).join(','), ...dialog.report.rows.map(r => [
        r.id,r.title,r.slot,r.status,r.impressions,r.clicks,r.conversions,r.convertedClicks,r.spendMinor,r.valueMinor,
        r.ctrPercent,r.conversionRate?.rate,r.conversionRate?.lower,r.conversionRate?.upper,
      ].map(cell).join(','))];
      const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url; link.download = 'creative-variant-comparison.csv'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
  dialog.returnFocus = trigger;
  dialog.reload = async () => {
    const token = Symbol();
    dialog.loadToken = token;
    dialog.report = null;
    const content = dialog.querySelector('[data-content]');
    const exportButton = dialog.querySelector('[data-export]');
    exportButton.disabled = true;
    content.textContent = 'Loading variant results…';
    try {
      const days = dialog.querySelector('[data-days]').value;
      const response = await request('/api/campaigns/' + encodeURIComponent(id) +
        '/creative-variants/comparison?days=' + encodeURIComponent(days));
      if (dialog.loadToken !== token || !dialog.open) return;
      const report = response?.data;
      if (!Array.isArray(report?.rows)) throw new Error('Invalid comparison response.');
      const note = document.createElement('p');
      note.textContent = report.methodology + ' Results are measured against variant ' +
        (report.rows.find(r => r.id === report.baselineId)?.slot || 'A') + '.';
      const table = document.createElement('table');
      table.className = 'data-table';
      const header = table.createTHead().insertRow();
      for (const name of ['Variant','Impressions','Clicks','CTR','Conversions','Click conversion rate (95% interval)','Spend','ROAS']) {
        const th = document.createElement('th'); th.scope = 'col'; th.textContent = name; header.append(th);
      }
      const body = table.createTBody();
      const percent = n => n == null ? '—' : Number(n).toFixed(2) + '%';
      for (const r of report.rows) {
        const rate = r.conversionRate;
        const values = [r.slot + ' · ' + r.title, r.impressions, r.clicks, percent(r.ctrPercent), r.conversions,
          rate ? percent(rate.rate) + ' (' + percent(rate.lower) + '–' + percent(rate.upper) + ')' : '—',
          (r.spendMinor / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' }),
          r.returnOnAdSpend == null ? '—' : Number(r.returnOnAdSpend).toFixed(2) + '×'];
        const tr = body.insertRow();
        for (const value of values) tr.insertCell().textContent = String(value);
      }
      const wrapper = document.createElement('div');
      wrapper.className = 'table-scroll'; wrapper.append(table);
      content.replaceChildren(note, wrapper);
      dialog.report = report;
      exportButton.disabled = false;
    } catch (error) {
      if (dialog.loadToken === token && dialog.open) content.textContent = error.message || 'Unable to load comparison.';
    }
  };
  if (!dialog.open) dialog.showModal();
  await dialog.reload();
};
