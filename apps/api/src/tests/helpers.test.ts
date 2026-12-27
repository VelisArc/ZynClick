import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCTR, calculateECPM, generateAdSnippet, getPagination } from '../utils/helpers';

test('pagination produces bounded integer offsets for invalid input', () => {
    assert.deepEqual(getPagination(NaN, Infinity), { skip: 0, take: 20, page: 1, limit: 20 });
    assert.deepEqual(getPagination(2.9, 200), { skip: 100, take: 100, page: 2, limit: 100 });
    assert.deepEqual(getPagination(-1, 0), { skip: 0, take: 1, page: 1, limit: 1 });
});

test('ad snippets escape values placed in HTML attributes', () => {
    const snippet = generateAdSnippet('unit" onload="alert(1)', 'https://example.com/', 'WEB', 'site"<x>');
    assert.ok(snippet.includes('unit&quot; onload=&quot;alert(1)'));
    assert.ok(snippet.includes('site&quot;&lt;x&gt;'));
    assert.ok(!snippet.includes('onload="'));
});

test('metrics handle empty denominators', () => {
    assert.equal(calculateCTR(3, 0), 0);
    assert.equal(calculateECPM(3, 0), 0);
    assert.equal(calculateCTR(5, 200), 2.5);
    assert.equal(calculateECPM(5, 200), 25);
});
