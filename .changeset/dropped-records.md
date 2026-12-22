---
"@mark1russell7/otel-ts": patch
---

The batch processors of the entries `/node` and `/node/export` count the spans and the log records that they drop or fail to export. The metrics `otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed` go to the meter provider of the program. Their `error.type` is `queue_full` for a drop, and the name of the error for a failed export. A program that loses no record gets no new metric.
