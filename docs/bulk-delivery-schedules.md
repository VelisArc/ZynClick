# Bulk delivery schedules

Campaign Studio lets advertisers select up to 25 campaigns, preview a weekly delivery schedule, apply it, and undo successful changes while the page remains open. The editor supports a shared time window across selected weekdays, all-day windows, overnight windows, and removal of weekly restrictions. The API also accepts multiple windows per day.

The preview endpoint is `POST /api/campaigns/bulk-delivery-schedule/preview` with `ids` and a nullable `schedule`. The apply endpoint accepts `changes` containing each campaign's ID, preview revision, and nullable schedule. Successful results include the previous schedule and a new revision suitable for an undo request.

Each change checks ownership, status and the exact prior stored schedule at write time. A change that conflicts with a newer edit is rejected. Terminal campaigns and invalid stored schedules require separate handling. A batch can partially succeed, so clients should inspect every result. Audit entries are written after each successful change. The response reports any audit failures and whether cache invalidation completed.

Schedules use IANA timezones and local wall-clock minutes. The preview displays actual eligible minutes over the next seven days, including timezone transitions. Undo uses the same conflict checks as apply and does not override subsequent edits.
