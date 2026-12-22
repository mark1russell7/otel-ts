---
"@mark1russell7/otel-sink-ui": patch
---

A dashboard has two more panel types of Grafana: the alert list (`alertlist`) and the dashboard list (`dashlist`).

- The alert list reads the route `alerts` of the sink. Its options keep the firing, the active or all alerts, by the worst state, by name or by time.
- The dashboard list shows the dashboards of the page. `mount` of the entry `./dashboards` takes them in the new option `dashboards`, and the manager gives its store. A click opens a dashboard.
- The import and the export of Grafana JSON keep the options of the two types.
