---
"@mark1russell7/otel-sink": patch
---

LogQL reads the labels `trace_id` and `span_id` from the trace id and the span id of a log record, then from its attributes. Thus `{service="api"} | trace_id="<id>"` gives the records of one trace, as in Loki. The link from a span to its logs in Grafana and in otel-sink-ui writes this query. Before, these labels read only the attributes, and a record with the ids of OTLP did not match.
