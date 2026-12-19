---
"@mark1russell7/otel-sink": patch
---

The new function `traceShapeFloor` compares the readings of the shape of a fixture with a floor that a repository keeps. A worse reading fails the gate. A better reading also fails it until the floor gets the new value. A floor with no reading and a reading with no floor also fail. The CI of otel-sink now holds a floor on a fixture of two services. The fixture makes its traces with `runInIncomingSpan`, `tracedFetch`, `captureLink` and `runInLinkedSpan`, and sends them to a store over OTLP/HTTP JSON. Thus a change of otel-ts that drops a parent across two processes, a child span or a link fails CI.

SemVer: PATCH. Before 1.0.0, a new feature raises PATCH. The new exports are `traceShapeFloor`, `SHAPE_FLOOR_TOLERANCE`, `TraceShapeFloorMiss` and `TraceShapeFloorKind`.
