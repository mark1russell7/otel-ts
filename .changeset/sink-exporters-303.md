---
"@mark1russell7/otel-sink": patch
---

The sink uses the OTLP exporters 0.303 and the PromQL grammar 0.317. The JSON exporters now write a number that is not finite as a string (`"NaN"`, `"Infinity"`), and the sink keeps such a number as null, as before.
