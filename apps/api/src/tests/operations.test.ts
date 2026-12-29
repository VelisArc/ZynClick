import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalWindowCounter } from '../lib/window-counter';
import { utcDayRange } from '../services/daily-analytics.service';

test('local rate windows expire and bound unknown keys at capacity', () => {
    const counter = new LocalWindowCounter(1);
    assert.equal(counter.consume('a', 10, 1000).count, 1);
    assert.deepEqual(counter.consume('a', 10, 2000), { count: 2, resetSeconds: 9 });
    assert.equal(counter.consume('b', 10, 2000).count, 1);
    assert.equal(counter.consume('c', 10, 2000).count, 2);
    assert.equal(counter.consume('a', 10, 12000).count, 1);
});

test('daily ranges use complete UTC calendar days', () => {
    const range = utcDayRange(3, new Date('2026-01-01T23:59:59Z'));
    assert.equal(range.start.toISOString(), '2025-12-30T00:00:00.000Z');
    assert.equal(range.end.toISOString(), '2026-01-02T00:00:00.000Z');
});
