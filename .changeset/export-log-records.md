---
"@mark1russell7/otel-ts": patch
---

`startNodeContext()` of the entry `/node/context` takes the option `loggerProvider`. The context registers the logger provider as the global logger provider, and its `shutdown()` flushes and stops it.

The entry `/node/export` has `exportLoggerProvider({ env, exporter })`. Its logger provider has the resource of the spans and the log processors of the entry `/node`. They are the context processor, then one processor for each exporter of `OTEL_LOGS_EXPORTER`. Thus a log record of the API gets the trace context of its call. With no value in `OTEL_EXPORTER_OTLP_ENDPOINT` and no exporter, it gives `undefined`.
