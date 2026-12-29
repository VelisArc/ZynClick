import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryScheduleSchema, isWithinDeliverySchedule, previewDeliverySchedule } from '../lib/delivery-schedule';

const schedule = { timezone: 'Asia/Kolkata', windows: [{ day: 1, start: 540, end: 1020 }] };

test('weekly windows use local time and exclusive end boundaries', () => {
    const stored = JSON.stringify(deliveryScheduleSchema.parse(schedule));
    assert.equal(isWithinDeliverySchedule(stored, new Date('2026-12-28T03:29:00Z')), false);
    assert.equal(isWithinDeliverySchedule(stored, new Date('2026-12-28T03:30:00Z')), true);
    assert.equal(isWithinDeliverySchedule(stored, new Date('2026-12-28T11:30:00Z')), false);
});

test('overnight windows wrap the week and overlapping windows are rejected', () => {
    const overnight = { timezone: 'UTC', windows: [{ day: 7, start: 1380, end: 60 }] };
    const stored = JSON.stringify(deliveryScheduleSchema.parse(overnight));
    assert.equal(isWithinDeliverySchedule(stored, new Date('2026-12-28T00:30:00Z')), true);
    assert.equal(isWithinDeliverySchedule(stored, new Date('2026-12-28T01:00:00Z')), false);
    assert.equal(deliveryScheduleSchema.safeParse({ ...overnight,
        windows: [...overnight.windows, { day: 1, start: 30, end: 90 }] }).success, false);
});

test('invalid stored schedules fail closed and null remains unrestricted', () => {
    assert.equal(isWithinDeliverySchedule(null, new Date()), true);
    assert.equal(isWithinDeliverySchedule('{bad', new Date()), false);
    assert.equal(deliveryScheduleSchema.safeParse({ ...schedule, timezone: 'Invalid/Zone' }).success, false);
});

test('DST repeated wall-clock hours both follow the configured window', () => {
    const stored = JSON.stringify({ timezone: 'America/New_York', windows: [{ day: 7, start: 60, end: 120 }] });
    assert.equal(isWithinDeliverySchedule(stored, new Date('2026-11-01T05:30:00Z')), true);
    assert.equal(isWithinDeliverySchedule(stored, new Date('2026-11-01T06:30:00Z')), true);
});

test('preview merges adjacent eligible minutes and clips partial boundaries', () => {
    const result = previewDeliverySchedule({ timezone: 'UTC', windows: [{ day: 1, start: 540, end: 600 }] },
        new Date('2026-12-28T09:15:30Z'), 1);
    assert.deepEqual(result.windows, [{ start: '2026-12-28T09:15:30.000Z', end: '2026-12-28T10:00:00.000Z' }]);
    assert.equal(result.eligible_minutes, 44.5);
    assert.throws(() => previewDeliverySchedule(schedule, new Date(), 15), /Invalid/);
});

test('preview reflects repeated and skipped DST hours in elapsed time', () => {
    const fall = previewDeliverySchedule({ timezone: 'America/New_York', windows: [{ day: 7, start: 60, end: 120 }] },
        new Date('2026-11-01T04:00:00Z'), 1);
    assert.equal(fall.eligible_minutes, 120);
    assert.deepEqual(fall.windows, [{ start: '2026-11-01T05:00:00.000Z', end: '2026-11-01T07:00:00.000Z' }]);
    const spring = previewDeliverySchedule({ timezone: 'America/New_York', windows: [{ day: 7, start: 60, end: 240 }] },
        new Date('2026-03-08T05:00:00Z'), 1);
    assert.equal(spring.eligible_minutes, 120);
});

test('preview agrees with serving across half-hour DST transitions', () => {
    const input = { timezone: 'Australia/Lord_Howe', windows: [{ day: 7, start: 90, end: 150 },
        { day: 1, start: 1380, end: 60 }] };
    const from = new Date('2026-04-04T12:00:00Z');
    const preview = previewDeliverySchedule(input, from, 7);
    for (let time = from.getTime(); time < Date.parse(preview.until); time += 60000) {
        const inPreview = preview.windows.some(window => time >= Date.parse(window.start) && time < Date.parse(window.end));
        assert.equal(inPreview, isWithinDeliverySchedule(JSON.stringify(input), new Date(time)));
    }
});
