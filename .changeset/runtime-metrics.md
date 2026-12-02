---
"@mark1russell7/otel-ts": patch
---

The entry `/node/env` has two new functions for the metrics of a service. `meterProviderFromEnv()` gives the meter provider of `exportMeterProvider()` only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value, and it loads the metric exporter with `import()`. `startRuntimeMetrics()` records the metrics of the Node runtime, for example `nodejs.eventloop.delay.p99`, with the new optional peer `@opentelemetry/instrumentation-runtime-node`. With no package, it records nothing. This is a patch: a new feature before 1.0.0.
