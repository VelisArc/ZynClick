import test from 'node:test';
import assert from 'node:assert/strict';
import {
    decodeTicketHistoryCursor, encodeTicketHistoryCursor, InvalidTicketHistoryCursorError,
} from '../utils/ticket-history-cursor';

test('ticket history cursors preserve timestamp and tie-breaker', () => {
    const createdAt = new Date('2025-01-01T00:00:00.000Z');
    const cursor = encodeTicketHistoryCursor(createdAt, 'ticket_123');
    assert.deepEqual(decodeTicketHistoryCursor(cursor), { createdAt, id: 'ticket_123' });
});

test('ticket history rejects malformed and future cursors', () => {
    const future = encodeTicketHistoryCursor(new Date(Date.now() + 3600000), 'ticket_123');
    for (const cursor of ['!', 'e30', future, 'a'.repeat(513)]) {
        assert.throws(() => decodeTicketHistoryCursor(cursor), InvalidTicketHistoryCursorError);
    }
});
