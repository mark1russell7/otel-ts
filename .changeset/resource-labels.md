---
"@mark1russell7/otel-sink": patch
---

The sink can put resource attributes on each PromQL series: `SINK_RESOURCE_LABELS=host.name`, or the option `resourceLabels` of `declare` and `openStore`. Two computers with the same service then have two series, so `rate` sees no false reset and an alert rule names the computer. Without the setting, each series keeps its labels.
