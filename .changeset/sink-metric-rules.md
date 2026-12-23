---
"@mark1russell7/otel-sink": patch
---

The retention rules take rules for metrics. The field `metrics` of `RetentionRules` and of the file of `SINK_RETENTION` is a list of rules, each with a pattern of metric names, a maximum age and a maximum size. Thus the points of some metrics can stay for longer than the other points. The new exports are `MetricRule`, `metricRuleOf` and `metricSizeKey`. The answers of `Store.sizes()`, `deleted()`, `prune()` and `pruneStats()` have the new field `metrics`. This is a new feature with no change to the old rules, so before 1.0.0 it is a patch.
