---
"@mark1russell7/otel-sink": patch
---

A prune step asks the worker of checkpoints to start the write-ahead log on its own thread. Thus the event loop does not stop for the sync of the new header of the log before a prune.

- `pruneStep` calls `startLog()` of the worker when the worker has it (`@mark1russell7/sqlite` 0.10.2 and later). The outcomes `started`, `held` and `pending` tell that the next write of the store does not start the log.
- A worker with no `startLog`, a rejection, no outcome, `busy` and `fault` keep the old write on the thread of the store.
- `PruneStep` has the new field `logStartOn`: `worker`, `main` or `none`. `logStartMs` is 0 when the worker started the log.

PATCH: a new feature before 1.0.0. The old fields of `PruneStep` stay the same.
