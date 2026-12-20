---
"@mark1russell7/otel-ts": patch
---

The entry `/page-health` has the new export `toOtlpSpans`. It gives the body of an OTLP/HTTP JSON export of traces (`POST /v1/traces`) for the spans that a page made with no SDK, and it keeps only the attributes of an allow-list. The entry also has the types `PageSpan` and `PageSpanOptions` and the constant `PAGE_SPAN_MAX_VALUE_CHARS`. PATCH: a new feature before 1.0.0.
