# Offline model evaluation

The AI engine exposes `POST /api/ai/evaluate` for evaluating held-out binary
predictions. Use the configured internal API key in the
`X-ZynClick-Internal-Key` header. The endpoint does not train or modify a model.

Administrators can upload a JSON dataset in the Admin Dashboard. The dashboard
uses `POST /api/admin/ai/evaluate` and keeps the internal key on the server.
The upload is evaluated in memory and is not stored by this workflow.

Send `rows` containing `label` (0 or 1) and `probability` (0–1). An optional
`baseline` probability must be present for every row when comparing models.
The request also accepts `bins` (2–50, default 10) and `threshold` (0–1,
default 0.5). Batches are limited to 10,000 rows.

The response includes Brier score, log loss, ROC AUC, calibration bins,
expected calibration error, confusion counts, precision and recall. AUC is null
for a single-class sample. Paired comparisons report candidate minus baseline
for each metric. Lower Brier score, log loss and calibration error are better.
Use a time-separated held-out dataset to avoid evaluating on training examples.

When baseline predictions are supplied, `paired_comparison` includes paired
mean Brier and log-loss differences with approximate 95% normal intervals.
The review gate requires 100 rows and at least 20 examples of each class.
It marks a candidate ready for review when the log-loss upper bound is below
zero and the Brier upper bound is at most 0.005. A significant regression
prefers the baseline. Other results are inconclusive or insufficient.
These intervals assume independent examples and may be overconfident for
repeated users or correlated events. The decision is advisory and never deploys
or promotes a model automatically.

Optionally include a `segment` on every row to compare cohorts such as device
or inventory type. Use up to 20 distinct names of at most 64 ASCII letters,
digits, spaces, dots, underscores or hyphens, starting with a letter or digit.
Segments with fewer than 20 rows return an insufficient-data status. Larger
segments receive their own metrics and paired review gate. Overall metrics
continue to use all rows. Segment names should be categories without personal data.

Run `python -m unittest test_offline_evaluation -v` from
`apps/api/ai-engine` to check the metric calculations.
