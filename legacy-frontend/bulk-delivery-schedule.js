(() => {
  const form = document.getElementById('bulkScheduleForm');
  if (!form) return;
  const el = name => document.getElementById('bulkSchedule' + name);
  const zone = el('Zone'), remove = el('Remove'), allDay = el('AllDay');
  const start = el('Start'), end = el('End'), days = el('Days');
  const message = el('Message'), results = el('Results'), apply = el('Apply'), undo = el('Undo');
  zone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  for (const [index, name] of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].entries()) {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox'; input.value = String(index + 1); input.checked = index < 5;
    label.append(input, document.createTextNode(' ' + name)); days.append(label);
  }
  let preview = null, undoChanges = [], busy = false;
  const controls = () => {
    remove.disabled = busy; zone.disabled = busy || remove.checked; days.disabled = busy || remove.checked;
    allDay.disabled = busy || remove.checked; start.disabled = end.disabled = busy || remove.checked || allDay.checked;
    apply.disabled = busy || !preview?.items.some(item => item.editable);
    undo.disabled = busy || !undoChanges.length;
    form.querySelector('button[type="submit"]').disabled = busy;
  };
  const run = async fn => {
    if (busy) return;
    busy = true; controls();
    try { await fn(); } catch (error) { message.textContent = error.message || 'Schedule request failed.'; }
    finally { busy = false; controls(); }
  };
  const minute = value => {
    const [hour, min] = value.split(':').map(Number);
    return hour * 60 + min;
  };
  const proposed = () => {
    if (remove.checked) return null;
    const selected = [...days.querySelectorAll('input:checked')].map(input => Number(input.value));
    if (!selected.length) throw new Error('Select at least one weekday.');
    const from = allDay.checked ? 0 : minute(start.value), until = allDay.checked ? 1440 : minute(end.value);
    if (!Number.isFinite(from) || !Number.isFinite(until) || from === until) throw new Error('Start and end must differ.');
    return { timezone: zone.value.trim(), windows: selected.map(day => ({ day, start: from, end: until })) };
  };
  form.addEventListener('input', () => {
    preview = null; results.replaceChildren(); message.textContent = 'Preview the updated schedule before applying.'; controls();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const ids = typeof selectedCampaignIds !== 'undefined' ? [...selectedCampaignIds] :
        [...document.querySelectorAll('#campaignsTableBody input[data-campaign-select]:checked')].map(i => i.dataset.campaignSelect);
      if (!ids.length) throw new Error('Select campaigns in the campaign table first.');
      const data = (await request('/api/campaigns/bulk-delivery-schedule/preview', {
        method: 'POST', body: { ids, schedule: proposed() },
      }))?.data;
      if (!data || !Array.isArray(data.items)) throw new Error('Invalid schedule preview.');
      preview = data; results.replaceChildren();
      const description = document.createElement('p');
      description.textContent = data.preview
        ? data.preview.eligible_minutes + ' eligible minutes in the next 7 days (' + data.preview.timezone + ').'
        : 'Weekly restrictions will be removed.';
      results.append(description);
      const list = document.createElement('ul');
      for (const item of data.items) {
        const line = document.createElement('li');
        line.textContent = (item.title || item.id) + ' · ' + (item.editable ? 'Ready' : item.reason || 'Read-only');
        list.append(line);
      }
      results.append(list); message.textContent = 'Review the selected campaigns before applying.';
    });
  });
  const send = async changes => {
    const data = (await request('/api/campaigns/bulk-delivery-schedule/apply', { method: 'POST', body: { changes } }))?.data;
    if (!data || !Array.isArray(data.results)) throw new Error('Invalid schedule result. Refresh before retrying.');
    return data;
  };
  const report = data => {
    const failed = data.results.filter(r => !r.success);
    message.textContent = (data.results.length - failed.length) + ' updated, ' + failed.length + ' failed. ' +
      failed.map(r => r.id + ': ' + r.message).join(' ') +
      (data.cacheInvalidated ? '' : ' Delivery cache invalidation needs attention.') +
      (data.auditFailures?.length ? ' Audit logging failed for: ' + data.auditFailures.join(', ') : '');
  };
  apply.addEventListener('click', () => {
    if (!preview || !window.confirm('Apply this schedule to the editable campaigns in the preview?')) return;
    void run(async () => {
      const changes = preview.items.filter(i => i.editable).map(i => ({ id: i.id, revision: i.revision, schedule: preview.schedule }));
      const data = await send(changes);
      undoChanges = data.results.filter(r => r.success).map(r => ({ id: r.id, revision: r.revision, schedule: r.previous }));
      preview = null; report(data);
    });
  });
  undo.addEventListener('click', () => {
    if (!undoChanges.length || !window.confirm('Restore the previous schedules for the last successful changes?')) return;
    void run(async () => {
      const data = await send(undoChanges);
      const failed = new Set(data.results.filter(r => !r.success).map(r => r.id));
      undoChanges = undoChanges.filter(change => failed.has(change.id));
      report(data);
    });
  });
  controls();
})();
