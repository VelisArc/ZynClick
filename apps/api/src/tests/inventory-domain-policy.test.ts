import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryDomainPolicySchema, matchesInventoryDomainPolicy, normalizeInventoryDomain } from '../lib/inventory-domain-policy';

test('domain rules normalize IDNs and reject URLs, IPs, wildcards and invalid labels', () => {
    assert.equal(normalizeInventoryDomain(' EXAMPLE.COM. '), 'example.com');
    assert.equal(normalizeInventoryDomain('bücher.example'), 'xn--bcher-kva.example');
    for (const value of ['https://example.com', 'example.com/path', 'example.com:443', '*.example.com',
        '127.0.0.1', 'localhost', '-bad.example', 'a..example', 'user@example.com']) {
        assert.equal(normalizeInventoryDomain(value), null, value);
    }
    assert.deepEqual(inventoryDomainPolicySchema.parse({ allow: ['EXAMPLE.com', 'example.com'], block: [] }),
        { allow: ['example.com'], block: [] });
    assert.equal(inventoryDomainPolicySchema.safeParse({ allow: ['*.example.com'], block: [] }).success, false);
    assert.equal(inventoryDomainPolicySchema.safeParse({ allow: [], block: [], extra: true }).success, false);
});

test('targeting respects DNS boundaries, block precedence and corrupt policies', () => {
    const policy = JSON.stringify({ allow: ['example.com'], block: ['ads.example.com'] });
    assert.equal(matchesInventoryDomainPolicy(policy, 'news.example.com'), true);
    assert.equal(matchesInventoryDomainPolicy(policy, 'example.com'), true);
    assert.equal(matchesInventoryDomainPolicy(policy, 'x.ads.example.com'), false);
    assert.equal(matchesInventoryDomainPolicy(policy, 'notexample.com'), false);
    assert.equal(matchesInventoryDomainPolicy(policy, null), false);
    assert.equal(matchesInventoryDomainPolicy('{broken', 'example.com'), false);
    assert.equal(matchesInventoryDomainPolicy(null, null), true);
    assert.equal(matchesInventoryDomainPolicy(JSON.stringify({ allow: [], block: ['example.com'] }), 'other.com'), true);
});
