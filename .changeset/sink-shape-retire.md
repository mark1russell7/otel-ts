---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

Retire a service from the record of the shape checks. A service that you stop on purpose is quiet, so the trace-shape gate failed until its readings left the record. `POST /api/trace-shape/retired` with `service` and `reason` adds a retire record with the time of the sink, and `GET /api/trace-shape/retired` lists the records. The ratchet skips each series of the service with no reading after that time, and a span that starts later brings the service back. The store gets the table `shape_retired`, the answer of the ratchet route gets the field `retired`, the sink gets the metric `otel_sink.shape.retired`, and the view Shape lists the retired services. PATCH: a new feature before 1.0.0.
