# Payment order recovery

The publisher reconciliation action checks recent unlinked Razorpay deposit
intents using their stored receipt. The administrator endpoint
`POST /api/admin/payments/reconcile/:id` runs the same reconciliation for a
specified user and records the request in the audit log.

Recovery checks at most ten unlinked intents per run from the last seven days.
It verifies the exact receipt, amount and currency before linking an order.
Unmatched or ambiguous results remain unresolved and can be reviewed in payment
history and provider records. Repeat reconciliation to process additional intents.
Captured payments are checked against the recorded amount and currency before
crediting the wallet. The existing settlement transaction guards against
duplicate credits.

The provider supports filtering order listings by receipt. See the
[Razorpay order listing reference](https://hdfcbank-collectnow-docs.razorpay.com/api/orders/fetch-all).
Live provider access is required to verify recovery end to end.
