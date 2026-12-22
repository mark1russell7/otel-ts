---
"@mark1russell7/otel-sink-ui": patch
---

Dashboards get the variables of Grafana from the list `templating.list`: the kinds `query`, `custom`, `constant`, `interval`, `textbox` and `adhoc`, multi-value and All, chained variables that load in the order of their names, the formats of `${name:format}`, the built-in values of the time range and ad hoc filters in each selector. A panel or a row with `repeat` shows one copy for each value. The mount takes the search part of the link and gives it back with a `var-<name>` key for each value. The root entry adds the model of the variables and the repeat. PATCH: a new feature before 1.0.0.
