---
"@mark1russell7/otel-sink": patch
---

The shape of the traces counts the failed spans with no `error.type` (`untypedErrors`). A floor and a limit of a coverage gate can name `untyped_errors.count` and `untyped_errors.share`. The failed spans of the sink take their `error.type` from the entry `/error-kind` of `@mark1russell7/otel-ts`: the kind of the error (for example `unavailable` for `ECONNREFUSED`), else the name of its class.
