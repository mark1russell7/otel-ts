---
"@mark1russell7/otel-ts": patch
---

The new entry `@mark1russell7/otel-ts/weaver` gives the samples of OpenTelemetry Weaver from OTLP JSON bodies of logs, traces and metrics. `weaver registry live-check` reads them and compares them with a registry of semantic conventions. The type `OtlpMetric` of `/otlp` gets the optional fields `unit`, `description` and the monotonic flag of a sum. Before 1.0.0, a new feature is a patch.
