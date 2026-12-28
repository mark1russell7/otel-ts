---
"@mark1russell7/otel-ts": patch
---

The new option `edgeValues` of `incomingContext()` and `runInIncomingSpan()` gives the ids that a server knows at its edge: a new `request.id`, the `client.address` and the `enduser.id` of its login check. The span of the server, each span below it and each log record have them. The value of a trusted caller wins. PATCH: a new optional option with no change to the old behavior, before 1.0.0.

A record of the diagnostics of `init()` with no active span gets a span of its own, so it has a trace id. The metric views also remove `otel_ts.request.id`, `otel_ts.record.id` and `otel_ts.error.record.id`: each has one value for each request, record or error.
