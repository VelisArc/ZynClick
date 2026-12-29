export function isDefinitiveOrderRejection(status: number): boolean {
    return [400, 401, 403, 404, 422].includes(status);
}

export function validateProviderOrder(
    value: unknown,
    expected: { amount: number; currency: string; receipt: string }
) {
    if (!value || typeof value !== 'object') throw new Error('Invalid payment provider order response');
    const order = value as Record<string, unknown>;
    if (typeof order.id !== 'string' || !order.id || Number(order.amount) !== expected.amount ||
        order.currency !== expected.currency ||
        (order.receipt != null && order.receipt !== expected.receipt)) {
        throw new Error('Invalid payment provider order response');
    }
    return { id: order.id, amount: expected.amount, currency: expected.currency,
        receipt: typeof order.receipt === 'string' && order.receipt ? order.receipt : expected.receipt };
}
