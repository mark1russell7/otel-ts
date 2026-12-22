---
"@mark1russell7/otel-sink": patch
---

`GET /api/cardinality` gives the count of the series of each metric of each service. The gate of `SINK_COVERAGE` takes budgets: the most series of a metric. Each check of the coverage gives the metrics that overrun their budget, with one WARN log record for each one and the metric `otel_sink.cardinality.overruns`. The new functions are `cardinality`, `seriesOverruns` and `seriesBudgetProblems`. This is a new feature, so before 1.0.0 it is a patch.
