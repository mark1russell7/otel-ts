---
"@mark1russell7/otel-sink": patch
---

The sink checks the shape of its traces each day and keeps a record of each check in the table `shape_runs`. The worker `shape-check` keeps one run for each window of 24 hours, so a restart does not add a run. `GET /api/trace-shape/ratchet` gives the ratchet of each measure over the record and the losses. The metrics `otel_sink.shape.losses` and `otel_sink.shape.age` give the losses and the age of the newest run.
