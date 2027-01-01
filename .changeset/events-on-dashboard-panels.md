---
"@mark1russell7/otel-sink-ui": patch
---

The panels of a dashboard show the events of their range: deploys, restarts, CI runs, alerts and notes.

The new option `events` of `mount` and `mountManager` (entry `/dashboards`) turns them on. Each time series, bar chart, state timeline, status history and heatmap then has the marks, the regions, the card and the filter of the kinds, as the charts of the views have. With `events.write`, a person adds, changes and deletes a note on a panel. The panels of one range share one read of the route `chart-events`, with a span of its own. The write of a note has a span too, and the page gets its `traceparent`. `events.onFailure` gets the record of each failed read and write. A snapshot keeps the events, and a page shows them with `events: {}`. The function of `procedureNoteWrite` sends the trace of the write. The marks of a chart also stay while the next events load, and they follow a plot that moves with new data. PATCH: an optional option before 1.0.0, and its default keeps the old behavior.
