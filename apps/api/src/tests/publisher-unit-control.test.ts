import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { UnitControlError, validatePublisherDeliveryChange } from '../services/publisher-unit-control.service';

const now = new Date('2026-01-01T00:00:00Z');
const unit = { is_active: true, publisher_paused: false, is_archived: false,
    active_until: null, publisher: { status: 'APPROVED', is_archived: false } };

test('publisher pause and resume are idempotent', () => {
    assert.equal(validatePublisherDeliveryChange(unit, false, now), true);
    assert.equal(validatePublisherDeliveryChange(unit, true, now), false);
    assert.equal(validatePublisherDeliveryChange({ ...unit, publisher_paused: true }, true, now), true);
});

test('publisher cannot resume suspended, archived or expired inventory', () => {
    for (const state of [
        { ...unit, is_active: false }, { ...unit, is_archived: true },
        { ...unit, active_until: now }, { ...unit, publisher: { status: 'BANNED', is_archived: false } },
        { ...unit, publisher: { status: 'APPROVED', is_archived: true } },
    ]) assert.throws(() => validatePublisherDeliveryChange(state, true, now), UnitControlError);
});
