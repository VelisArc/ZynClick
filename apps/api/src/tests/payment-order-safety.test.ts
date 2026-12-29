import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { isDefinitiveOrderRejection, validateProviderOrder } from '../services/payment-order-safety';

test('timeouts and rate limits remain ambiguous', () => {
    assert.equal(isDefinitiveOrderRejection(400), true);
    for (const status of [200, 408, 409, 429, 500, 503]) assert.equal(isDefinitiveOrderRejection(status), false);
});

test('provider orders must match the requested amount and currency', () => {
    const expected = { amount: 10000, currency: 'INR', receipt: 'receipt1' };
    assert.deepEqual(validateProviderOrder({ id: 'order_1', amount: 10000, currency: 'INR' }, expected),
        { id: 'order_1', ...expected });
    for (const response of [null, {}, { id: 'order_1', amount: 1, currency: 'INR' },
        { id: 'order_1', amount: 10000, currency: 'USD' },
        { id: 'order_1', amount: 10000, currency: 'INR', receipt: 'other' }]) {
        assert.throws(() => validateProviderOrder(response, expected));
    }
});
