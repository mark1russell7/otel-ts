---
"@mark1russell7/otel-ts": minor
---

`init()` with tracing, `startNodeTelemetry()` and `startNodeContext()` now throw when an SDK outside otel-ts registered the global tracer provider, context manager or propagator. Before, the start continued, and its stop turned off that SDK. To keep a program that starts over another SDK, start only when `contextOwner()` of `/context` gives `undefined`. A `startNodeTelemetry()` that fails in the SDK now also removes the globals that it set. MINOR: a change of behavior before 1.0.0.
