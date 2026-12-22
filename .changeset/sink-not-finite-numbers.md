---
"@mark1russell7/otel-sink": patch
---

The sink uses the PromQL grammar 0.317. The OTLP JSON exporters of OpenTelemetry 0.303 write a number that is not finite as a string (`"NaN"`, `"Infinity"`). The sink now keeps such a number as null, as it does for older exporters.
