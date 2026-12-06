---
"@mark1russell7/otel-sink": patch
---

Add the route `GET /api/logql`. It runs a query in a subset of LogQL, and compiles each query to one SQLite query. The subset has stream selectors, line filters, `json` and `logfmt`, label filters, `count_over_time`, `rate`, `bytes_over_time`, and `sum`, `avg` and `max` with `by`. A log query gives log records, and a metric query gives series on a step. A query that the sink cannot run gets 400 with the position of the problem. The package has two new dependencies: `@grafana/lezer-logql` (the grammar) and `re2js` (a regular expression engine in linear time).
