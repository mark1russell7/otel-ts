---
"@mark1russell7/otel-sink": patch
---

The sync of the write-ahead log is no part of a prune. After the worker of checkpoints copied the full log, the next write starts the log again. SQLite then syncs the header of the log on the thread of that write, also in a pause of the worker. Before, that write was the first delete of each prune. Its sync added to the stop of the prune and to the measured cost of a row. With a sync of 60 ms, each prune thus deleted 16 rows, and the retention fell behind the intake.

`Store.pruneStep()` now does a small write first, and the event loop turns before the prune. `PruneStep` gives the time of that write as `logStartMs`, and `Store.pruneStats()` gives the longest one as `longestLogStartMs`. The metrics add `otel_sink.prune.log_start.longest`. The sync still stops the event loop for its own time.

PATCH: a fix and new result fields, before 1.0.0.
