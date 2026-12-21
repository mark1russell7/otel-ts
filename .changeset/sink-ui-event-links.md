---
"@mark1russell7/otel-sink-ui": patch
---

`eventTraceLinks(event)` gives the links of an event of an event log to its traces: the trace of its producer, from the `traceparent` of the event, and a TraceQL search of the spans of its consumers by `cloudevents.event_id`. `eventTraceql(id)` gives that query, and `EVENT_ID_ATTRIBUTE` names the attribute.
