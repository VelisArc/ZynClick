import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getCountryFromIP } from '../utils/helpers';

test('private IPs use the configured local country or UNKNOWN', () => {
    assert.equal(getCountryFromIP('127.0.0.1'), /^[A-Z]{2}$/.test((process.env.LOCAL_COUNTRY_CODE || '').trim().toUpperCase()) ? (process.env.LOCAL_COUNTRY_CODE || '').trim().toUpperCase() : 'UNKNOWN');
});

test('unresolved public IPs return UNKNOWN', () => {
    assert.equal(getCountryFromIP('8.8.8.8'), 'UNKNOWN');
});
