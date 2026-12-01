---
"@mark1russell7/otel-sink": patch
---

The sink keeps the event name of each log record. `GET /api/events?name=<name>` gives the events of one name or of a prefix, and `distinct=<attribute key>` gives the newest event of each value of that key.

The retention rules take event rules (`events`): each rule keeps the events of its pattern with its own age and size. The file of `SINK_RETENTION` gives the rules as JSON, and `retentionOf()` reads them. A prune starts at the rule where the last prune stopped.
