---
"@mark1russell7/otel-sink": patch
---

The command `otel-sink` tells why its service failed. Before, a start on a port that another server holds ended with the exit code 1 and no text. Each error of the service gives one line on the standard error, for example `FAIL otel-sink: the startup failed: listen EADDRINUSE: address already in use :::4318`. It also gives one log record in the trace of a failed span `otel_sink.service.error`. The same is true for `otel-sink supervise`. The texts have no secret and no full path. PATCH: a bug fix, with no change to the API.
