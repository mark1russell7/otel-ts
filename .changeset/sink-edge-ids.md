---
"@mark1russell7/otel-sink": patch
---

The span and the log records of each request of the sink have a `request.id` and the `client.address`. The values of a trusted caller win. No metric point has them. PATCH: new attributes on the telemetry of the sink itself.
