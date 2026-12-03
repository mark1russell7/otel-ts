---
"@mark1russell7/otel-ts": patch
"@mark1russell7/otel-sink": patch
---

The entry `/otlp` gives the types of the OTLP/HTTP JSON body of traces and metrics, next to the types of logs: `OtlpSpan`, `TracesExport`, `OtlpNumberPoint`, `OtlpHistogramPoint`, `OtlpMetric` and `MetricsExport`. A sender with no SDK uses them.

`@mark1russell7/otel-sink` exports the same names as before. They now come from `@mark1russell7/otel-ts/otlp`. `TracesExport` and `MetricsExport` get the optional field `scope`, as `LogsExport` has.
