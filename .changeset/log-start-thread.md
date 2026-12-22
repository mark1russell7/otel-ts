---
"@mark1russell7/otel-sink": patch
---

The prune of the retention worker no longer stops the event loop for the sync of the write-ahead log. A thread of its own does the write that starts the log before each prune (`Store.pruneStep()`). On a slow disk that sync stopped the intake for up to 214 ms.
