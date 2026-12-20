---
"@mark1russell7/otel-sink-ui": patch
---

The details of a log record have the buttons "filter for" and "filter out" at each value that a label of LogQL reads: the service, each attribute with a label name, and `service.name` of the resource. A button adds the label filter `label="value"` or `label!="value"` to the LogQL query and runs it. The filter mode then changes to the LogQL mode. The LogQL of the sample takes label filters. PATCH: a new feature before 1.0.0.
