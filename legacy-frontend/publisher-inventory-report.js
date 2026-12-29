(() => {
  let activated = false;
  window.ZynPublisherInventoryReport = {
    activate() {
      if (activated) return;
      const root = document.getElementById('publisherInventoryReport');
      if (!root) return;
      activated = true;
      root.hidden = false;
      const get = id => document.getElementById('inventoryReport' + id);
      const days = get('Days'), website = get('Website'), stateFilter = get('State');
      const load = get('Load'), save = get('Export'), cancel = get('Cancel');
      const previous = get('Previous'), next = get('Next'), status = get('Status'), body = get('Rows');
      let page = 0, cursors = [null], nextCursor = null, cutoff = null, busy = false, cancelled = false;
      const money = value => value == null ? '—' : Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      const percent = value => value == null ? '—' : value + '%';
      let trendDialog;
      const showTrend = async (item, trigger) => {
        if (!trendDialog) {
          trendDialog = document.createElement('dialog');
          trendDialog.className = 'inventory-trend-dialog';
          trendDialog.setAttribute('aria-labelledby', 'inventoryTrendTitle');
          trendDialog.innerHTML = '<div class="action-row"><h2 id="inventoryTrendTitle">Daily delivery</h2><button type="button" class="btn btn-light" data-close>Close</button></div><p data-status role="status" aria-live="polite"></p><div class="table-wrap"><table><thead><tr><th>UTC date</th><th>Impressions</th><th>Clicks</th><th>Net earnings</th></tr></thead><tbody></tbody></table></div>';
          document.body.append(trendDialog);
          trendDialog.querySelector('[data-close]').addEventListener('click', () => trendDialog.close());
        }
        const title = trendDialog.querySelector('h2'), message = trendDialog.querySelector('[data-status]');
        const rows = trendDialog.querySelector('tbody');
        title.textContent = item.name + ' · Daily delivery';
        rows.replaceChildren(); message.textContent = 'Loading daily delivery…';
        const requestId = String((Number(trendDialog.dataset.requestId) || 0) + 1);
        trendDialog.dataset.requestId = requestId;
        if (!trendDialog.open) trendDialog.showModal();
        trendDialog.addEventListener('close', () => { if (trigger.isConnected) trigger.focus(); }, { once: true });
        try {
          const query = new URLSearchParams({ days: days.value, asOf: cutoff });
          const result = extractData(await request('/api/publishers/inventory-report/' + encodeURIComponent(item.id) + '/daily?' + query));
          if (trendDialog.dataset.requestId !== requestId || !trendDialog.open) return;
          if (!Array.isArray(result?.daily)) throw new Error('Invalid daily delivery response.');
          for (const day of [...result.daily].reverse()) {
            const row = document.createElement('tr');
            for (const value of [day.date, day.impressions, day.clicks, money(day.earnings)]) {
              const cell = document.createElement('td'); cell.textContent = String(value); row.append(cell);
            }
            rows.append(row);
          }
          message.textContent = 'Daily totals in UTC. The first and last dates may be partial.';
        } catch (error) {
          if (trendDialog.dataset.requestId === requestId && trendDialog.open) message.textContent = errMsg(error);
        }
      };
      const controls = () => {
        days.disabled = website.disabled = stateFilter.disabled = load.disabled = busy;
        save.disabled = busy || !cutoff;
        previous.disabled = busy || page === 0;
        next.disabled = busy || !nextCursor;
      };
      const read = async (cursor, asOf) => {
        const query = new URLSearchParams({ days: days.value, state: stateFilter.value, limit: '100' });
        if (website.value) query.set('websiteId', website.value);
        if (cursor) query.set('after', cursor);
        if (asOf) query.set('asOf', asOf);
        const result = extractData(await request('/api/publishers/inventory-report?' + query));
        if (!result || !Array.isArray(result.rows) || !result.period?.end) throw new Error('Invalid inventory response.');
        return result;
      };
      const render = rows => {
        body.replaceChildren();
        if (!rows.length) {
          const row = document.createElement('tr'), cell = document.createElement('td');
          cell.colSpan = 10; cell.textContent = 'No matching ad units.'; row.append(cell); body.append(row);
        }
        for (const item of rows) {
          const row = document.createElement('tr');
          const change = item.change.impressionsPercent;
          const values = [item.name + ' · ' + item.size, item.website.domain, item.delivery.replaceAll('_', ' '),
            item.current.impressions.toLocaleString(), item.current.clicks.toLocaleString(),
            percent(item.current.ctrPercent), money(item.current.earnings), money(item.current.netEcpm),
            change == null ? 'No baseline' : percent(change), item.recommendations.join(' ') || 'No alerts'];
          for (const value of values) {
            const cell = document.createElement('td'); cell.textContent = String(value); row.append(cell);
          }
          const details = document.createElement('button');
          details.type = 'button'; details.className = 'btn btn-light'; details.textContent = 'Daily delivery';
          details.addEventListener('click', () => void showTrend(item, details));
          row.lastElementChild.append(document.createElement('br'), details);
          body.append(row);
        }
      };
      const show = async target => {
        if (busy) return;
        busy = true; controls(); status.textContent = 'Loading inventory…';
        try {
          const result = await read(cursors[target], cutoff);
          cutoff = result.period.end; page = target; nextCursor = result.nextCursor;
          if (nextCursor) cursors[page + 1] = nextCursor;
          render(result.rows);
          status.textContent = 'Page ' + (page + 1) + ' · Events through ' + new Date(cutoff).toLocaleString();
        } catch (error) {
          status.textContent = errMsg(error);
        } finally { busy = false; controls(); }
      };
      const reset = () => {
        page = 0; cursors = [null]; nextCursor = cutoff = null; body.replaceChildren(); controls();
        status.textContent = 'Load the selected report.';
      };
      for (const filter of [days, website, stateFilter]) filter.addEventListener('change', reset);
      load.addEventListener('click', () => { reset(); void show(0); });
      previous.addEventListener('click', () => void show(page - 1));
      next.addEventListener('click', () => void show(page + 1));
      cancel.addEventListener('click', () => { cancelled = true; status.textContent = 'Cancelling export…'; });
      const csvCell = value => {
        let text = String(value ?? '');
        if (typeof value === 'string' && /^\s*[=+@\-\t\r]/.test(text)) text = "'" + text;
        return '"' + text.replaceAll('"', '""') + '"';
      };
      save.addEventListener('click', async () => {
        if (busy || !cutoff) return;
        busy = true; cancelled = false; cancel.hidden = false; controls();
        const lines = [['unit_id', 'name', 'website', 'platform', 'size', 'delivery', 'period_start', 'period_end',
          'impressions', 'clicks', 'ctr_percent', 'earnings_inr', 'net_ecpm_inr', 'impressions_change_percent',
          'earnings_change_percent'].map(csvCell).join(',')];
        let cursor = null;
        const seen = new Set();
        try {
          do {
            const result = await read(cursor, cutoff);
            if (cancelled) break;
            for (const item of result.rows) {
              lines.push([item.id, item.name, item.website.domain, item.platform, item.size, item.delivery,
                result.period.start, result.period.end, item.current.impressions, item.current.clicks,
                item.current.ctrPercent, item.current.earnings, item.current.netEcpm,
                item.change.impressionsPercent, item.change.earningsPercent].map(csvCell).join(','));
            }
            cursor = result.nextCursor;
            if (cursor && seen.has(cursor)) throw new Error('Repeated report cursor.');
            if (cursor) seen.add(cursor);
            if (lines.length > 50001) throw new Error('Export exceeds 50,000 units. Filter by website.');
            status.textContent = 'Exporting ' + (lines.length - 1) + ' units…';
          } while (cursor && !cancelled);
          if (cancelled) { status.textContent = 'Export cancelled.'; return; }
          const url = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }));
          const link = document.createElement('a'); link.href = url; link.download = 'publisher-inventory.csv';
          document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
          status.textContent = 'Exported ' + (lines.length - 1) + ' units.';
        } catch (error) { status.textContent = errMsg(error); }
        finally { busy = false; cancel.hidden = true; controls(); }
      });
      void (async () => {
        try {
          const sites = extractData(await request('/api/publishers/websites'));
          if (Array.isArray(sites)) for (const site of sites) {
            const option = document.createElement('option'); option.value = site.id; option.textContent = site.domain; website.append(option);
          }
        } catch { status.textContent = 'Website list unavailable. The report can still show all websites.'; }
      })();
      void show(0);
    }
  };
})();
