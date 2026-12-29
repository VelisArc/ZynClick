window.openCreativePreflight = async (id, trigger) => {
  let dialog = document.getElementById('creativePreflightDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'creativePreflightDialog';
    dialog.className = 'campaign-insights-dialog';
    dialog.setAttribute('aria-labelledby', 'creativePreflightTitle');
    const heading = document.createElement('h2');
    heading.id = 'creativePreflightTitle'; heading.textContent = 'Creative preflight';
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'btn btn-light'; close.textContent = 'Close';
    close.addEventListener('click', () => dialog.close());
    const content = document.createElement('div');
    content.dataset.preflightContent = ''; content.setAttribute('role', 'status');
    dialog.append(heading, content, close);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.returnFocus?.focus());
  }
  dialog.returnFocus = trigger;
  const content = dialog.querySelector('[data-preflight-content]');
  content.textContent = 'Inspecting campaign creative…';
  if (!dialog.open) dialog.showModal();
  const token = Symbol();
  dialog.loadToken = token;
  try {
    const report = (await request('/api/campaigns/' + encodeURIComponent(id) + '/creative-preflight'))?.data;
    if (dialog.loadToken !== token || !dialog.open) return;
    if (!report || !Array.isArray(report.checks)) throw new Error('Invalid preflight response.');
    const summary = document.createElement('p');
    summary.textContent = report.title + ' · ' + report.readiness;
    const list = document.createElement('ul');
    for (const check of report.checks) {
      const item = document.createElement('li');
      item.textContent = check.status + ' · ' + check.code + ' — ' + check.message;
      list.append(item);
    }
    const detail = document.createElement('p');
    const asset = report.asset;
    detail.textContent = asset?.state === 'VERIFIED'
      ? [asset.format, asset.width && asset.height ? asset.width + ' × ' + asset.height + ' px' : '',
        Math.ceil(asset.bytes / 1024) + ' KB'].filter(Boolean).join(' · ')
      : 'Asset inspection: ' + (asset?.state || 'UNKNOWN');
    content.replaceChildren(summary, list, detail);
  } catch (error) {
    if (dialog.loadToken === token && dialog.open) content.textContent = error.message || 'Unable to inspect creative.';
  }
};
