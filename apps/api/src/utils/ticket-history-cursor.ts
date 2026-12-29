/** Cursor for a user's support-ticket history. All queries remain scoped to the user. */
export class InvalidTicketHistoryCursorError extends Error {}

export function encodeTicketHistoryCursor(createdAt: Date, id: string): string {
    return Buffer.from(JSON.stringify({ t: createdAt.getTime(), id }), 'utf8').toString('base64url');
}

export function decodeTicketHistoryCursor(raw: string): { createdAt: Date; id: string } {
    try {
        if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error();
        const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
        if (!value || typeof value !== 'object') throw new Error();
        const { t, id } = value as Record<string, unknown>;
        if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < 0 || t > Date.now() + 300000 ||
            typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error();
        return { createdAt: new Date(t), id };
    } catch {
        throw new InvalidTicketHistoryCursorError('Invalid ticket history cursor');
    }
}
