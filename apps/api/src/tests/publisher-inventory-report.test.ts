import test from 'node:test';
import assert from 'node:assert/strict';
import { describeInventoryUnit, inventoryReportWindow, inventoryReportCsv } from '../services/publisher-inventory-report.service';

const now = new Date('2026-12-29T12:00:00Z');
const unit = { is_active: true, is_archived: false, delivery_mode: 'IMMEDIATE', active_from: null,
    active_until: null, publisher: { status: 'APPROVED', is_archived: false } };
const current = { impressions: 50, clicks: 2, earnings: 5, gross: 7 };
const previous = { impressions: 100, clicks: 3, earnings: 10, gross: 14 };

test('inventory comparisons use equal rolling windows and reject invalid ranges', () => {
    const window = inventoryReportWindow(7, now);
    assert.equal(window.end.getTime() - window.start.getTime(), 7 * 86400000);
    assert.equal(window.start.getTime() - window.previousStart.getTime(), 7 * 86400000);
    assert.throws(() => inventoryReportWindow(366, now), RangeError);
});

test('inventory diagnostics distinguish configuration and measured changes', () => {
    const result = describeInventoryUnit(unit, current, previous, now);
    assert.equal(result.delivery, 'READY');
    assert.equal(result.current.ctrPercent, 4);
    assert.equal(result.current.netEcpm, 100);
    assert.equal(result.change.impressionsPercent, -50);
    assert.match(result.recommendations[0], /fell/);
    assert.equal(describeInventoryUnit({ ...unit, is_active: false }, current, previous, now).delivery, 'PAUSED');
    assert.equal(describeInventoryUnit({ ...unit, publisher_paused: true }, current, previous, now).delivery, 'PAUSED');
    assert.equal(describeInventoryUnit({ ...unit, delivery_mode: 'SCHEDULED',
        active_from: new Date('2027-01-01T00:00:00Z') }, current, previous, now).delivery, 'SCHEDULED');
    assert.equal(describeInventoryUnit({ ...unit, publisher: { status: 'APPROVED', is_archived: true } },
        current, previous, now).delivery, 'ARCHIVED');
});

test('inventory metrics leave empty denominators unknown and CSV escapes formulas', () => {
    const empty = { impressions: 0, clicks: 0, earnings: 0, gross: 0 };
    const result = describeInventoryUnit(unit, empty, empty, now);
    assert.equal(result.current.ctrPercent, null);
    assert.equal(result.change.earningsPercent, null);
    const csv = inventoryReportCsv({
        period: { days: 7, previousStart: '', start: '', end: '' }, nextCursor: null,
        rows: [{ id: 'unit', name: '=SUM(1,2)', website: { id: 'site', domain: 'example.com' },
            size: '300x250', platform: 'WEB', placement: null, ...result }],
    });
    assert.ok(csv.includes('"' + "'=SUM(1,2)" + '"'));
});
