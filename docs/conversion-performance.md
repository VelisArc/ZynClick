# Conversion performance

Advertisers can request `GET /api/campaigns/:id/conversion-performance?days=30` or append `format=csv` for a daily export. The endpoint requires advertiser authentication and verifies campaign ownership. The window accepts 1–90 UTC calendar days, including the current partial day.

Conversions are assigned to the originating click's UTC date and included if received before the report cutoff. Multiple conversion events can belong to one click. Click conversion rate uses distinct converted clicks divided by clicks. Cost per conversion uses event count. ROAS divides attributed value by billed event spend. Both spend and value are returned in INR paise. Undefined ratios are null and appear blank in CSV.

The report includes recorded impression and click charges for the selected dates. It is an attribution view and does not reconcile refunds or establish incremental revenue. Recent click cohorts can change as conversions arrive within the 30-day attribution window. Historical clicks without tracking enabled cannot acquire conversions through the tracking endpoint.
