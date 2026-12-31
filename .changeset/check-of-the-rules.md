---
"@mark1russell7/otel-sink": patch
---

The new command `otel-sink check [<rules file>] [--env-file <path>]` checks the retention rules before a restart. It writes each problem, and its exit code is 1. The function `checkRetention` gives the same result to a program. The limit of the sum of the sizes is now a setting: `SINK_LIMIT_BYTES`, or the option `limitBytes` of `openStore` and `declare`. Its default stays 1 GiB. A rule that is not an object is now a problem with its place, not a `TypeError`. PATCH: a new feature with no change to the old behavior, before 1.0.0.
