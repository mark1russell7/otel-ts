---
"@mark1russell7/otel-ts": patch
---

The batch processors of the browser entries count the spans and the log records that they drop or fail to export, as the processors of the Node entries do. The metrics `otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed` go to the meter provider of `init()`, with `error.type`. A page that loses no record gets no new metric.
