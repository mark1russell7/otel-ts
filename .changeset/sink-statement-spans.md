---
"@mark1russell7/otel-sink": patch
---

The store moves to `@mark1russell7/sqlite` 0.9.0, and its connection gets `sqliteTrace({ namespace: "otel-sink" })`. Each statement and each transaction of a query gets a CLIENT span of SQLite under the span of its request. The writes of an export get no span. Two sinks can send their own spans to each other, and a span for each write then makes a new export for each export.

SemVer: PATCH. Before 1.0.0, a new feature raises PATCH. The public API does not change.
