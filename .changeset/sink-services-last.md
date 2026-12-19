---
"@mark1russell7/otel-sink": patch
---

The services query and the route `GET /api/services` give `lastMs` for each service: the end of its newest span in the window, in milliseconds since the epoch. A reader can use it to see a stale service. PATCH: a new field of a result before 1.0.0.
