(() => {
  const main = document.querySelector('main');
  if (!main || !location.pathname.endsWith('/admin-dashboard.html')) return;
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  };
  const button = (text, action) => {
    const node = el('button', text, 'btn btn-light');
    node.type = 'button'; node.addEventListener('click', action); return node;
  };
  const statuses = ['OPEN','IN_REVIEW','RESOLVED','DISMISSED'];
  const transitions = {
    OPEN: ['IN_REVIEW','DISMISSED'], IN_REVIEW: ['OPEN','RESOLVED','DISMISSED'],
    RESOLVED: ['IN_REVIEW'], DISMISSED: ['IN_REVIEW'],
  };
  const api = async (path, options) => {
    const result = await request('/api/admin/traffic-quality/cases' + path, options);
    if (!result?.success) throw new Error(result?.message || 'Review request failed.');
    return result.data;
  };
  const panel = el('section', null, 'panel');
  const details = el('details'), summary = el('summary', 'Traffic review cases');
  const filter = el('select');
  filter.setAttribute('aria-label', 'Filter cases by status');
  for (const s of ['', ...statuses]) {
    const option = el('option', s || 'All statuses'); option.value = s; filter.append(option);
  }
  const message = el('p'); message.setAttribute('role', 'status');
  const list = el('div');
  let next = null, busy = false;
  const more = button('Next page', () => load(next));
  const reload = button('Refresh cases', () => load(null));
  const load = async after => {
    if (busy) return;
    busy = true; more.disabled = reload.disabled = true;
    message.textContent = 'Loading review cases…';
    try {
      const query = new URLSearchParams({ limit: '30' });
      if (filter.value) query.set('status', filter.value);
      if (after) query.set('after', after);
      const result = await api('?' + query);
      next = result.next_cursor;
      list.replaceChildren();
      for (const item of result.items) {
        const row = el('p', item.campaign.title + ' · ' + item.status + ' · v' + item.version + ' ');
        row.append(button('Open case', event => openCase(item.id, event.currentTarget)));
        list.append(row);
      }
      message.textContent = result.items.length ? 'Showing ' + result.items.length + ' cases.' : 'No matching cases.';
    } catch (error) { message.textContent = error.message || 'Unable to load cases.'; }
    finally { busy = false; more.disabled = !next; reload.disabled = false; }
  };
  filter.addEventListener('change', () => load(null));
  details.append(summary, filter, reload, message, list, more);
  panel.append(details); main.append(panel);
  details.addEventListener('toggle', () => { if (details.open) void load(null); });
  more.disabled = true;

  const dialog = el('dialog', null, 'campaign-insights-dialog');
  const title = el('h2', 'Traffic review case');
  title.id = 'trafficReviewTitle'; dialog.setAttribute('aria-labelledby', title.id);
  const content = el('div'); content.setAttribute('role', 'status');
  const close = button('Close', () => dialog.close());
  dialog.append(title, content, close); document.body.append(dialog);
  dialog.addEventListener('close', () => { dialog.token = null; dialog.returnFocus?.focus(); });
  const show = trigger => { dialog.returnFocus = trigger; if (!dialog.open) dialog.showModal(); };
  const render = (review, events, nextVersion, campaign, days) => {
    content.replaceChildren();
    const evidence = review?.snapshot;
    if (review) {
      content.append(el('p', review.campaign.title + ' · ' + review.status + ' · version ' + review.version));
      const signal = evidence?.signal;
      content.append(el('p', signal
        ? 'Evidence · ' + signal.clicks + ' clicks · ' + signal.impressions + ' impressions · ' + signal.signals.join(', ')
        : 'Latest evidence has no flagged signals.'));
      if (evidence?.period) content.append(el('p', evidence.period.start + ' to ' + evidence.period.endExclusive));
    } else content.append(el('p', 'Open a review for campaign ' + campaign + ' using the last ' + days + ' days of signals.'));
    const form = el('form', null, 'form-stack');
    let state;
    if (review) {
      const label = el('label', 'Decision ');
      state = el('select');
      for (const s of [review.status, ...(transitions[review.status] || [])]) {
        const option = el('option', s); option.value = s; state.append(option);
      }
      label.append(state); form.append(label);
    }
    const refresh = el('input'); refresh.type = 'checkbox';
    const windowSelect = el('select');
    for (const n of [1,3,7]) { const o = el('option', n + ' days'); o.value = n; o.selected = n === days; windowSelect.append(o); }
    if (review) {
      const label = el('label', 'Refresh evidence '); label.append(refresh, windowSelect); form.append(label);
    }
    const noteLabel = el('label', 'Review note ');
    const note = el('textarea'); note.required = true; note.minLength = 8; note.maxLength = 2000; noteLabel.append(note);
    const save = el('button', review ? 'Save decision' : 'Open case', 'btn btn-dark'); save.type = 'submit';
    const result = el('p'); result.setAttribute('role', 'status');
    form.append(noteLabel, save, result); content.append(form);
    form.addEventListener('submit', async event => {
      event.preventDefault(); save.disabled = true; result.textContent = 'Saving…';
      try {
        let id;
        if (!review) {
          const created = await api('', { method: 'POST', body: { campaignId: campaign, days, note: note.value } });
          id = created.id;
        } else {
          const body = { expectedVersion: review.version, note: note.value };
          if (state.value !== review.status) body.status = state.value;
          if (refresh.checked) body.refreshDays = Number(windowSelect.value);
          await api('/' + encodeURIComponent(review.id), { method: 'PATCH', body }); id = review.id;
        }
        await openCase(id, dialog.returnFocus);
        if (details.open) void load(null);
      } catch (error) { result.textContent = error.message || 'Unable to save review.'; save.disabled = false; }
    });
    if (review) {
      const history = el('section'); history.append(el('h3', 'Decision history'));
      const appendEvents = rows => {
        for (const event of rows) history.append(el('p',
          'v' + event.version + ' · ' + event.status + ' · ' + event.created_at + ' · ' + event.note));
      };
      appendEvents(events);
      let before = nextVersion;
      const older = button('Older decisions', async () => {
        older.disabled = true;
        try {
          const page = await api('/' + encodeURIComponent(review.id) + '?beforeVersion=' + before);
          appendEvents(page.events); before = page.next_before_version; older.hidden = !before;
        } catch (error) { result.textContent = error.message || 'Unable to load history.'; }
        finally { older.disabled = false; }
      });
      older.hidden = !before; history.append(older); content.append(history);
    }
  };
  async function openCase(id, trigger) {
    show(trigger);
    const token = Symbol(); dialog.token = token; content.textContent = 'Loading case…';
    try {
      const data = await api('/' + encodeURIComponent(id));
      if (dialog.token === token && dialog.open) render(data.review, data.events, data.next_before_version,
        data.review.campaign_id, data.review.snapshot?.period?.days || 3);
    } catch (error) {
      if (dialog.token === token && dialog.open) content.textContent = error.message || 'Unable to load case.';
    }
  }
  window.openTrafficReviewForCampaign = async (campaign, days, trigger) => {
    show(trigger);
    const token = Symbol(); dialog.token = token; content.textContent = 'Checking existing cases…';
    try {
      const data = await api('?campaignId=' + encodeURIComponent(campaign));
      if (dialog.token !== token || !dialog.open) return;
      if (data.items.length) await openCase(data.items[0].id, trigger);
      else render(null, [], null, campaign, days);
    } catch (error) {
      if (dialog.token === token && dialog.open) content.textContent = error.message || 'Unable to load case.';
    }
  };
})();
