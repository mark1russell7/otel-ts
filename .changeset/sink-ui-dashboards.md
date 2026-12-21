---
"@mark1russell7/otel-sink-ui": patch
---

The new entry `./dashboards` mounts a dashboard: panels on a grid of 24 columns, with rows that fold, an edit mode with a picker of the panel type, and an auto refresh. It draws 17 panel types of Grafana: time series, bar chart, stat, gauge, bar gauge, table, pie chart, state timeline, status history, heatmap, histogram, XY chart, node graph, logs, traces, flame graph and text. Each call of a panel gets its own `traceparent`, and a failed read shows as a record with its trace. The root entry adds the dashboard model, the catalog of the panel types with the JSON Schema of their options, the data of each panel type and `sampleDashboard`. PATCH: a new feature before 1.0.0.
