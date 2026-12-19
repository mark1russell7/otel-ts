---
"@mark1russell7/otel-sink-ui": patch
---

The traces view has the saved view "TraceQL": a query box for the route `GET /api/traceql` of the sink, with example queries. Each trace of the answer shows its root, the count of its matched spans, the first of these spans and the fields of `select`. A press on a matched span opens its trace at that span. A refused query shows its problem and the mark of its position. `mount` has the new option `traceql`, and its option `saved` takes `"traceql"`. The root entry has the new exports `traceqlParams`, `readTraceql`, `traceqlCountText`, `spanSetText`, `selectedEntries`, `TRACEQL_SPANS` and `TRACEQL_EXAMPLES`. PATCH: a new feature before 1.0.0.
