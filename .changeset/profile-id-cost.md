---
"@mark1russell7/otel-ts": patch
---

The first profile of a process costs less CPU time: the random id of a profile no longer loads Web Crypto. The id comes from `Math.random()`, as the ids of the OpenTelemetry SDK do.
