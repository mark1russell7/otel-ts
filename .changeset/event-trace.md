---
"@mark1russell7/otel-ts": patch
---

The entry `/spans` gets the trace of an event. `eventTrace()` gives the `traceparent` and `tracestate` of the active span for the Distributed Tracing extension of CloudEvents. `runInEventSpan(event, fn)` runs the work of a consumer in a CONSUMER span with a link to the span of the producer, not as its child. The span has the attributes `cloudevents.event_id`, `cloudevents.event_source` and `cloudevents.event_type`. `eventLink(event)` gives that link for a batch span. The entry `/semconv` gets the five names of CloudEvents.
