---
"@mark1russell7/otel-ts": patch
---

The entry `/node/env` has `loggerProviderFromEnv()`: the logger provider of `exportLoggerProvider()` when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value, else `undefined`. A Node service then sends its log records to the endpoint with their severity and trace ids.
