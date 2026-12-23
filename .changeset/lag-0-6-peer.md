---
"@mark1russell7/otel-ts": patch
---

The peer range of `@mark1russell7/lag` includes 0.6. That version has `recordEventLoop()`, so `startRuntimeMetrics()` and `withRuntimeMetrics()` of `/node/env` then record each block of the event loop. Its metric names follow the rules of OpenTelemetry, for example `lag.drift.delay`. An app that reads the old names must change its queries first.
