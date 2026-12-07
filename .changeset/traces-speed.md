---
"@mark1russell7/otel-sink": patch
---

The trace list and the names of a window read only the window. `traceSearch` walks the spans of the window on the time index, the newest first, and stops at the limit. Before, a search with no service grouped the whole span table by trace. `names` groups the rows of the time index, not the rows of the index of the names. New exports `traceWalk`, `newestTraceIds` and `namesQuery` give the statements, so a test can read their plans.
