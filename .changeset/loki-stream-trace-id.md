---
"@mark1russell7/otel-sink": patch
---

The Loki API gives the labels `trace_id` and `span_id` on the stream of a log record with these ids, as Loki does. Thus a derived field of the Grafana data source on the label `trace_id` links each log record to its trace. Before, only a trace id in the text of the line gave a link.
