---
"@mark1russell7/otel-ts": patch
---

The option `lagMonitors.profile` selects the monitors of lag in a page: `full` (the default, with no change), `phone` or `auto`. The profile `phone` starts no monitor that costs a callback in each frame, in each idle period or in each heartbeat. The counter `otel_ts.page.lag.starts` has the profile of each start. The entry `/lag` exports `withLagProfile()`, `lagProfileOf()` and `lagCostGate()` for an app that starts the monitors itself.
