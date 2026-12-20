---
"@mark1russell7/otel-sink": patch
---

The shape of the traces counts the links of each service. `GET /api/trace-shape` and `traceShape` give `linked` (the spans with one or more links) and `danglingLinks` (the links to a span that is not in the store). `TRACE_SHAPE_FLOOR_MEASURES` has the new counts `linked.count` and `dangling_links.count`. The new export `traceShapeGains(shape, floors)` gives each value that is better than its floor, so a gate on a fixture can fail until its floor gets a gain. The CI gate on real traces now has a job with a link to its request in each trace pair. PATCH: a new feature before 1.0.0.
