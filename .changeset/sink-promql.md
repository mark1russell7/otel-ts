---
"@mark1russell7/otel-sink": patch
---

Add the route `GET /api/promql`. It runs a query in a subset of PromQL over the metric points, and compiles each query to one SQLite query. The subset has selectors with `=`, `!=`, `=~` and `!~`, and the functions `rate`, `irate` and `increase`. It has `sum`, `avg`, `min`, `max` and `count` with `by` and `without`. It also has `histogram_quantile` over the stored buckets, operators with numbers, and `offset`. The answer has the shape of a LogQL metric query. A query that the sink cannot run gets 400 with the position of the problem. The package has a new dependency: `@prometheus-io/lezer-promql` (the grammar). The LogQL module shares its regular expression check with the PromQL module. PATCH: SemVer before 1.0, a feature raises PATCH.
