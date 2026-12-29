(() => {
  if (!document.getElementById('campaignAlerts')) return;
  const el = name => document.getElementById('alert' + name);
  const campaign = el('Campaign'), kind = el('Kind'), threshold = el('Threshold');
  const days = el('Days'), minimum = el('Minimum'), enabled = el('Enabled'), status = el('Status');
  const form = el('RuleForm'), inbox = el('Inbox');
  let rules = new Map(), page = 0, cursor = null, unread = 0, busy = false;
  const controls = () => {
    campaign.disabled = kind.disabled = enabled.disabled = busy;
    threshold.disabled = busy || kind.value === 'NO_IMPRESSIONS';
    days.disabled = busy || kind.value === 'BUDGET_PERCENT';
    minimum.disabled = busy || kind.value !== 'CTR_BELOW';
    form.querySelector('button[type="submit"]').disabled = busy || !campaign.value;
    el('MoreCampaigns').disabled = busy; el('Refresh').disabled = busy; el('More').disabled = busy;
  };
  const run = async fn => {
    if (busy) return;
    busy = true; controls();
    try { await fn(); } catch (error) { status.textContent = error.message || 'Alert request failed.'; }
    finally { busy = false; controls(); }
  };
  const showRule = () => {
    const rule = rules.get(kind.value);
    threshold.value = rule?.threshold ?? (kind.value === 'CTR_BELOW' ? '1' : '80');
    days.value = rule?.window_days ?? 1;
    minimum.value = rule?.min_impressions ?? 100;
    enabled.checked = rule ? rule.enabled : true;
    controls();
  };
  const loadRules = async () => {
    rules.clear();
    if (campaign.value) {
      const data = (await request('/api/campaigns/' + encodeURIComponent(campaign.value) + '/alert-rules'))?.data;
      if (!Array.isArray(data)) throw new Error('Invalid alert rules.');
      for (const rule of data) rules.set(rule.kind, rule);
    }
    showRule(); status.textContent = campaign.value ? 'Rules loaded.' : 'Select a campaign to configure a rule.';
  };
  const loadCampaigns = async () => {
    const data = (await request('/api/campaigns?page=' + (page + 1) + '&limit=100'))?.data?.campaigns;
    if (!Array.isArray(data)) throw new Error('Invalid campaign list.');
    for (const row of data) {
      const option = document.createElement('option'); option.value = row.id; option.textContent = row.title;
      campaign.append(option);
    }
    page++; el('MoreCampaigns').hidden = data.length < 100;
  };
  const loadInbox = async append => {
    const query = new URLSearchParams({ limit: '30' });
    if (append && cursor) query.set('cursor', cursor);
    const data = (await request('/api/campaign-alerts?' + query))?.data;
    if (!data || !Array.isArray(data.items)) throw new Error('Invalid alert inbox.');
    if (!append) inbox.replaceChildren();
    cursor = data.next_cursor; el('More').hidden = !cursor;
    for (const alert of data.items) {
      const card = document.createElement('article'); card.className = 'payment-method-card';
      const text = document.createElement('p');
      text.textContent = alert.rule.campaign.title + ' · ' + alert.message + ' · ' + new Date(alert.created_at).toLocaleString();
      card.append(text);
      if (!alert.read_at) {
        const read = document.createElement('button'); read.type = 'button'; read.className = 'btn btn-light';
        read.textContent = 'Mark read';
        read.addEventListener('click', () => void run(async () => {
          await request('/api/campaign-alerts/' + encodeURIComponent(alert.id) + '/read', { method: 'POST' });
          read.remove();
          unread = Math.max(0, unread - 1);
          status.textContent = `Alert marked read. ${unread} unread alerts.`;
        }));
        card.append(read);
      }
      inbox.append(card);
    }
    if (!append) {
      unread = Math.max(0, Number(data.unread) || 0);
      status.textContent = data.items.length ? `${unread} unread alerts.` : 'No alerts yet.';
    }
  };
  campaign.addEventListener('change', () => void run(loadRules));
  kind.addEventListener('change', showRule);
  el('MoreCampaigns').addEventListener('click', () => void run(loadCampaigns));
  el('Refresh').addEventListener('click', () => void run(() => loadInbox(false)));
  el('More').addEventListener('click', () => void run(() => loadInbox(true)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      if (!campaign.value) return;
      const body = { kind: kind.value, threshold: kind.value === 'NO_IMPRESSIONS' ? null : Number(threshold.value),
        windowDays: Number(days.value), minImpressions: Number(minimum.value), enabled: enabled.checked };
      const result = (await request('/api/campaigns/' + encodeURIComponent(campaign.value) + '/alert-rules',
        { method: 'PUT', body }))?.data;
      if (!result) throw new Error('Invalid rule response.');
      rules.set(result.kind, result); status.textContent = 'Alert rule saved.';
    });
  });
  void run(async () => { await loadCampaigns(); await loadInbox(false); });
})();
