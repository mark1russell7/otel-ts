---
"@mark1russell7/otel-sink": patch
---

Each daily check of the shape of the traces is now one span `shape check` in a new trace, with the reads of the store as its children. The span tells if the check kept a run, and it counts the readings, the runs and the losses. A new run with losses gives one WARN log record for each loss, with its service, measure, value, state and limit. A failed check gives an ERROR log record with its error record, and its span fails. Before, a check with a loss or a failure gave no span and no log record.
