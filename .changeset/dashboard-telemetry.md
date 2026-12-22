---
"@mark1russell7/otel-sink-ui": patch
---

The dashboards give their own telemetry, as the other views do. Each load of a panel is the span `draw dashboard panel` with its query under it. The load of the options of a variable and each call of the store have a span and a point of `db.client.operation.duration`. A failed read, a failed call of the store and a draw that throws give one error record in the trace that the page shows. The option `traceparent` gives the parent of each call: with an SDK, the call sends the context of its own span.
