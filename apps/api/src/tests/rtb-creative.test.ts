import assert from 'node:assert/strict';
import test from 'node:test';
import { bannerMarkup, nativeMarkup, parseNative } from '../services/rtb-creative';

test('native bids require viewability support and satisfy required assets', () => {
    const assets = [{ id: 1, required: 1, title: { len: 4 } },
        { id: 2, required: 1, img: { type: 3, wmin: 200 } }];
    assert.equal(parseNative(JSON.stringify({ assets, eventtrackers: [] })), null);
    const spec = parseNative(JSON.stringify({ native: {
        assets, eventtrackers: [{ event: 2, methods: [1] }],
    } }));
    assert.ok(spec);
    const ad = { title: 'Example', description: null, ad_size: '300x250' };
    const result = JSON.parse(nativeMarkup(spec, ad, 'https://example.com/i',
        'https://example.com/c', 'https://example.com/v')!);
    assert.equal(result.native.assets[0].title.text, 'Exam');
    assert.equal(result.native.eventtrackers[0].event, 2);
    assert.equal(nativeMarkup(spec, { ...ad, ad_size: '160x600' },
        'https://example.com/i', 'https://example.com/c', 'https://example.com/v'), null);
});

test('banner markup escapes creative values and tracks viewability', () => {
    const html = bannerMarkup('<script>', 'https://example.com/i?a=1&b=2',
        'https://example.com/c', 'https://example.com/v', 300, 250);
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('a=1&amp;b=2'));
    assert.ok(html.includes('IntersectionObserver'));
    assert.ok(html.includes('image.naturalWidth'));
});
