---
"@mark1russell7/otel-sink": patch
---

The sink keeps the span of each profile sample that has a link to a span. `GET /api/flame/spans` then gives the exact spans of a function, with `precision`, `linked` and the `total` of each span. `GET /api/flame` takes `trace` and `span`, and gives the flame graph of that trace or span only. Samples with no link give the same list by time as before. The columns `trace_id` and `span_id` of the table `samples` come from a new migration step. These are new fields and new options, so before 1.0.0 they are a patch.
