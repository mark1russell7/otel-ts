---
"@mark1russell7/otel-ts": patch
---

The batch processors of the browser entries count each span and each log record that they lose. The processors of the Node entries do the same. The metrics `otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed` go to the meter provider of `init()`, with `error.type`. A page that loses no record gets no new metric.
