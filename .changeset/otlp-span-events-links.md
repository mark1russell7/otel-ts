---
"@mark1russell7/otel-ts": patch
---

The OTLP JSON types of the entry `/otlp` have the events and the links of a span. The new types are `OtlpSpanEvent` and `OtlpSpanLink`, and `OtlpSpan` has the optional fields `events` and `links`. The sink reads them.

Patch, not minor: before 1.0.0, a new feature with no break raises the patch. The new fields are optional, thus each value that was an `OtlpSpan` stays one.
