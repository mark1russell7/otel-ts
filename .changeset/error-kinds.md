---
"@mark1russell7/otel-ts": patch
---

The entry `/error-kind` gives each error a kind and an action (`retry`, `stop` or `report`): `withErrorKind()`, `errorKind()`, `errorType()` and `failSpan()`. The error record has `kind` and `action`, and its log record and its span have `error.type`. Each function that runs work in a span sets `error.type` on a failure. `tracedFetch()` gives the kind for an error that has one: a refused connection is `unavailable` and an abort is `aborted`, where `error.type` was the name of the class before.
