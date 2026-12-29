(() => {
  const form = document.getElementById('createCampaignForm');
  const button = document.getElementById('campaignForecastBtn');
  const output = document.getElementById('campaignForecastResult');
  const horizon = document.getElementById('campaignForecastDays');
  if (!form || !button || !output || !horizon) return;
  const field = name => form.querySelector(`[name="${name}"]`);
  let revision = 0;
  const invalidate = () => {
    revision++;
    output.textContent = 'Inputs changed. Estimate delivery again to refresh the forecast.';
  };
  for (const element of [horizon, ...['budget', 'bid_amount', 'billing_model', 'expected_ctr', 'daily_impression_cap'].map(field)]) {
    element?.addEventListener('input', invalidate);
  }
  button.addEventListener('click', async () => {
    const budget = Number(field('budget')?.value);
    const bid = Number(field('bid_amount')?.value);
    const ctrText = field('expected_ctr')?.value?.trim();
    const capText = field('daily_impression_cap')?.value?.trim();
    const days = Number(horizon.value);
    if (!(budget > 0) || !(bid > 0) || !ctrText || !Number.isFinite(Number(ctrText)) || Number(ctrText) < 0 || Number(ctrText) > 100 || !horizon.reportValidity() || (capText && (!Number.isSafeInteger(Number(capText)) || Number(capText) < 1))) {
      output.textContent = 'Enter a positive budget and bid, a CTR from 0 to 100, and valid days and cap.';
      return;
    }
    const current = ++revision;
    button.disabled = true;
    output.textContent = 'Calculating forecast…';
    try {
      const response = await request('/api/campaigns/forecast', { method: 'POST', body: {
        budget, bid, billingModel: field('billing_model')?.value, ctrPercent: Number(ctrText), days,
        ...(capText ? { dailyImpressionCap: Number(capText) } : {})
      } });
      if (current !== revision) return;
      const result = response.data;
      if (!result) throw new Error('Forecast response is unavailable.');
      const number = value => value === null ? 'Unknown' : Number(value).toLocaleString('en-IN');
      const money = value => value === null ? 'Unknown' : Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      output.textContent = `Estimated impressions ${number(result.estimatedImpressions)} · Clicks ${number(result.estimatedClicks)} · Spend ${money(result.estimatedSpend)} · Remaining ${money(result.remainingBudget)}. Limit ${result.limitingFactor.replaceAll('_', ' ').toLowerCase()}. Uses the base CPM bid and supplied CTR. Auction and creative multipliers may change actual charges.`;
    } catch (error) {
      if (current === revision) output.textContent = error instanceof Error ? error.message : 'Forecast failed. Please retry.';
    } finally {
      button.disabled = false;
    }
  });
})();
