---
"@mark1russell7/otel-sink-ui": patch
---

The views have a split view: two panes side by side, each with its own tab, service, queries and open trace, and one time range for both: a preset or an absolute range. Each pane keeps its own display options of the logs view. The button Split shows on a page of 800 px or more. A narrower page shows only the left pane. The shareable link has the new key `split` for the right pane, `mount` has the new option `split`, and the root entry has the new type `PaneLink`. PATCH: a new feature before 1.0.0.
