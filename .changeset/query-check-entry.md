---
"@mark1russell7/otel-sink-ui": patch
---

The new entry `./query-check` has the checks of a PromQL, LogQL or TraceQL query with no import, so a page loads them with none of the views. The new function `traceFilter` reads a TraceQL query as the filter of a list of traces: the service, the span name, a least duration and the status error. It gives a problem with its position for each other condition. The root entry exports them too. This is a new feature with no change to the old exports, so before 1.0.0 it is a patch.
