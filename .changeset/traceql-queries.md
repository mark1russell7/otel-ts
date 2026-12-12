---
"@mark1russell7/otel-sink": patch
---

`GET /api/traceql?query=<TraceQL>` runs a TraceQL query over the spans of the store. The sink supports span sets with conditions on `name`, `status`, `kind`, `duration`, `statusMessage` and attributes, `&&`, `||` and `!` in a span set, `&&`, `||`, `>` and `|` between span sets, and `select`. The parameter `hidden` gives the services that the reader must not see. Their spans are not in the store for the query. `compileTraceql`, `traceqlText`, `traceqlSpans` and `traceql` are the functions of the library. Each query is one span `traceql spans` with the names of the semantic conventions of databases.
