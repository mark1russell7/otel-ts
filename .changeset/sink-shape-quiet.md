---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

The shape gate fails a service that stops its traces. Before, a service with no spans in the newest runs kept the state of its older readings, so the gate did not fail. Each verdict of `traceShapeRatchet` has the new fields `silentRuns`, `longestGap` and `quiet`. A measure is quiet when its ratchet has a level and its silence is longer than each gap of the record. Thus a silence that the record already shows, for example a weekend with no load, does not fail the gate. `traceShapeLosses`, the route `GET /api/trace-shape/ratchet` and the metric `otel_sink.shape.losses` count each quiet measure as a loss. The view "Shape" of the UI shows a quiet measure with a red badge and counts it as a loss. PATCH: a fix and new fields of an output type before 1.0.0.
