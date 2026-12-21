---
"@mark1russell7/otel-ts": patch
---

The new entries `/inspector` and `/inspector-view` show the context of a page. The panel shows the active trace and span, each context key with its value and source, the baggage, and the last spans and log records. A key with no value shows as missing. `mountContextInspector()` adds the panel behind a key press (Alt+Shift+C). `inspectContext()` and `readContext()` give the same facts as data. PATCH before 1.0.0: new entries, no change to an existing entry.
