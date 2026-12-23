---
"@mark1russell7/otel-ts": minor
"@mark1russell7/otel-sink-ui": patch
---

The common context keys have two new keys: `otel_ts.workspace.id` (the id of the workspace of the work) and `client.address` (the address of the caller). Both have the rule `high` and `internal`: they go on spans and log records, no metric gets them, and they leave the program only on an internal call. MINOR: `extendContextKeys` now refuses a key of a program with one of these two names, which is a breaking change before 1.0.0.

The details of a record in the views show the two keys with the other context keys.
