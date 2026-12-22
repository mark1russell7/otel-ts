---
"@mark1russell7/otel-sink": patch
---

An alert rule can read the error budgets: the query language `slo` with the measures `burn.fast`, `burn.slow`, `spent` and `difference`. An SLO can also name the share that its service reports (`reported`), and `GET /api/slo` then gives the difference between that share and the measure of the sink.
