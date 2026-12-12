---
"@mark1russell7/otel-sink": patch
---

The new query route `GET /api/trace-shape` gives the shape of the traces of each service: the median and the 0.9 quantile of the spans of each trace, the traces with two or more spans, the traces across services, the spans whose parent is not in the store, the spans with an attribute of HTTP, RPC, a database or messaging, and the count of the strings of the attributes with the shape of a token. The answer gives no token. `traceShape(db, window)` is the same query as a function. `TRACE_SHAPE_MEASURES` gives the direction of the gain of each measure, and `traceShapeReadings(shape)` gives one reading for each service and each measure, the input of a ratchet. PATCH: a new feature before 1.0.0.
