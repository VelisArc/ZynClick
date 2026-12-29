# Campaign delivery insights

Advertisers can open **Delivery insights** in Campaign Studio to inspect daily
impressions and clicks, lifetime budget use, schedule pacing, and a remaining
budget forecast scenario. The observation window can be switched between 7,
30 and 90 UTC calendar days.

The authenticated endpoint is `GET /api/campaigns/:id/insights?days=30`.
It accepts 1–365 days and returns 404 for campaigns outside the caller's
account. Responses are private and are not cached.

## Interpretation

- Pacing compares lifetime spend with a linear share of the fixed schedule.
  A difference of more than ten percentage points is marked ahead or behind.
  Open-ended campaigns are marked unscheduled.
- The exhaustion estimate divides remaining budget by average billed spend
  across full UTC days in the selected window after campaign creation and
  scheduled start. Partial first days and the current day are excluded.
  Paused days remain in the observation window.
- An estimate requires positive observed spend. Changes in bids, inventory,
  targeting or status can make the estimate inaccurate. Recommendations are
  advisory and never change campaign settings.
- The scenario planner uses the base CPM bid, configured minimum charges and
  CPC multiplier, and the supplied CTR with continuous delivery. Actual auction
  and creative multipliers may change charges and delivery.
