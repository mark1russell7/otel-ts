---
"@mark1russell7/otel-sink": patch
---

Each request of a prune to the worker of checkpoints has telemetry. It gives the span `checkpoint pause` or `checkpoint round`, a log record and a point of the histogram `sqlite.checkpoint.request.duration`. A failed request has the status ERROR, and its `error.type` is the kind of the fault. Before, a slow or failed round gave no span and no log record.

The sink takes `@mark1russell7/sqlite` 0.10.10 or a later 0.10 version. PATCH: new telemetry of the sink itself and a dependency update, with no change to the API.
