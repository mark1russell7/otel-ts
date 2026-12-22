---
"@mark1russell7/otel-sink": patch
---

The sink measures the lag of the exports of each service: the time from the end of the newest record of an export to its arrival. `GET /api/metrics` gives `otel_sink.receive.lag` and `otel_sink.receive.longest`, and the function `exportLag` is the tally. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
