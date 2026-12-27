---
"@mark1russell7/otel-sink-ui": patch
---

The live tail of the logs view sends no poll while its tab is hidden. When the tab shows again, it polls at once from the newest record. `startTail` has the new option `hidden` and the new function `shown`.
