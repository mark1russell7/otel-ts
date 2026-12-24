---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

The gate of `SINK_COVERAGE` takes `limits`. A limit reads the traces with child spans, the traces across services or the spans with a missing parent. It also reads the records that a sender lost and the lag of its exports. The check of the coverage reads each limit, and gives a WARN log record for each one that does not hold. The metric `otel_sink.limit.breaks` counts them, and the answer of `GET /api/coverage/floors` has `limits` and `limitBreaks`. The saved view "Coverage" shows each limit with its value and its state.
