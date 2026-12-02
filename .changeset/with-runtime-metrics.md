---
"@mark1russell7/otel-ts": patch
---

The entry `/node/env` has `withRuntimeMetrics(context)`. It starts the metrics of the Node runtime for a started context and gives a context. Its `shutdown()` stops the metrics, then the context. It is for a host that takes its context synchronously, for example `runProcedureHost()`. This is a patch: a new feature before 1.0.0.
