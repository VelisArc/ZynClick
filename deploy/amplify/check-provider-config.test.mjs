import test from 'node:test';
import assert from 'node:assert/strict';
import { providerConfigErrors } from './check-provider-config.mjs';

test('unused providers and complete settings are accepted', () => {
  assert.deepEqual(providerConfigErrors({}), []);
  assert.deepEqual(providerConfigErrors({
    RAZORPAY_KEY_ID: 'key', RAZORPAY_KEY_SECRET: 'secret', RAZORPAY_WEBHOOK_SECRET: 'hook',
    CASHFREE_PAYOUT_CLIENT_ID: 'client', CASHFREE_PAYOUT_CLIENT_SECRET: 'secret',
    CASHFREE_PAYOUT_BASE_URL: 'https://payout.example.com',
  }), []);
});

test('partial and placeholder credentials fail without exposing values', () => {
  const errors = providerConfigErrors({ RAZORPAY_KEY_ID: 'sensitive-value', RAZORPAY_KEY_SECRET: 'YOUR_SECRET' });
  assert.equal(errors.length, 1);
  assert.doesNotMatch(errors.join(' '), /sensitive-value|YOUR_SECRET/);
});

test('cashfree rejects unsafe URLs and orphaned webhook secrets', () => {
  assert.ok(providerConfigErrors({ CASHFREE_PAYOUT_BASE_URL: 'http://example.com' }).length);
  assert.ok(providerConfigErrors({ CASHFREE_PAYOUT_BASE_URL: 'https://user:pass@example.com' }).length);
  assert.ok(providerConfigErrors({ CASHFREE_PAYOUT_WEBHOOK_SECRET: 'secret' }).length);
});
