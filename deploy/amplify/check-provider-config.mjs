import { pathToFileURL } from 'node:url';

export function providerConfigErrors(env) {
  const errors = [];
  const value = name => (env[name] || '').trim();
  const configured = name => Boolean(value(name)) && !/YOUR_|REPLACE|PLACEHOLDER/i.test(value(name));
  const groups = [
    ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'],
    ['CASHFREE_PAYOUT_CLIENT_ID', 'CASHFREE_PAYOUT_CLIENT_SECRET', 'CASHFREE_PAYOUT_BASE_URL'],
  ];
  for (const group of groups) {
    if (group.some(name => value(name)) && !group.every(configured)) {
      errors.push('Set valid values for ' + group.join(', '));
    }
  }
  if (value('CASHFREE_PAYOUT_WEBHOOK_SECRET') && !configured('CASHFREE_PAYOUT_WEBHOOK_SECRET')) {
    errors.push('CASHFREE_PAYOUT_WEBHOOK_SECRET must be a valid secret');
  }
  if (value('CASHFREE_PAYOUT_WEBHOOK_SECRET') && !groups[1].every(configured)) {
    errors.push('Configure Cashfree payout credentials before its webhook secret');
  }
  if (value('CASHFREE_PAYOUT_BASE_URL')) {
    try {
      const url = new URL(value('CASHFREE_PAYOUT_BASE_URL'));
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error();
    } catch { errors.push('CASHFREE_PAYOUT_BASE_URL must be an HTTPS URL without credentials, query or fragment'); }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = providerConfigErrors(process.env);
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
