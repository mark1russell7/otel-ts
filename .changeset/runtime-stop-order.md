---
"@mark1russell7/otel-ts": patch
---

The `shutdown()` of `withRuntimeMetrics(context)` stops the context first, then the metrics. Before, it stopped the metrics first. Then the last export of the context had no gauges of the runtime, for example `nodejs.eventloop.utilization`. A service that stopped before its first export interval sent no gauge. This is a patch: a bug fix before 1.0.0.
