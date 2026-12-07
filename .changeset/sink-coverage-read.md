---
"@mark1russell7/otel-sink": patch
---

The new query route `GET /api/coverage` gives the coverage of the context keys. For each service and each signal (spans, logs and metrics), the answer has the count of the records of the window. For each key, it has the count and the share of the records that carry the key. The default keys are the common context keys of `@mark1russell7/otel-ts/context` and `trace_id`. The parameter `keys` gives other keys. A key counts when it is an attribute of the record with a value that is not null. The attributes of the resource do not count. `coverage(db, window)` is the same query as a function. PATCH: a new feature before 1.0.0.
