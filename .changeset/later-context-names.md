---
"@mark1russell7/otel-ts": patch
---

The baggage of an incoming call can also have the later names of `request.id` and `record.id`: `otel_ts.request.id` and `otel_ts.record.id`. The propagator and `incomingContext()` read them as `request.id` and `record.id`. An outgoing call keeps the names of this version.
