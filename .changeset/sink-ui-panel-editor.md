---
"@mark1russell7/otel-sink-ui": patch
---

The dashboards of the entry `./dashboards` get the panel editor of Grafana. In the edit mode, the button "Edit" of a panel opens the editor with a live preview: the query with its checks (PromQL, LogQL and TraceQL), the transformations (reduce, filter by value, organize, group by, join, calculate a field, sort by and limit), the panel type and its options, the field options (unit, decimals, min and max, display name, no value, color scheme), the thresholds, the value mappings, the overrides, the legend, the tooltip and the panel JSON. A panel keeps them in the fields of the JSON model of a Grafana panel: `fieldConfig`, `transformations`, `options.legend` and `options.tooltip`. The units write their text with `@mark1russell7/quantity`, a new dependency. A `traces` panel can run a TraceQL query. The root entry adds the model of the editor with no React. PATCH: a new feature before 1.0.0.
