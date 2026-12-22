---
"@mark1russell7/otel-ts": patch
---

A new entry `/trace-words`: `traceWords()` gives ` trace_id=<id> span_id=<id>` of the active span, and `withTraceWords(log)` puts it at the end of each line of a text log. It depends on `@opentelemetry/api` only, so a small service takes the one form of these words with no other code.
