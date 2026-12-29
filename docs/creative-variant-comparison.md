# Creative variant comparison

Open **Compare variants** on a campaign created by Variant Lab. The report
compares the campaigns sharing its variant group and source campaign, within
the signed-in owner's account. A duplicate slot is reported as a conflict.

The authenticated endpoint is
GET /api/campaigns/:id/creative-variants/comparison. Set days to 1–90 and
format to json or csv. The default window is 30 days, including the
current UTC day through the request cutoff.

The report uses the same click-cohort attribution as conversion performance.
It shows impressions, clicks, spend and conversion value in INR minor units,
converted clicks, CTR, cost per conversion and ROAS. The 95% Wilson interval
describes the proportion of distinct clicks with at least one conversion.
An empty click sample has no interval. Differences are measured against slot A
when available, otherwise the first remaining slot.

Campaigns are independently delivered and can differ in targeting, budgets,
auction eligibility and audience. These observations do not establish a
causal winner. Repeated users and delayed conversions can also affect
interpretation. CSV exports neutralize spreadsheet formula prefixes in titles.
