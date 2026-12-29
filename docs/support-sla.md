# Support resolution targets

The admin support queue calculates resolution deadlines from ticket creation.
Targets are 4 hours for urgent, 12 for high, 24 for medium and 72 for low
priority. These are elapsed hours, including weekends. The final 20% of the
target is marked due soon. Open and in-review tickets can be filtered by SLA
state. Resolved and closed tickets retain their recorded closure time for
historical classification. Reopened tickets retain their original creation time.

The queue summary covers all active tickets, independently of the current
search and other filters. Changing a ticket's priority recalculates its target
from the original creation time. The admin list endpoint accepts `sla=overdue`,
`sla=due_soon` or `sla=on_track` and returns per-ticket `sla` details plus
`sla_summary` with an observation timestamp.
