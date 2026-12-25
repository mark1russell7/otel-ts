---
"@mark1russell7/otel-ts": patch
---

`diagnostics()` has the option `withoutSpan`. It gives a record with no active span a span of its own, so each record has a trace id.
