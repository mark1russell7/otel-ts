---
"@mark1russell7/otel-sink-ui": patch
---

The views save their rows as CSV and as JSON, with no query: the log records, the chart series, the trace search, one trace, the TraceQL results, the flame graph and the shape checks. A CSV text that a spreadsheet can read as a formula gets a `'` first. PATCH: a new feature before 1.0.0.
