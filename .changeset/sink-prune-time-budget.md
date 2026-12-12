---
"@mark1russell7/otel-sink": patch
---

The prune has a time budget, so the intake continues during a long prune. A prune of the retention worker stops after 50 ms (`PRUNE_BUDGET_MS`, the new option `pruneBudgetMs`) or 20 deletes. Then the event loop turns, and the next prune continues the work. The store measures the time of the delete of one row of each signal, and sizes each delete so that it ends in the budget. The first delete of a prune always runs. A prune with a time budget also frees the empty pages of the file in its budget only. Before, one prune of 100k spans stopped the intake for 11 to 14 seconds.

`Store.prune(nowMs, limits)` takes `{ batches, budgetMs }` or the old count of batches. The result also gives `ms`, `deletes`, `vacuumMs` and `steps`: the longest step of each kind (a delete statement, its commit, the sweep and a step of the page free). `Store.pruneStats()` gives the count and the times of the prunes, the longest prune, the state `behind` and the measured cost of a row. The option `clock` of `openStore` gives the clock of these times. The metrics of the sink add `otel_sink.prune.count`, `otel_sink.prune.time`, `otel_sink.prune.longest`, `otel_sink.prune.behind` and `otel_sink.prune.row.cost`.

The checkpoints of the write-ahead log move to a worker thread (`startCheckpointWorker` of `@mark1russell7/sqlite` 0.8). Before, the commit that filled 1000 pages of the log did the checkpoint on the event loop. That one step stopped the intake for up to 450 ms. The new option `checkpoints` of `openStore` is `commit` (the default) or `worker`, and the sink uses `worker`. `Store.checkpointsReady` resolves when the checkpoints are at their place. `Store.closed` resolves when the worker stopped. `Store.checkpointStats()` gives the place and the notes of the worker. The metrics add `otel_sink.checkpoint.worker` and `otel_sink.checkpoint.notes`.

PATCH: a new feature with no break, before 1.0.0. A call with no limits keeps the old behavior, and a store opens with the checkpoints at a commit by default.
