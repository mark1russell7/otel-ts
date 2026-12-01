---
"@mark1russell7/otel-sink": minor
---

The sink gives the metrics of its store at `GET /api/metrics`. They are the rows and the bytes of each signal and each event rule, the file size, and the deleted rows. A pull reader collects them at each request, with no timer and no export. The new exports are `sinkMetrics` and `SINK_METRICS`.

The interface `Store` has the new method `deleted()`. A caller that gives its own `Store` to `attachApi` must add it. Before 1.0, a change that can break a caller raises the minor version.
