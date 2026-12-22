---
"@mark1russell7/otel-sink": patch
---

The metrics of the sink count the exports of its receiver. `otel_sink.intake.exports` gives the exports by signal and by outcome (`stored`, `refused` or `failed`). `otel_sink.intake.body.size` gives the bytes of the stored exports. The start contract of the repository has the body of each class of exports, these counters and a home folder that the sink can write.
